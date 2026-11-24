/**
 * THE COACH'S CONVERSATION, PURE (the new shape §5, 2026-10-17). One conversation per athlete, its turns read from the
 * server (`GET /api/coach/conversation`), each turn one run. What the sheet decides that needs no React and no network:
 *
 *   openingLine        the opening screen's one coach line, from the day's own data (no model call)
 *   openingChips       the chips before the starters: what the coach noticed, then the "needs you" ones, at most three
 *   readOpeningSeen …  the openings this device has shown (they give way to the next)
 *   starterChips       two to four starter chips: general ones, or ones for what the coach sees
 *   turnsShown         the read's turns (none for a conversation the athlete left), and the turns a send started that
 *                      the read hasn't caught up with
 *   conversationToSend which conversation a send continues
 *   cardIsOpen / …     a card open (its full card), or closed (one line of what came of it)
 *   turnStopLine       a turn over that the server gave no words
 *
 * Every text the athlete or the coach wrote is data: the view renders it as text.
 */
import type {
  CoachConversationCardDto,
  CoachConversationDto,
  CoachConversationTurnDto,
  CoachNudgeDto,
  CoachOpeningDto,
  CoachReadyDto,
  CoachRunStatus,
  TodayResponse,
} from "@rg/api-client";
import type { CoachFocus } from "./coach-focus.js";
import { failureOf, isLive } from "./run-model.js";

/** The conversation's read (the sheet and the run keeper's ending read it again). */
export const CONVERSATION_QUERY = ["coach-conversation"] as const;

/**
 * The "needs you" chips' read (the opening screen's). Read afresh at every opening, and drawn only from that read (never
 * one kept): a chip asked — tapped, typed in the box, or from another device — must not come back, since each tap is a
 * paid run (review-3 I1). Every turn sent marks it stale (a run started, an answer typed or tapped); a tapped chip leaves
 * the opening at once.
 */
export const NUDGES_QUERY = ["coach-nudges"] as const;

/** The box, with nothing shown yet, and inside a conversation. */
export const BOX_PLACEHOLDER_NEW = "Ask anything";
export const BOX_PLACEHOLDER_REPLY = "Reply";
export const boxPlaceholder = (turns: number): string => (turns > 0 ? BOX_PLACEHOLDER_REPLY : BOX_PLACEHOLDER_NEW);

/** The opening line when the day says nothing. */
export const OPENING_FALLBACK = "What would help today?";

const VERDICT_LINE: Record<string, string> = {
  poor: "Recovery is low this morning — a gentle day would suit you.",
  caution: "A middling morning — steady suits today.",
  good: "You're well recovered this morning — today can take its full effort.",
};

/** The first sentence of the coach's own words, its first letter lowered to follow "This week:". */
function firstSentence(text: string): string {
  const t = text.trim();
  const end = t.search(/[.!?](\s|$)/);
  const one = end >= 0 ? t.slice(0, end + 1) : t;
  return one.length > 0 ? one.charAt(0).toLowerCase() + one.slice(1) : one;
}

/**
 * One coach line about the day: the morning's readiness first (it is about the day); else the week's focus, said as
 * the week's (it was written about the week, never about this morning); else today's session still to do; else a plain
 * question. No model call.
 */
export function openingLine(today: Pick<TodayResponse, "readiness" | "focus" | "todaySessions"> | null | undefined): string {
  const level = today?.readiness?.verdict?.level;
  if (level && VERDICT_LINE[level]) return VERDICT_LINE[level]!;
  const focus = today?.focus?.text?.trim();
  if (focus) return `This week: ${firstSentence(focus)}`;
  const session = (today?.todaySessions ?? []).find((s) => s.workout.category !== "rest" && s.workout.completionState === "scheduled");
  if (session) return `Today: ${session.workout.title}.`;
  return OPENING_FALLBACK;
}

/** The chip that opens a session's quick review: the app's own place to say how it went (no model). */
export const HOW_IT_FELT = "Log how it felt";
/** The most chips before the starters: what the coach noticed, then the "needs you" ones. */
export const OPENING_CHIPS_MAX = 3;
/** The most of them the coach's own line brings (how it felt, its own chip). */
export const OWN_CHIPS_MAX = 2;
/** The most "needs you" chips besides a drift's: they are never crowded out by the line's own (audit §6). */
export const NEEDS_OTHERS_MAX = 2;
/** The most "needs you" chips in all: two, and a drift's besides — the nudges route's own rule (its NUDGES_MAX and one
 * drift, which takes no other chip's place: CI 42165457072's and 42167336604's smoke). */
export const NEEDS_CHIPS_MAX = NEEDS_OTHERS_MAX + 1;

/** The "needs you" chips kept, in the server's order: two at most, and the first drift's besides. */
export function needsKept<T extends { id: string }>(nudges: readonly T[]): T[] {
  let others = 0;
  let drift = false;
  return nudges.filter((n) => {
    if (!n.id.startsWith("drift:")) return others++ < NEEDS_OTHERS_MAX;
    if (drift) return false;
    drift = true;
    return true;
  });
}

