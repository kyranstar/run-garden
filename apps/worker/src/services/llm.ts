import { and, eq, gte, sql, type SQL } from "drizzle-orm";
import { llmUsage, weeklyReviews } from "@rg/database";
import { fingerprint, newId, nowInstant, type UserPreferences } from "@rg/domain";
import type { Env } from "../env.js";
import type { Db } from "./db.js";
import { restoreInProgress } from "./account-state.js";
import { sharesDaySql } from "./device-sharing.js";
import { athleteLane, callModel, OVER_BUDGET } from "./call-model.js";
import { SAY_WHO_CHANGES, SAY_WHO_CHANGES_LOOKING_BACK } from "./change-voice.js";

/**
 * The only place the app talks to an LLM. Routed through the Vercel AI Gateway
 * (OpenAI-compatible endpoint) so the same key serves other projects; the model
 * is a Haiku-class Claude model behind the gateway. Constraints (product spec):
 *  - server-side only, structured input (deterministic facts, never raw streams)
 *  - token ceiling, timeout, at most one retry
 *  - cached by input fingerprint, cost recorded, hard weekly budget
 *  - the app remains fully useful with AI disabled or over budget
 */

const DEFAULT_MODEL = "anthropic/claude-haiku-4.5";
/** The weekly review's model (Haiku-class): the small classifications use it too (music-tags.ts). */
export const WEEKLY_REVIEW_MODEL = DEFAULT_MODEL;
// Haiku-class pricing ($1 / $5 per 1M input/output tokens): call-model.ts `chatCostMicros`'s "haiku". The gateway adds a
// small margin but the rolling cutoff protects regardless. Slight over-estimate is intentionally safe.
// Generous headroom — the prompt caps the narrative at 200 words, but the
// cap exists to never be hit, and Haiku output costs $5/1M tokens.
const MAX_OUTPUT_TOKENS = 2000;
const TIMEOUT_MS = 20_000;

export const LLM_BUDGET = {
  warnMicros: 5_000_000, // $5 / rolling 7 days
  // $20 — the coach-era posture (2026-08-06 intelligence spec §0): a guard
  // rail that exists to never be hit, not a target. AI disables itself here.
  cutoffMicros: 20_000_000,
  // Never exceeded: no call of the athlete's lane is reserved past it (`reserveUsage`), whatever its lane's own cap.
  absoluteMaxMicros: 25_000_000,
};

/**
 * ONE MONTHLY CAP OVER EVERY LANE (LifeOS build 2b-A; the owner's decision 8: one budget counted in two places, the LifeOS
 * worker's monthly cap the other). The account's model spend in a UTC calendar month — the athlete's, the rehearsal lane's,
 * the import's and LifeOS research, all of it — stops here; each lane's own rolling cutoff stays inside it. Read in the same
 * statement as the lane's week (`weekSpentMicros`, `importSpend`): a call is made only when its worst case fits both.
 * $60 (the coordinator's split, 2026-11-30): run-garden spent $31.29 in the 30 days before research, LifeOS research now
 * runs here, and the LifeOS worker's own cap is $25 — with the $5 fixed cost, $90 in all.
 */
export const LLM_MONTH_CAP = { capMicros: 60_000_000 };

/** The first instant of `now`'s UTC calendar month. */
export const monthStartIso = (now: Date): string => `${now.toISOString().slice(0, 7)}-01T00:00:00.000Z`;

/** LifeOS research's calls (services/lifeos-research.ts): a lane of their own (`RESEARCH_BUDGET`), inside the month. */
export const LIFEOS_RESEARCH_USAGE_KIND = "lifeos_research";

/**
 * RESEARCH'S OWN LANE (the review's MINOR 7): LifeOS research spends at most this in any rolling 7 days, inside the month's
 * cap, and never from the training coach's week (`ownerUsageSql` leaves it out) — two research runs can't take the coach's
 * $20.
 */
export const RESEARCH_BUDGET = { capMicros: 15_000_000 };

