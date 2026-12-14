/**
 * MATCHING AN EXTRACTED POST'S MOVES (saved-posts import, Task 8; spec §5.5). For each move, in order:
 *
 *  1. Its name or any alias, normalised (`normalizeMoveName`), equals a library move's normalised name, id or legacy id
 *     → that library move, high confidence.
 *  2. The same test against the owner's own moves (active, pending or archived; a merged one resolves to the move it was
 *     merged into) → that personal move, high. This is also how the same new move across posts becomes ONE move: the
 *     first post's pending move is there when the second post is matched. A name may name several of the owner's moves
 *     (one name, two load types): the move links to the first, active before pending before archived, whose load and
 *     dose type agree with the draft's (`sameMoveType`; the load its record would store) — two load types are never one
 *     move. When none agrees it is a new move flagged "check this", like the first ACTIVE one of them (a pending or
 *     archived one is no like target: the owner does not have it in use) — the judge is not asked about it (spec §6).
 *  3. Otherwise a library move or one of the owner's own (not merged) whose name shares enough words (token overlap
 *     ≥ `FUZZY_MIN`) is a candidate, and
 *  4. one cheap judge call per post (`import_match` spend, reserved and settled) says which candidate, if any, is the
 *     same move: yes → that library or personal move, medium, flagged "check this"; no → a new move. No answer at all
 *     (fixture mode, no key, the budget, a failed call) → a new move flagged "check this", for the owner to merge in
 *     review.
 *  5. Two new moves with one normalised name in one post are one personal move with two links.
 *
 * Step 2b, after the judge (`flagNearDuplicates`): a new move one qualifying word from one of the owner's ACTIVE moves
 * (`nearDuplicateOf`) is created, flagged "check this", like that move; its links carry it (`like_move_id`). A pending
 * move of another batch is no target here — the cut holds a batch's new moves to each other (saves-batches.ts).
 *
 * A new move the extraction itself was unsure of (`confidence: "low"`) is flagged "check this" too (spec §4 call 11).
 *
 * `matchPost` writes what it decided as PENDING (personal moves and post-move links, no batch yet) and the post as
 * `matched`, in one transaction. Nothing it writes is usable until the batch is saved (saves-batches.ts). A new move's
 * record is built and validated first; a record that fails leaves the post `failed` (`model_failed`) with the issues,
 * and nothing is stored.
 */
import { and, eq, sql } from "drizzle-orm";
import { schema } from "@rg/database";
import { newId } from "@rg/domain";
import { EXERCISES, type ExerciseRecord } from "@rg/exercise-library";
import { extractionSchema, MATCH_PROMPT_VERSION, matchMessages, matchVerdictSchema, nearDuplicateOf, normalizeMoveName, sameMoveType } from "@rg/saves";
import type { ExtractedMove, Extraction, MatchJudgeItem, NearCandidate, NearMove } from "@rg/saves";
import type { Env } from "../env.js";
import { insertBatches, runAtomically, type Db } from "./db.js";
import { promptVersionStatement, trailStatements, type TrailEventInput } from "./import-trail.js";
import { messagesCostMicros } from "./llm-messages.js";
import { gatewayRouting, wakeGateway } from "./gateway-route.js";
import { IMPORT_KINDS, reserveImport, settleImport, unreadImportCall } from "./saves-budget.js";
import { noteGatewayOutcome } from "./ai-credits.js";
import { extractJson, RETRY_BACKOFF_MS, RETRYABLE_STATUSES } from "./studio-llm.js";
import { FILTER_MODEL_DEFAULT } from "./saves-filter.js";
import { buildPersonalRecord, loadPersonalForMatch, newPersonalMoveId, type PersonalMatchRow } from "./personal-moves.js";
import { repairDraft } from "./personal-records.js";
import { failedStatusSql } from "./saves-ledger.js";

const { savedPosts, personalMoves, savedPostMoves } = schema;

/** The least token overlap (shared words over all words) that makes a library or personal move a candidate for the judge. */
export const FUZZY_MIN = 0.6;
/** The most candidates one move takes to the judge. */
export const MAX_CANDIDATES = 3;
/** The judge is the filter's small model (`SAVES_FILTER_MODEL` overrides both). */
export const MATCH_MODEL_DEFAULT = FILTER_MODEL_DEFAULT;
/** A reply names at most 12 moves in a few words each. */
/** Room to answer for every move with headroom (the owner's rule: never truncate a reasonable call; billed as written). */
export const MATCH_MAX_TOKENS = 2_000;
const MATCH_TYPICAL_OUTPUT_TOKENS = 60;
const CALL_TIMEOUT_MS = 30_000;
/** `saved_post_moves.confidence` is a number; these are what each word stores. */
export const CONFIDENCE_VALUE = { high: 1, medium: 0.6, low: 0.3 } as const;
type Confidence = keyof typeof CONFIDENCE_VALUE;

export interface MatchCandidate {
  id: string;
  name: string;
  patterns: readonly string[];
  regions: readonly string[];
  /** A library move, or one of the owner's own (whose name a model wrote: the judge sees it inside the data block). */
  kind: "library" | "personal";
  score: number;
}

