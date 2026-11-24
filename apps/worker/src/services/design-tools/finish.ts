/**
 * finish(summary) — the run's end, with one plain line for the athlete (Stage 3 spec §4; principles §2.9, §6.5): what
 * was proposed, or why not, without restating what the proposal card computes. Its control is `finish`: the loop ends
 * the run, writes the line as the run's last event (its result: the run view and the thread read it there) with this
 * call's receipt, and makes `data.proposalId` the run's proposal — the main run's design proposal when it has one, or
 * for a designer, when it added a workout to it.
 *
 * NEVER REFUSED FOR LENGTH (Task 13's fix wave, §2.1; audits 13b I1, 13c R3): the model can't count characters, and 15 of
 * the 16 live runs that called finish had their first refused for a line a little over its cap — on a last turn, a
 * refused finish ended a finished design as a stop. The line is clipped where the athlete reads it (design-prose.ts
 * `clipProse`: its last sentence end inside LINE_MAX, else a word and "…"), and the loop keeps the whole text in the
 * event's payload. The schema states the cap in words.
 *
 * NOT WITH A MUST-FIX OPEN (2026-11-05, the owner's "hard checks + guard"): in production a draft finished with an open
 * must-fix and two rounds left. While the workout this run holds has must-fix items its review listed, review rounds
 * remain, and no amend has answered them, finish is refused — teachably, using no round (design-review.ts
 * `openMustFix`): revise it, fix the text with an amend, or, if a must-fix can't be met, amend and say why in the change
 * note (the review's changes show it to the athlete). A run's last call is never refused for it (`ctx.lastTurn`): a last
 * turn always ends.
 *
 * A SET'S DESIGNER'S LINE IS INTERNAL (M3): its `summary` is optional and only the main coach reads it (the loop keeps it
 * as the designer's `final`, which its set's outcome quotes); the trail shows the workout it designed, by its title.
 *
 * A CHALLENGE'S ANSWER IS NEVER CUT (audit fixes 2026-11-06, E2; the owner's rule: never truncate a reasonable model call).
 * A main run answering the athlete's challenge to a call — it says so (`challenge: true`), and the run answers the
 * athlete's own words (its request, read in the finish's one statement; never a quick tap, an auto run or a "Fit them in"
 * run) — keeps its line to ANSWER_MAX beside a suggestion, and the loop stores it whole (its receipt's `challenge`). An
 * ordinary suggestion's line keeps LINE_MAX.
 *
 * Review comes before the athlete sees anything (spec §5): the loop's finish makes the main run's proposal `pending`
 * only when every workout in it carries its review; one that still has an unreviewed workout stays `unreviewed` —
 * never listed — and the line says it is kept back. A change to a session already on the plan (adjust_plan, Task 8b)
 * is never reviewed: the rule counts the designed workouts only, so a proposal of changes alone is the athlete's too. One statement: the proposal — and its cost declares two more, the
 * loop's own once the proposal is made pending: the older plans' days it covers superseded (design-orchestrate.ts
 * `supersedeOlderPlans`), and — when that supersedes a card of the moves in rotation naming a saves batch — the batch's
 * fit released (the saves flow redesigned §12.1: 3, was 2) — and the coach's decisions on each post's trail
 * (REBASED 2026-11-06, coach review phase 3: 4, was 3).
 */
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { coachProposals } from "@rg/database";
import type { DesignTool, ToolErr } from "./types.js";
import { capInWords, isErr, mainRunIdOf, parseAct } from "./act-common.js";
import { refuse } from "./read-common.js";
import { openMustFix, reviewRunning } from "../design-review.js";
import { athleteText, clipProse } from "../design-prose.js";
import { designProposalId, type DocWorkoutOp } from "./propose.js";
import { isDocWorkoutOp, isMovePinsOp, isPlanAdjustOp, isPlanChangeOp, isPlanStructureOp, isProgrammeChangeOp } from "../proposal-kinds.js";
import { isPersonalId } from "@rg/saves";
import { markUntrusted } from "../design-prompt.js";
import { stalePinsLines } from "./pin-moves.js";
import { askedWordsSql } from "../objective-changes.js";

