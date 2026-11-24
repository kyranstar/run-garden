/**
 * THE NEW SHAPE'S PINS ON THE COACH (stream A, part 6). The conversation, the auto scope, answers, `replaces` and the
 * plan powers added text the model reads on every call — the shared prompt, the main coach's block, the tools — so:
 *  - every word of it stays generic (a public repository: no condition the library's profiles know, nothing personal);
 *  - the cached prefix a main run sends (the tools, the shared prompt, the main coach's block) grew by about 1.5k tokens
 *    at most against the wave's start (2c3d019), measured at the loop's own 3.5 bytes a token — REBASED 2026-10-18 for
 *    §8's two prompt streams (R's designed runs, W's whole plans): against §8's start (5908769) — TIGHTENED after
 *    review-3 to what §8 measured plus a small margin (see GROWTH_MAX_CHARS);
 *  - the opening message's per-run parts (the conversation so far, the auto scope's line) stay what their own tests pin
 *    (coach-conversation.test.ts, coach-auto.test.ts).
 */
import { describe, expect, it } from "vitest";
import { PROFILES } from "@rg/exercise-library";
import { PROMPT_BYTES_PER_TOKEN, RUN_LIMITS } from "../src/services/coach-runs.js";
import { roleBlock, SHARED_PROMPT } from "../src/services/design-prompt.js";
import { allTools } from "../src/services/design-tools/index.js";

/** The cached prefix of a main run at §8's start (5908769; the new shape's own start, 2c3d019, was 33,512 + 20,323 +
 * 3,864), in characters: the tools as sent, the shared prompt, the main coach's block with its turns. */