/** Whether a `llm_usage` row is LifeOS research's, in SQL. */
export function researchUsageSql(): SQL {
  return sql`(${llmUsage.kind} = ${LIFEOS_RESEARCH_USAGE_KIND})`;
}

/**
 * RESEARCH'S OWN CALENDAR MONTH (build 2b-A part 2): LifeOS research spends at most this in a UTC calendar month, inside the
 * $60 month over every lane — so the training coach always keeps at least $35 of it, however much research the week allows.
 */
export const RESEARCH_MONTH_CAP = { capMicros: 25_000_000 };

/** Research's spend this UTC month, as a scalar subquery for its one statement. */
export function researchMonthSpentSql(userId: string, now: Date): SQL {
  return sql`(SELECT coalesce(sum(${weekCostSql(now)}), 0) FROM ${llmUsage} WHERE ${llmUsage.userId} = ${userId} AND ${llmUsage.createdAt} >= ${monthStartIso(now)} AND ${researchUsageSql()})`;
}

export interface LlmBudgetStatus {
  spentMicros: number;
  warn: boolean;
  /** The week's cutoff, or the month's cap, reached. */
  cutoff: boolean;
  /** Switch A has been on for the account (device-sharing.ts `sharesDaySql`): its coach calls are Anthropic's only. */
  sharesDay: boolean;
  /** Every lane's spend this UTC month, and its cap (`LLM_MONTH_CAP`). */
  monthSpentMicros: number;
  monthCapMicros: number;
}

/** The voice workshop's replay calls' kind in `llm_usage` (coach-replay.ts). */
export const REPLAY_USAGE_KIND = "coach_replay";
/** A rehearsal run's calls' kinds in `llm_usage`: its role's kind with this before it (`rehearsal_design_main`, …:
 * coach-runs.ts). */
export const REHEARSAL_USAGE_PREFIX = "rehearsal_";

/**
 * THE REHEARSAL LANE (audit C1): the live scenario suite's rehearsal runs and the voice workshop's replays are the
 * developer's, not the athlete's. Recorded like every call, but never counted in the athlete's week (`llmBudgetStatus`:
 * the cutoff, the warning, the automatic reads' reserve, a run's start): forty rehearsals in one evening ($10.36) once
 * read as the athlete's and paused their activity reads for six and a half days. Their own rolling-week cap instead —
 * over it a rehearsal never starts, a rehearsal's step stops, a replay is refused.
 */
export const DEV_BUDGET = {
  capMicros: 15_000_000, // $15 / rolling 7 days, rehearsals and replays together
};

/** The saved-posts import's calls' kinds in `llm_usage`, all with this before them (saves-budget.ts `IMPORT_KINDS`). */
export const IMPORT_USAGE_PREFIX = "import_";

/** Whether a usage kind is the saved-posts import's. It has a budget of its own (saves-budget.ts: $5 / 30 days). */
export function isImportUsageKind(kind: string): boolean {
  return kind.startsWith(IMPORT_USAGE_PREFIX);
}

/** The same, in SQL, of a `llm_usage` row. */
export function importUsageSql(): SQL {
  return sql`substr(${llmUsage.kind}, 1, ${IMPORT_USAGE_PREFIX.length}) = ${IMPORT_USAGE_PREFIX}`;
}

/** The athlete's own lane in SQL: every call but the rehearsal lane's, the import's and LifeOS research's. Every reader of
 * the athlete's week (cutoff, warning, read reserve, a run's start) takes THIS, so a new lane is added in one place. */
export function ownerUsageSql(): SQL {
  return sql`(NOT ${devUsageSql()} AND NOT ${importUsageSql()} AND NOT ${researchUsageSql()})`;
}

/** A call's row in `llm_usage` as it is reserved: at its worst case, before the call. */
export interface Reservation {
  id: string;
  userId: string;
  kind: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
  requestFingerprint: string;
  createdAt: string;
}