/** The athlete's line, at most (characters): clipped to it, never refused. */
export const LINE_MAX = 300;
/** An answer's soft cap (the new shape §5): a main run's finish with words only — nothing suggested — answers a question,
 * and is clipped at its last sentence inside this, never refused. */
export const ANSWER_MAX = 900;
const KEPT_BACK = " (Not reviewed yet — kept back until it is.)";

const input = z.object({ summary: z.string().trim().min(1).optional(), challenge: z.boolean().optional() }).strict();

/** A set's designer's line on the trail: the workout it designed, by its title (M3). */
export const designedLine = (title: string | null): string => (title ? `Designed “${title}”.` : "Finished without a workout.");

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The guard's refusal (2026-11-05): teachable, using no round — what is open, and the three ways on. */
function mustFixOpen(items: number, roundsLeft: number): ToolErr {
  return refuse(
    "must_fix_open",
    `Your reviewed draft still has ${counted(items, "must-fix item", "must-fix items")} from its review, and ${counted(roundsLeft, "round of revision is", "rounds of revision are")} left: it isn't ready to suggest.`,
    "Revise it (propose_workout with a changeNote), or fix the text with amend: true; or, if a must-fix can't be met, amend and say why in its changeNote. Then finish. This used no round.",
  );
}

export const finish: DesignTool = {
  name: "finish",
  description:
    "The main coach and designers (a reviewer ends with submit_review): end the run. The main coach: one plain line for the athlete — what was proposed, or why not — never restating what the proposal card shows (minutes, dates, times, counts). A set's designer: the line is optional and only the main coach reads it.",
  inputSchema: {
    type: "object",
    properties: {
      summary: {
        type: "string",
        minLength: 1,
        description: `The main coach's line for the athlete: ${capInWords(LINE_MAX)} — a longer one is cut at its last sentence that fits; an answer to a question, with nothing suggested, or to a challenge (challenge: true), ${capInWords(ANSWER_MAX)}. A set's designer: optional, for the main coach only.`,
      },
      challenge: { type: "boolean", description: "The main coach: true when this answers the athlete's challenge to a call — kept whole up to the answer's cap." },
    },
    additionalProperties: false,
  },
  statementCost: 4,
  cpuWeight: 0.1,
  roles: ["main", "designer"],
  control: "finish",
  async run(ctx, raw) {
    const p = parseAct(input, raw, `summary: ${ctx.run.role === "main" ? "one plain line for the athlete" : "optional"} (${capInWords(LINE_MAX)})`);
    if (isErr(p)) return p;
    const designer = ctx.run.role === "designer";
    if (!designer && !p.summary) {
      return refuse("invalid_input", "summary: Required — the athlete's last line.", `Call it again with summary: one plain line for the athlete (${capInWords(LINE_MAX)}).`);
    }
    const said = p.summary ?? "";
    const mainRunId = mainRunIdOf(ctx);
    const proposalId = mainRunId ? designProposalId(mainRunId) : null;
    const [row] = proposalId
      ? await ctx.db
          .select({
            status: coachProposals.status,
            ops: coachProposals.ops,
            // The athlete's words this run answers (E2): in the same statement.
            asked: sql<string | null>`${askedWordsSql(ctx.userId, mainRunId!)}`,
          })
          .from(coachProposals)
          .where(and(eq(coachProposals.id, proposalId), eq(coachProposals.userId, ctx.userId)))
      : [];
    const all = (Array.isArray(row?.ops) ? row.ops : []) as unknown[];
    // The designed workouts: what review is about. The changes ride beside them, never reviewed.
    const ops = all.filter(isDocWorkoutOp) as DocWorkoutOp[];
    const changes = all.filter(isPlanAdjustOp).length;
    const plans = all.filter(isPlanStructureOp).length;
    // A change to a plan's purpose, brief, ending or pause is counted with the programme changes: one card a plan.
    const programmes = all.filter((o) => isProgrammeChangeOp(o) || isPlanChangeOp(o)).length;
    const pins = all.filter(isMovePinsOp).length;
    const own = designer ? ops.find((o) => o.by?.runId === ctx.run.id) : undefined;
    const mine = row && (ctx.run.role === "main" ? all.length > 0 : !!own);
    // THE MUST-FIX GUARD (2026-11-05): the workout this run holds, its must-fix items open with rounds left — never on the
    // run's last turn, which always ends (`lastTurn`), and never once the proposal is the athlete's or closed.
    const held = ops.find((o) => o.by?.runId === ctx.run.id);
    const open = held && !ctx.lastTurn && (row?.status === "unreviewed" || row?.status === "rehearsal") ? openMustFix(held) : null;
    if (open) return mustFixOpen(open.items.length, open.roundsLeft);
    // A pins card's lines the suggestion's workouts no longer bear out (final review I3): a later revision, a redo or a
    // drop changed what the card says — asked again, never on the run's last turn, never once the athlete has it.
    if (ctx.run.role === "main" && !ctx.lastTurn && (row?.status === "unreviewed" || row?.status === "rehearsal")) {
      const stale = stalePinsLines(all);
      if (stale.length > 0) {
        const names = stale.map((l) => (l.name ? (l.moveId && isPersonalId(l.moveId) ? markUntrusted("saved post", l.name) : l.name) : (l.moveId ?? "a move"))).join(", ");
        return refuse(
          "pins_stale",
          `The pins card's line about ${names} no longer says what this suggestion does: its workout was changed since pin_moves.`,
          "Call pin_moves again (the same moves and words: each line takes what the suggestion now does), then finish.",
        );
      }
    }
    // A designer's line is its workout's title (M3); the main coach's, its own words clipped where the athlete reads them.
    // The athlete's words first (round 2, I1: a library id, a tool name, "validator" as the athlete says them), then the cut.
    const lineOf = (room: number): string => (designer ? designedLine(own?.doc.title ?? null) : clipProse(athleteText(said), room));
    // Nothing suggested: the main coach's words are an answer (the new shape §5), its longer cap.
    if (!row || !mine || !proposalId) {
      return designer ? { data: {}, summary: lineOf(LINE_MAX), receipt: { final: true } } : { data: {}, summary: lineOf(ANSWER_MAX), receipt: { final: true, answer: true } };
    }
    // Kept back while any workout lacks its review, or has one under way: the loop's finish makes the rest pending
    // (coach-runs.ts, the same guard).
    const unreviewed = row.status === "unreviewed" && (ops.some((o) => !o.review) || reviewRunning(ops));
    // A challenge's answer keeps its whole answer (E2): said so, and answering the athlete's own words — never a "Fit them
    // in" run's, which answers the app.
    const challenge = ctx.run.role === "main" && p.challenge === true && !ctx.run.savesBatchId && typeof row.asked === "string";
    const room = challenge ? ANSWER_MAX : LINE_MAX;
    const line = unreviewed && !designer ? `${lineOf(room - KEPT_BACK.length)}${KEPT_BACK}` : lineOf(room);
    // What the proposal is once this finish lands: the loop's finish makes a main run's fully reviewed one pending.
    const promoted = ctx.run.role === "main" && row.status === "unreviewed" && all.length > 0 && ops.every((o) => o.review) && !reviewRunning(ops);
    return {
      data: { proposalId, ...(unreviewed ? { unreviewed: true } : {}) },
      summary: line,
      receipt: {
        final: true,
        // Its line answers the athlete's challenge (E2): the loop keeps it whole to ANSWER_MAX where the athlete reads it.
        ...(challenge ? { challenge: true } : {}),
        proposal: { id: proposalId, status: promoted ? "pending" : row.status, workouts: ops.length, ...(changes > 0 ? { changes } : {}), ...(plans > 0 ? { plans } : {}), ...(programmes > 0 ? { programmes } : {}), ...(pins > 0 ? { pins } : {}) },
      },
    };
  },
};