export interface MatchDecision {
  /** The move's index in the extraction. */
  position: number;
  kind: "library" | "personal" | "new";
  /** The move linked to (library or personal); absent for a new move until it is written. */
  id?: string;
  confidence: Confidence;
  /** "Check this" on the review screen: a match the names alone did not settle, or a new move like one the owner has. */
  check: boolean;
  /** A new move's draft: what its personal record is built from. */
  draft?: ExtractedMove;
  /** Library and personal moves near a new move's name, for the judge (step 3); a decision still holding them was never answered. */
  candidates?: MatchCandidate[];
  /** A new move repeating an earlier new move of the same post (step 5): that move's position. */
  sameAs?: number;
  /** A new move's near-duplicate among the owner's ACTIVE moves (steps 2 and 2b): that move's id, for "like <name>" in review. */
  like?: string;
}

export interface MatchOutcome {
  /** Personal moves this post created. */
  newMoves: number;
  /** Links this post wrote that created no move: to the library, to a move the owner had, or to a move repeated in the post. */
  linked: number;
  /** Set when the post failed (`model_failed`): why, in words that never repeat the model's. */
  issues?: string[];
}

// ── The library's names, indexed once per library array ─────────────────────────────────────────────────────────────

interface LibraryIndex {
  byKey: Map<string, string>;
  words: { rec: ExerciseRecord; words: Set<string> }[];
}

const indexes = new WeakMap<readonly ExerciseRecord[], LibraryIndex>();

/** "hip9090" → "hip 9090", "worldsGreatestStretch" → "worlds greatest stretch". */
const idWords = (id: string): string => id.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/([0-9])([A-Za-z])/g, "$1 $2");

/** A name's words for the overlap score: the normalised name, punctuation dropped. */
function wordsOf(name: string): Set<string> {
  return new Set(
    normalizeMoveName(name)
      .split(" ")
      .map((w) => w.replace(/[^a-z0-9]/g, ""))
      .filter(Boolean),
  );
}

function libraryIndex(library: readonly ExerciseRecord[]): LibraryIndex {
  const known = indexes.get(library);
  if (known) return known;
  const byKey = new Map<string, string>();
  const put = (key: string, id: string) => {
    if (key && !byKey.has(key)) byKey.set(key, id);
  };
  // Names first: a name always wins over another move's id that happens to read the same.
  for (const rec of library) put(normalizeMoveName(rec.name), rec.id);
  for (const rec of library) for (const id of [rec.id, ...rec.legacyIds]) put(normalizeMoveName(idWords(id)), rec.id);
  const built: LibraryIndex = { byKey, words: library.map((rec) => ({ rec, words: wordsOf(rec.name) })) };
  indexes.set(library, built);
  return built;
}

const STATUS_RANK: Readonly<Record<string, number>> = { active: 0, pending: 1, archived: 2, merged: 3 };

/**
 * The owner's moves by normalised name → every id a link may name (a merged move's target), each once: active rows first,
 * then pending, archived and merged ones, otherwise in the order read.
 */
function personalIndex(rows: readonly PersonalMatchRow[]): Map<string, string[]> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const resolve = (row: PersonalMatchRow): string | null => {
    let at: PersonalMatchRow | undefined = row;
    for (let hop = 0; at && at.status === "merged"; hop++) {
      if (hop >= 5 || !at.mergedInto) return null;
      at = byId.get(at.mergedInto);
    }
    return at && at.status in STATUS_RANK && at.status !== "merged" ? at.id : null;
  };
  const out = new Map<string, string[]>();
  const ordered = rows.filter((r) => r.status in STATUS_RANK).sort((a, b) => STATUS_RANK[a.status]! - STATUS_RANK[b.status]!);
  for (const row of ordered) {
    const key = row.name ? normalizeMoveName(row.name) : "";
    const id = key ? resolve(row) : null;
    if (!id) continue;
    const ids = out.get(key);
    if (!ids) out.set(key, [id]);
    else if (!ids.includes(id)) ids.push(id);
  }
  return out;
}

const firstHit = (keys: readonly string[], index: ReadonlyMap<string, string>): string | undefined => {
  for (const k of keys) {
    const id = index.get(k);
    if (id) return id;
  }
  return undefined;
};

/** Every id the keys name in `personalIndex`, each once: the name's first, then each alias's. */
const allHits = (keys: readonly string[], index: ReadonlyMap<string, readonly string[]>): string[] => {
  const out: string[] = [];
  for (const k of keys) for (const id of index.get(k) ?? []) if (!out.includes(id)) out.push(id);
  return out;
};

/** A move that may be offered to the judge: its words, and the candidate it would be (its score filled in when offered). */
type Pooled = { words: Set<string>; candidate: () => Omit<MatchCandidate, "score"> };