/**
 * RESERVE ONLY WITHIN THE CAPS, IN ONE STATEMENT (the review's MINOR 1): the row is written only while its lane's window
 * (`lane`, the last `windowDays`) and the month over every lane (`LLM_MONTH_CAP`) still have room for its worst case, and
 * `also` holds — all judged by the INSERT itself, so two calls (two research runs, a run and a coach call) can't both pass a
 * cap one of them alone fits, as a read and then a write could. True when the row was written; false: no room, make no call.
 */
export async function reserveWithin(
  db: Db,
  r: Reservation,
  room: { lane: SQL; capMicros: number; windowDays?: number; also?: SQL },
  now: Date,
): Promise<boolean> {
  return (await reserveRow(db, r, room, now, false)) !== null;
}

/**
 * `reserveWithin`, answering also whether switch A has ever been on for the account (device-sharing.ts `sharesDaySql`), read
 * by the same statement — so a call reserved here is routed by what held when it was admitted (call-model.ts). Null: no room.
 *
 * THE ABSOLUTE CEILING (`LLM_BUDGET.absoluteMaxMicros`, "never exceeded"): a row of the athlete's own lane (`isOwnerUsageKind`)
 * is written only while the athlete's rolling week, with it, stays at or under it — whatever cap the caller's lane names. Every
 * reservation of the athlete's (a run's step, the wake, a read, the Studio, the weekly review, the playlists' tags) passes
 * here, so the ceiling is a check, not a figure on the Settings screen.
 */
export async function reserveUsage(
  db: Db,
  r: Reservation,
  room: { lane: SQL; capMicros: number; windowDays?: number; also?: SQL },
  now: Date,
): Promise<{ sharesDay: boolean } | null> {
  return reserveRow(db, r, room, now, true);
}

async function reserveRow(
  db: Db,
  r: Reservation,
  room: { lane: SQL; capMicros: number; windowDays?: number; also?: SQL },
  now: Date,
  withShares: boolean,
): Promise<{ sharesDay: boolean } | null> {
  const since = new Date(now.getTime() - (room.windowDays ?? 7) * 86_400_000).toISOString();
  const weekSince = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const absolute = isOwnerUsageKind(r.kind)
    ? sql`AND (SELECT coalesce(sum(${weekCostSql(now)}), 0) FROM ${llmUsage} WHERE ${llmUsage.userId} = ${r.userId} AND ${llmUsage.createdAt} >= ${weekSince} AND ${ownerUsageSql()}) + ${r.costMicros} <= ${LLM_BUDGET.absoluteMaxMicros}`
    : sql``;
  const rows = (await db.all(sql`INSERT INTO llm_usage (id, user_id, kind, model, input_tokens, output_tokens, cost_micros, cache_hit, request_fingerprint, created_at)
    SELECT ${r.id}, ${r.userId}, ${r.kind}, ${r.model}, ${r.inputTokens}, ${r.outputTokens}, ${r.costMicros}, 0, ${r.requestFingerprint}, ${r.createdAt}
    WHERE (SELECT coalesce(sum(${weekCostSql(now)}), 0) FROM ${llmUsage} WHERE ${llmUsage.userId} = ${r.userId} AND ${llmUsage.createdAt} >= ${since} AND ${room.lane}) + ${r.costMicros} <= ${room.capMicros}
      AND ${monthSpentSql(r.userId, now)} + ${r.costMicros} <= ${LLM_MONTH_CAP.capMicros}
      ${absolute}
      ${room.also ? sql`AND ${room.also}` : sql``}
    RETURNING id${withShares ? sql`, ${sharesDaySql(r.userId)} AS shares_day` : sql``}`)) as Array<{ id: string; shares_day: number }>;
  const row = rows[0];
  return row ? { sharesDay: withShares && Number(row.shares_day) === 1 } : null;
}

/** Whether a usage kind is the athlete's own lane's (`ownerUsageSql`): every kind but the rehearsal lane's, the import's and
 * LifeOS research's. */
export function isOwnerUsageKind(kind: string): boolean {
  return !isDevUsageKind(kind) && !isImportUsageKind(kind) && kind !== LIFEOS_RESEARCH_USAGE_KIND;
}