/** A chip before the starters: the session's quick review, opened; words a tap sends (`needs`: a "needs you" one); or a
 * plan's next stretch ready, whose tap opens its draft's proposal and sends nothing (plans with a purpose §4.2). */
export type OpeningChip =
  | { kind: "review"; id: string; label: string; workoutId: string }
  | { kind: "ask"; id: string; label: string; request: string; needs: boolean }
  | { kind: "ready"; id: string; label: string; proposalId: string };

/**
 * The chips before the starters, in this order and at most three (stream H): how it felt — when the coach's line is
 * about a session the app offers a quick review for (free: it opens the review) — then the line's own (what a tap
 * sends: "Plan this week", "Plan tomorrow around it")
 * — at most two of those — then the "needs you" ones (§8 §6), at most three (two and a drift's), which the line's own
 * never crowd out: they give way to them (audit §6: two of the line's own used to hide every "needs you" chip).
 * A plan's next stretch ready (`ready`) is a "needs you" chip, the first of them: it takes one of the two places beside a
 * drift's, so the three stand — a suggestion made for the athlete and waiting is the most pressing thing they can do
 * nothing about otherwise, and a chip that asks can wait for the next opening.
 */
export function openingChips(
  opening: Pick<CoachOpeningDto, "source" | "chips" | "workoutId"> | null | undefined,
  nudges: readonly CoachNudgeDto[],
  offers: ReadonlyArray<{ workoutId: string }>,
  ready: readonly CoachReadyDto[] = [],
): OpeningChip[] {
  const own: OpeningChip[] = [];
  const workoutId = opening && opening.source !== "review" ? opening.workoutId : undefined;
  if (workoutId && offers.some((o) => o.workoutId === workoutId)) own.push({ kind: "review", id: `felt:${workoutId}`, label: HOW_IT_FELT, workoutId });
  for (const c of opening?.chips ?? []) {
    own.push({ kind: "ask", id: c.id, label: c.label, request: c.request, needs: false });
  }
  const asked: OpeningChip[] = [
    ...ready.map((r): OpeningChip => ({ kind: "ready", id: r.id, label: r.label, proposalId: r.proposalId })),
    ...nudges.map((n): OpeningChip => ({ kind: "ask", id: n.id, label: n.label, request: n.request, needs: true })),
  ];
  const needs = needsKept(asked);
  return [...own.slice(0, Math.min(OWN_CHIPS_MAX, OPENING_CHIPS_MAX - needs.length)), ...needs];
}

/** The starters beside the coach's line: with last week's review, its "Plan this week" says what "Plan my week" would. */
export function startersBeside(starters: readonly string[], opening: Pick<CoachOpeningDto, "source"> | null | undefined): string[] {
  return opening?.source === "review" ? starters.filter((s) => s !== GENERAL_CHIPS[1]) : [...starters];
}

/** The openings this device has shown, newest last (the server lets each give way to the next: `?seen=`). */
export const OPENING_SEEN_KEY = "rg.coach.openingSeen";
/** At most this many kept (the server reads as many). */
export const OPENING_SEEN_MAX = 8;