const parseList = (raw: string | null | undefined): string[] => {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** The owner's moves that can be candidates: every one but a merged one (its target is in the pool under its own name). */
function personalPool(rows: readonly PersonalMatchRow[]): Pooled[] {
  return rows
    .filter((r) => r.name && r.status in STATUS_RANK && r.status !== "merged")
    .map((r) => ({
      words: wordsOf(r.name!),
      candidate: () => ({ id: r.id, name: r.name!, patterns: parseList(r.patterns), regions: parseList(r.regions), kind: "personal" as const }),
    }));
}

/** Shared words over all words (Jaccard), the best over the move's name and aliases; the closest `MAX_CANDIDATES` of both pools. */
function candidatesFor(move: ExtractedMove, index: LibraryIndex, mine: readonly Pooled[]): MatchCandidate[] {
  const own = [move.name, ...move.aliases].map(wordsOf).filter((w) => w.size > 0);
  const score = (words: Set<string>): number => {
    let best = 0;
    for (const w of own) {
      let shared = 0;
      for (const x of w) if (words.has(x)) shared += 1;
      if (shared === 0) continue;
      best = Math.max(best, shared / (w.size + words.size - shared));
    }
    return best;
  };
  const out: MatchCandidate[] = [];
  for (const { rec, words } of index.words) {
    const s = score(words);
    if (s >= FUZZY_MIN) out.push({ id: rec.id, name: rec.name, patterns: rec.patterns, regions: rec.regions, kind: "library", score: s });
  }
  for (const p of mine) {
    const s = score(p.words);
    if (s >= FUZZY_MIN) out.push({ ...p.candidate(), score: s });
  }
  return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, MAX_CANDIDATES);
}

/** A new move's flag: the extraction itself was unsure of it. */
const unsure = (draft: ExtractedMove): boolean => draft.confidence === "low";

/** A draft as the near-duplicate rule reads it: its name, the load its record would store (`repairDraft`), its dose type. */
const nearOfDraft = (draft: ExtractedMove): NearMove => ({
  name: draft.name,
  load: repairDraft(draft).draft.load,
  doseType: draft.dose.type ?? null,
});
const nearOfRow = (row: PersonalMatchRow): NearCandidate => ({
  id: row.id,
  name: row.name ?? "",
  load: row.load ?? null,
  doseType: row.doseType ?? null,
});

/** Step 5: a new move whose normalised name an earlier new move of the post already has becomes a link to that one. */
function dedupeNew(decisions: readonly MatchDecision[]): MatchDecision[] {
  const first = new Map<string, number>();
  return decisions.map((d) => {
    const { sameAs: _, ...rest } = d;
    if (d.kind !== "new" || !d.draft) return rest;
    const key = normalizeMoveName(d.draft.name);
    const at = first.get(key);
    if (at === undefined) {
      first.set(key, d.position);
      return rest;
    }
    return { ...rest, sameAs: at };
  });
}

/**
 * Steps 1–3 and 5, without the judge: a move with candidates comes back `new`, flagged, holding them — what it stays
 * if the judge never answers (`applyVerdicts`).
 */
export function matchMoves(
  extraction: Extraction,
  library: readonly ExerciseRecord[],
  personal: readonly PersonalMatchRow[],
): MatchDecision[] {
  const lib = libraryIndex(library);
  const mine = personalIndex(personal);
  const byId = new Map(personal.map((r) => [r.id, r]));
  const pool = personalPool(personal);
  return dedupeNew(
    extraction.moves.map((move, position): MatchDecision => {
      const keys = [move.name, ...move.aliases].map(normalizeMoveName).filter(Boolean);
      const libraryId = firstHit(keys, lib.byKey);
      if (libraryId) return { position, kind: "library", id: libraryId, confidence: "high", check: false };
      const hits = allHits(keys, mine).flatMap((id) => byId.get(id) ?? []);
      if (hits.length) {
        const near = nearOfDraft(move);
        const same = hits.find((row) => sameMoveType(near, nearOfRow(row)));
        // An archived move is one the owner put away: a name alone never links a new post to it blind (audit 2026-11-05).
        if (same) {
          const archived = same.status === "archived";
          return { position, kind: "personal", id: same.id, confidence: archived ? "medium" : "high", check: archived };
        }
        const like = hits.find((row) => row.status === "active")?.id;
        return { position, kind: "new", confidence: move.confidence, check: true, draft: move, ...(like ? { like } : {}) };
      }
      const candidates = candidatesFor(move, lib, pool);
      if (candidates.length) return { position, kind: "new", confidence: "low", check: true, draft: move, candidates };
      return { position, kind: "new", confidence: move.confidence, check: unsure(move), draft: move };
    }),
  );
}

/**
 * Step 4's outcome on the decisions: an answered move is the candidate the judge named — library or personal, medium,
 * flagged — or new (flagged only if the extraction was unsure of it) when it named none or one it was not offered. A
 * move repeating an earlier one of the post takes that one's answer (it is never asked about twice). Unanswered moves
 * (`verdicts` null, or a move the reply left out) stay new and flagged.
 */