/** Whether a usage kind is the rehearsal lane's: a replay's, or a rehearsal's. */
export function isDevUsageKind(kind: string): boolean {
  return kind === REPLAY_USAGE_KIND || kind.startsWith(REHEARSAL_USAGE_PREFIX);
}

/** The same, in SQL, of a `llm_usage` row. */
export function devUsageSql(): SQL {
  return sql`(${llmUsage.kind} = ${REPLAY_USAGE_KIND} OR substr(${llmUsage.kind}, 1, ${REHEARSAL_USAGE_PREFIX.length}) = ${REHEARSAL_USAGE_PREFIX})`;
}
/** A reservation's mark in its row's fingerprint, its realistic estimate after it (`…;est=<micros>`): written with the row
 * at the call's worst case before the call, gone once the call is settled. The coach's runs mark theirs the same way. */
export const RESERVATION_MARK = ";est=";
/**
 * How long a replay's reservation counts at its worst case (review I1). A replay writes each call's row at its worst
 * case (the prompt written to the cache, the whole output ceiling) before the call and settles it after — so the weekly
 * cap stays honest while the call runs. A request cut off partway (the tab closed, a deploy, its CPU limit) leaves its
 * rows marked; once no call of its can still be running (a replay call's own deadline is DESIGN_MODEL_TIMEOUT_MS, ten
 * minutes: pinned below this), a marked row counts at its estimate — a cut-off call may well have been billed — so an
 * orphaned batch never locks the live coach out for the week. Read-time: nothing has to run for it to recover. The
 * coach's own reservations are untouched (their dead steps are its runs' business: coach-runs.ts).
 */
export const REPLAY_RESERVATION_STALE_MINUTES = 15;

/** A row's cost as the week counts it (`llm_usage`, in SQL): what it cost — or, for a replay's reservation still marked
 * REPLAY_RESERVATION_STALE_MINUTES after it was written, its estimate. */
export function weekCostSql(now: Date): SQL {
  const stale = new Date(now.getTime() - REPLAY_RESERVATION_STALE_MINUTES * 60_000).toISOString();
  const mark = sql`instr(${llmUsage.requestFingerprint}, ${RESERVATION_MARK})`;
  return sql`(CASE WHEN (${llmUsage.kind} = ${REPLAY_USAGE_KIND} OR ${llmUsage.kind} = ${LIFEOS_RESEARCH_USAGE_KIND} OR ${importUsageSql()}) AND ${mark} > 0 AND ${llmUsage.createdAt} < ${stale}
    THEN CAST(substr(${llmUsage.requestFingerprint}, ${mark} + ${RESERVATION_MARK.length}) AS INTEGER)
    ELSE ${llmUsage.costMicros} END)`;
}

/** The account's spend this UTC month over every lane (`LLM_MONTH_CAP`), as a scalar subquery for a lane's one statement. */
export function monthSpentSql(userId: string, now: Date): SQL {
  return sql`(SELECT coalesce(sum(${weekCostSql(now)}), 0) FROM ${llmUsage} WHERE ${llmUsage.userId} = ${userId} AND ${llmUsage.createdAt} >= ${monthStartIso(now)})`;
}

/**
 * The rolling week's spend of one lane — the athlete's, or the rehearsal lane's (`DEV_BUDGET`) — the month's over every lane,
 * and whether switch A has ever been on for the account (R1.5, device-sharing.ts `sharesDaySql`), which every coach model
 * call reads here before it is sent. ONE statement.
 */
async function weekSpentMicros(db: Db, userId: string, dev: boolean): Promise<{ spentMicros: number; sharesDay: boolean; monthSpentMicros: number }> {
  const now = new Date(Date.now());
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const lane = dev ? devUsageSql() : ownerUsageSql();
  const [row] = await db
    .select({ spent: sql<number | null>`sum(${weekCostSql(now)})`, sharesDay: sql<number>`${sharesDaySql(userId)}`, month: sql<number | null>`${monthSpentSql(userId, now)}` })
    .from(llmUsage)
    .where(and(eq(llmUsage.userId, userId), gte(llmUsage.createdAt, since), lane));
  return { spentMicros: Math.round(Number(row?.spent ?? 0)), sharesDay: Number(row?.sharesDay ?? 0) === 1, monthSpentMicros: Math.round(Number(row?.month ?? 0)) };
}