const BEFORE = { tools: 34_935, shared: 20_450, main: 4_586 };
/**
 * §8's two prompt streams (R's designed runs, W's whole plans), measured after R's review-2 round (HEAD d3d8fae): the
 * prefix grew 5,745 characters (tools 34,935 → 38,001, the shared prompt 20,450 → 22,637, the main block 4,586 →
 * 5,078; W's read_plans and propose_plan with their lines 4,149, R's runs 1,596) — about 1.6k tokens at the loop's 3.5
 * bytes a token. Held there with about 400 characters of margin (review-3: the first rebase's 10,500 left ~4.7k
 * unpinned); a stream that needs more says so here.
 *
 * REBASED 2026-10-18 for the decision guidance (stream D: criteria for every decision the coach makes — time or
 * distance, heart rate, race pace, a run's length, plan_set or propose_plan, what reaches the watch, a programme's
 * settings, when to remember): measured 1,865 more (tools 38,001 → 38,002 — the run target's heart rate, zone and typed
 * text out, a plan session's intensities in; the shared prompt 22,637 → 23,629; the main block 5,078 → 5,950), so
 * 7,610 since §8's start — about 2.2k tokens. Held there with about 290 characters of margin.
 *
 * REBASED 2026-10-19 for the owner's voice (the coach's last words: brisk and direct, one next step the card doesn't
 * show, no apologies, not the card — chosen from production replays): the main block 5,950 → 6,535 and the shared
 * finish line pointing to it 23,641 → 23,564 (the decision guidance's fix round had added 12), so 8,130 since §8's
 * start — the round's own growth 508 characters, about 145 tokens. Held there with about 220 characters of margin.
 *
 * REBASED 2026-10-19 for the coach's programme edits (stream W, §8 §5: change_programme — a programme's days, goal,
 * minutes, block length, modes and care, approved as one card): measured 1,214 more (tools 38,002 → 38,978, the tool's
 * compact schema; the shared prompt 23,564 → 23,729, its Acting line; the main block 6,535 → 6,608, its criteria in
 * place of "change in its settings"), so 9,344 since §8's start — the round's own about 347 tokens. Held there with
 * about 220 characters of margin.
 *
 * NOT REBASED 2026-10-19 for a workout's music (stream M): the document's `music` field in the tools' schema, under 150
 * characters (design-music.test.ts pins it) and inside the margin; the criteria for naming a playlist go with the
 * playlists in the athlete's profile block (`playlistLines`), not in the shared prompt — nothing for an athlete without.
 *
 * NOT REBASED 2026-10-20 for training lines (the coach sees lines and the Studio plan): read_plans' description names the
 * Studio plan, 16 characters (tools 39,125 → 39,141), inside the margin — 9,531 since §8's start; its lines, the Studio
 * plan's entry and how to continue a line are in its answer, not in the prefix.
 *
 * REBASED 2026-10-25 for read_saves (saved-posts import, Task 17: what came in from the athlete's saves): a new read
 * tool, its schema compact (tools 39,141 → 39,746, its `offset` among them since the review's fix round) and one
 * Reading line in the shared prompt (23,729 → 23,833) — 709 characters, so 10,240 since §8's start; held with about the
 * same margin as before. The batch's moves are in the opening message (a main run's, only while a saved batch waits),
 * its posts and routines in the tool's answer.
 *
 * REBASED 2026-10-25 (Task 18): pin_moves acting line + integration guidance (saved-posts import: the coach keeps a
 * saved move in rotation with the athlete's approval, and fits saved moves in selectively) — a new act tool, its schema
 * compact (tools 39,746 → 40,761: the moves, the batch, the card's own words with their caps) and the shared prompt
 * 23,833 → 24,733 (its Acting line, and the integration guidance with its selectivity paragraph, word for word, under
 * "# Integrating saved moves") — 1,915 characters, so 12,155 since §8's start; held with about the same margin as before.
 * REBASED again 2026-10-25 (Task 18 review 1): pin_moves' description says a lines-only card closes its batch (tools
 * 40,761 → 40,802), so 12,196; the same margin.
 * REBASED 2026-10-25 (the saved-posts fix wave, after the coach-context audit): what a pin does (the pool the engine plans
 * from: a core lift stays, other moves become eligible) in pin_moves' description and acting line, a batch's new moves
 * accounted for by id in its lines; read_saves' and get_exercise's descriptions name the notes, insights and a saved
 * move's own id; recall_memory's names the saved-post source (tools 40,802 → 41,104); the integration paragraph's one
 * workout per run and closing the batch, the saved-post sentence under Untrusted text (shared 24,733 → 25,164); pin_moves
 * among the main block's choices (6,632 → 6,667) — 768 characters, so 12,964; held with about the same margin as before.
 * REBASED 2026-10-26 (saves flow redesign): read_saves' description and its batchId's name the run's batch (a fit-in
 * run is told its batch), each move's choice and its near-duplicate (tools 41,104 → 41,131) — measured 12,991; held
 * with 409 characters (~117 tokens) of headroom.
 * REBASED 2026-10-26 (saves flow redesign): pin_moves' lines become objects — a line's moveId (the card names the move,
 * so the model never writes it) and its text at the raised 280 cap — its summary optional with a batch (the card counts),
 * its description naming the fit-in run's batch and the athlete's include and skip (tools 41,131 → 41,455) — measured
 * 13,315; held with 435 characters (~124 tokens) of headroom.
 * REBASED 2026-10-26 (saves flow redesign): the integration paragraph says how the athlete's choices work (include, skip,
 * coach), never both of a near-duplicate pair, and a line's moveId; read_saves' Reading line names a fit-in run's own
 * batch (shared 25,164 → 25,659) — measured 13,810; held with 440 characters (~126 tokens) of headroom.
 * REBASED 2026-10-27 (workout editability: any planned workout is revisable unless there is a clear reason, with a
 * path forward): reads carry `revisable` and a refusal its `instead` — list_workouts' and get_workout's descriptions
 * say so (tools 41,455 → 41,538); the guidance rewritten — adjust_plan's acting line, the fatal line and the
 * integration paragraph's "A refusal is never the end of a fit" (shared 25,659 → 25,962), the main block's revise line
 * (6,667 → 6,738) — measured 14,267; held with 33 characters of headroom (the mandated wording is not trimmed).
 * REBASED 2026-11-04 (one request, every part: prod's "fix as many as possible" fixed one and said "ask again Thursday"):
 * the main block's several-parts rule (main 6,738 → 7,183 with the reach in the scope line's words), plan_set's
 * description and guide line naming revisions on any day in reach, the intent question's title clause (shared 25,962 →
 * 26,024; tools 41,538 → 41,643) — measured 14,879; held with 121 characters of headroom.
 * REBASED 2026-11-05 (ball release): the "Release" principle, what every design needs to know about self-release, and
 * the library's new role in the tools' vocabulary (shared 26,483; tools 41,670; main 7,183) — measured 15,365.
 * REBASED 2026-11-06 (where you stand, on top of the ball release): the shared prompt names the block, notices a drift
 * kindly and explains a coach read, and remember's drift and checkBack (shared 26,913; tools 41,968; main 7,183) —
 * measured 16,093; held with 457 characters (≥ 100 tokens) of headroom.
 * REBASED 2026-11-06 (plans with a purpose, Stage 1, Task 6: change_plan — a plan's purpose, brief, ending, objectives and
 * pause, approved as one card): its schema, kept to what the model cannot guess (tools 41,968 → 42,902), its one act-tool
 * line (shared 26,913 → 27,268, which also holds read_plans' sentence on what each ending means, Task 4's, until now
 * inside the margin) — measured 17,382; held with 468 characters (≥ 100 tokens) of headroom.
 * REBASED 2026-11-06 (plans with a purpose, Stage 1, Tasks 7 and 8, which passed the pin above): a new block names its plan,
 * in 3f1bf1ae (propose_plan's createPlan words and continuesPlanId and newPlan, tools +303; the act-tool line, shared 27,268 →
 * 27,311), and a workout names its plan, in 969fc49d (planId on plan_set's briefs, +229, and on propose_workout, +279); tools
 * 42,902 → 43,713, main 7,183 unchanged. Nothing since has moved it, Task 11's course in read_plans included: that tool's
 * description stands. Measured 18,236; held with 464 characters (≥ 100 tokens) of headroom.
 * REBASED 2026-11-06 (coach review, phase 3, Tasks 2–3): read_saves' description names the dose, the posts' evidence
 * and the quote ids to cite, and corrections; pin_moves' lines gain decision, where, dose and cites, each described
 * (tools 41,968 → 42,585) — measured 16,710; held with 390 characters (~111 tokens) of headroom.
 * REBASED 2026-11-06 (coach review, phase 3, Task 4): correct_import, the main coach's fix to imported data with its
 * evidence — its schema (tools 42,585 → 43,857) and its Acting line (shared 26,913 → 27,075) — measured 18,144; held
 * with 406 characters (~116 tokens) of headroom.
 * REBASED 2026-11-06 (coach review, phase 3, Task 7): the saves paragraph's evidence rules (shared 27,075 → 28,219), the
 * main block's challenge order and insistence within the hard checks (main 7,183 → 8,032), pin_moves' description
 * (tools 43,857 → 43,872) — measured 20,152; held with 398 characters (~114 tokens) of headroom.
 */