export function applyVerdicts(
  decisions: readonly MatchDecision[],
  verdicts: ReadonlyMap<number, string | null> | null,
): MatchDecision[] {
  return dedupeNew(
    decisions.map((d): MatchDecision => {
      const asked = verdicts?.has(d.position) ? d.position : d.sameAs;
      if (!d.candidates?.length || !d.draft || asked === undefined || !verdicts?.has(asked)) return d;
      const id = verdicts.get(asked);
      const named = id ? d.candidates.find((c) => c.id === id) : undefined;
      if (named) return { position: d.position, kind: named.kind, id: named.id, confidence: "medium", check: true };
      return { position: d.position, kind: "new", confidence: d.draft.confidence, check: unsure(d.draft), draft: d.draft };
    }),
  );
}

/**
 * Step 2b, after the judge: each new move not already like another (step 2) and not repeating one of the post is held to
 * the owner's ACTIVE moves (`nearDuplicateOf`); a hit flags it "check this", like that move. A repeat's link takes its
 * first's like when it is written. (A step-2 move named as only a pending or archived move of another type is held here
 * too: it has no like yet.)
 */
export function flagNearDuplicates(decisions: readonly MatchDecision[], personal: readonly PersonalMatchRow[]): MatchDecision[] {
  const active = personal.filter((r) => r.status === "active" && r.name).map(nearOfRow);
  return decisions.map((d) => {
    if (d.kind !== "new" || !d.draft || d.like !== undefined || d.sameAs !== undefined) return d;
    const hit = nearDuplicateOf(nearOfDraft(d.draft), active);
    return hit ? { ...d, check: true, like: hit.id } : d;
  });
}

/** What the judge is asked: each undecided move once (a repeat in the same post takes its first's answer). */
export function judgeItems(decisions: readonly MatchDecision[]): MatchJudgeItem[] {
  return decisions.flatMap((d) =>
    d.candidates?.length && d.draft && d.sameAs === undefined
      ? [{ position: d.position, move: d.draft, candidates: d.candidates.map(({ score: _, ...c }) => c) }]
      : [],
  );
}

// ── The judge ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Tokens, over-estimated (3 characters each). */
const estimateTokens = (texts: string[]): number => Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 3);

/**
 * One cheap model call for every undecided move of a post. Reserved at its worst case under `import_match` before the
 * call and settled in a `finally`; fixture mode never calls a gateway. `verdicts` is null when nothing answered (no
 * key, fixture mode, the budget, a failed call, a reply that isn't the format). D1 statements: reserve 2, credits note
 * up to 2, settle 1.
 */
export async function judgeMatches(
  env: Env,
  items: readonly MatchJudgeItem[],
  fetchImpl: typeof fetch,
  spend: { db: Db; userId: string; now: string },
): Promise<{ verdicts: Map<number, string | null> | null; costMicros: number; call: JudgeCall }> {
  if (items.length === 0) return { verdicts: new Map(), costMicros: 0, call: { status: "not_needed" } };
  const gateway = wakeGateway(env);
  if (gateway.kind !== "model") return { verdicts: null, costMicros: 0, call: { status: "unavailable" } };
  const { db, userId, now } = spend;
  const model = env.SAVES_FILTER_MODEL || MATCH_MODEL_DEFAULT;
  const { system, userText } = matchMessages(items);
  const inputTokens = estimateTokens([system, userText]);
  const price = (outputTokens: number) =>
    Math.max(1, messagesCostMicros(model, { inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens }));
  const reservation = await reserveImport(
    db, userId, IMPORT_KINDS.match, model, price(MATCH_MAX_TOKENS), price(MATCH_TYPICAL_OUTPUT_TOKENS), new Date(now),
  );
  if (!reservation.ok) return { verdicts: null, costMicros: 0, call: { status: "budget" } };

  let settled = false;
  /** What the reservation settles at if it isn't settled below: nothing until a request has gone out, then what the call
   * cost — or, gone out with no word of its cost, the estimate (saves-budget.ts). */
  let spent: Parameters<typeof settleImport>[2] = null;
  try {
    const started = Date.now();
    const result = await askJudge(gateway.env, fetchImpl, model, system, userText);
    const latencyMs = Date.now() - started;
    const cost = result.ok
      ? messagesCostMicros(model, { inputTokens: result.inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: result.outputTokens })
      : 0;
    spent = result.ok
      ? { model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, costMicros: cost }
      : result.billed ? unreadImportCall(model, reservation.estimateMicros) : null;
    // A 402 records out-of-credits (the owner's banner); a call that worked clears it; any other failure says nothing.
    await noteGatewayOutcome(db, userId, result.ok ? { ok: true } : { ok: false, reason: result.reason });
    if (!result.ok) {
      const counted = spent?.costMicros ?? 0;
      return { verdicts: null, costMicros: counted, call: { status: "failed", model, usageId: reservation.usageId, latencyMs, failure: result.reason, system, ...(counted ? { costMicros: counted } : {}) } };
    }
    await settleImport(db, reservation.usageId, spent);
    settled = true;
    const verdicts = parseVerdicts(result.content, items);
    return {
      verdicts,
      costMicros: cost,
      call: {
        status: verdicts ? "asked" : "failed", model, usageId: reservation.usageId, latencyMs, raw: result.content,
        inputTokens: result.inputTokens, outputTokens: result.outputTokens, costMicros: cost, system,
      },
    };
  } finally {
    // A throw (or a failed call) must not leave the reservation at its worst case: it settles to what it may have cost.
    if (!settled) await settleImport(db, reservation.usageId, spent);
  }
}