export function readOpeningSeen(): string[] {
  try {
    const v: unknown = JSON.parse(globalThis.localStorage?.getItem(OPENING_SEEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(-OPENING_SEEN_MAX) : [];
  } catch {
    return [];
  }
}

export function markOpeningSeen(id: string): void {
  try {
    const kept = readOpeningSeen().filter((s) => s !== id);
    globalThis.localStorage?.setItem(OPENING_SEEN_KEY, JSON.stringify([...kept, id].slice(-OPENING_SEEN_MAX)));
  } catch {
    // Storage unavailable: the line may show once more, until the athlete asks the coach anything.
  }
}

/** The general starter chips (nothing seen). */
export const GENERAL_CHIPS = ["Something for right now", "Plan my week", "I'm sore"] as const;

/** An objective's title short enough to sit in a chip. */
const OBJECTIVE_CHIP_MAX = 32;

/**
 * Two to four starter chips; a tap sends one as the athlete's words. With nothing seen, the general ones (and a question
 * about an objective whose title fits a chip); with something seen, its own.
 */
export function starterChips(seeing: Pick<CoachFocus, "kind" | "category" | "sport" | "rest"> | null, o: { objective?: string | null } = {}): string[] {
  switch (seeing?.kind) {
    case "workout":
      return ["Shorten it", "Move it", seeing.sport === "run" || seeing.category === "run" ? "Why this run?" : "Why this session?"];
    case "day":
      // A rest day has nothing to make lighter (the integrated review).
      return seeing.rest ? ["Something gentle for today", "Why a rest day?", "Plan my week"] : ["Plan this day", "Make it lighter", "I'm short on time"];
    case "move":
      return ["Build a workout around it", "How do I do it well?", "Something like it"];
    case "objective":
      return ["How is it going?", "Plan toward it", "A test for it"];
    case "session":
    case "activity":
      return ["How did it go?", "What should come next?"];
    case "proposal":
      return ["Make it shorter", "Make it easier"];
    default: {
      const title = o.objective?.trim();
      if (!title || title.length > OBJECTIVE_CHIP_MAX) return [...GENERAL_CHIPS];
      return [GENERAL_CHIPS[0], GENERAL_CHIPS[1], `How is “${title}” going?`, GENERAL_CHIPS[2]];
    }
  }
}

/** A turn a send started, until the read has it: its run, the athlete's words, its status as the loop knows it. */
export interface ProvisionalTurn {
  runId: string;
  words: string | null;
  at: string;
  status: CoachRunStatus;
  /** The words are the app's (a plan's draft, its run's `origin`), not the athlete's. */
  from?: "app";
}

/**
 * The turns to show: the read's (none for the conversation the athlete left with "New conversation"), then each turn a
 * send started that the read hasn't caught up with — once, the read's own taking its place as it arrives.
 */
export function turnsShown(read: CoachConversationDto | undefined, left: string | null, sent: readonly ProvisionalTurn[]): CoachConversationTurnDto[] {
  const turns = read && (read.id === null || read.id !== left) ? read.turns : [];
  const have = new Set(turns.map((t) => t.runId));
  const extra = sent
    .filter((s) => !have.has(s.runId))
    .map((s): CoachConversationTurnDto => ({ runId: s.runId, at: s.at, words: s.words, ...(s.from ? { from: s.from } : {}), status: s.status, line: null, cards: [], question: null }));
  return [...turns, ...extra];
}

/**
 * The conversation a send continues: the one the server last named, else the one read — never one the athlete left
 * (null: a new one); none read, null too; the read failed with nothing known, left out (the server continues a recent
 * one or starts anew).
 */
export function conversationToSend(o: {
  read: CoachConversationDto | undefined;
  readFailed: boolean;
  created: string | null;
  left: string | null;
}): string | null | undefined {
  const known = o.created ?? o.read?.id ?? null;
  if (known && known !== o.left) return known;
  if (known === null && o.read === undefined && o.readFailed && o.left === null) return undefined;
  return null;
}

/** The suggestion is still the athlete's to decide: its full card shows. */
const OPEN_STATUSES = new Set(["pending", "partially_approved"]);
export const cardIsOpen = (card: Pick<CoachConversationCardDto, "status">): boolean => OPEN_STATUSES.has(card.status);

/** What came of a card's suggestion, in plain words — a change said as a change. */
export function cardOutcome(card: Pick<CoachConversationCardDto, "kind" | "status">): string {
  const change = card.kind === "plan_changes";
  switch (card.status) {
    case "approved":
      return change ? "Done" : "Added to your plan";
    case "declined":
      return change ? "Left as planned" : "Not added";
    case "superseded":
      return "Replaced";
    case "expired":
      return "Its day passed";
    case "rejected":
      return "Couldn't be made";
    default:
      return card.status.replace(/[_-]+/g, " ").trim().toLowerCase() || "Closed";
  }
}

/** A closed card's one line: "Hips, gently · Sun 12 PM · 10 min · Recover — Replaced". */
export function closedCardLine(card: Pick<CoachConversationCardDto, "kind" | "status" | "title" | "summary">): string {
  return `${[card.title, card.summary.trim() || null].filter(Boolean).join(" · ")} — ${cardOutcome(card)}`;
}

/** A turn over that the server gave no words (an older server, a stop with none): what happened, plainly. */
export function turnStopLine(status: CoachRunStatus, error: string | null = null): string | null {
  if (isLive(status)) return null;
  switch (status) {
    case "finished":
      return "Done.";
    case "cancelled":
      return "Cancelled.";
    case "expired":
      return "The coach ran out of time.";
    case "failed":
    case "stopped_cap": {
      const f = error ? failureOf({ status, error }) : null;
      return f ? [f.what, f.next].filter(Boolean).join(" ") : "The coach stopped before it finished.";
    }
    default:
      return String(status).replace(/[_-]+/g, " ").trim() || null;
  }
}

/** Where the conversation the athlete left is kept on this device (a convenience: the sheet works without it). */
export const LEFT_CONVERSATION_KEY = "rg.coach.leftConversation";

export function readLeftConversation(): string | null {
  try {
    return globalThis.localStorage?.getItem(LEFT_CONVERSATION_KEY) ?? null;
  } catch {
    return null;
  }
}

export function writeLeftConversation(id: string | null): void {
  try {
    if (id === null) globalThis.localStorage?.removeItem(LEFT_CONVERSATION_KEY);
    else globalThis.localStorage?.setItem(LEFT_CONVERSATION_KEY, id);
  } catch {
    // Storage unavailable: "New conversation" holds until the app reloads.
  }
}