/** The athlete's week: every call but the rehearsal lane's and the import's; cut off at the week's cutoff or the month's cap. */
export async function llmBudgetStatus(db: Db, userId: string): Promise<LlmBudgetStatus> {
  const { spentMicros, sharesDay, monthSpentMicros } = await weekSpentMicros(db, userId, false);
  return {
    spentMicros,
    warn: spentMicros >= LLM_BUDGET.warnMicros,
    cutoff: spentMicros >= LLM_BUDGET.cutoffMicros || monthSpentMicros >= LLM_MONTH_CAP.capMicros,
    sharesDay,
    monthSpentMicros,
    monthCapMicros: LLM_MONTH_CAP.capMicros,
  };
}

export interface DevBudgetStatus {
  spentMicros: number;
  capMicros: number;
  /** The lane's week, or the month over every lane, spent. */
  over: boolean;
  /** As `LlmBudgetStatus.sharesDay`: a rehearsal's and a replay's calls are the account's coach too. */
  sharesDay: boolean;
  monthSpentMicros: number;
  monthCapMicros: number;
}

/** The rehearsal lane's week: rehearsals' and replays' calls, against `DEV_BUDGET`, and the month's cap. ONE statement. */
export async function devBudgetStatus(db: Db, userId: string): Promise<DevBudgetStatus> {
  const { spentMicros, sharesDay, monthSpentMicros } = await weekSpentMicros(db, userId, true);
  return {
    spentMicros,
    capMicros: DEV_BUDGET.capMicros,
    over: spentMicros >= DEV_BUDGET.capMicros || monthSpentMicros >= LLM_MONTH_CAP.capMicros,
    sharesDay,
    monthSpentMicros,
    monthCapMicros: LLM_MONTH_CAP.capMicros,
  };
}

type Units = UserPreferences["units"];

export interface WeeklyReviewFactsInput {
  weekStart: string;
  facts: Record<string, unknown>;
  /** The athlete's display-unit preference. Stored facts stay metric; the
   * prose is written in these units (units sweep 2026-08-14). */
  units: Units;
}

const METERS_PER_MILE = 1609.344;
const round1 = (n: number): number => Math.round(n * 10) / 10;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** "kilometres" / "miles" — the word the narrative must use, spelled out so
 * the model never has to pick between "km"/"K"/"kilometer". */
export function distanceUnitName(units: Units): string {
  return units === "mi" ? "miles" : "kilometres";
}

/**
 * The facts as the MODEL sees them. Models are unreliable at arithmetic, so
 * it never gets a figure it would have to convert: the metric raw values
 * (`totalDistanceMeters`, `totalDurationSeconds`) are replaced by numbers
 * already in the athlete's own units, alongside the unit's name. The
 * adherence percentage is left out (the review says what got done, never a
 * rate). Everything else passes through untouched.
 *
 * The METRIC facts are still what gets persisted — this shape exists only
 * for the prompt, so a stored review stays canonical and re-narratable.
 */
export function narrationFacts(
  facts: Record<string, unknown>,
  units: Units,
): Record<string, unknown> {
  // No percentage to quote (the review says what got done, never a rate): `adherencePct` stays in the stored facts.
  const { totalDistanceMeters, totalDurationSeconds, adherencePct: _rate, ...rest } = facts;
  const meters = num(totalDistanceMeters);
  const seconds = num(totalDurationSeconds);
  return {
    ...rest,
    distanceUnit: distanceUnitName(units),
    ...(meters === null
      ? {}
      : { totalDistance: round1(units === "mi" ? meters / METERS_PER_MILE : meters / 1000) }),
    ...(seconds === null ? {} : { totalHours: round1(seconds / 3600) }),
  };
}