/** How the judge's call went, for the trail: asked (it answered), failed, the budget, no model, or not needed. */
export interface JudgeCall {
  status: "asked" | "failed" | "budget" | "unavailable" | "not_needed";
  model?: string;
  usageId?: string;
  latencyMs?: number;
  raw?: string;
  inputTokens?: number;
  outputTokens?: number;
  costMicros?: number;
  failure?: string;
  system?: string;
}

/** The judge's answers by move position; an id the move was not offered counts as "none". Null when the reply isn't the format. */
function parseVerdicts(content: string, items: readonly MatchJudgeItem[]): Map<number, string | null> | null {
  const parsed = matchVerdictSchema.safeParse(extractJson(content));
  if (!parsed.success) {
    console.warn(JSON.stringify({ level: "warn", msg: "saves match: the judge's reply is not the format" }));
    return null;
  }
  const offered = new Map(items.map((it) => [it.position, new Set(it.candidates.map((c) => c.id))]));
  const out = new Map<number, string | null>();
  for (const m of parsed.data.matches) {
    const ids = offered.get(m.move);
    if (!ids || out.has(m.move)) continue;
    out.set(m.move, m.id !== null && ids.has(m.id) ? m.id : null);
  }
  return out;
}

/**
 * One OpenAI-compatible chat completion, text only, not streamed (a short JSON reply). One resend on a retryable
 * status (a failed request is not billed, so one reservation covers both). Failures carry a reason
 * (`gateway_<status>` / `llm_error` / `gateway_bad_response`) and `billed`, and are logged, as the filter's are.
 */
async function askJudge(
  env: Env,
  fetchImpl: typeof fetch,
  model: string,
  system: string,
  userText: string,
): Promise<{ ok: true; content: string; inputTokens: number; outputTokens: number } | { ok: false; reason: string; billed: boolean }> {
  const body = JSON.stringify({
    model,
    max_tokens: MATCH_MAX_TOKENS,
    ...gatewayRouting(model),
    messages: [
      { role: "system", content: system },
      { role: "user", content: userText },
    ],
  });
  let failure: { ok: false; reason: string } = { ok: false, reason: "llm_error" };
  // Whether any attempt went out and came back without saying what it cost (it may have been billed): a timeout, a
  // throw once sent, a 2xx body that couldn't be read. An error status alone is not billed.
  let billed = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_BACKOFF_MS));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${env.AI_GATEWAY_BASE_URL || "https://ai-gateway.vercel.sh/v1"}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: { Authorization: `Bearer ${env.AI_GATEWAY_API_KEY}`, "Content-Type": "application/json" },
        body,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        console.warn(
          JSON.stringify({ level: "warn", msg: "saves match: ai gateway error", status: response.status, model, attempt, detail: detail.slice(0, 300) }),
        );
        failure = { ok: false, reason: `gateway_${response.status}` };
        if (RETRYABLE_STATUSES.has(response.status)) continue;
        return { ...failure, billed };
      }
      const json = (await response.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: unknown } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      } | null;
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        failure = { ok: false, reason: "gateway_bad_response" };
        billed = true;
        continue;
      }
      return {
        ok: true,
        content,
        inputTokens: json?.usage?.prompt_tokens ?? estimateTokens([system, userText]),
        outputTokens: json?.usage?.completion_tokens ?? Math.ceil(content.length / 3),
      };
    } catch (e) {
      console.warn(
        JSON.stringify({ level: "warn", msg: "saves match: ai gateway request failed", model, attempt, detail: String(e).slice(0, 200) }),
      );
      failure = { ok: false, reason: "llm_error" };
      // Timed out, or the connection failed: it may have reached the model before it was cut — counted.
      billed = true;
      if (controller.signal.aborted) return { ...failure, billed };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ...failure, billed };
}

// ── One post ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A link already there, as the post's read gives it. */
interface Linked {
  moveId: string;
  moveKind: "library" | "personal";
  check: boolean;
}

/** The post's links already there, by place (JSON from the post's read). */
function linkedOf(raw: unknown): Map<number, Linked> {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      list = [];
    }
  }
  const out = new Map<number, Linked>();
  for (const x of Array.isArray(list) ? list : []) {
    const [position, moveId, moveKind, check] = Array.isArray(x) ? (x as unknown[]) : [];
    if (typeof position === "number" && typeof moveId === "string") {
      out.set(position, { moveId, moveKind: moveKind === "library" ? "library" : "personal", check: check === 1 || check === true });
    }
  }
  return out;
}