/* REBASED 2026-11-06 (the controller's fix pass, A and C): read_saves' pages, compact quotes and full; the stated field
 * as the reader's report, the challenge weighed, the defaulted dose, never one guess for another; stated:<field> and the
 * move's own quotes in pin_moves' and correct_import's descriptions — measured 21,297; held with 403 characters (~100
 * tokens) of headroom. */
/* REBASED 2026-11-06 (the controller's ruling: read_saves' Reading line says the why and a case show their heads, and
 * when full: true is worth a call — shared 28,739 → 28,843) — measured 21,401; held with 404 characters (~101 tokens)
 * of headroom. */
/* REBASED 2026-11-06 (audit fixes, evidence): read_saves' moveIds (a past card's evidence, E1), the challenge order with
 * the call first and read_saves by the move (E2), figures from the opening's computed blocks (E5) — measured 21,846; held
 * with 404 characters (~115 tokens) of headroom. */
/* REBASED 2026-11-06 (audit fixes, evidence, E2/E4/E6/E7): propose_objective — the main coach's change to the athlete's
 * objectives, its schema (tools 44,501 → 46,227 with pin_moves' headline, its where dropped and finish's challenge flag)
 * and its Acting and diagnose lines (shared 28,922 → 29,168; main 8,394 → 8,423) — measured 23,847; held with 403
 * characters (~115 tokens) of headroom. */
/* REBASED 2026-11-06 (the merge of plans with a purpose and the coach's review, each measured above on its own side; nothing
 * new is said): change_plan and the plan-naming fields on main's tools (tools 46,227 → 47,985: this branch's 1,745, and 13
 * neither side's last note counted), this branch's Acting lines on main's shared prompt (shared 29,168 → 29,566), the main
 * block as main left it (8,423) — measured 26,003; held with 397 characters (~113 tokens) of headroom. */
/* REBASED 2026-11-06 (audit fixes, safety, on fix-evidence's main): a sore area among the hard rules and the fatal ones,
 * record_answer a safety step, the first exposure's cap a cost when insisted (shared 29,168 → 29,548); correct_import's
 * description naming contraction, conditions, regions, patterns and retire (tools 46,227 → 46,373) — measured 24,373;
 * held with 407 characters (~116 tokens) of headroom. */