/**
 * Pure so the units instruction is testable without a gateway call.
 *
 * The voice is the coach's (the owner, 2026-10-19: brisk, plain, one next step, no fluff, no apologies), and its first
 * sentence is the coach's opening line on Monday — the opening shows only that sentence (coach-opening-line.ts) — so it
 * must say what last week was, whole on its own. The review used to open "This week you completed 5 of 11 planned
 * workouts … for an adherence rate of 50%": clinical, and "this week" meaning last week. Reviews already written stay
 * as they were (the cache keys on the week's facts, not on these words).
 */
export function buildWeeklyReviewSystemPrompt(units: Units): string {
  return [
    "You are the athlete's coach, writing their short review of a training week from its facts.",
    'The review is about LAST week: call it "last week", never "this week".',
    "Its first sentence says what last week was in the athlete's own terms — what got done and what carried the week",
    '(the long run, a quality session, a record) — and reads complete on its own: it starts with "Last week" and never',
    "points to a later sentence.",
    "Then, briefly: what went well; what was moved or missed, said plainly and without blame (Moving a workout is not",
    "a failure); what the garden did. End with one thing to carry forward, drawn from the facts.",
    "Use numbers sparingly — a count or a distance where it helps — and never a percentage or a rate, nor jargon such",
    'as "adherence", "compliance", "volume" or "load".',
    "Brisk and plain: at most 120 words, no fluff, no hype, no apologies.",
    SAY_WHO_CHANGES,
    SAY_WHO_CHANGES_LOOKING_BACK,
    "Hard rules: use ONLY facts present in the provided JSON — never invent metrics, diagnoses, causal explanations,",
    "training-plan changes, or injury advice.",
    // The athlete reads one unit system, everywhere. Every figure below is
    // ALREADY in it — the model must never convert, because a converted
    // number is an invented one.
    `This athlete reads distances in ${distanceUnitName(units)}. \`totalDistance\` is already`,
    `in ${distanceUnitName(units)} and \`totalHours\` is already in hours — quote them as given,`,
    `name the unit as "${distanceUnitName(units)}", and never convert or recompute a number.`,
    // Hikes count in the week now (the owner, 2026-10-23): its hours and distance are no longer a runner's alone.
    "`sessions` counts last week's sessions by kind (runs, lifts, yoga sessions, hikes); `totalHours` and",
    "`totalDistance` cover all of them, so never call them running hours or a running distance.",
    'Reply with ONLY a JSON object of the form {"narrative": "..."} and nothing else.',
  ].join(" ");
}

/**
 * Generate the weekly narrative from deterministic facts. Returns null (and
 * stores facts without narrative) whenever AI is unavailable — never throws
 * into the caller's sync path.
 *
 * `fetchImpl` follows studio-llm.ts's injection seam (no `vi.stubGlobal`
 * anywhere in this repo) so what actually reaches the gateway is assertable.
 */