/**
 * The decisions with the post's linked places kept as they are (a re-read, phase 5a): each is its link's move, settled
 * — nothing to judge, no move to make — and a new move named as a linked place's move is that move, so a re-read never
 * makes a second copy of a move the post already has. With no links, the decisions as they were.
 */
function keepLinked(decisions: readonly MatchDecision[], extraction: Extraction, linked: ReadonlyMap<number, Linked>): MatchDecision[] {
  if (linked.size === 0) return [...decisions];
  const byName = new Map<string, Linked>();
  for (const [position, l] of linked) {
    const name = extraction.moves[position]?.name;
    if (name && !byName.has(normalizeMoveName(name))) byName.set(normalizeMoveName(name), l);
  }
  return decisions.map((d): MatchDecision => {
    const l = linked.get(d.position) ?? (d.kind === "new" && d.draft ? byName.get(normalizeMoveName(d.draft.name)) : undefined);
    if (!l) return d;
    return { position: d.position, kind: l.moveKind, id: l.moveId, confidence: "high", check: linked.has(d.position) ? l.check : false };
  });
}

/**
 * Match an `extracted` post's moves and write the outcome as pending; the post becomes `matched`. Any other status is
 * left alone (a re-run, a resubmit) and writes nothing. D1 statements: the post 1, personal moves 1 (read once: the
 * names, the candidates and the near-duplicates all come from it), the judge 0 or 5, then one transaction: new moves
 * (10 a statement) + links (7 a statement) + the post — at most 12 moves, so ≤ 5. A 12-move post with a judge call is
 * ≤ 12 in all.
 */
/**
 * The check and match stages' events (design 2026-11-05 §4): each new move's repairs and dose origin; each move's
 * outcome, how it was settled (its name, the judge, or new), the candidates the judge was offered and its answer.
 */
/** How the reading's quotes checked out (§5.6), for the check step: none when it has no quotes. */
function quoteCounts(extraction: Extraction): { quotes?: Record<"verified" | "in_speech" | "on_screen" | "not_found", number> } {
  const all = extraction.moves.flatMap((m) => m.quotes ?? []);
  if (!all.length) return {};
  const n = (c: string) => all.filter((q) => q.check === c).length;
  return { quotes: { verified: n("verified"), in_speech: n("in_speech"), on_screen: n("on_screen"), not_found: n("not_found") } };
}

function matchTrail(
  extraction: Extraction,
  byNames: readonly MatchDecision[],
  final: readonly MatchDecision[],
  links: readonly { position: number; moveId: string; moveKind: string; checkFlag?: boolean; likeMoveId?: string | null }[],
  checked: readonly { position: number; name: string; repairs: string[]; doseOrigin: string; evidence: unknown; confidence: string }[],
  judged: { verdicts: ReadonlyMap<number, string | null> | null; call: JudgeCall },
  items: readonly MatchJudgeItem[],
  personal: readonly PersonalMatchRow[],
  /** The places the post already linked (a re-read, phase 5a): kept as they were. */
  linked: ReadonlySet<number> = new Set(),
): TrailEventInput[] {
  const asked = new Set(items.map((i) => i.position));
  const names = new Map(personal.map((r) => [r.id, r.name]));
  const linkAt = new Map(links.map((l) => [l.position, l]));
  const finalAt = new Map(final.map((d) => [d.position, d]));
  let undecided = 0;
  const moves = byNames.map((before) => {
    const after = finalAt.get(before.position) ?? before;
    const link = linkAt.get(before.position);
    const firstAsked = asked.has(before.position) ? before.position : before.sameAs;
    const wasAsked = firstAsked !== undefined && asked.has(firstAsked);
    const answer = wasAsked && judged.verdicts?.has(firstAsked!) ? (judged.verdicts.get(firstAsked!) ?? null) : null;
    if (wasAsked && judged.call.status !== "asked") undecided++;
    const by = linked.has(before.position) ? "kept" : before.kind !== "new" ? "name" : after.kind !== "new" ? "judge" : "new";
    const like = after.like ?? link?.likeMoveId ?? null;
    return {
      position: before.position,
      name: extraction.moves[before.position]?.name ?? "",
      outcome: after.kind === "new" ? "new" : after.kind,
      moveId: link?.moveId ?? after.id ?? null,
      by,
      confidence: after.confidence,
      candidates: (before.candidates ?? []).map((c) => ({ id: c.id, name: c.name, score: c.score, kind: c.kind })),
      judge: wasAsked ? judged.call.status : "not_needed",
      judgeAnswer: answer,
      like: like ? { id: like, name: names.get(like) ?? null } : null,
      check: link?.checkFlag ?? after.check,
    };
  });
  const count = (o: string) => moves.filter((m) => m.outcome === o && !linked.has(m.position)).length;
  const parts = [
    linked.size ? `${linked.size} kept as linked` : "",
    count("new") ? `${count("new")} new` : "",
    count("personal") ? `${count("personal")} already yours` : "",
    count("library") ? `${count("library")} from the library` : "",
  ].filter(Boolean);
  const call = judged.call;
  const usedJudge = call.status === "asked" || call.status === "failed";
  const repaired = checked.filter((c) => c.repairs.length).length;
  const dropped = extraction.dropped ?? [];
  const droppedValues = dropped.reduce((n, d) => n + d.values.length, 0);
  // The reader's own quality (audit 2026-11-06, I8): words it quoted that aren't in the post, and moves it was unsure
  // of, are what was off — the check warns, and the import's health word says which.
  const unfound = extraction.moves.reduce((n, m) => n + (m.quotes ?? []).filter((q) => q.check === "not_found").length, 0);
  const unsure = extraction.moves.filter((m) => m.confidence === "low").length;
  const said = [
    unfound ? `${unfound} quote${unfound === 1 ? " isn't" : "s aren't"} in the post` : "",
    unsure ? `${unsure} move${unsure === 1 ? "" : "s"} the reader was unsure of` : "",
    repaired ? `${repaired} reading${repaired === 1 ? "" : "s"} corrected to pass the library's rules` : "",
    droppedValues
      ? `${droppedValues} value${droppedValues === 1 ? "" : "s"} the app doesn't know ${droppedValues === 1 ? "was" : "were"} left out`
      : "",
  ].filter(Boolean);
  return [
    {
      stage: "check",
      source: "worker",
      status: said.length ? "warn" : "ok",
      summary: said.length ? said.join("; ") : "The reading checks out",
      detail: { moves: checked, ...(dropped.length ? { dropped } : {}), ...quoteCounts(extraction) },
    },
    {
      stage: "match",
      source: usedJudge ? "gateway" : "worker",
      status: undecided ? "warn" : "ok",
      summary: `${moves.length} move${moves.length === 1 ? "" : "s"}: ${parts.join(", ")}${undecided ? ` — the matcher couldn't decide ${undecided}` : ""}`,
      detail: { moves, judge: call.status, ...(call.failure ? { failure: call.failure } : {}) },
      ...(usedJudge
        ? {
            model: call.model, usageId: call.usageId, latencyMs: call.latencyMs, promptVersion: MATCH_PROMPT_VERSION,
            ...(call.costMicros !== undefined ? { costMicros: call.costMicros } : {}),
          }
        : {}),
      ...(call.raw !== undefined ? { blobs: [{ kind: "raw_reply" as const, text: call.raw }] } : {}),
    },
  ];
}