/* REBASED 2026-11-06 (the merge of plans with a purpose and the safety audit, each measured above on its own side; nothing
 * new is said): tools 47,985 + 146 → 48,131, shared 29,566 + 380 → 29,946, the main block as both left it (8,423) — measured
 * 26,529; held with 401 characters (~114 tokens) of headroom. */
/* MEASURED 2026-11-08 (fix wave: read_answers names sleep_quality and stress in the shared prompt and its tool's description
 * and question field, so the coach knows those answers exist): tools 48,234 → 48,279, shared 30,014 → 30,037, the main block
 * as before (8,423) — grown 26,700 → 26,745; the cap holds, unraised, with 185 characters (~52 tokens) of headroom. */
/* REBASED R1.6 (plans with a rhythm longer than a week, DEBUG-tre-cadence §4, §5): change_plan's days, time, everyWeeks and
 * from, change_programme's everyWeeks and from, read_plans' planId and description (tools 48,279 → 49,087); the main block's
 * three sentences — a course's schedule and a rhythm's words, no promise no tool keeps, today's session first (8,423 →
 * 9,120); shared unchanged (30,037) — grown 26,745 → 28,273; held with 187 characters (~53 tokens) of headroom. */
/* REBASED R1.7 (why a course's date is held back; calm courses; a course's quiet days): change_plan's quietDaysBeforeRace and
 * its description's "or quiet days before a race" (tools 49,068 → 49,287); the main block's two sentences — the card's computed
 * lines are the truth about dates, and say who makes a change (9,108 → 9,481); shared unchanged (30,037) — grown 28,242 →
 * 28,834; held with 186 characters (~53 tokens) of headroom. */
/* REBASED R1.8 (the owner's copy rule, 2026-11-23): the rule and its ✗/✓ example in the shared Tone, which every role
 * reads, R1.7's main-block sentence moved there; a few tool descriptions and prompt lines in the passive (tools 49,287 →
 * 49,333, shared 30,037 → 30,510, main 9,481 → 9,364) — grown 28,834 → 29,236; held with 184 characters (~53 tokens) of
 * headroom. */
const GROWTH_MAX_CHARS = 29_420;

const toolsSent = () => JSON.stringify(allTools().map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })));

/** Every word a condition profile owns: its id and label, its check, flag and care words, its rating attributes. */
function profileWords(): string[] {
  return Object.values(PROFILES).flatMap((p) => [
    p.id,
    p.label,
    p.check.label,
    ...(p.setFlag ? [p.setFlag.id, p.setFlag.label, p.setFlag.pastTense] : []),
    ...(p.care ? [p.care.block.label, ...p.care.block.roles] : []),
    ...Object.keys(p.attributes),
    p.quietPhrase,
    ...(p.calmStreakLabel ? [p.calmStreakLabel] : []),
  ]);
}

describe("the coach's cached prefix after the new shape", () => {
  it(`grew by §8's measured 9,344 characters and a small margin at most (${GROWTH_MAX_CHARS}; ~${Math.round(GROWTH_MAX_CHARS / PROMPT_BYTES_PER_TOKEN)} tokens)`, () => {
    const now = { tools: toolsSent().length, shared: SHARED_PROMPT.length, main: roleBlock("main", RUN_LIMITS.main.maxCalls).length };
    const grown = now.tools + now.shared + now.main - (BEFORE.tools + BEFORE.shared + BEFORE.main);
    expect(grown).toBeGreaterThan(0);
    expect(grown, JSON.stringify(now)).toBeLessThanOrEqual(GROWTH_MAX_CHARS);
  });

  it("every word the coach writes for the model stays generic: no condition profile's words in the prompt, a tool's description or a field's", () => {
    // (A schema's enums are the library's own vocabulary — a role such as a care block's — generated, never written here.)
    const descriptions = (v: unknown): string[] =>
      Array.isArray(v)
        ? v.flatMap(descriptions)
        : v && typeof v === "object"
          ? Object.entries(v).flatMap(([k, x]) => (k === "description" && typeof x === "string" ? [x] : descriptions(x)))
          : [];
    const tools = allTools().flatMap((t) => [t.description, ...descriptions(t.inputSchema)]);
    const text = [SHARED_PROMPT, roleBlock("main", 12), roleBlock("designer", 10), roleBlock("reviewer", 3), ...tools].join("\n").toLowerCase();
    for (const w of profileWords()) expect(text, w).not.toContain(w.toLowerCase());
  });
});