export async function generateWeeklyReview(
  db: Db,
  env: Env,
  userId: string,
  input: WeeklyReviewFactsInput,
  aiEnabled: boolean,
  fetchImpl: typeof fetch = fetch,
): Promise<{ narrative: string | null; cached: boolean; reason?: string }> {
  const now = nowInstant();
  // `units` rides in the STORED facts so the cache key covers it: the same
  // week narrated in kilometres must not be served back after the athlete
  // switches to miles. Rows written before the sweep carry no `units` key,
  // so they simply miss and re-narrate on their next weekly run — no
  // backfill, and historical prose is left exactly as it was.
  const storedFacts: Record<string, unknown> = { ...input.facts, units: input.units };
  const factsFingerprint = fingerprint(storedFacts);
  const model = env.AI_GATEWAY_MODEL || DEFAULT_MODEL;

  const existing = await db
    .select()
    .from(weeklyReviews)
    .where(and(eq(weeklyReviews.userId, userId), eq(weeklyReviews.weekStart, input.weekStart)))
    .limit(1);

  // Cache: same facts already narrated → reuse.
  if (existing[0]?.narrative && fingerprint(existing[0].facts) === factsFingerprint) {
    return { narrative: existing[0].narrative, cached: true };
  }

  const persist = async (narrative: string | null, llmCostMicros: number | null): Promise<void> => {
    // A restore that began during the model call wins (ruling B9): the file
    // carries its own reviews, and this one was drawn from the account the
    // restore is replacing.
    if (await restoreInProgress(db, userId)) return;
    if (existing[0]) {
      await db
        .update(weeklyReviews)
        .set({ facts: storedFacts, narrative, llmModel: narrative ? model : null, llmCostMicros })
        .where(eq(weeklyReviews.id, existing[0].id));
    } else {
      await db.insert(weeklyReviews).values({
        id: newId(),
        userId,
        weekStart: input.weekStart,
        facts: storedFacts,
        narrative,
        llmModel: narrative ? model : null,
        llmCostMicros,
        createdAt: now,
      });
    }
  };

  if (!aiEnabled) {
    await persist(null, null);
    return { narrative: null, cached: false, reason: "ai_disabled" };
  }
  if (!env.AI_GATEWAY_API_KEY) {
    await persist(null, null);
    return { narrative: null, cached: false, reason: "no_api_key" };
  }
  const system = buildWeeklyReviewSystemPrompt(input.units);
  const promptFacts = narrationFacts(input.facts, input.units);

  try {
    // Reserved at its worst case before it is made, settled after, refused with no room (call-model.ts): the weekly cap is
    // judged by the reservation itself. Pinned once switch A has been on, as every coach model call is (device-sharing.ts
    // `sharesDaySql`; R1.5 re-check N2), read by that same statement.
    //
    // No response_format: the Vercel AI Gateway's chat-completions surface only supports json_schema / legacy json — the
    // OpenAI json_object mode is rejected with a 400 (live-verified via sync_runs: every call since launch failed with
    // gateway_400). The system prompt demands JSON-only and extraction tolerates prose/fences, so prompt discipline carries
    // it. No reasoning_effort either, and that is a finding rather than an omission: the gateway parses the field but never
    // forwards it to Anthropic's `output_config` on Opus-4.7-and-later models. This path runs Haiku 4.5, which does no
    // thinking unless asked, so there is nothing here to turn down (the full probe: in
    // studio-llm.ts).
    const chat = await callModel(
      {
        db,
        env,
        fetchImpl,
        userId,
        kind: "weekly_review",
        model,
        maxTokens: MAX_OUTPUT_TOKENS,
        lane: athleteLane(),
        pricing: "haiku",
        fingerprint: factsFingerprint,
        anthropicOnly: "account",
        stream: false,
        timeoutMs: TIMEOUT_MS,
        logAs: "llm",
      },
      [
        { role: "system", content: system },
        { role: "user", content: `Weekly training facts (JSON):\n${JSON.stringify(promptFacts, null, 2)}` },
      ],
    );
    if (!chat.ok) {
      await persist(null, null);
      const reason = chat.reason === OVER_BUDGET ? "budget_cutoff" : chat.reason === "gateway_bad_response" ? "llm_error" : chat.reason;
      return { narrative: null, cached: false, reason };
    }
    const costMicros = chat.costMicros;

    let narrative: string | null = null;
    const raw = chat.content;
    if (raw) {
      try {
        // Tolerate a fenced ```json block or leading prose.
        const jsonText = raw.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
        const start = jsonText.indexOf("{");
        const end = jsonText.lastIndexOf("}");
        const slice = start >= 0 && end > start ? jsonText.slice(start, end + 1) : jsonText;
        const parsed = JSON.parse(slice) as { narrative?: string };
        if (typeof parsed.narrative === "string" && parsed.narrative.trim().length > 0) {
          narrative = parsed.narrative.trim();
          const words = narrative.split(/\s+/);
          if (words.length > 220) narrative = words.slice(0, 220).join(" ") + "…";
        }
      } catch {
        narrative = null;
      }
    }
    await persist(narrative, costMicros);
    return { narrative, cached: false, reason: narrative ? undefined : "invalid_output" };
  } catch {
    // Fail harmlessly: facts are stored; the UI shows the deterministic view.
    await persist(null, null);
    return { narrative: null, cached: false, reason: "llm_error" };
  }
}