export async function matchPost(
  db: Db,
  env: Env,
  userId: string,
  postId: string,
  now: string,
  fetchImpl: typeof fetch,
  /**
   * The reading with its quotes checked (final audit G1b): the paid reply was stored unchecked first, so a request cut
   * off while checking never pays again; this one's checks are written with the match.
   */
  opts: { checked?: Extraction } = {},
): Promise<MatchOutcome> {
  const mine = and(eq(savedPosts.id, postId), eq(savedPosts.userId, userId), eq(savedPosts.status, "extracted"));
  const [post] = await db
    .select({
      status: savedPosts.status,
      extraction: savedPosts.extraction,
      // The post's links already there (an old post read again, phase 5a): in the same statement.
      linked: sql<string>`(SELECT json_group_array(json_array(l.position, l.move_id, l.move_kind, l.check_flag)) FROM saved_post_moves l
        WHERE l.user_id = ${userId} AND l.post_id = ${postId})`,
    })
    .from(savedPosts)
    .where(and(eq(savedPosts.id, postId), eq(savedPosts.userId, userId)))
    .limit(1);
  if (!post || post.status !== "extracted") return { newMoves: 0, linked: 0 };
  const linked = linkedOf(post.linked);

  /** The judge's call, once made: a failed match still keeps its raw reply on the trail. */
  let judgeCall: JudgeCall | null = null;
  const fail = async (issues: string[], costMicros: number): Promise<MatchOutcome> => {
    await runAtomically(db, [
      db
        .update(savedPosts)
        .set({
          // A post with links stays matched: its moves are the owner's (final review I5).
          status: failedStatusSql(userId, postId),
          lastErrorCode: "model_failed",
          lastError: issues.join("; ").slice(0, 500),
          costMicros: sql`${savedPosts.costMicros} + ${costMicros}`,
          updatedAt: now,
        })
        .where(mine),
      // The trail says why the reading couldn't be kept (final review, 2026-11-05).
      ...trailStatements(db, userId, postId, [
        {
          stage: "check", source: "worker", status: "fail",
          summary: `The reading couldn't be kept: ${issues[0] ?? "it didn't pass the library's rules"}`,
          detail: { issues },
          ...(judgeCall?.raw !== undefined ? { blobs: [{ kind: "raw_reply" as const, text: judgeCall.raw }] } : {}),
        },
      ], now),
    ]);
    return { newMoves: 0, linked: 0, issues };
  };

  // Only a schema-parsed draft is ever built into a record.
  const parsed = extractionSchema.safeParse(opts.checked ?? post.extraction);
  if (!parsed.success) return fail(["extraction: the stored extraction does not match the format"], 0);

  const personal = await loadPersonalForMatch(db, userId);
  // A place the post already links is kept as it is — no judge, no new move, no new link — and a repeat of one of its
  // moves later in the post is that move (phase 5a: a re-read only adds what the earlier reading never had).
  let decisions = keepLinked(matchMoves(parsed.data, EXERCISES, personal), parsed.data, linked);
  /** What the names alone decided, before the judge: the trail says how each move was settled. */
  const byNames = decisions;
  const items = judgeItems(decisions);
  let judgeCost = 0;
  let judged: Awaited<ReturnType<typeof judgeMatches>> = { verdicts: new Map(), costMicros: 0, call: { status: "not_needed" } };
  if (items.length) {
    judged = await judgeMatches(env, items, fetchImpl, { db, userId, now });
    judgeCall = judged.call;
    judgeCost = judged.costMicros;
    decisions = applyVerdicts(decisions, judged.verdicts);
  }
  decisions = flagNearDuplicates(decisions, personal);

  // New moves first: each record is built and checked before anything is written.
  const newIds = new Map<number, string>();
  const moveRows: (typeof personalMoves.$inferInsert)[] = [];
  const issues: string[] = [];
  /** Positions whose record was repaired to pass the library's rules: flagged to check, whatever the match said. */
  const repaired = new Set<number>();
  /** Each new move's reading as checked: what repair changed and where its dose came from (the trail's check stage). */
  const checked: { position: number; name: string; repairs: string[]; doseOrigin: string; evidence: unknown; confidence: string }[] = [];
  for (const d of decisions) {
    if (d.kind !== "new" || !d.draft || d.sameAs !== undefined) continue;
    const id = newPersonalMoveId(userId, postId, d.position, d.draft.name);
    const built = buildPersonalRecord(id, d.draft);
    if (!built.ok) {
      issues.push(...built.issues.map((i) => `moves.${d.position}: ${i}`));
      continue;
    }
    if (built.repairs.length) repaired.add(d.position);
    checked.push({
      position: d.position, name: d.draft.name, repairs: built.repairs, doseOrigin: built.doseOrigin,
      evidence: d.draft.evidence, confidence: d.draft.confidence,
    });
    newIds.set(d.position, id);
    moveRows.push({ id, userId, status: "pending", mergedInto: null, batchId: null, record: built.record, editedByOwner: false, createdAt: now, updatedAt: now });
  }
  if (issues.length) return fail(issues.slice(0, 12), judgeCost);

  const byPosition = new Map(decisions.map((d) => [d.position, d]));
  const droppedAt = new Set((parsed.data.dropped ?? []).map((d) => d.move));
  const linkRows: (typeof savedPostMoves.$inferInsert)[] = decisions.filter((d) => !linked.has(d.position)).map((d) => {
    // A repeat in the post is the same new move: its link is like what its first's is.
    const likeMoveId = d.like ?? (d.sameAs !== undefined ? byPosition.get(d.sameAs)?.like : undefined) ?? null;
    return {
      id: newId(),
      userId,
      postId,
      position: d.position,
      moveId: d.kind === "new" ? newIds.get(d.sameAs ?? d.position)! : d.id!,
      moveKind: d.kind === "library" ? "library" : "personal",
      batchId: null,
      confidence: CONFIDENCE_VALUE[d.confidence],
      // A move a value was left out of is checked too (live finding, 2026-11-05).
      checkFlag: d.check || repaired.has(d.position) || likeMoveId !== null || droppedAt.has(d.position),
      status: "pending",
      likeMoveId,
      createdAt: now,
    };
  });
  // A move or link already there (the same post matched before) is kept as it stands: an import never rewrites a
  // personal move, edited by the owner or not; later posts only add links.
  const trail = matchTrail(parsed.data, byNames, decisions, linkRows, checked, judged, items, personal, new Set(linked.keys()));
  await runAtomically(db, [
    ...insertBatches(moveRows).map((rows) => db.insert(personalMoves).values(rows).onConflictDoNothing()),
    ...insertBatches(linkRows).map((rows) => db.insert(savedPostMoves).values(rows).onConflictDoNothing()),
    ...trailStatements(db, userId, postId, trail, now),
    ...(judged.call.status === "asked" || judged.call.status === "failed"
      ? judged.call.system ? [promptVersionStatement(db, MATCH_PROMPT_VERSION, "match", judged.call.system, now)] : []
      : []),
    db
      .update(savedPosts)
      .set({
        status: "matched", lastErrorCode: null, lastError: null, costMicros: sql`${savedPosts.costMicros} + ${judgeCost}`, updatedAt: now,
        ...(opts.checked ? { extraction: opts.checked } : {}),
        // A re-read's new moves wait for the next batch, which takes only a post in none: the post leaves its batch. No
        // move of it waits in one (Read it again's gate), so the batch is done with it — saved, put aside, or being
        // fitted in from what was saved (final review I1: a post kept in its batch stranded its new moves).
        ...(linked.size && linkRows.length ? { batchId: null } : {}),
      })
      .where(mine),
  ]);
  return { newMoves: moveRows.length, linked: linkRows.length - moveRows.length };
}
