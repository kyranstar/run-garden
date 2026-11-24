/**
 * APPROVING A DESIGNED WORKOUT'S PROPOSAL, ALL OR SOME (Stage 3 spec §8; Task 8).
 *
 * THE STUDIO'S OWN SERVICE. Each op the athlete approves is written through the path the Studio's Schedule and Save
 * use (doc-workouts.ts; Stage 2 spec §10): `createDocWorkout` for a new workout, `reviseDocWorkout` for a revision of a
 * planned one. So it is judged again for its day by the server's own rules — the day's reading as a save reads it
 * (`slotChecks`), what was done cleanly, the recent sessions, the moves set aside, the place's gear (`docDayContext`;
 * the coach proposed against the same day, one rule: design-approve.test.ts holds the two together) — and its watch and
 * calendar are queued exactly as a Studio save queues them: a new workout `calendar_only` with no watch address and its
 * event `not_created` for the reconciler to book, a revision's event marked to update when what it shows changed; only
 * the athlete's Send ever puts one on the watch. Nothing here calls Google or COROS.
 *
 * Each workout is stamped `basedOn: { kind: "proposal", id, opId }`; its revision row says who wrote it — the coach
 * (`coach`), or the athlete who edited the coach's draft (`athlete_edit`) — and for which op (`approvalRef`).
 *
 * FATAL ONLY WHEN WRONG, OP BY OP. An op the server refuses today is refused with its reason, and the others still
 * apply: a day gone (`past_date`), a base changed since the coach read it (`stale_revision`), a row `revisability`
 * refuses (@rg/domain, workout-editability spec §3: `not_editable` with its `cause` — the reason — its `why` and what to
 * do `instead`; a day gone and a run keep their own codes, with theirs), a workout removed since (`not_found`), a hard
 * rule the day now refuses or a move the library no longer has (`invalid_doc`, with the validator's errors), a run as a
 * revision (`run_unsupported`; a new designed run is written to the coach lane and queued to the watch: §8 §3, below),
 * a restore under way (`restore_in_progress`), and the coach's time for today gone by — or no time left today for an
 * untimed one (`past_time`; fix wave 3B, B-I1). Each `why` is plain words; the codes are for the UI to word. A refused op
 * stays open: the day can change, and the athlete can edit it.
 *
 * NEVER A TIME ALREADY PAST (B-I1; design-time.ts `approveTimeOf`). The coach's new workout for today with no time is
 * placed at the moment of the approve rounded up to five minutes (a "now" design's, `atNow`), or — once the athlete's
 * usual time has gone by — at the next quarter hour from now, pinned as a time asked for; a later day's, or today's
 * while the usual time is ahead, goes to the athlete's window as before. The manifest's line says the same time.
 *
 * WHAT IS KEPT. Each op keeps its outcome (`outcome`) for read_proposals and the UI: applied — its workout, the
 * revision written, and what was WRITTEN (`written`: its day, time, title and minutes, which after an edit are the
 * athlete's, never the coach's), `edited` when the athlete changed the coach's draft and `moved` when they chose another
 * day or time; refused — why; declined — the athlete's words, if any. The coach's own document stays as it proposed it.
 * The proposal is `approved` once every op applied, `partially_approved` while some have (still the athlete's to finish),
 * `declined` when every op was, else `pending` (`statusOfOps`). The write is guarded by the status and the ops it read:
 * two requests that race never lose an outcome (the second is refused, `ProposalChangedError`, and asks again —
 * everything here is idempotent).
 *
 * A WORKOUT MADE FOR A PLAN (plans with a purpose §3.4): a new workout's op that names `planId` is created under that
 * plan (`createDocWorkout` / `createDesignedRun`, one read more: `opCostOf` counts it), a plan stopped since the coach
 * proposed it is refused as `plan_not_found` in words — the proposal's other ops go on. An op naming none is a one-off.
 *
 * THE OP THAT MADE A WORKOUT RECORDS APPLIED. One read of the plan (`readPlan`) says, for every op in hand, whether its
 * workout is already there — a new workout by its key (`createDocWorkout`'s `clientId`, made from the proposal and the
 * op), a revision by its revision row (the one after the coach's base, carrying this op's ref) — and such an op is
 * recorded applied, never made again and never declined: a crash between a workout's write and the proposal's, a
 * double tap, an approve that raced a decline or a newer plan's supersede (a removed workout is no workout: a declined or
 * superseded op stays so). A revise that met its own revision mid-way (`stale_revision` at the base's next revision)
 * reads it once more and is applied. A proposal decided whole answers each op's outcome (`settled`), writing nothing,
 * but for an op declined or superseded whose workout is there; a proposal a newer plan superseded whole is opened only
 * for that repair (its status then follows `statusOfOps`); one no longer the athlete's (expired, superseded with nothing
 * to repair, never shown) is refused (`NotOpenError`).
 *
 * ONE REQUEST, ≤ 45 STATEMENTS — true upper bounds. The plan read also counts each day's scheduled sessions, so an op's
 * cost is known before it runs: a new workout at a time asked for, `CREATE_AT_TIME_COST`; one placed at the athlete's
 * window, `CREATE_PLACED_BASE` plus every session its day's collision pass could move (the day's, this request's own
 * on that day, and itself); a revision, `REVISE_BASE` plus its day's sessions. A request applies ops while their costs
 * fit what `APPROVE_FIXED` leaves; the rest come back as `remaining`, for the client to ask again with. The first op
 * always goes, so every request moves on — and the largest op still fits a request on its own.
 *
 * EDIT BEFORE APPROVE (`edit`). The builder saves the athlete's version of ONE op's draft: approved through the same
 * path, marked `edited` when it differs from the coach's (compared as the builder compares two documents), a new
 * workout's day and time the athlete's (`moved` when they differ). It answers as a Studio save answers: a refusal is
 * thrown as the Studio's own error, for the route to answer as `POST /api/workouts` and `PUT /api/workouts/:id/doc` do,
 * and nothing is recorded — the coach's draft stays open.
 *
 * DECLINE (`declineDesignOps`). The proposal, or the chosen ops, declined; the athlete's reason — their own words, data
 * only — kept on each op for read_proposals. An op whose workout is there is recorded applied instead.
 *
 * A DESIGNED RUN (§8 §3). A new workout whose document is a run is no Studio workout: it is written to the COACH LANE
 * (designed-runs.ts `createDesignedRun`: origin null, as the thread coach's runs — so the body check, adjust_plan and Undo
 * work on it unchanged), judged with the athlete's running, its stage rows with their bands, and — COROS writes on — its
 * watch create queued (a `run_watch` session), which the answer says the client drains (`coachDrain`): approving a run is
 * the athlete's consent to put it on the watch. Its cost is `runCreateCost`.
 *
 * CHANGES TO SESSIONS ALREADY ON THE PLAN (Task 8b; ruling I6). A `plan_adjust` op — the main coach's skip, move or
 * length of a session, adjust_plan's, and since the new shape §5 its ease (a swap is one), remove and restore — goes through the THREAD COACH'S OWN APPLIER (coach-apply.ts `applyOps`, once
 * per request for that request's changes, ahead of the workouts so a day is as the coach meant it before a new workout
 * is placed on it): not a new authority, the same lever under the same approval. Each is judged first by the applier's
 * own rule (`whyNotActionable`) and the thread coach's (a race is never skipped or moved; a session its build decides is
 * never re-timed): one that can't change now is refused with its reason, the others applied; one whose effect is there
 * already — skipped since, or at its length or its place — is recorded applied, as the applier's own re-apply is, with
 * nothing written. Its outcome keeps the session as it stood before (`before`). The applier queues what it queues — a
 * COROS row's date move, a programme session's sent copy taken off — exactly as for the thread coach; the answer says
 * when a watch job waits for the client to drain it (`coachDrain`), as the thread's approve does, and a skip puts the
 * garden's replay of its day on record (`recordReplayFrom`, one statement: the next walk replays it). The applier's
 * `applied_refs` snapshot is the thread card's, which never shows a designed proposal: each change's own `before` is
 * this record. A change has no draft (Edit before approve never names one) and needs no review.
 *
 * A LENGTH RE-TIMED BY THE RULE (the owner's decision, 2026-10-20; adjust-retime.ts). A structured run's length carries
 * what its card said the rule makes of it (`retime`, kept by adjust_plan): it is declared at RETIME_COST and its stage
 * inserts, handed to the applier (`retimes`), which re-times the run only when the rule, run again, finds the same — and
 * it is made when the row is at the rule's length saying the card's steps. A length with no `retime` (not a structured
 * run, or proposed before the rule) changes the length alone, as before.
 *
 * A SESSION THAT MOVED ON SINCE ITS CARD. A change is made to the session its card drew: another day, length, name or kind
 * since (a hand move, a COROS read, another approved change), or another time when its time was asked for, refuses it
 * `changed_since_suggested`, nothing written, the other ops going on (`changedSinceCard`).
 *
 * A CLAIM NO REQUEST FINISHES (the recovery rule; the Task 9 review). An approve claims its changes (`applying`, with
 * when — `at` — and the session as it stood) before the applier runs. For APPLYING_STALE_MS from its `at` the claim is
 * that approve's, still applying: another approve answers it in flight (`inFlight`; the route's 409 `in_flight` when
 * nothing else was named) and never runs the applier for it a second time, a decline answers it in flight, and the
 * expiry sweep leaves its proposal alone. Past the window its request died (or the applier threw: the claims are
 * released stale at once, their `before` kept): an approve takes the claim over and applies it, and a decline or the
 * expiry sweep re-judges it on the plan — made, recorded applied with the claim's `before` (a skip's day put on the
 * garden's replay); not made, declined (the decline) or released (the sweep: open again, as its proposal's other ops,
 * which its expiry covers). A claim whose change is made is recorded applied, fresh or stale: nothing runs for it.
 *
 * A WHOLE PLAN CHANGE (§8 §5). A `plan_structure` op — propose_plan's new block, extension, week firmed up or
 * reworked, wind-down or retirement — is applied after the changes and before the workouts, as its own class: through
 * the thread coach's own appliers a chunk at a time (coach-apply.ts `applyStructuralChunk`), within what the request's
 * other ops left (PLAN_STRUCTURE_FIXED for its claim, its release and the watch's drain read, then at least
 * STRUCTURAL_MIN_BUDGET for the chunk — else it waits in `remaining`). It is claimed first (`applying`, with its
 * `progress`) under the same guard as every write; a chunk that leaves more keeps its progress on a claim released at
 * once (the next approve takes it straight over) and answers `remaining` until it is done; done, it is applied with the
 * applier's one line (`planned`); refused by the applier (its plan gone), refused with its words. A plan change that has
 * started is never declined (a half plan isn't the athlete's choice: it is finished by Approve) and never expired under
 * the athlete: its claim is answered in flight, its proposal left for the next approve.
 *
 * A PROGRAMME CHANGE (§8 §5). A `programme_change` op — change_programme's new days, goal, minutes, block length, modes
 * or care for an adaptive programme — is applied after the plan changes and before the workouts, as its own class, the
 * way the settings sheet's save is: claimed (`applying`, its `progress`), its settings checked against what they were
 * when it was proposed (`base`: one moved since, by the athlete's own save, refuses it `stale`) and written once
 * (`updateProgram`), then its sessions placed in what the request has left (program-slots.ts `placeSlotsWithin`:
 * PROGRAMME_CHANGE_FIXED for its claim and its release, PROGRAMME_WRITE_COST for the check and the write the first time,
 * then at least PROGRAMME_MIN_BUDGET — else it waits in `remaining`). A pass that leaves more keeps its progress on a
 * claim released at once and answers `remaining` until it is done; done, it is applied with what it placed and took
 * back. One that has started is finished by Approve, never declined or expired half made, as a plan change is. A
 * client that stops asking leaves the hourly pass to place the rest by the settings already written.
 *
 * A PLAN CHANGE (plans with a purpose). A `plan_change` op — change_plan's new purpose, brief, ending, objectives or pause
 * (a course's easing) — is applied after the programme changes and before the workouts: one short write, never claimed,
 * through `applyPlanPatch`, the function `PATCH /api/plans/:id` calls (one write, one version), costing PLAN_CHANGE_COST. The
 * fields are checked against what they were when it was proposed (`base`: one moved since, by the athlete's own edit, refuses
 * it `stale`, as a programme change is); the plan's own rule (a pause that has gone by) refuses it `plan_refused`. Made twice
 * it writes once, so an approve retried writes nothing more. ONE THAT CHANGES THE PAUSE, set or cleared, or (R1.6) a course's
 * days, time or rhythm, also runs the plan's placement pass and a new time's re-time, in what the request has left
 * (`placeAfterPlanChange`, whether or not this approve's write changed
 * anything, so an approve retried after its request died still places, and a pass that has placed writes nothing more). So
 * it costs PLAN_PAUSE_COST: beside anything else that fills the request it waits in `remaining`, and runs first in the next.
 * The card says the pause, which has landed; what the pass couldn't fit is the next hourly pass's. R1.7 (m1): ONE WHOSE CARD
 * SAYS WHERE A COURSE'S DATES FALL (a change to its schedule or quiet days) has those lines built again first, from the plan as
 * it stands and today's clock (`coursePreview`, and the race's name: PLAN_PREVIEW_COST more). Read the same, it is applied.
 * Read otherwise — a day has passed, a session was done, the race moved — nothing is written: the card takes the new lines
 * (`refreshed`, its op left open) and the athlete is asked once more; never applied silently. A card stored before R1.7 has
 * no `preview`: its date lines are told by their words. BESIDE A WHOLE PLAN in the same proposal (one card), it follows
 * that plan: it is applied only once the plan has fully applied; while the plan is being added (`remaining`, or another
 * approve's fresh claim: in flight) it waits with it; a plan refused, declined or replaced refuses it too (PLAN_NOT_ADDED),
 * nothing written — it rewrites the brief or ending for a phase that never came. A plan that applied with its change then
 * refused leaves the change refused; asked again it meets the same refusal and writes nothing.
 *
 * A CHANGE TO THE ATHLETE'S OBJECTIVES AND A CORRECTION TO IMPORTED DATA (audit fixes, E6; import trail phase 3) run after the
 * plan changes and before the moves in rotation, in that order, each class claimed and read together and each op in one
 * atomic write (objective-changes.ts, import-corrections.ts).
 *
 * A CARD OF SEVERAL KINDS (the merge of plans with a purpose and the coach's review; design-approve-mixed.test.ts measures
 * it). Every class spends from one `left`, in one order: changes to sessions, whole plans, programmes, plan changes, objectives,
 * corrections, pins, workouts. The first class that doesn't fit sets `full`, and everything after it waits in `remaining`,
 * so a later request takes up where this one stopped and each op lands once, in that order. A pause's pass spends its
 * declared cost (`left -= placeAfterPauseChange`), so what is really left still fits beside it: three statements at the
 * dearest pass, an objective change's two and one; a correction's six wait for the next request.
 *
 * THE MOVES IN ROTATION (saved-posts import, Task 18). A `move_pins` op — pin_moves' moves to pin and unpin, and the
 * saves batch it fits in — is applied after the programme changes and before the workouts, so a workout of the same
 * request whose engine build reads the account's pinned moves sees them. It is one short write, never claimed: its
 * account's library and the named moves' pins are read (one statement), each move the library no longer offers —
 * archived since — is skipped with a line, an unpin of a move not in rotation is a line, and the rest are written in
 * one upsert a MOVE_PINS_PER ids (`exercise_prefs.pinned`), guarded by the proposal as this request last wrote it; then
 * the batch, still the athlete's and saved, is marked fitted in (`fitted_at`, its fit — `fit_started_at` — cleared in the
 * same write) — however many moves were pinned, none among them (a lines-only card closes its batch): it was considered.
 * Declined, the card's batch is no longer fitting (saves-batches.ts `releaseFitStarts`): it comes back with "Fit them
 * in". A move the athlete set aside since (`exercise_prefs.excluded`) is skipped with a line too: the engine leaves it
 * out whatever its pin. It is CLAIMED first (`applying`, under the same guard as every write), as a programme change
 * is: a decline then answers it in flight, another approve within APPLYING_STALE_MS too, and past it the claim is
 * simply taken over — the write is the same again, so nothing is released. The request's library is seeded again with
 * the pins written (`reseedAccountLibrary`), so a later read in the request — a workout's day, the receipt — pays
 * nothing. It is refused only when the library can't be
 * read or the batch is another account's — never for a skip — and stays open. Its cost is MOVE_PINS_FIXED and one a
 * MOVE_PINS_PER ids (`movePinsCostOf`).
 *
 * THE THREAD. Approving writes one plain receipt in the thread once nothing of the request remains — the workouts
 * approved, each as written (design-manifest.ts), how many were declined, and any not approved with why — and a decline
 * that declines the whole proposal says "Left as planned", as the thread's own does. A receipt that fails never fails
 * the approve: the workouts are written by then.
 */
import { and, eq, inArray, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { coachMessages, coachProposals, plannedWorkouts, saveBatches, scheduleOverrides, workoutDocRevisions } from "@rg/database";
import {
  addDays,
  appAuthoredRow,
  dayLabel,
  docOriginRow,
  humanizeWorkoutTitle,
  isRunDoc,
  newId,
  REVISABILITY_WORDS,
  workoutDocSchema,
  type RevisabilityReason,
  type WorkoutDoc,
} from "@rg/domain";
import { EXERCISES, type ExerciseRecord } from "@rg/exercise-library";
import { deriveDoc, makeLibraryIndex, startEditing, toProposable, type DocDerived, type DocIssue } from "@rg/workout";
import type { AlsoInBatch, Db } from "./db.js";
import { ReceiptLog } from "./take-back.js";
import { proposalVersion } from "./proposal-version.js";
import { underWayNow, underWaySql, UNDER_WAY_WORDS } from "./session-guard.js";

/** The sessions as they are now, with what says whether each is under way: one statement. */
async function rowsNow(db: Db, userId: string, ids: readonly string[]) {
  const pw = plannedWorkouts;
  const rows = await db
    .select({ id: pw.id, archivedAt: pw.archivedAt, completionState: pw.completionState, contentState: pw.contentState, effectiveDate: pw.effectiveDate, underWay: sql<unknown>`${underWaySql()}` })
    .from(pw)
    .where(and(eq(pw.userId, userId), inArray(pw.id, [...ids])));
  return new Map(rows.map((r) => [r.id, r]));
}
import { FROZEN_STATES } from "./workout-doc-store.js";
import { accountLibraryFrom, forgetAccountLibrary, loadAccountLibrary, personalMovesSql, reseedAccountLibrary, type AccountLibrary } from "./account-library.js";
import { CALENDAR_OPS_PER_REQUEST } from "./calendar-sync.js";
import { applyOps, applyStructuralChunk, GUARD_LOST, NOT_ACTIONABLE, RETIME_CHANGED, STRUCTURAL_MIN_BUDGET, whyNotActionable, type StructuralProgress } from "./coach-apply.js";
import { coachDrainQueued } from "./coros-write-cloud.js";
import { recordReplayFrom } from "./garden-sync.js";
import {
  createDocWorkout,
  DocInvalidError,
  DocWorkoutNotFoundError,
  keyedRowId,
  NotEditableError,
  PastDateError,
  PlanNotFoundError,
  reviseDocWorkout,
  RunUnsupportedError,
  StaleRevisionError,
  type DocWorkoutCtx,
  type DocWorkoutDto,
  type DocWriteSource,
} from "./doc-workouts.js";
import { receiptLine } from "./design-manifest.js";
import { createDesignedRun, stageInsertCount } from "./designed-runs.js";
import { approvalKey } from "./design-placement.js";
import { approveTimeOf, clockIn, PastTimeError, pastTime, todayLeadRefusal } from "./design-time.js";
import type { DocWorkoutOp, DocWorkoutTarget } from "./design-tools/propose.js";
import { RestoreInProgressError } from "./programs.js";
import { programs } from "@rg/database";
import { adaptiveConfigSchema, courseConfigSchema } from "@rg/domain";
import { COURSE_PREVIEW_STATEMENTS, coursePreview, RACE_NAME_STATEMENTS, readRaceName } from "./course-card.js";
import {
  changeVerb,
  describeChange,
  isDesignedOp,
  isDocWorkoutOp,
  isPlanAdjustOp,
  isPlanStructureOp,
  opIdOf,
  type ChangeVerb,
  isProgrammeChangeOp,
  isPlanChangeOp,
  isImportCorrectionOp,
  isMovePinsOp,
  isObjectiveChangeOp,
  pinsCardLinesOf,
  planFieldsOfRow,
  PREVIEW_FIELDS,
  sameSetting,
  type ImportCorrectionOp,
  type MovePinsOp,
  type ObjectiveChangeOp,
  type PlanAdjustOp,
  type PlanChange,
  type PlanChangeFields,
  type PlanChangeOp,
  type PlanStructureOp,
  type ProgrammeChangeOp,
  type ProgrammeSettings,
} from "./proposal-kinds.js";
import { anchorFactColumns, applyPlanPatch, courseConfigWith } from "./plan-registry.js";
import { PAUSE_PASS_COST, placeAfterPlanChange, PLACING_FIELDS, placeSlotsWithin, RETRACT_COST } from "./program-slots.js";
import { updateProgram } from "./programs.js";
import { releaseFitStarts } from "./saves-batches.js";
import { correctionCostOf, CORRECTIONS_FIXED, CORRECTIONS_PER_REQUEST, correctionsReadSql, correctionStateOf, judgeCorrection } from "./import-corrections.js";
import { runAtomically, runAtomicallyClaim, type AtomicStatement } from "./db.js";
import { judgeObjectiveChange, OBJECTIVE_CHANGES_FIXED, objectiveChangeCostOf, objectivesReadSql, objectiveStateOf, STALE_OBJECTIVE_WHY } from "./objective-changes.js";
import { decisionTrailStatement } from "./coach-trail.js";

// ── Shapes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Why the server refused an op today: the Studio's own error names. */
export type RefusalCode =
  | "past_date"
  | "past_time"
  | "no_time_today"
  | "stale_revision"
  | "not_editable"
  | "not_found"
  | "invalid_doc"
  | "run_unsupported"
  | "restore_in_progress"
  | "race"
  /** A workout made for a plan (§3.4) whose plan is stopped or gone since it was proposed — nothing written. */
  | "plan_not_found"
  /** A whole plan change the thread coach's applier refused (§8 §5): its plan isn't there any more. */
  | "plan_refused"
  /** A programme change (§8 §5) whose settings the athlete changed since it was proposed — or whose programme is gone or
   * retired. */
  | "stale"
  /** A length re-timed by the rule whose session changed since its card was drawn (adjust-retime.ts; review-L minor 5):
   * the rule, run again, finds other steps — nothing written. */
  | "changed_since_suggested"
  /** The moves in rotation (Task 18): the account's library couldn't be read — nothing written. */
  | "library_unreadable"
  /** The moves in rotation (Task 18): the saves batch it names is another account's — nothing written. */
  | "bad_batch"
  /** A correction to imported data (import trail phase 3): what it corrects is gone, or the corrected move or reading
   * doesn't pass the library's rules. */
  | "not_a_target"
  | "invalid"
  /** An objective change (audit fixes, E6): the objective holds the most key results already. */
  | "full";

/**
 * Why a planned workout can't change (`not_editable`): `revisability`'s reason (@rg/domain; workout-editability spec §3) —
 * a day gone and a run have their own codes (`past_date`, `run_unsupported`) — or, for a change's ease, length or
 * remove, `studio`: the workout is REVISABLE, a document workout, so it is changed by revising it, never here; `unknown`:
 * the applier's own miss (its why says what).
 */
export type NotEditableCause = Exclude<RevisabilityReason, "past" | "run"> | "studio" | "unknown";

/** A validator's issue, as an answer carries it. */
export type IssueOut = Pick<DocIssue, "path" | "code" | "message" | "severity"> & { fix?: string };
const issueOut = (i: DocIssue): IssueOut => ({ path: i.path, code: i.code, message: i.message, severity: i.severity, ...(i.fix !== undefined ? { fix: i.fix } : {}) });

/** What an approve wrote: the workout's day and time, title and minutes, as the plan now holds it. */
export interface Written {
  date: string;
  time: string;
  title: string;
  minutes: number;
}

/** How an op ended (see the module comment). Absent while it is the athlete's to decide. */
export type OpOutcome =
  | { status: "applied"; at: string; workoutId: string; rev: number | null; written: Written; edited?: true; moved?: true }
  | { status: "refused"; at: string; error: RefusalCode; why: string; cause?: NotEditableCause; instead?: string; issues?: IssueOut[] }
  | { status: "declined"; at: string; reason?: string }
  /** A newer plan of the coach's covers its day (Task 7, design-orchestrate.ts `supersedeOlderPlans`): decided, never
   * approved after. */
  | { status: "superseded"; at: string; reason: string; by: string };

/** A designed workout's op as a proposal holds it once the athlete has seen it (Task 5's `DocWorkoutOp` + its outcome). */
export type DesignedOp = DocWorkoutOp & { outcome?: OpOutcome };

/** A session as it stood before a change of it was applied. */
export interface PlanBefore {
  date: string;
  time: string;
  title: string;
  minutes: number | null;
}

/**
 * How a change ended (Task 8b): as a designed workout's, but applied it keeps the session as it stood (`before`) — and
 * while an approve applies it, it is `applying`: claimed, with the session as it stood, before the applier runs (the
 * review's fix round, 1). An `applying` change is still open: the approve asked again finishes it, a decline answers it
 * in flight, and a newer plan never supersedes it.
 */
export type PlanOpOutcome =
  | { status: "applied"; at: string; workoutId: string; before: PlanBefore }
  | { status: "applying"; at: string; before: PlanBefore }
  | Exclude<OpOutcome, { status: "applied" }>;

/** A change to a session already on the plan, as a proposal holds it once the athlete has seen it. */
export type DesignedPlanOp = PlanAdjustOp & { outcome?: PlanOpOutcome };

/**
 * How a whole plan change ended (§8 §5): applied, with the applier's one line; while approves apply it, `applying` —
 * claimed, with where its chunks got to (`progress`: null before the first) — open, as a change's claim is.
 */
export type PlanStructureOutcome =
  | { status: "applied"; at: string; summary: string }
  | { status: "applying"; at: string; progress: StructuralProgress | null }
  | Exclude<OpOutcome, { status: "applied" }>;

/** A whole plan change, as a proposal holds it once the athlete has seen it. */
export type DesignedStructureOp = PlanStructureOp & { outcome?: PlanStructureOutcome };

/** Where a programme change's approves got to: its settings written, and the sessions its passes placed and took back. */
export interface ProgrammeProgress {
  written: boolean;
  placed: number;
  archived: number;
}

/**
 * How a programme change ended (§8 §5): applied, with the sessions its passes placed and took back; while approves apply
 * it, `applying` — claimed, with its progress — open, as a plan change's claim is.
 */
export type ProgrammeChangeOutcome =
  | { status: "applied"; at: string; placed: number; archived: number }
  | { status: "applying"; at: string; progress: ProgrammeProgress }
  | Exclude<OpOutcome, { status: "applied" }>;

/** A programme change, as a proposal holds it once the athlete has seen it. */
export type DesignedProgrammeOp = ProgrammeChangeOp & { outcome?: ProgrammeChangeOutcome };

/**
 * How a plan change ended (plans with a purpose): applied, with the fields it wrote (none when they were written
 * already: an approve retried); refused (`stale`, or the plan's own rule's `plan_refused`), declined or superseded as any
 * op's. One write, so never `applying`: nothing of it is ever half made.
 */
export type PlanChangeOutcome = { status: "applied"; at: string; changed: string[] } | Exclude<OpOutcome, { status: "applied" }>;

/** A plan change, as a proposal holds it once the athlete has seen it. */
export type DesignedPlanChangeOp = PlanChangeOp & { outcome?: PlanChangeOutcome };

/**
 * How a change to the moves in rotation ended (Task 18): applied, with the moves it pinned and unpinned and a line for
 * each it left — a move archived since, an unpin of one not in rotation, a batch no longer saved.
 */
export type MovePinsOutcome =
  | { status: "applied"; at: string; pinned: string[]; unpinned: string[]; lines: string[] }
  /** Claimed by an approve writing it (review 1): never declined meanwhile; past APPLYING_STALE_MS, taken over. */
  | { status: "applying"; at: string }
  | Exclude<OpOutcome, { status: "applied" }>;

/** The moves in rotation, as a proposal holds them once the athlete has seen them. */
export type DesignedPinsOp = MovePinsOp & { outcome?: MovePinsOutcome };

/**
 * How a correction to imported data ended (import trail phase 3): applied — with a line for what it left as it was (a
 * duplicate kept: it has history) — claimed while an approve writes it, or as any op ends (refused `stale` when its value
 * changed since the coach suggested it).
 */
export type CorrectionOutcome =
  | { status: "applied"; at: string; lines?: string[] }
  | { status: "applying"; at: string }
  | Exclude<OpOutcome, { status: "applied" }>;

/** A correction, as a proposal holds it once the athlete has seen it. */
export type DesignedCorrectionOp = ImportCorrectionOp & { outcome?: CorrectionOutcome };

/** How a change to the athlete's objectives ended (audit fixes, E6): applied (its op is its log: before, after, why, and
 * this time), claimed while an approve writes it, or as any op ends (refused `stale` when the athlete changed it since). */
export type ObjectiveChangeOutcome = { status: "applied"; at: string } | { status: "applying"; at: string } | Exclude<OpOutcome, { status: "applied" }>;

/** An objective change, as a proposal holds it once the athlete has seen it. */
export type DesignedObjectiveOp = ObjectiveChangeOp & { outcome?: ObjectiveChangeOutcome };

/** Any kind of a designed proposal's ops. */
export type AnyDesignedOp = DesignedOp | DesignedPlanOp | DesignedStructureOp | DesignedProgrammeOp | DesignedPlanChangeOp | DesignedPinsOp | DesignedCorrectionOp | DesignedObjectiveOp;

/** Any op's outcome. */
type AnyOutcome = OpOutcome | PlanOpOutcome | PlanStructureOutcome | ProgrammeChangeOutcome | PlanChangeOutcome | MovePinsOutcome | CorrectionOutcome | ObjectiveChangeOutcome;

export type DesignProposalStatus = "pending" | "partially_approved" | "approved" | "declined" | "superseded";

/** The statuses a designed proposal is still the athlete's to decide in. */
export const OPEN_TO_ATHLETE: readonly string[] = ["pending", "partially_approved"];
/** The statuses of a proposal the athlete decided whole: asked again, each op answers how it was decided. */
const DECIDED: readonly string[] = ["approved", "declined"];

/** The proposal as the routes read it. */
export interface DesignProposalRow {
  id: string;
  title: string;
  status: string;
  ops: unknown;
  resolvedAt: string | null;
}

/** The id an approved op's revision row carries (`source_ref`): the proposal and the op. */
export const approvalRef = (proposalId: string, opId: string): string => `proposal:${proposalId}:${opId}`;


/**
 * The proposal's status from its ops' outcomes (see the module comment) — the rule design-orchestrate.ts
 * `supersedeOlderPlans` writes in SQL: once every op is decided, `superseded` when none applied and not all were
 * declined. A change being applied (`applying`) is open, as one with no outcome is.
 */
export function statusOfOps(ops: readonly { outcome?: { status: string } }[]): DesignProposalStatus {
  const applied = ops.filter((o) => o.outcome?.status === "applied").length;
  if (ops.length > 0 && applied === ops.length) return "approved";
  if (applied > 0) return "partially_approved";
  if (ops.length > 0 && ops.every((o) => o.outcome?.status === "declined")) return "declined";
  if (ops.length > 0 && ops.every((o) => o.outcome?.status === "declined" || o.outcome?.status === "superseded")) return "superseded";
  return "pending";
}

/** A designed proposal's designed workouts. */
export function designedOps(ops: unknown): DesignedOp[] {
  return Array.isArray(ops) ? (ops.filter(isDocWorkoutOp) as DesignedOp[]) : [];
}

/** A designed proposal's changes to sessions already on the plan (Task 8b). */
export function planOpsOf(ops: unknown): DesignedPlanOp[] {
  return Array.isArray(ops) ? (ops.filter(isPlanAdjustOp) as DesignedPlanOp[]) : [];
}

/** A designed proposal's whole plan changes (§8 §5). */
export function structureOpsOf(ops: unknown): DesignedStructureOp[] {
  return Array.isArray(ops) ? (ops.filter(isPlanStructureOp) as DesignedStructureOp[]) : [];
}

/** A designed proposal's programme changes (§8 §5). */
export function programmeOpsOf(ops: unknown): DesignedProgrammeOp[] {
  return Array.isArray(ops) ? (ops.filter(isProgrammeChangeOp) as DesignedProgrammeOp[]) : [];
}

/** A whole plan change, a programme change or the moves in rotation that has started (claimed, a part applied): never
 * declined, never expired under the athlete — Approve finishes it. */
export const planStarted = (op: unknown): boolean =>
  (isPlanStructureOp(op) || isProgrammeChangeOp(op) || isMovePinsOp(op) || isImportCorrectionOp(op) || isObjectiveChangeOp(op)) &&
  (op as DesignedStructureOp | DesignedProgrammeOp | DesignedPinsOp | DesignedCorrectionOp | DesignedObjectiveOp).outcome?.status === "applying";

/** Every op of a designed proposal the athlete decides: its workouts, its changes and its plan changes, in the proposal's
 * order. */
export function allDesignedOps(ops: unknown): AnyDesignedOp[] {
  return Array.isArray(ops) ? (ops.filter(isDesignedOp) as AnyDesignedOp[]) : [];
}

export class NotOpenError extends Error {
  override name = "NotOpenError";
  constructor(readonly status: string) {
    super("not_pending");
  }
}

export class UnknownOpError extends Error {
  override name = "UnknownOpError";
  constructor(readonly opIds: string[]) {
    super("unknown_op");
  }
}

/** Another request changed the proposal between this one's read and its write: nothing of its record was lost; ask again. */
export class ProposalChangedError extends Error {
  override name = "ProposalChangedError";
  constructor() {
    super("proposal_changed");
  }
}

// ── Costs (upper bounds: each part is the most its code can run) ──────────────────────────────────────────────────
//
// Three conditions break them, each outside what one request controls:
//  - a history of more than 90 held sessions in the build's window: each of its four reads runs once per 90
//    (`byChunks`), so DAY_READS' five history reads become more. The window keeps a real athlete far below it;
//    counting the held sessions would cost the read it counts.
//  - a timed create that loses a race for its key (two approves of one op at once): `createDocWorkout` reads the row
//    the winner made, one statement more.
//  - a concurrent writer on the same day: the collision pass re-times every session it reads, so sessions another
//    request adds between the plan read and the pass are moved too, beyond the day's count.

/** Every request: ≤ 45 combined D1 statements and fetches (Workers Free; the suites budget 45). */
export const REQUEST_BUDGET = 45;
/** An approve's own: the session and its restore check, the proposal, the preferences, the plan read, the proposal's
 * write and the receipt. */
export const APPROVE_FIXED = 7;
/**
 * A decline: the session and its restore check, the proposal, the plan read, the write, and the receipt — or the
 * garden's replay for a claimed skip it found made (the recovery rule), never both: a change found made leaves the
 * proposal approved in part, never declined, so no "Left as planned" is written — and, when it declined the moves in
 * rotation naming a saves batch, the batch's fit released (saves-batches.ts `releaseFitStarts`, the saves flow
 * redesigned §12.1: 6 before it) — and, REBASED 2026-11-06 (coach review, phase 3), the coach's decision on each post's
 * trail when it declines a card's lines or a correction (in the same batch as the write).
 */
export const DECLINE_COST = 8;
/**
 * The day a new workout or a revision is judged for (`docDayContext`): the place (two when the place it names is gone),
 * the profiles and the set-aside moves, the history (at most five reads) and the day's checks. (Its library, the
 * account's, comes with the plan read: `readPlan`.)
 */
const DAY_READS = 2 + 2 + 5 + 1;
/** A new workout at a time asked for: its key's read, its day, the restore check, the batch (the Studio programme,
 * the row, its revision, the pinned time) and its mark owed for the watch (the watch mirrors the plan, M2). A pinned
 * time is never moved: no collision pass. */
export const CREATE_AT_TIME_COST = 1 + DAY_READS + 1 + 4 + 1;
/** A new workout placed at the athlete's window, before the rows its day's collision pass moves: its key's read, its
 * day, the restore check, the batch (programme, row, revision), its mark owed for the watch, and the pass's two reads. */
export const CREATE_PLACED_BASE = 1 + DAY_READS + 1 + 3 + 1 + 2;
/**
 * The watch's part of a revision (the watch mirrors the plan §3.4, M2), at its most: the sent build found (two) and —
 * the copy on the watch now older — its delete (an adopted row's held copy's insert; the sent push superseded and read,
 * the unpush queued (two), the build unlocked: 6) and the row's mark owed. The same document again (no adoption) only
 * asks whether the watch holds an older copy: the sent build found and its revision read (3). Adopting a row on the
 * watch reads the stamp its copy is held under, and it has no build (the find, the held copy's delete, the mark: 4).
 */
const REVISE_WATCH = 2 + 6 + 1;
/** A revision, before the rows its day's collision pass moves: the row, its day, the restore check, the update, an
 * adopted row's stage rows' delete and the revision, the read after, the pass's two reads, and the watch's part
 * (`REVISE_WATCH`). */
export const REVISE_BASE = 1 + DAY_READS + 1 + 3 + 1 + 2 + REVISE_WATCH;
/**
 * A DESIGNED RUN (§8 §3, `createDesignedRun`): its key's read, its day, the athlete's running (one read), the restore
 * check, the batch's programme, row and revision — and its stage rows' inserts (`stageInsertCount`), a pinned time's
 * override, or the collision pass's two reads and the rows it moves, itself among them — then its watch create (the day's
 * stamps, the insert), counted whether or not writes are on: an upper bound.
 */
export const RUN_CREATE_BASE = 1 + DAY_READS + 1 + 1 + 3 + 2;
export function runCreateCost(doc: WorkoutDoc, time: string | null, dayRows: number): number {
  return RUN_CREATE_BASE + stageInsertCount(doc) + (time ? 1 : 2 + dayRows + 1);
}

/** The ops one plan read covers (its bound values stay well under D1's 100). A set holds at most seven workouts, and
 * its main coach's changes beside them. */
const PLAN_MAX = 10;

/**
 * A request's changes (Task 8b), through the applier once: first their claim (`applying`, the fix round's 1) and its
 * release should the applier throw (the recovery rule: one guarded write, reserved), then the applier's threshold read,
 * the sessions' before-state read and its write (`applied_refs`), the collision pass's two reads, the garden's replay
 * put on record (a skip resolves its day), and whether a watch job waits for the client (a move).
 */
export const PLAN_BATCH_FIXED = 1 + 1 + 1 + 1 + 1 + 2 + 1 + 1;
/** A skip: the applier's read of the session and its write (`skipWorkout`). */
export const SKIP_COST = 2;
/**
 * A skip of a session the app built: its copy comes off the watch too (the watch mirrors the plan, owner §10.2;
 * `skipWorkout`) — at its most an adopted row's held copy's insert, its sent build found (two), the push superseded and
 * read, the unpush queued (two) and the build unlocked. Counted by the session's origin, which the plan read holds.
 */
export const SKIP_UNPUSH_COST = 1 + 2 + 2 + 2 + 1;
/** A length alone (a session the rule doesn't re-time, `retime` null): the read, and the write with its document's revision
 * — before the rows its day's collision pass moves. */
export const ADJUST_COST = 3;
/**
 * A length RE-TIMED BY THE RULE (2026-10-20; coach-apply.ts `writeRetimed`): the read and its stage rows read (2), the row
 * and its revision (2), its stage rows' delete (1) — and their inserts, the op's own (`retime.stageInserts`, what the card
 * counted) — the content intent closed and recorded (2), a queued create brought up to date (1), and its watch copy's
 * rewrite at its most — the stamp read, the open intent, the older rewrite superseded, the job (4) — before the rows its
 * day's collision pass moves. The "keep the watch's version" mark lifts in the same row write: nothing more for it.
 */
export const RETIME_COST = 2 + 2 + 1 + 2 + 1 + 4;
/**
 * A move: the read, and `applyMove` at its most — the row, its override, its intent (two), its write and its audit (6),
 * and an app session's own way off its old day: the intent resolved, its sent build found (two), the copy taken off the
 * watch (the push superseded, read, the unpush queued — two — and the build unlocked), and a programme's name read (9)
 * or — a document workout (the watch mirrors the plan §3.4, A4) — an adopted row's held copy's delete and the mark owed
 * for its new day (10; a COROS row's own branch — the device read twice and its move job, two — costs 4) — before the
 * rows its new day's collision pass moves, itself among them.
 */
export const MOVE_COST = 1 + 6 + 10;
/**
 * The thread coach's single-session changes (the new shape §5), each the most its applier runs (design-plan-powers.test.ts
 * measures them under it). An ease (a swap is one): the read (1), the row and its revision (2), its stage rows' delete and
 * insert (2), the content intent closed and recorded (2), and its watch copy's convergence at its most — the stamp read,
 * the open intent or the stamps taken that day, the older rewrite superseded, the job (4) — before the rows its day's
 * collision pass moves. A remove: the read and the athlete's own remove at its most — the row read and archived (2), its
 * queued watch writes settled, its suppression (2), its intent (2), an open move intent read and closed (2), its unpush
 * (the stamp, the create job, the insert: 3). A restore: the read, and the athlete's own un-skip — the row read, written
 * and its override, and a document workout's mark owed for the watch (4); a re-apply reads the last override instead.
 */
export const EASE_COST = 1 + 2 + 2 + 2 + 4;
export const REMOVE_COST = 1 + 2 + 2 + 2 + 2 + 3;
export const RESTORE_COST = 1 + 4;
/**
 * A whole plan change's own part of a request (§8 §5), beside its chunk: its claim's write, its release should the applier
 * throw (reserved), and whether a watch job waits for the client (the sessions' creates). The chunk itself spends what it
 * is given (at least STRUCTURAL_MIN_BUDGET) and says what it spent.
 */
export const PLAN_STRUCTURE_FIXED = 1 + 1 + 1;

/** A programme change's own part of every request it runs in (§8 §5): its claim's write and its release should a pass
 * throw (reserved). */
export const PROGRAMME_CHANGE_FIXED = 1 + 1;
/** The first time: its programme read (the stale check) and `updateProgram` (the restore check, the row, the write). */
export const PROGRAMME_WRITE_COST = 1 + 3;
/** The least room a pass is given: its fixed reads and one retraction (program-slots.ts `placeSlotsWithin`). */
export const PROGRAMME_MIN_BUDGET = 3 + 1 + 1 + RETRACT_COST;

/** Why a plan change beside a whole plan is refused when the plan was not added: nothing of it is written. */
export const PLAN_NOT_ADDED = "The new plan wasn't added, so this change wasn't saved: ask the coach again.";
/** … and when the plan has not been started by this approve (the change was named alone): it follows the plan. */
export const PLAN_NOT_YET_ADDED = "The new plan isn't added yet: approve it with the plan, and this change follows.";

/** A plan change's part of a request (plans with a purpose): its read (the stale check), then `applyPlanPatch`'s — the
 * restore check, the row, the last version and the one batch of two writes. */
export const PLAN_CHANGE_COST = 1 + 1 + 1 + 1 + 2;
/** The same when it changes the pause: its pass, at its dearest, runs in the same request. */
export const PLAN_PAUSE_COST = PLAN_CHANGE_COST + PAUSE_PASS_COST;
/** R1.7 (m1): a card that says where a course's dates fall has them built again before it is applied: the preview and the
 * race's name. */
export const PLAN_PREVIEW_COST = COURSE_PREVIEW_STATEMENTS + RACE_NAME_STATEMENTS;

/** The moves in rotation's own part (Task 18): its claim's write, the account's library with the named moves' pins and
 * the batch (one read), the batch marked fitted in, and — REBASED 2026-11-06 (coach review, phase 3) — the coach's
 * decision on each post's trail (in the same batch). */
export const MOVE_PINS_FIXED = 1 + 1 + 1 + 1;
/** The moves one upsert writes. */
export const MOVE_PINS_PER = 20;
/** What a change to the moves in rotation costs: MOVE_PINS_FIXED, and one upsert a MOVE_PINS_PER of its moves. */
export const movePinsCostOf = (op: Pick<MovePinsOp, "pin" | "unpin">): number => MOVE_PINS_FIXED + Math.ceil((op.pin.length + op.unpin.length) / MOVE_PINS_PER);

/**
 * THE CALENDAR'S STEP AFTER AN APPROVE (Task 9). A Studio save and the thread coach's approve hand the calendar one
 * bounded sync step through waitUntil (CALENDAR_OPS_PER_REQUEST). A designed approve does too — on the request that ends
 * the approve (nothing `remaining`) and wrote something — but only in the room its declared costs left
 * (`calendarOpsFitting`): an approve fills its request to the budget by design, so a full chunk books nothing and leaves
 * the calendar to the half-hourly reconcile, as every request does past its few ops.
 *
 * The step's declared cost, an upper bound on what it measures: the fixed part — the restore marker, the preferences,
 * the connection and a token refresh (its fetch and its write), the window's sessions, the sync token, the list (twice
 * when Google asks for a full read), the restore check after it, the links and suppressions (two chunks of ids), the
 * failed ops and the token written — and an op, a Google call and up to three writes (a move's). Measured on a settled
 * mirror (design-approve-calendar.test.ts): 11 fixed, 3 an op.
 */
export const CALENDAR_STEP_FIXED = 1 + 1 + 1 + 2 + 1 + 1 + 2 + 1 + 4 + 1 + 1;
export const CALENDAR_STEP_PER_OP = 4;

/** How many calendar ops fit the room an approve left (`left`: its declared statements unspent) — at most
 * CALENDAR_OPS_PER_REQUEST, none when one doesn't fit. */
export function calendarOpsFitting(left: number): number {
  if (left < CALENDAR_STEP_FIXED + CALENDAR_STEP_PER_OP) return 0;
  return Math.min(CALENDAR_OPS_PER_REQUEST, Math.floor((left - CALENDAR_STEP_FIXED) / CALENDAR_STEP_PER_OP));
}

/**
 * What a change costs, by the sessions the day it lands on already holds (`dayRows`, this request's own included) — and,
 * for a skip, by the session's origin (`row`, the plan read's): one the app built has its copy taken off the watch too.
 * With no row, the most it can cost.
 */
export function planOpCostOf(
  op: Pick<PlanAdjustOp, "op"> & { retime?: PlanAdjustOp["retime"] },
  dayRows: number,
  row?: { origin: string | null },
): number {
  switch (op.op.kind) {
    case "skip":
      return SKIP_COST + RECEIPT_COST + (row && !appAuthoredRow(row) ? 0 : SKIP_UNPUSH_COST);
    case "adjust":
      // Re-timed by the rule (its claim and rewrite included, the mark's lift too); else the length alone — on a row
      // taking the watch's version too, which writes nothing more (review A4: the card's "the watch keeps its copy").
      if (op.retime) return RETIME_COST + op.retime.stageInserts + dayRows;
      return ADJUST_COST + dayRows;
    case "move":
      return MOVE_COST + dayRows + 1 + RECEIPT_COST;
    // The new shape §5: an ease (a swap is one) rewrites its session — before the rows its day's collision pass moves.
    case "ease":
      return EASE_COST + dayRows;
    case "remove":
      return REMOVE_COST;
    case "restore":
      return RESTORE_COST;
  }
}

/** R1: a take-back receipt, in its op's own batch (services/take-back.ts) — one insert. */
export const RECEIPT_COST = 1;
/** …and its settle, once the day's collision pass has placed an untimed row (or re-timed a revised one). */
export const RECEIPT_SETTLE_COST = 1;

/** What an op costs, by the sessions its day already holds (`dayRows`, this request's own included) — a change's too
 * (`planOpCostOf`; the request's changes add PLAN_BATCH_FIXED once). */
export function opCostOf(
  op: (Pick<DocWorkoutOp, "target" | "planId"> & { doc?: WorkoutDoc }) | (Pick<PlanAdjustOp, "op"> & { retime?: PlanAdjustOp["retime"] }),
  dayRows: number,
  edit?: Choice,
): number {
  if ("op" in op) return planOpCostOf(op, dayRows);
  if (op.target.kind === "revise") return REVISE_BASE + dayRows + RECEIPT_COST + RECEIPT_SETTLE_COST;
  const time = edit && edit.time !== undefined ? edit.time : op.target.time;
  // A workout made for a plan is checked once more at the approval (`assertPlanOpen`: one read).
  const forPlan = op.planId ? 1 : 0;
  // A designed run (§8 §3): the coach lane's row, its stages and its watch create.
  if (op.doc && isRunDoc(op.doc)) return runCreateCost(op.doc, time ?? null, dayRows) + forPlan + RECEIPT_COST + (time ? 0 : RECEIPT_SETTLE_COST);
  // The collision pass may move every unpinned session of the day, the new one with them. An untimed one the approve
  // places at a time (B-I1) costs the less of the two: the declared cost stays an upper bound.
  return (time ? CREATE_AT_TIME_COST : CREATE_PLACED_BASE + dayRows + 1 + RECEIPT_SETTLE_COST) + forPlan + RECEIPT_COST;
}

// ── A claim no request finishes (the recovery rule; see the module comment) ────────────────────────────────────────

/** How long a claim (`applying`) is the approve's that made it, from its `at`: past it, its request died. */
export const APPLYING_STALE_MS = 2 * 60_000;

/** A claim made under APPLYING_STALE_MS before `now`: its approve is applying it still. One whose `at` can't be read is
 * stale (nothing waits on it). */
export const claimFresh = (claim: { at: string }, now: string): boolean => Date.parse(now) - Date.parse(claim.at) < APPLYING_STALE_MS;

/** A change's claim, when an approve claimed it and didn't finish. */
const claimOf = (op: AnyDesignedOp): Extract<PlanOpOutcome, { status: "applying" }> | null => {
  const o = isPlanAdjustOp(op) ? (op as DesignedPlanOp).outcome : undefined;
  return o?.status === "applying" ? o : null;
};

/** The expiry sweep's re-judge of one proposal's stale claims, beyond what its expiry costs anyway: the plan read, and the
 * garden's replay for a skip found made. */
export const REJUDGE_COST = 1 + 1;
/** The proposals one expiry sweep re-judges; another waits for the next sweep (the hourly one at the latest). */
export const SWEEP_REJUDGES = 1;

// ── The plan, read once ─────────────────────────────────────────────────────────────────────────────────────────────

/** A planned row as the plan read gives it. */
interface RowState {
  dto: DocWorkoutDto;
  origin: string | null;
  archived: boolean;
  /** Its time was asked for (a `time_change` override: `createDocWorkout` pins a time it was given). */
  pinned: boolean;
  /** For a change (Task 8b): its quality subtype (the app's name for it), its length as every reader takes it, and
   * the day a skip resolved it (a retry's garden replay). */
  subtype: string | null;
  minutes: number | null;
  resolution: string | null;
  /** Its stage summary: a length re-timed by the rule is there when it says what the card's re-time does. */
  stageSummary: string | null;
  /** What says whether it is under way (`underWaySql`, read with it). */
  underWay: unknown;
  /** The columns a change's write is held to, exactly as read (`unchangedSince`). */
  raw: { date: unknown; time: unknown; title: unknown; category: unknown; subtype: unknown; sourceSeconds: unknown; seconds: unknown; completion: unknown; content: unknown };
}

interface Plan {
  rows: Map<string, RowState>;
  /** Revision id → its writer (`coach`, `athlete_edit`), for revisions carrying one of these ops' refs. */
  revisions: Map<string, string>;
  /** Scheduled sessions per day (the collision pass's own rows: not archived, not rest). */
  days: Map<string, number>;
  /** The row a new op's workout is made under. */
  keyOf: Map<string, string>;
}

const values = (xs: readonly string[]): SQL => (xs.length ? sql.join(xs.map((x) => sql`${x}`), sql`, `) : sql`null`);

function parsedRows(text: unknown): Array<Record<string, unknown>> {
  try {
    const v = JSON.parse(typeof text === "string" ? text : "[]") as unknown;
    return Array.isArray(v) ? (v as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);

/**
 * ONE statement: the rows these ops' workouts are (or would be) — each new op's keyed row, each revise op's target, each
 * change's session — the revisions carrying these ops' refs, the scheduled sessions on each day they touch (`dates`,
 * and each revised or changed row's own day), and — when there are workouts, these or the proposal's (`withLibrary`: its
 * receipt names every workout approved so far) — the account's library they are judged, placed and named in
 * (`accountLibraryFrom`: the request's own, so judging them reads it again for nothing).
 */
async function readPlan(
  db: Db,
  userId: string,
  proposalId: string,
  ops: readonly DesignedOp[],
  dates: readonly string[],
  changes: readonly DesignedPlanOp[] = [],
  withLibrary = ops.length > 0,
): Promise<Plan> {
  const keyOf = new Map<string, string>();
  for (const op of ops) if (op.target.kind === "new") keyOf.set(opIdOf(op), await keyedRowId(userId, approvalKey(proposalId, opIdOf(op))));
  const revised = [...ops.flatMap((o) => (o.target.kind === "revise" ? [o.target.workoutId] : [])), ...changes.map((c) => c.op.workoutId)];
  const revisionIds = ops.flatMap((o) =>
    o.target.kind === "revise" ? [`${o.target.workoutId}:${o.target.baseRev + 1}`] : [`${keyOf.get(opIdOf(o))}:1`],
  );
  const refs = ops.map((o) => approvalRef(proposalId, opIdOf(o)));
  const pw = plannedWorkouts;
  const r = workoutDocRevisions;
  const [row] = (await db.all(sql`
    select
      (select json_group_array(json_object('id', ${pw.id}, 'date', ${pw.effectiveDate}, 'time', ${pw.effectiveTime}, 'title', ${pw.title},
        'category', ${pw.category}, 'sport', ${pw.sport}, 'origin', ${pw.origin}, 'content', ${pw.contentState},
        'completion', ${pw.completionState}, 'rev', ${pw.workoutDocRev}, 'archived', ${pw.archivedAt},
        'seconds', ${pw.fallbackEstimatedDurationSeconds}, 'sourceSeconds', ${pw.sourceEstimatedDurationSeconds}, 'subtype', ${pw.qualitySubtype},
        'resolution', ${pw.resolutionDate}, 'stages', ${pw.stageSummary}, 'underWay', ${underWaySql()},
        'pinned', exists(select 1 from ${scheduleOverrides} so where so.workout_id = ${pw.id} and so.kind = 'time_change'),
        'summary', case when json_valid(${pw.workoutDoc}) then json_extract(${pw.workoutDoc}, '$.intent.summary') end))
        from ${pw} where ${pw.userId} = ${userId} and ${pw.id} in (${values([...keyOf.values(), ...revised])})) as rows,
      (select json_group_array(json_object('id', ${r.id}, 'kind', ${r.sourceKind}))
        from ${r} where ${r.userId} = ${userId} and ${r.id} in (${values(revisionIds)}) and ${r.sourceRef} in (${values(refs)})) as revisions,
      (select json_group_array(json_object('date', d, 'n', n)) from (
        select ${pw.effectiveDate} as d, count(*) as n from ${pw}
        where ${pw.userId} = ${userId} and ${pw.archivedAt} is null and ${pw.completionState} = 'scheduled' and ${pw.category} != 'rest'
          and (${pw.effectiveDate} in (${values(dates)})
            or ${pw.effectiveDate} in (select ${pw.effectiveDate} from ${pw} where ${pw.userId} = ${userId} and ${pw.id} in (${values(revised)})))
        group by ${pw.effectiveDate})) as days,
      ${withLibrary ? personalMovesSql(userId) : sql`null`} as library
  `)) as Array<{ rows: unknown; revisions: unknown; days: unknown; library: unknown }>;
  if (withLibrary) await accountLibraryFrom(db, userId, row?.library);
  const rows = new Map<string, RowState>();
  for (const x of parsedRows(row?.rows)) {
    rows.set(str(x.id), {
      dto: {
        id: str(x.id),
        date: str(x.date),
        time: str(x.time),
        title: str(x.title),
        intentSummary: str(x.summary),
        category: str(x.category),
        sport: str(x.sport),
        origin: str(x.origin, "studio"),
        contentState: str(x.content, "outline"),
        completionState: str(x.completion),
        docRev: typeof x.rev === "number" ? x.rev : null,
        minutes: typeof x.seconds === "number" ? Math.round(x.seconds / 60) : 0,
      },
      origin: typeof x.origin === "string" ? x.origin : null,
      archived: typeof x.archived === "string" && x.archived.length > 0,
      pinned: x.pinned === 1 || x.pinned === true,
      subtype: typeof x.subtype === "string" ? x.subtype : null,
      minutes: typeof x.sourceSeconds === "number" ? Math.round(x.sourceSeconds / 60) : typeof x.seconds === "number" ? Math.round(x.seconds / 60) : null,
      resolution: typeof x.resolution === "string" ? x.resolution : null,
      stageSummary: typeof x.stages === "string" ? x.stages : null,
      underWay: x.underWay,
      raw: { date: x.date, time: x.time ?? null, title: x.title, category: x.category, subtype: x.subtype ?? null, sourceSeconds: x.sourceSeconds ?? null, seconds: x.seconds ?? null, completion: x.completion, content: x.content ?? null },
    });
  }
  // Each revision id names one op's revision; its ref was checked in the read (the op's own).
  const revisions = new Map(parsedRows(row?.revisions).map((x) => [str(x.id), str(x.kind)]));
  const days = new Map(parsedRows(row?.days).map((x) => [str(x.date), typeof x.n === "number" ? x.n : 0]));
  return { rows, revisions, days, keyOf };
}

/**
 * The workout an op already made, as an applied outcome — or null when it made none. A new op's: its keyed row. A
 * revise op's: its target row, when the revision after the coach's base is this op's. A row removed since is no workout
 * in the plan: a declined or superseded op stays as it was decided.
 */
function madeOf(op: DesignedOp, plan: Plan, at: string): Extract<OpOutcome, { status: "applied" }> | null {
  const target = op.target;
  const id = target.kind === "new" ? plan.keyOf.get(opIdOf(op)) : target.workoutId;
  const row = id ? plan.rows.get(id) : undefined;
  if (!id || !row || row.archived) return null;
  const revId = target.kind === "new" ? `${id}:1` : `${id}:${target.baseRev + 1}`;
  const writer = plan.revisions.get(revId);
  if (target.kind === "revise" && writer === undefined) return null;
  const d = row.dto;
  // As `applyOp` decides it: another day, or a time asked for other than the coach's (a placed workout's time is the
  // window's, asked for by no one). An untimed target for a day the approve could have run on — up to tomorrow in UTC,
  // a day's margin for any zone — may carry the approve's own placement, pinned (B-I1): only its day says it moved.
  const placedMaybe = target.kind === "new" && target.time === undefined && target.date <= addDays(at.slice(0, 10), 1);
  const moved = target.kind === "new" && movedFrom(target, d.date, row.pinned && !placedMaybe ? d.time : null);
  return {
    status: "applied",
    at,
    workoutId: id,
    rev: target.kind === "new" ? 1 : target.baseRev + 1,
    written: writtenOf(d),
    ...(writer === "athlete_edit" ? { edited: true } : {}),
    ...(moved ? { moved: true } : {}),
  };
}

const writtenOf = (w: DocWorkoutDto): Written => ({ date: w.date, time: w.time, title: w.title, minutes: w.minutes });

/** A new workout went on another day than the coach's, or at a time asked for other than the coach's. */
const movedFrom = (target: Extract<DocWorkoutTarget, { kind: "new" }>, date: string, time: string | null): boolean =>
  date !== target.date || (time ?? null) !== (target.time ?? null);

/** Each cause's words — why, and what to do instead: a reason's are `revisability`'s (spec §3's table, verbatim; a
 * resolved one's why follows its completion state). */
const NOT_EDITABLE_WORDS: Record<NotEditableCause, { why: string | ((state: string) => string); instead: string }> = {
  programme: REVISABILITY_WORDS.programme,
  resolved: REVISABILITY_WORDS.resolved,
  under_way: REVISABILITY_WORDS.under_way,
  rest: REVISABILITY_WORDS.rest,
  race: REVISABILITY_WORDS.race,
  // Revisable: a document workout is changed by revising it — its document sets its length.
  studio: { why: "It's a Studio workout: its document sets its length.", instead: "Revise it with propose_workout's revise target." },
  unknown: { why: "It can't be changed now.", instead: "Read the plan again and propose what still fits." },
};

/** A `not_editable` refusal for `cause`, in its words (a resolved one's why by its completion state, `state`). */
function notEditable(cause: NotEditableCause, state = ""): Omit<Refused, "opId"> {
  const w = NOT_EDITABLE_WORDS[cause];
  return { error: "not_editable", cause, why: typeof w.why === "function" ? w.why(state) : w.why, instead: w.instead };
}

// ── Approve ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApproveInput {
  /** The ops to approve; none named: its workouts and its changes to sessions (`decidedUnnamed`). */
  opIds?: string[];
  /** Who approves (R1: the take-back receipts' `made_by`): a device's `device:<id>`, else the laptop's `session`. Set by the
   * route, never the body. */
  madeBy?: string;
  /** R1: a phone's approve — its answer also says the receipts written and the version left (the laptop's answer is as it
   * was, key for key). Set by the route, never the body. */
  forDevice?: boolean;
  /** Edit before approve: the athlete's version of one op's draft (a new workout's day and time may be theirs). */
  edit?: { opId: string; doc: Record<string, unknown>; date?: string; time?: string | null };
  /**
   * R1.2 (DESIGN-3 W3, §4.2): the day and time a phone's owner chose for the one new workout `opIds` names (the route
   * checks it is one, and a new workout's) — `time` null, any time. Judged as a place's (`approveTimeOf`), and refused as
   * `edit` is: thrown, nothing recorded.
   */
  at?: { date: string; time: string | null };
}

/** The owner's own choice for one op: `edit` (their version of its draft, and perhaps its day and time), or a phone's `at`. */
type Choice = { opId: string; doc?: Record<string, unknown>; date?: string; time?: string | null; at?: true };
const choiceOf = (input: ApproveInput): Choice | undefined =>
  input.edit ?? (input.at && input.opIds?.length === 1 ? { opId: input.opIds[0]!, date: input.at.date, time: input.at.time, at: true } : undefined);

export interface Applied {
  opId: string;
  workout: DocWorkoutDto;
  /** The server's warnings for the day (costs, never blocks). */
  warnings: IssueOut[];
  edited?: true;
  moved?: true;
  /** The watch holds a copy built from an older revision: the athlete may send the new one. */
  watchHasOlder?: true;
}

export interface Refused {
  opId: string;
  error: RefusalCode;
  why: string;
  cause?: NotEditableCause;
  /** What to do instead (`revisability`'s, for a row it refuses): every `not_editable` carries one. */
  instead?: string;
  issues?: IssueOut[];
}

/** An op decided before this request: nothing done. */
export interface Settled {
  opId: string;
  outcome: "applied" | "declined" | "superseded";
  workoutId?: string;
}

/** A whole plan change this request finished (§8 §5), with the applier's one line ("Added “10K build” with 8 sessions"). */
export interface Planned {
  opId: string;
  summary: string;
}

/** A change applied by this request (Task 8b): the session, and how it stood before. */
export interface Changed {
  opId: string;
  /** The change as the coach asked for it (a swap's "swap": the new shape §5). */
  change: ChangeVerb;
  workoutId: string;
  before: PlanBefore;
}

export interface ApproveAnswer {
  status: DesignProposalStatus;
  applied: Applied[];
  /** The changes to sessions already on the plan this request applied. */
  changed: Changed[];
  refused: Refused[];
  settled: Settled[];
  /** The ops this request had no room for: ask again with these. */
  remaining: string[];
  /** A watch job a change queued waits for the client to drain it (`POST /api/coach/drain`), as the thread's approve says. */
  coachDrain?: true;
  /** The whole plan changes this request finished (§8 §5). Present only when there are some. */
  planned?: Planned[];
  /** The corrections to imported data it applied (import trail phase 3): each its line. */
  corrected?: Planned[];
  /** The changes to the athlete's objectives it applied (audit fixes, E6): each its line, before → after. */
  objectives?: Planned[];
  /** The changes to the moves in rotation this request applied (Task 18), each in one line. Present only when there are
   * some. */
  pinned?: Planned[];
  /** Changes another approve is applying (its claim within APPLYING_STALE_MS): never applied twice — the route answers 409
   * `in_flight` when nothing else was named. Present only when there are some. */
  inFlight?: string[];
  /** A request naming no ops: the ops still open that it left because only their name approves them (`decidedUnnamed`).
   * Present only when there are some, so `ok: true` with nothing done says why. */
  notNamed?: string[];
  /** R1: the take-back receipt each op this request applied wrote in its own batch (a new or revised workout, a move, a
   * skip). Present only when there are some. */
  receipts?: Array<{ opId: string; receiptId: string }>;
  /** R1: the proposal's version as this request left it (design-version.ts): what the next round's approve names. */
  version?: string;
  /** R1.7 (m1): the plan changes whose card's dates read otherwise now, each with the lines the card shows now: nothing of
   * them was applied, and each is still the athlete's to approve. Present only when there are some. */
  refreshed?: Array<{ opId: string; lines: string[] }>;
}

/** The ops `ids` names, in the proposal's order; every id must be one of its ops. */
function chosen<T extends AnyDesignedOp>(ops: readonly T[], ids: readonly string[] | undefined): T[] {
  if (!ids) return [...ops];
  const known = new Set(ops.map(opIdOf));
  const unknown = [...new Set(ids)].filter((id) => !known.has(id));
  if (unknown.length > 0) throw new UnknownOpError(unknown);
  const wanted = new Set(ids);
  return ops.filter((o) => wanted.has(opIdOf(o)));
}

/**
 * What a request naming no ops reaches: the workouts and the changes to sessions, the two kinds the whole-suggestion card
 * draws (packages/ui `ProposalCard`, which names its ops whenever any other kind sits beside them). An allow-list: a whole
 * plan, a programme change, a plan change, the moves in rotation, a correction, an objective and any kind added later are
 * approved only by name, so a client that never drew one can't approve it by leaving the body empty.
 */
const decidedUnnamed = (op: unknown): boolean => isDocWorkoutOp(op) || isPlanAdjustOp(op);

/**
 * Of the ops `ids` names (none: all `decidedUnnamed`): those applied already (`settled`), those declined or superseded (`declined`:
 * settled as they were, unless the plan read finds their workout), and those still to decide (`todo`). A proposal decided whole has nothing to decide;
 * one no longer the athlete's (expired, superseded, never shown) is `NotOpenError`.
 */
function decidable(p: DesignProposalRow, ids: readonly string[] | undefined, o: { repair?: boolean; workoutsOnly?: boolean } = {}) {
  const open = OPEN_TO_ATHLETE.includes(p.status);
  // A proposal a newer plan superseded whole is opened only to repair it: an op whose workout an approve in flight made
  // as the supersede landed is recorded applied (approveDesignOps); nothing else of it changes.
  const repairable = o.repair === true && p.status === "superseded";
  if (!open && !DECIDED.includes(p.status) && !repairable) throw new NotOpenError(p.status);
  const ops = allDesignedOps(p.ops);
  const settled: Settled[] = [];
  const declined: AnyDesignedOp[] = [];
  const todo: AnyDesignedOp[] = [];
  // Edit before approve names a designed workout: a change has no draft. Every kind with a card of its own is decided only
  // when named: an approve or decline naming nothing (the whole-suggestion card's tap) reaches only what that card draws.
  const pool = o.workoutsOnly ? ops.filter(isDocWorkoutOp) : ids ? ops : ops.filter(decidedUnnamed);
  for (const op of chosen(pool, ids)) {
    const o = op.outcome;
    if (o?.status === "applied") settled.push({ opId: opIdOf(op), outcome: "applied", ...("workoutId" in o ? { workoutId: o.workoutId } : {}) });
    else if (o?.status === "declined" || o?.status === "superseded") declined.push(op);
    else if (open) todo.push(op);
  }
  return { ops, settled, declined, todo };
}

/**
 * THE ROW A CHANGE WRITES IS THE ONE THE APPROVE READ (the applier's `guards`): its day, time, name, kind, lengths, state
 * and content state, null-safe, as `readPlan` read them — and still on the plan. A hand move, a Start, a save or a match
 * landing between the read and the write leaves the session as it is; the change is refused in what it finds
 * (`lostRefusal`). The time is held whether or not it was asked for: a move naming no time writes the time the applier read
 * (`op.toTime ?? w.effectiveTime`), so without the hold a time another writer set after that read would be overwritten, and
 * a time changed since the approve's read is a change to the session like any other.
 */
function unchangedSince(row: RowState): SQL {
  const pw = plannedWorkouts;
  const r = row.raw;
  const is = (col: AnyColumn, v: unknown) => sql`${col} is ${v as string | number | null}`;
  return and(
    is(pw.effectiveDate, r.date),
    is(pw.effectiveTime, r.time),
    is(pw.title, r.title),
    is(pw.category, r.category),
    is(pw.qualitySubtype, r.subtype),
    is(pw.sourceEstimatedDurationSeconds, r.sourceSeconds),
    is(pw.fallbackEstimatedDurationSeconds, r.seconds),
    is(pw.completionState, r.completion),
    is(pw.contentState, r.content),
    isNull(pw.archivedAt),
  )!;
}

/**
 * An applier's shortfall the session as it now is explains (`lostRefusal`): its guarded write lost, or its own read found the
 * session done, skipped, missed or gone ("a session it moves has already been done, …", `NOT_ACTIONABLE`).
 */
const saysNow = (missed: string | undefined): boolean =>
  missed === GUARD_LOST || (missed !== undefined && [NOT_ACTIONABLE.gone, NOT_ACTIONABLE.done, NOT_ACTIONABLE.skipped, NOT_ACTIONABLE.missed, NOT_ACTIONABLE.underWay].some((w) => missed.includes(` ${w}`)));

/** A session under way, refused (R-APP-N2): the card stays and says so — and no "instead": the table's is the coach's words. */
const underWayRefusal = (): Omit<Refused, "opId"> => ({ error: "not_editable", cause: "under_way", why: UNDER_WAY_WORDS });

/** Why a change whose guarded write found its session changed since the approve's read was refused: as the row now is. */
function lostRefusal(row: { archivedAt: string | null; completionState: string; contentState: string | null; effectiveDate: string; underWay: unknown } | undefined, today: string): Omit<Refused, "opId"> {
  if (!row || row.archivedAt) return { error: "not_found", why: "It's no longer in the plan." };
  if ((FROZEN_STATES as readonly string[]).includes(row.completionState)) return notEditable("resolved", row.completionState);
  if (underWayNow(row, row.underWay, today)) return underWayRefusal();
  return { error: "changed_since_suggested", why: CHANGED_SINCE_CARD };
}

/** The day an op's new workout goes on (the athlete's, with an edit or `at`); a revision's is its row's. */
const dayOf = (op: DesignedOp, edit: Choice | undefined): string | null =>
  op.target.kind === "new" ? (edit?.opId === opIdOf(op) && edit.date ? edit.date : op.target.date) : null;

/** A session as it stands, for a change's outcome (`before`). */
const beforeOf = (row: RowState): PlanBefore => ({
  date: row.dto.date,
  time: row.dto.time,
  title: humanizeWorkoutTitle(row.dto.title, row.dto.category, row.subtype),
  minutes: row.minutes,
});

/** Why a change is refused when its session is no longer the one its card drew. */
export const CHANGED_SINCE_CARD = "This session was changed after the coach suggested this, so it was left as it is. Ask the coach again.";

/**
 * The session is not the one the card drew (`op.row`, what its "was" says): another day, length, name or kind — or another
 * time, when its time was asked for. A time nobody asked for moves with the day's collision pass, so it says nothing.
 */
function changedSinceCard(op: DesignedPlanOp, row: RowState): boolean {
  const now = beforeOf(row);
  const was = op.row;
  return was.date !== now.date || was.minutes !== now.minutes || was.title !== now.title || was.category !== row.dto.category || (row.pinned && was.time !== now.time);
}

/**
 * Whether the athlete's approval can apply this change today (Task 8b), before the applier runs: refused — by the
 * applier's own rule (`whyNotActionable`), a move to a day gone, a race (never skipped or moved: the thread coach's
 * `never_skip_race`, and `applyMove` refuses a race), a length for a session its build decides (ruling 3-R13) —
 * or `made`, its effect already there (the applier's own re-apply records it done, writing nothing) — or null: apply it.
 * A change an approve claimed and didn't finish (`applying`) is first found made or not (`claimMade`), then judged the
 * same.
 */
function planVerdict(
  op: DesignedPlanOp,
  row: RowState | undefined,
  today: string,
  /** The athlete's clock now: a move to today is held to the lead (the polish round, 1). */
  clock: { date: string; minutes: number },
): { made: PlanBefore; replayFrom: string | null } | { refusal: Omit<Refused, "opId"> } | null {
  const c = op.op;
  // A remove's effect is its row archived (the new shape §5): made, never "not in the plan".
  if (c.kind === "remove" && row?.archived) return { made: claimOf(op)?.before ?? beforeOf(row), replayFrom: null };
  if (!row || row.archived) return { refusal: { error: "not_found", why: "It's no longer in the plan." } };
  const claimed = claimMade(op, row, today);
  if (claimed) return claimed;
  if ((c.kind === "skip" || c.kind === "restore") && effectThere(c, row)) return { made: beforeOf(row), replayFrom: null };
  // A session under way isn't changed out from under the device playing it (R-APP-N2): its card stays, and says why. Its state
  // answers first when that is done with (done, skipped, missed) — so a restore of a skipped session isn't held by a Start.
  if (!(FROZEN_STATES as readonly string[]).includes(row.dto.completionState) && underWayNow({ contentState: row.dto.contentState ?? null, effectiveDate: row.dto.date }, row.underWay, today)) {
    return { refusal: underWayRefusal() };
  }
  // A restore reaches a skipped session (the thread coach's rule), its day not yet gone; any other change a session
  // still to come (the applier's own rule).
  const why =
    c.kind === "restore"
      ? row.dto.completionState !== "skipped"
        ? `is ${row.dto.completionState}`
        : row.dto.date < today
          ? NOT_ACTIONABLE.past
          : undefined
      : whyNotActionable({ archivedAt: null, completionState: row.dto.completionState, effectiveDate: row.dto.date }, today);
  if (why !== undefined) {
    // The applier's words as `revisability`'s reasons: done, skipped or missed is resolved (in its state's words); a day
    // gone is past_date; anything else is the applier's own.
    const state =
      why === NOT_ACTIONABLE.done || why === "is completed"
        ? "completed"
        : why === NOT_ACTIONABLE.skipped
          ? "skipped"
          : why === NOT_ACTIONABLE.missed || why === "is missed"
            ? "missed"
            : null;
    if (state) return { refusal: notEditable("resolved", state) };
    return { refusal: why === NOT_ACTIONABLE.past ? { error: "past_date", why: `${dayLabel(row.dto.date)} has passed.` } : notEditable("unknown") };
  }
  if (c.kind === "move" && c.toDate < today) return { refusal: { error: "past_date", why: `${dayLabel(c.toDate)} has passed.` } };
  if (c.kind !== "adjust" && c.kind !== "restore" && row.dto.category === "race") return { refusal: { error: "race", why: "It's the athlete's race: it stays where it is." } };
  // A session its build decides is never re-timed (ruling 3-R13), eased or removed (the new shape §5): a programme's
  // session (`programme`), or a document workout (`studio`: revisable — it is changed by revising it).
  if ((c.kind === "adjust" || c.kind === "ease" || c.kind === "remove") && appAuthoredRow({ origin: row.origin })) {
    return { refusal: notEditable(docOriginRow({ origin: row.origin }) ? "studio" : "programme") };
  }
  if (effectThere(c, row, op.retime)) return { made: beforeOf(row), replayFrom: null };
  // A claim taken over too (owner P7, proposed: refuse): what its dead applier made was found above (`claimMade`, `effectThere`),
  // and anything else that differs from the card was done by another hand since — a hand move made after the fault included.
  if (changedSinceCard(op, row)) return { refusal: { error: "changed_since_suggested", why: CHANGED_SINCE_CARD } };
  // A move to today never lands at a past time (the polish round, 1): its time asked for, or the one it keeps (the
  // applier's own rule, coach-apply.ts), at least the lead after now — else refused, the session left where it is.
  if (c.kind === "move" && c.toDate === today) {
    const late = todayLeadRefusal(c.toTime ?? (row.dto.time || "07:00"), clock);
    if (late) return { refusal: { error: late.error === "no_time_today" ? "no_time_today" : "past_time", why: late.why } };
  }
  return null;
}

/** A change's effect is on the plan: the session skipped, at its new day (and time, when one was asked for), at its
 * length — re-timed by the rule, at the rule's length saying the card's steps (its stage summary) — and since the new
 * shape §5 the eased session in its place (its name and length), off the plan, or back on it. */
function effectThere(c: PlanChange, row: RowState, retime?: PlanAdjustOp["retime"]): boolean {
  switch (c.kind) {
    case "skip":
      return row.dto.completionState === "skipped";
    case "move":
      return row.dto.date === c.toDate && (c.toTime === undefined || row.dto.time === c.toTime);
    case "adjust":
      return retime ? row.minutes === retime.minutes && row.stageSummary === retime.stageSummary : row.minutes === c.durationMinutes;
    case "ease":
      return row.dto.title === c.session.title && row.dto.category === c.session.category && row.minutes === c.session.durationMinutes;
    case "remove":
      return row.archived;
    case "restore":
      return row.dto.completionState === "scheduled" || row.dto.completionState === "planned";
  }
}

/**
 * A claimed change (`applying`) found made — by the approve that claimed it, which then died, threw or lost its last
 * write — on its effect alone, whatever became of the session since (its day passed, done): made, with the claim's
 * `before` (the session as it stood before the applier ran, never as it stands after), and for a skip the day it resolved
 * (`replayFrom`: its garden replay, which the request that made it never put on record; within `today` when the caller
 * knows it — a skip's resolution is its writer's today, so a decline, which reads no preferences, takes it as it is) —
 * or null: not claimed, or not made.
 */
function claimMade(op: DesignedPlanOp, row: RowState | undefined, today: string | null): { made: PlanBefore; replayFrom: string | null } | null {
  const claim = claimOf(op);
  // (An archived row is a remove's effect, and no other change's.)
  if (!claim || !row || (row.archived && op.op.kind !== "remove") || !effectThere(op.op, row, op.retime)) return null;
  const resolved = op.op.kind === "skip" ? row.resolution : null;
  return { made: claim.before, replayFrom: resolved !== null && (today === null || resolved <= today) ? resolved : null };
}

/** The earlier of a day and another (none: the other). */
const earliest = (a: string | null, b: string): string => (a === null || b < a ? b : a);

/** The applier's own shortfall line, as a change's why: "A session it skips has already been done, so …". */
const applierWhy = (missed: string | undefined): string =>
  missed ? `${missed.charAt(0).toUpperCase()}${missed.slice(1)}.` : "The plan refused it.";

/**
 * Approve the chosen ops of a designed proposal (see the module comment). Throws `NotOpenError`, `UnknownOpError`,
 * `ProposalChangedError` — and with `edit`, the Studio's own refusal of the athlete's version. `meter.left`, when given,
 * is set to the declared statements the request left unspent (what the route's calendar step may use).
 */
export async function approveDesignOps(
  db: Db,
  userId: string,
  p: DesignProposalRow,
  input: ApproveInput,
  ctx: DocWorkoutCtx,
  budget: number = REQUEST_BUDGET - APPROVE_FIXED,
  meter?: { left: number },
): Promise<ApproveAnswer> {
  if (meter) meter.left = budget;
  const choice = choiceOf(input);
  const { ops, settled, declined, todo: open } = decidable(p, input.edit ? [input.edit.opId] : input.opIds, { repair: true, workoutsOnly: !!choice });
  // One plan read covers at most PLAN_MAX ops; the rest wait for the next request.
  const inPlan = open.slice(0, PLAN_MAX);
  const overflow = open.slice(PLAN_MAX).map(opIdOf);
  const applied: Applied[] = [];
  const changed: Changed[] = [];
  const refused: Refused[] = [];
  const outcomes = new Map<string, AnyOutcome>();
  const leftOut = input.opIds || input.edit ? [] : ops.filter((o) => !decidedUnnamed(o) && !["applied", "declined", "superseded"].includes(o.outcome?.status ?? "")).map(opIdOf);
  const unnamed = leftOut.length > 0 ? { notNamed: leftOut } : {};
  if (inPlan.length === 0 && declined.length === 0) {
    if (p.status === "superseded") throw new NotOpenError(p.status);
    return { status: p.status as DesignProposalStatus, applied, changed, refused, settled, remaining: overflow, ...unnamed, ...(input.forDevice ? { version: await proposalVersion(p) } : {}) };
  }

  const inHand = [...inPlan, ...declined];
  const workoutsInHand = inHand.filter(isDocWorkoutOp) as DesignedOp[];
  // Only the changes still to do are read: a declined or superseded one is settled as it was decided (fix round, 4).
  const changesInHand = inPlan.filter(isPlanAdjustOp) as DesignedPlanOp[];
  const plan = await readPlan(
    db,
    userId,
    p.id,
    workoutsInHand,
    [...workoutsInHand.flatMap((o) => dayOf(o, choice) ?? []), ...changesInHand.flatMap((c) => (c.op.kind === "move" ? [c.op.toDate] : []))],
    changesInHand,
    // The receipt names every workout of the proposal: its library read here too, while the statement runs anyway.
    allDesignedOps(p.ops).some(isDocWorkoutOp),
  );
  // An op whose workout is there already — a crash, a double tap, an approve that raced a decline or a newer plan — is
  // applied, and made no second time; a declined or superseded op whose workout isn't there stays as it was. A declined
  // or superseded change stays as it was decided.
  const todo: AnyDesignedOp[] = [];
  for (const op of inHand) {
    const was = op.outcome?.status;
    // A whole plan change or a programme change (§8 §5): its chunks are its applier's own to find done (each retried does
    // nothing twice). The moves in rotation (Task 18) too: written again, the same.
    if (isPlanStructureOp(op) || isProgrammeChangeOp(op) || isPlanChangeOp(op) || isMovePinsOp(op) || isImportCorrectionOp(op) || isObjectiveChangeOp(op)) {
      if (was === "declined" || was === "superseded") settled.push({ opId: op.id, outcome: was });
      else todo.push(op);
      continue;
    }
    if (isPlanAdjustOp(op)) {
      if (was === "declined" || was === "superseded") settled.push({ opId: op.id, outcome: was });
      else todo.push(op);
      continue;
    }
    const made = madeOf(op, plan, ctx.now);
    if (made) {
      outcomes.set(opIdOf(op), made);
      applied.push(appliedOf(op, made, plan));
    } else if (was === "declined" || was === "superseded") settled.push({ opId: opIdOf(op), outcome: was });
    else todo.push(op);
  }

  const remaining: string[] = [];
  const inFlight: string[] = [];
  // R1: the ops this request applies go back together (one group); each relies on the ones applied before it.
  const receipts = new ReceiptLog(db, userId, p.id, input.madeBy ?? "session", ctx.prefs.timezone, ctx.now);
  let left = budget;
  /** Nothing has gone yet: the first always goes, so every request moves on. */
  let first = true;
  const added = new Map<string, number>();
  const rowsOn = (day: string | undefined): number => (day ? (plan.days.get(day) ?? 0) + (added.get(day) ?? 0) : 0);

  // THE CHANGES FIRST, through the applier once (Task 8b): a day is as the coach meant it before a workout is placed on it.
  const changes = todo.filter(isPlanAdjustOp) as DesignedPlanOp[];
  const workouts = todo.filter(isDocWorkoutOp) as DesignedOp[];
  const batch: DesignedPlanOp[] = [];
  let full = false;
  /** The earliest day a skip made before (its request died) resolved: its garden replay is put on record now. */
  let madeReplay: string | null = null;
  /** The garden's replay statement is counted: by the batch's fixed part, or once for a made skip's alone. */
  let replayCounted = false;
  for (const [i, c] of changes.entries()) {
    const row = plan.rows.get(c.op.workoutId);
    const verdict = planVerdict(c, row, ctx.today, clockIn(ctx.prefs.timezone, new Date(ctx.now)));
    if (verdict && "made" in verdict) {
      outcomes.set(c.id, { status: "applied", at: ctx.now, workoutId: c.op.workoutId, before: verdict.made });
      changed.push({ opId: c.id, change: changeVerb(c), workoutId: c.op.workoutId, before: verdict.made });
      if (verdict.replayFrom !== null) {
        madeReplay = earliest(madeReplay, verdict.replayFrom);
        if (!replayCounted) left -= 1;
        replayCounted = true;
      }
      continue;
    }
    // Claimed within the window and not yet made: the approve that claimed it is applying it still (the recovery rule).
    const claim = claimOf(c);
    if (claim && claimFresh(claim, ctx.now)) {
      inFlight.push(c.id);
      continue;
    }
    if (verdict) {
      refused.push({ opId: c.id, ...verdict.refusal });
      outcomes.set(c.id, { status: "refused", at: ctx.now, ...verdict.refusal });
      continue;
    }
    // The day whose collision pass the change may move sessions on: a move's new one, a length's or an ease's own.
    const day = c.op.kind === "move" ? c.op.toDate : c.op.kind === "adjust" || c.op.kind === "ease" ? row?.dto.date : undefined;
    const cost = (batch.length === 0 ? PLAN_BATCH_FIXED - (replayCounted ? 1 : 0) : 0) + planOpCostOf(c, rowsOn(day), row);
    if (!first && cost > left) {
      remaining.push(...changes.slice(i).map((x) => x.id));
      full = true;
      break;
    }
    left -= cost;
    first = false;
    replayCounted = true;
    batch.push(c);
    if (c.op.kind === "move") added.set(c.op.toDate, (added.get(c.op.toDate) ?? 0) + 1);
  }
  let coachDrain = false;
  /** The proposal as this request last wrote it: every later write is guarded by it. */
  let current = p;
  let replayFrom = madeReplay;
  if (batch.length > 0) {
    // THE CLAIM (the review's fix round, 1): the batch's changes are written `applying` — with the sessions as they stand,
    // or as a claim before this one found them — under the same guard as every write, BEFORE the applier runs. A decline
    // or a newer plan that lands first wins outright (the claim loses: ProposalChangedError, nothing applied); one that
    // lands after finds them in flight (a decline answers in_flight; the supersede leaves an applying change alone).
    const claimed = new Map<string, PlanBefore>(
      batch.map((c) => [c.id, c.outcome?.status === "applying" ? c.outcome.before : beforeOf(plan.rows.get(c.op.workoutId)!)]),
    );
    const claimOps = withOutcomes(p.ops, new Map([...claimed].map(([id, before]) => [id, { status: "applying" as const, at: ctx.now, before }])));
    const claimStatus = statusOfOps(allDesignedOps(claimOps));
    const resolvedAt = await writeOps(db, userId, p, claimOps, claimStatus, ctx.now);
    current = { ...p, ops: claimOps, status: claimStatus, resolvedAt };
    let res: Awaited<ReturnType<typeof applyOps>>;
    // A move's and a skip's receipt, by session, for its write's own batch (the take-back covers these two of the changes).
    const changeReceipts = new Map<string, AlsoInBatch>();
    for (const c of batch) {
      const row = plan.rows.get(c.op.workoutId);
      if (!row) continue;
      if (c.op.kind === "move") changeReceipts.set(c.op.workoutId, await receipts.insert(c.id, "move", c.op.toDate, { date: row.dto.date, time: row.dto.time }, sql`${sql.raw('"planned_workouts"."effective_date"')} = ${c.op.toDate}`));
      if (c.op.kind === "skip") changeReceipts.set(c.op.workoutId, await receipts.insert(c.id, "skip", row.dto.date, { date: row.dto.date }, sql.raw(`"planned_workouts"."completion_state" = 'skipped'`)));
    }
    try {
      res = await applyOps(db, userId, ctx.prefs, p.id, batch.map((c) => c.op), {
        receipts: changeReceipts,
        // A length the card said the rule re-times (`retime`): the applier re-times it only when it finds the same.
        retimes: new Map(batch.flatMap((c) => (c.op.kind === "adjust" && c.retime ? [[c.op.workoutId, c.retime] as const] : []))),
        ...(ctx.runWire ? { runWire: ctx.runWire } : {}),
        // Each session written only as it was read here (`unchangedSince`).
        guards: new Map(batch.flatMap((c) => {
          const row = plan.rows.get(c.op.workoutId);
          return row ? [[c.op.workoutId, unchangedSince(row)] as const] : [];
        })),
      });
    } catch (e) {
      // THE RELEASE (the recovery rule): the applier threw — a fault it doesn't catch, its own or one of the D1's. The
      // claims go stale at once, under the same guard (one statement, reserved in PLAN_BATCH_FIXED): nothing waits on them,
      // and their `before` is kept — the applier may have made some before it threw — for the next approve to take them
      // over or a decline to re-judge them. A release that loses its guard leaves them to their window.
      await releaseClaims(db, userId, current, claimed, ctx.now).catch(() => undefined);
      throw e;
    }
    // Each change missed by the applier names the session it couldn't change, in order; the rest it applied.
    const missed = [...res.missed];
    const done = (c: DesignedPlanOp) => res.updated.includes(c.op.workoutId) || (c.op.kind === "remove" && res.archived.includes(c.op.workoutId));
    const said = new Map(batch.filter((c) => !done(c)).map((c) => [c.id, missed.shift()] as const));
    // A guarded write that lost, or a session the applier's own read found done, skipped, missed or gone (re-review 2,
    // RR-5: such a session landed at the applier's door): the session as it is now says why — one statement, only then.
    const lost = batch.filter((c) => saysNow(said.get(c.id))).map((c) => c.op.workoutId);
    const lostNow = lost.length > 0 ? await rowsNow(db, userId, lost) : new Map();
    for (const c of batch) {
      // A remove's session is archived by the applier (the new shape §5), every other change's updated.
      if (done(c)) {
        const before = claimed.get(c.id)!;
        outcomes.set(c.id, { status: "applied", at: ctx.now, workoutId: c.op.workoutId, before });
        changed.push({ opId: c.id, change: changeVerb(c), workoutId: c.op.workoutId, before });
        if (changeReceipts.has(c.op.workoutId)) receipts.landed(c.id);
      } else {
        // A re-timed length whose session changed since the card has its own code (review-L minor 5), its words the same.
        const why = said.get(c.id);
        const refusal: Omit<Refused, "opId"> =
          saysNow(why)
            ? lostRefusal(lostNow.get(c.op.workoutId), ctx.today)
            : why === RETIME_CHANGED
              ? { error: "changed_since_suggested", why: applierWhy(why) }
              : { ...notEditable("unknown"), why: applierWhy(why) };
        refused.push({ opId: c.id, ...refusal });
        outcomes.set(c.id, { status: "refused", at: ctx.now, ...refusal });
      }
    }
    if (res.resimFrom) replayFrom = earliest(replayFrom, res.resimFrom);
    // Nothing after the applier may turn an applied change into an error (the thread route's own rule): caught.
    // A move, an ease's convergence, a re-timed length's or a remove's unpush may queue a watch job for the client to drain.
    const queues = (c: DesignedPlanOp) =>
      ((c.op.kind === "move" || c.op.kind === "ease" || (c.op.kind === "adjust" && !!c.retime)) && res.updated.includes(c.op.workoutId)) ||
      (c.op.kind === "remove" && res.archived.includes(c.op.workoutId));
    if (batch.some(queues)) coachDrain = await coachDrainQueued(db, userId).catch(() => false);
  }
  if (replayFrom !== null) await recordReplayFrom(db, userId, replayFrom).catch(() => undefined);

  // THE PLAN CHANGES (§8 §5), after the changes and before the workouts: each a chunk at a time through the thread
  // coach's appliers, its progress kept on its claim.
  const structures = todo.filter(isPlanStructureOp) as DesignedStructureOp[];
  const planned: Planned[] = [];
  // The changes filled the request: the plan changes wait in `remaining` with the workouts — never dropped (review-1 I1).
  if (full) remaining.push(...structures.map((s) => s.id));
  for (const [i, s] of (full ? [] : structures).entries()) {
    const claim = s.outcome?.status === "applying" ? s.outcome : null;
    // Another approve is applying a chunk of it (its claim fresh): never twice at once.
    if (claim && claimFresh(claim, ctx.now)) {
      inFlight.push(s.id);
      continue;
    }
    // Not started, and its first day gone: its sessions would start in the past (its expiry usually comes first).
    if (!claim && s.date < ctx.today) {
      const refusal: Omit<Refused, "opId"> = { error: "past_date", why: `${dayLabel(s.date)} has passed: ask the coach for the plan again.` };
      refused.push({ opId: s.id, ...refusal });
      outcomes.set(s.id, { status: "refused", at: ctx.now, ...refusal });
      continue;
    }
    if (!first && left < PLAN_STRUCTURE_FIXED + STRUCTURAL_MIN_BUDGET) {
      remaining.push(...structures.slice(i).map((x) => x.id));
      full = true;
      break;
    }
    first = false;
    const progress = claim ? claim.progress : null;
    // THE CLAIM, under the same guard as every write, before the applier runs.
    const claimOps = withOutcomes(current.ops, new Map([[s.id, { status: "applying" as const, at: ctx.now, progress }]]));
    const claimStatus = statusOfOps(allDesignedOps(claimOps));
    const claimedAt = await writeOps(db, userId, current, claimOps, claimStatus, ctx.now);
    current = { ...current, ops: claimOps, status: claimStatus, resolvedAt: claimedAt };
    const opIndex = (Array.isArray(p.ops) ? (p.ops as unknown[]) : []).findIndex((o) => isPlanStructureOp(o) && o.id === s.id);
    let res: Awaited<ReturnType<typeof applyStructuralChunk>>;
    try {
      res = await applyStructuralChunk(db, { userId, proposalId: p.id, opIndex, op: s.op, progress, budget: Math.max(0, left - PLAN_STRUCTURE_FIXED), now: new Date(ctx.now), prefs: ctx.prefs });
    } catch (e) {
      // THE RELEASE: stale at once, its progress kept, for the next approve to take over.
      const released = withOutcomes(current.ops, new Map([[s.id, { status: "applying" as const, at: staleAt(ctx.now), progress }]]));
      await writeOps(db, userId, current, released, current.status as DesignProposalStatus, ctx.now).catch(() => undefined);
      throw e;
    }
    left -= PLAN_STRUCTURE_FIXED + res.spent;
    if (res.status === "more") {
      // Released at once: the next approve — the client's, straight after — takes it over where it got to.
      outcomes.set(s.id, { status: "applying", at: staleAt(ctx.now), progress: res.progress });
      remaining.push(...structures.slice(i).map((x) => x.id));
      full = true;
    } else if (res.status === "done") {
      outcomes.set(s.id, { status: "applied", at: ctx.now, summary: res.summary });
      planned.push({ opId: s.id, summary: res.summary });
    } else {
      const refusal: Omit<Refused, "opId"> = { error: "plan_refused", why: res.reason };
      refused.push({ opId: s.id, ...refusal });
      outcomes.set(s.id, { status: "refused", at: ctx.now, ...refusal });
    }
    // Its sessions' watch creates wait for the client to drain them, as the thread's approve says.
    if (res.status !== "refused" && ctx.prefs.corosWritesEnabled) coachDrain = (await coachDrainQueued(db, userId).catch(() => false)) || coachDrain;
    if (full) break;
  }

  // THE PROGRAMME CHANGES (§8 §5), after the plan changes and before the workouts: each its settings written once, then its
  // sessions placed in the room left, its progress kept on its claim.
  const programmes = todo.filter(isProgrammeChangeOp) as DesignedProgrammeOp[];
  if (full) remaining.push(...programmes.map((g) => g.id));
  for (const [i, g] of (full ? [] : programmes).entries()) {
    const claim = g.outcome?.status === "applying" ? g.outcome : null;
    // Another approve is placing it (its claim fresh): never twice at once.
    if (claim && claimFresh(claim, ctx.now)) {
      inFlight.push(g.id);
      continue;
    }
    const progress: ProgrammeProgress = claim ? claim.progress : { written: false, placed: 0, archived: 0 };
    const fixed = PROGRAMME_CHANGE_FIXED + (progress.written ? 0 : PROGRAMME_WRITE_COST);
    if (!first && left < fixed + PROGRAMME_MIN_BUDGET) {
      remaining.push(...programmes.slice(i).map((x) => x.id));
      full = true;
      break;
    }
    first = false;
    // THE CLAIM, under the same guard as every write, before anything of it is written.
    const claimOps = withOutcomes(current.ops, new Map([[g.id, { status: "applying" as const, at: ctx.now, progress }]]));
    const claimStatus = statusOfOps(allDesignedOps(claimOps));
    const claimedAt = await writeOps(db, userId, current, claimOps, claimStatus, ctx.now);
    current = { ...current, ops: claimOps, status: claimStatus, resolvedAt: claimedAt };
    let res: Awaited<ReturnType<typeof applyProgrammeChunk>>;
    try {
      res = await applyProgrammeChunk(db, userId, g, progress, Math.max(0, left - fixed), ctx);
    } catch (e) {
      // THE RELEASE: stale at once, its progress kept, for the next approve to take over.
      const released = withOutcomes(current.ops, new Map([[g.id, { status: "applying" as const, at: staleAt(ctx.now), progress }]]));
      await writeOps(db, userId, current, released, current.status as DesignProposalStatus, ctx.now).catch(() => undefined);
      throw e;
    }
    left -= fixed + res.spent;
    if (res.status === "more") {
      // Released at once: the next approve — the client's, straight after — takes it over where it got to.
      outcomes.set(g.id, { status: "applying", at: staleAt(ctx.now), progress: res.progress });
      remaining.push(...programmes.slice(i).map((x) => x.id));
      full = true;
    } else if (res.status === "done") {
      outcomes.set(g.id, { status: "applied", at: ctx.now, placed: res.progress.placed, archived: res.progress.archived });
      planned.push({ opId: g.id, summary: programmeDoneLine(g, res.progress) });
    } else {
      const refusal: Omit<Refused, "opId"> = { error: "stale", why: res.reason };
      refused.push({ opId: g.id, ...refusal });
      outcomes.set(g.id, { status: "refused", at: ctx.now, ...refusal });
    }
    if (full) break;
  }

  // THE PLAN CHANGES (plans with a purpose), after the programme changes and before the workouts: each one short write
  // through the route's own function, never claimed — made twice it writes once.
  const planChanges = todo.filter(isPlanChangeOp) as DesignedPlanChangeOp[];
  if (full) remaining.push(...planChanges.map((g) => g.id));
  // R1.7 (m1): the plan changes whose card's dates read otherwise now: their new lines, written with the outcomes, none applied.
  const refreshedOps = new Map<string, { lines: string[]; preview: string[] }>();
  // A plan change beside a whole plan (one card, never two) is applied only once that plan has fully applied: it rewrites the
  // brief or ending FOR the new phase. While the plan is still being added it waits for the pass that finishes it; a plan
  // refused, declined or replaced refuses it too, nothing written.
  const structureOps = allDesignedOps(p.ops).filter(isPlanStructureOp) as DesignedStructureOp[];
  const structureStatus = (s: DesignedStructureOp) => outcomes.get(s.id)?.status ?? s.outcome?.status;
  for (const [i, g] of (full ? [] : planChanges).entries()) {
    const waitingOn = structureOps.find((s) => structureStatus(s) !== "applied");
    if (waitingOn) {
      const was = structureStatus(waitingOn);
      // (Past this request's PLAN_MAX, the plan comes in a later one: `overflow`.)
      if (remaining.includes(waitingOn.id) || overflow.includes(waitingOn.id)) remaining.push(g.id);
      else if (inFlight.includes(waitingOn.id)) inFlight.push(g.id);
      else {
        const why = was === "refused" || was === "declined" || was === "superseded" ? PLAN_NOT_ADDED : PLAN_NOT_YET_ADDED;
        const refusal: Omit<Refused, "opId"> = { error: "plan_refused", why };
        refused.push({ opId: g.id, ...refusal });
        outcomes.set(g.id, { status: "refused", at: ctx.now, ...refusal });
      }
      continue;
    }
    // A change to the pause or (R1.6) to a course's schedule is placed in this request: whatever this write changed, so a
    // retried approve still places, and a pass that has placed writes nothing more.
    const moves = Object.keys(g.change).filter((k) => k === "time" || (PLACING_FIELDS as readonly string[]).includes(k));
    // R1.7 (m1): a card that says where a course's dates fall has them built again first.
    const dated = Object.keys(g.change).some((k) => (PREVIEW_FIELDS as readonly string[]).includes(k));
    const checkCost = dated ? PLAN_PREVIEW_COST : 0;
    if (!first && (moves.length > 0 ? PLAN_PAUSE_COST : PLAN_CHANGE_COST) + checkCost > left) {
      remaining.push(...planChanges.slice(i).map((x) => x.id));
      full = true;
      break;
    }
    first = false;
    left -= PLAN_CHANGE_COST + checkCost;
    const res = await applyPlanChange(db, userId, g, ctx, { dated });
    if (res.status === "refreshed") {
      refreshedOps.set(g.id, { lines: res.lines, preview: res.preview });
      continue;
    }
    if (res.status === "applied") {
      if (moves.length > 0) left -= await placeAfterPlanChange(db, userId, g.planId, moves, ctx.today, ctx.prefs, ctx.now, left);
      outcomes.set(g.id, { status: "applied", at: ctx.now, changed: res.changed });
      planned.push({ opId: g.id, summary: g.summary });
    } else {
      const refusal: Omit<Refused, "opId"> = { error: res.error, why: res.why };
      refused.push({ opId: g.id, ...refusal });
      outcomes.set(g.id, { status: "refused", at: ctx.now, ...refusal });
    }
  }

  // THE CHANGES TO THE ATHLETE'S OBJECTIVES (audit fixes, E6), after the programme changes: ONLY here, on the athlete's
  // tap (principles §2.8). Claimed together (one write), their objectives read together (one statement), then each in ONE
  // atomic write gated on the value the coach read and on its claim, the state change last (`runAtomicallyClaim`) —
  // refused `stale` when the athlete changed it since, recorded applied with nothing written when it is already so.
  const goalOps = todo.filter(isObjectiveChangeOp) as DesignedObjectiveOp[];
  if (full) remaining.push(...goalOps.map((g) => g.id));
  const goalBatch: DesignedObjectiveOp[] = [];
  for (const [i, g] of (full ? [] : goalOps).entries()) {
    const claim = g.outcome?.status === "applying" ? g.outcome : null;
    if (claim && claimFresh(claim, ctx.now)) {
      inFlight.push(g.id);
      continue;
    }
    const cost = (goalBatch.length === 0 ? OBJECTIVE_CHANGES_FIXED : 0) + objectiveChangeCostOf(g);
    if (!first && cost > left) {
      remaining.push(...goalOps.slice(i).filter((x) => !inFlight.includes(x.id)).map((x) => x.id));
      full = true;
      break;
    }
    first = false;
    left -= cost;
    goalBatch.push(g);
  }
  const goalsChanged: Planned[] = [];
  if (goalBatch.length > 0) {
    const claimOps = withOutcomes(current.ops, new Map(goalBatch.map((g) => [g.id, { status: "applying" as const, at: ctx.now }])));
    const claimStatus = statusOfOps(allDesignedOps(claimOps));
    const claimedAt = await writeOps(db, userId, current, claimOps, claimStatus, ctx.now);
    current = { ...current, ops: claimOps, status: claimStatus, resolvedAt: claimedAt };
    const [states] = (await db.all(objectivesReadSql(userId, goalBatch))) as Array<Record<string, unknown>>;
    for (const [i, g] of goalBatch.entries()) {
      const asRead = claimHeld(userId, current.id, current.status, g.id, ctx.now);
      const verdict = judgeObjectiveChange(db, userId, g, objectiveStateOf(states?.[`s${i}`]), { now: ctx.now, asRead });
      if (verdict.status === "made") {
        outcomes.set(g.id, { status: "applied", at: ctx.now });
        goalsChanged.push({ opId: g.id, summary: g.line });
      } else if (verdict.status === "refused") {
        refused.push({ opId: g.id, error: verdict.error, why: verdict.why });
        outcomes.set(g.id, { status: "refused", at: ctx.now, error: verdict.error, why: verdict.why });
      } else if ((await runAtomicallyClaim(db, verdict.statements)) > 0) {
        outcomes.set(g.id, { status: "applied", at: ctx.now });
        goalsChanged.push({ opId: g.id, summary: g.line });
      } else {
        refused.push({ opId: g.id, error: "stale", why: STALE_OBJECTIVE_WHY });
        outcomes.set(g.id, { status: "refused", at: ctx.now, error: "stale", why: STALE_OBJECTIVE_WHY });
      }
    }
  }

  // THE CORRECTIONS TO IMPORTED DATA (import trail phase 3, §8.4), after the programme changes and before the pins: a
  // move's corrected dose is its record's before its pins are written. Claimed together (one write), their targets read
  // together (one statement), then each in ONE atomic write — its row and its trail events gated on the value it
  // corrects still being what the coach read, the state change last (`runAtomicallyClaim`) — refused `stale` when it
  // changed since, recorded applied with nothing written when it is already so.
  const fixOps = todo.filter(isImportCorrectionOp) as DesignedCorrectionOp[];
  if (full) remaining.push(...fixOps.map((g) => g.id));
  const fixBatch: DesignedCorrectionOp[] = [];
  for (const [i, g] of (full ? [] : fixOps).entries()) {
    const claim = g.outcome?.status === "applying" ? g.outcome : null;
    if (claim && claimFresh(claim, ctx.now)) {
      inFlight.push(g.id);
      continue;
    }
    const cost = (fixBatch.length === 0 ? CORRECTIONS_FIXED : 0) + correctionCostOf(g);
    if ((!first && cost > left) || fixBatch.length >= CORRECTIONS_PER_REQUEST) {
      remaining.push(...fixOps.slice(i).filter((x) => !inFlight.includes(x.id)).map((x) => x.id));
      full = true;
      break;
    }
    first = false;
    left -= cost;
    fixBatch.push(g);
  }
  const corrected: Planned[] = [];
  if (fixBatch.length > 0) {
    const claimOps = withOutcomes(current.ops, new Map(fixBatch.map((g) => [g.id, { status: "applying" as const, at: ctx.now }])));
    const claimStatus = statusOfOps(allDesignedOps(claimOps));
    const claimedAt = await writeOps(db, userId, current, claimOps, claimStatus, ctx.now);
    current = { ...current, ops: claimOps, status: claimStatus, resolvedAt: claimedAt };
    const [states] = (await db.all(correctionsReadSql(userId, fixBatch, ctx.today))) as Array<Record<string, unknown>>;
    let touchedLibrary = false;
    for (const [i, g] of fixBatch.entries()) {
      // Each statement gated on its own claim, still held (the controller's fix pass, B): `claimHeld`.
      const asRead = claimHeld(userId, current.id, current.status, g.id, ctx.now);
      const verdict = judgeCorrection(db, userId, g, correctionStateOf(states?.[`s${i}`]), { proposalId: p.id, runId: p.id.startsWith("dp-") ? p.id.slice(3) : null, now: ctx.now, asRead, today: ctx.today });
      if (verdict.status === "made") {
        outcomes.set(g.id, { status: "applied", at: ctx.now });
        corrected.push({ opId: g.id, summary: g.line });
      } else if (verdict.status === "refused") {
        refused.push({ opId: g.id, error: verdict.error, why: verdict.why });
        outcomes.set(g.id, { status: "refused", at: ctx.now, error: verdict.error, why: verdict.why });
      } else if ((await runAtomicallyClaim(db, verdict.statements)) > 0) {
        if (verdict.touches === "library") touchedLibrary = true;
        outcomes.set(g.id, { status: "applied", at: ctx.now, ...(verdict.lines.length ? { lines: verdict.lines } : {}) });
        corrected.push({ opId: g.id, summary: g.line });
      } else {
        refused.push({ opId: g.id, error: "stale", why: "It was changed since the coach suggested this — ask again." });
        outcomes.set(g.id, { status: "refused", at: ctx.now, error: "stale", why: "It was changed since the coach suggested this — ask again." });
      }
    }
    // A corrected move or match is the account's library: a later read in this request reads it again.
    if (touchedLibrary) forgetAccountLibrary(db, userId);
  }

  // THE MOVES IN ROTATION (Task 18), after the programme changes and before the workouts: a workout's engine build in this
  // request reads the pins as they now are.
  const pinsOps = todo.filter(isMovePinsOp) as DesignedPinsOp[];
  const pinned: Planned[] = [];
  if (full) remaining.push(...pinsOps.map((g) => g.id));
  for (const [i, g] of (full ? [] : pinsOps).entries()) {
    const claim = g.outcome?.status === "applying" ? g.outcome : null;
    // Another approve is writing it (its claim fresh): never twice at once. Past the window, taken over.
    if (claim && claimFresh(claim, ctx.now)) {
      inFlight.push(g.id);
      continue;
    }
    const cost = movePinsCostOf(g);
    if (!first && cost > left) {
      remaining.push(...pinsOps.slice(i).map((x) => x.id));
      full = true;
      break;
    }
    first = false;
    left -= cost;
    // THE CLAIM, under the same guard as every write, before anything of it is written: a decline from here is in flight.
    const claimOps = withOutcomes(current.ops, new Map([[g.id, { status: "applying" as const, at: ctx.now }]]));
    const claimStatus = statusOfOps(allDesignedOps(claimOps));
    const claimedAt = await writeOps(db, userId, current, claimOps, claimStatus, ctx.now);
    current = { ...current, ops: claimOps, status: claimStatus, resolvedAt: claimedAt };
    // A line's dose that a correction of this suggestion was to set, and that hasn't landed (refused, declined, replaced,
    // or not approved yet): the trail's approved line states none (final review I1).
    const unlanded = new Set(
      (allDesignedOps(current.ops).filter(isImportCorrectionOp) as DesignedCorrectionOp[])
        .filter((f) => f.target === "move" && f.field === "dose" && (outcomes.get(f.id) ?? f.outcome)?.status !== "applied")
        .map((f) => f.targetId),
    );
    const outcome = await applyMovePins(db, userId, g, current, ctx.now, unlanded);
    outcomes.set(g.id, outcome);
    if (outcome.status === "applied") pinned.push({ opId: g.id, summary: pinsDoneLine(outcome) });
    else refused.push({ opId: g.id, error: outcome.error, why: outcome.why });
  }

  for (const [i, op] of (full ? [] : workouts).entries()) {
    const opId = opIdOf(op);
    const day = dayOf(op, choice) ?? (op.target.kind === "revise" ? plan.rows.get(op.target.workoutId)?.dto.date : undefined);
    const cost = opCostOf(op, rowsOn(day), choice);
    // The first always goes: every request moves on.
    if (!first && cost > left) {
      remaining.push(...workouts.slice(i).map(opIdOf));
      break;
    }
    first = false;
    left -= cost;
    const result = await applyOp(db, userId, p.id, op, choice, ctx, plan, receipts);
    if ("refusal" in result) {
      // Edit before approve answers as a Studio save does: the athlete's version is refused, nothing recorded — and so
      // is a phone's chosen time (R1.2), as a place's: the owner chooses again.
      if (choice) throw result.error;
      refused.push({ opId, ...result.refusal });
      outcomes.set(opId, { status: "refused", at: ctx.now, ...result.refusal });
    } else {
      applied.push({ opId, ...result.applied });
      if (!result.unreceipted) receipts.landed(opId);
      // A designed run's watch create waits for the client to drain it, as a change's watch job does.
      if (result.queued) coachDrain = true;
      if (op.target.kind === "new") added.set(result.applied.workout.date, (added.get(result.applied.workout.date) ?? 0) + 1);
      outcomes.set(opId, {
        status: "applied",
        at: ctx.now,
        workoutId: result.applied.workout.id,
        rev: result.applied.workout.docRev,
        written: writtenOf(result.applied.workout),
        ...(result.applied.edited ? { edited: true } : {}),
        ...(result.applied.moved ? { moved: true } : {}),
      });
    }
  }
  if (full) remaining.push(...workouts.map(opIdOf));
  remaining.push(...overflow);
  // The first op always goes, so `left` can fall below nothing: no room then.
  if (meter) meter.left = Math.max(0, left);
  const drain = {
    ...(input.forDevice && receipts.written.length > 0 ? { receipts: receipts.written } : {}),
    ...(coachDrain ? { coachDrain: true as const } : {}),
    ...(planned.length > 0 ? { planned } : {}),
    ...(corrected.length > 0 ? { corrected } : {}),
    ...(goalsChanged.length > 0 ? { objectives: goalsChanged } : {}),
    ...(pinned.length > 0 ? { pinned } : {}),
    ...(inFlight.length > 0 ? { inFlight } : {}),
    ...(refreshedOps.size > 0 ? { refreshed: [...refreshedOps].map(([opId, r]) => ({ opId, lines: r.lines })) } : {}),
    ...unnamed,
  };
  if (outcomes.size === 0 && refreshedOps.size === 0) {
    // A superseded proposal with nothing to repair is no longer the athlete's.
    if (p.status === "superseded") throw new NotOpenError(p.status);
    return { status: p.status as DesignProposalStatus, applied, changed, refused, settled, remaining, ...drain, ...(input.forDevice ? { version: await proposalVersion(current) } : {}) };
  }

  const next = withOutcomes(withCardLines(current.ops, refreshedOps), outcomes);
  const status = statusOfOps(allDesignedOps(next));
  await writeOps(db, userId, current, next, status, ctx.now);

  // One receipt once nothing of the request remains — nor of another applying it (a change in flight: the approve that
  // finishes it writes it) — when it changed something the thread has not been told.
  const news = applied.length > 0 || changed.length > 0 || planned.length > 0 || pinned.length > 0 || corrected.length > 0 || goalsChanged.length > 0 || refused.some((r) => {
    const before = ops.find((o) => opIdOf(o) === r.opId)?.outcome;
    return before?.status !== "refused" || before.error !== r.error;
  });
  if (remaining.length === 0 && inFlight.length === 0 && news && allDesignedOps(next).some((o) => o.outcome?.status === "applied")) {
    // Its minutes in the account's library, which `readPlan` read for a proposal with workouts (none here without one).
    const library = allDesignedOps(next).some(isDocWorkoutOp) ? (await loadAccountLibrary(db, userId)).all : EXERCISES;
    await receipt(db, userId, approvedReceipt(p.title, allDesignedOps(next), library), p.id).catch((e: unknown) =>
      console.error(JSON.stringify({ level: "error", msg: "design approve: applied, but the receipt failed", proposal: p.id, error: e instanceof Error ? e.message : "unknown" })),
    );
  }
  return { status, applied, changed, refused, settled, remaining, ...drain, ...(input.forDevice ? { version: await proposalVersion({ status, ops: next }) } : {}) };
}

/** "Tue · Thu · 2 a week · 30 min — 6 sessions placed again": a programme change done, for the answer and the receipt. */
export function programmeDoneLine(g: Pick<ProgrammeChangeOp, "summary">, p: Pick<ProgrammeProgress, "placed" | "archived">): string {
  const moved = Math.max(p.placed, p.archived);
  return moved > 0 ? `${g.summary} — ${moved} session${moved === 1 ? "" : "s"} placed again` : g.summary;
}

/**
 * One request's part of a programme change (§8 §5): the first time, its settings checked against what they were when it
 * was proposed — any moved since (to neither that nor the change: the athlete's own save; care as a set) refuses it, as
 * does its programme gone or retired — and written (`updateProgram`, as the sheet's save); then a pass of its placing
 * within `budget` (`placeSlotsWithin`: the first step always runs). A write found made (its request died before its
 * outcome was) is written again, the same. The check and the write are the caller's to count (PROGRAMME_WRITE_COST, in
 * its fixed part: review-1 found them counted twice); `spent` is the pass's declared statements, an upper bound.
 */
async function applyProgrammeChunk(
  db: Db,
  userId: string,
  g: ProgrammeChangeOp,
  progress: ProgrammeProgress,
  budget: number,
  ctx: DocWorkoutCtx,
): Promise<{ status: "more"; progress: ProgrammeProgress; spent: number } | { status: "done"; progress: ProgrammeProgress; spent: number } | { status: "refused"; reason: string; spent: number }> {
  if (!progress.written) {
    const [row] = await db
      .select({ kind: programs.kind, status: programs.status, config: programs.config, name: programs.name })
      .from(programs)
      .where(and(eq(programs.id, g.programId), eq(programs.userId, userId)))
      .limit(1);
    if (!row || row.kind !== "adaptive") return { status: "refused", reason: "That programme isn't there any more.", spent: 0 };
    if (row.status !== "active") return { status: "refused", reason: `${row.name} is retired.`, spent: 0 };
    const now = adaptiveConfigSchema.parse(row.config);
    const keys = Object.keys(g.change) as (keyof ProgrammeSettings)[];
    const moved = keys.filter((k) => !sameSetting(k, now[k], g.base[k]) && !sameSetting(k, now[k], g.change[k]));
    if (moved.length > 0) return { status: "refused", reason: "Its settings were changed since this was suggested: ask the coach again.", spent: 0 };
    await updateProgram(db, userId, g.programId, { config: g.change }, ctx.now);
  }
  const placed = await placeSlotsWithin(db, userId, g.programId, ctx.today, ctx.prefs, ctx.now, budget);
  const next: ProgrammeProgress = { written: true, placed: progress.placed + placed.placed.length, archived: progress.archived + placed.archived.length };
  return placed.more ? { status: "more", progress: next, spent: placed.spent } : { status: "done", progress: next, spent: placed.spent };
}

/**
 * A plan change (plans with a purpose), applied: the plan's fields as they stand are checked against what they were when it
 * was proposed — any moved since to neither that nor the change (the athlete's own edit) refuses it `stale`, in the words
 * a programme change uses, as does its plan gone or archived — then written through `applyPlanPatch`, the function
 * `PATCH /api/plans/:id` calls: one write and one version, or the plan's own refusal (`plan_refused`: a pause that has
 * gone by). Fields already as the change has them are not stale: an approve retried after its request died writes nothing
 * more. Its cost is PLAN_CHANGE_COST.
 */
async function applyPlanChange(
  db: Db,
  userId: string,
  g: PlanChangeOp,
  ctx: DocWorkoutCtx,
  o: { dated?: boolean } = {},
): Promise<
  | { status: "applied"; changed: string[] }
  | { status: "refused"; error: "stale" | "plan_refused" | "restore_in_progress"; why: string }
  | { status: "refreshed"; lines: string[]; preview: string[] }
> {
  const gone = { status: "refused", error: "stale", why: "That plan isn't there any more." } as const;
  const [row] = await db
    .select({
      kind: programs.kind, disciplines: programs.disciplines, purpose: programs.purpose, brief: programs.brief, onEnd: programs.onEnd, pausedUntil: programs.pausedUntil,
      objectiveIds: programs.objectiveIds, config: programs.config, archivedAt: programs.archivedAt,
      // R1.7 (m1): what the card's dates are built again from, in the same statement.
      name: programs.name, status: programs.status, ...anchorFactColumns(ctx.today),
    })
    .from(programs)
    .where(and(eq(programs.id, g.planId), eq(programs.userId, userId)))
    .limit(1);
  if (!row || row.archivedAt !== null) return gone;
  const now = planFieldsOfRow(row);
  const keys = Object.keys(g.change) as (keyof PlanChangeFields)[];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (keys.some((k) => !same(now[k], g.base[k]) && !same(now[k], g.change[k]))) {
    return { status: "refused", error: "stale", why: "Its settings were changed since this was suggested: ask the coach again." };
  }
  // R1.7 (m1): the card's dates, built again as the approve would leave them; read otherwise, the card takes them, nothing applied.
  if (o.dated && row.kind === "course") {
    const fresh = await cardDatesNow(db, userId, { ...row, id: g.planId }, g, ctx);
    const shown = g.preview ?? g.lines.filter(isDateLine);
    if (fresh && !same(fresh, shown)) {
      const settingLines = g.preview ? g.lines.slice(0, g.lines.length - g.preview.length) : g.lines.filter((l) => !isDateLine(l));
      return { status: "refreshed", lines: [...settingLines, ...fresh], preview: fresh };
    }
  }
  const res = await applyPlanPatch(db, userId, g.planId, g.change, ctx.now, ctx.today);
  if (res.ok) return { status: "applied", changed: res.changed };
  if (res.error === "not_found") return gone;
  if (res.error === "restore_in_progress") return { status: "refused", error: "restore_in_progress", why: "The athlete's account is being restored right now — try again once it is done." };
  return { status: "refused", error: "plan_refused", why: res.issues[0]?.message ?? "The plan refused it." };
}

/**
 * A card's line about a course's dates, by its words (R1.7, m1): for a card stored before R1.7, which kept no `preview` — its
 * Next line (never "Next session eased"), a held-back line, a count of more, its Comes off (R1.6's words) or Taken off line.
 */
const isDateLine = (l: string): boolean => (/^Next /.test(l) && !/^Next session (not )?eased$/.test(l)) || /^(Not |Comes off: |Taken off: )/.test(l) || /^\+\d+ more$/.test(l);

/**
 * A course plan change's card dates as they would read now (R1.7, m1): the plan's settings as it stands with the change applied
 * (`courseConfigWith`, the approve's own merge, so a rhythm counts from where the approve would count it), placement's preview
 * and the race's name; null when the settings don't merge (the approve's own write then says why).
 */
async function cardDatesNow(
  db: Db,
  userId: string,
  row: { id: string; name: string; status: string; disciplines: unknown; pausedUntil: string | null; config: unknown; lastDone: string | null; toCome: number },
  g: PlanChangeOp,
  ctx: DocWorkoutCtx,
): Promise<string[] | null> {
  const merged = courseConfigWith(row.config, g.change as Parameters<typeof courseConfigWith>[1], ctx.today, { lastDone: row.lastDone, toCome: Number(row.toCome) === 1 });
  const config = merged.ok ? courseConfigSchema.safeParse(merged.config) : null;
  if (!config?.success) return null;
  const disciplines = Array.isArray(row.disciplines) ? row.disciplines.filter((d): d is string => typeof d === "string") : [];
  const pausedUntil = g.change.pausedUntil === undefined ? row.pausedUntil : g.change.pausedUntil;
  const raceName = await readRaceName(db, userId);
  return (await coursePreview(db, userId, { id: row.id, name: row.name, status: row.status, disciplines, pausedUntil }, config.data, { today: ctx.today, prefs: ctx.prefs, now: ctx.now, raceName })).lines;
}

/** The ops with each refreshed plan change's card lines put in (R1.7, m1): its lines and its preview, nothing else. */
function withCardLines(ops: unknown, refreshed: ReadonlyMap<string, { lines: string[]; preview: string[] }>): unknown {
  if (refreshed.size === 0) return ops;
  return (Array.isArray(ops) ? ops : []).map((o) => {
    const r = isPlanChangeOp(o) ? refreshed.get(o.id) : undefined;
    return r ? { ...(o as PlanChangeOp), lines: r.lines, preview: r.preview } : o;
  });
}

/** "2 moves in your programme's pool, 1 taken out": the pins done, for the answer and the receipt — counted. A pin puts a
 * move in the pool the engine plans from (a core lift stays; other moves become eligible): it schedules nothing. */
export function pinsDoneLine(o: Pick<Extract<MovePinsOutcome, { status: "applied" }>, "pinned" | "unpinned">): string {
  const parts = [
    ...(o.pinned.length > 0 ? [`${o.pinned.length} move${o.pinned.length === 1 ? "" : "s"} in your programme's pool`] : []),
    ...(o.unpinned.length > 0 ? [`${o.unpinned.length} taken out`] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : "pool unchanged";
}

/**
 * The moves in rotation, applied (see the module comment): one read — the account's library (`personalMovesSql`, kept as
 * the request's), the named moves' pins and set-asides, and the batch — then an upsert a MOVE_PINS_PER moves written, and
 * the batch marked fitted in, each guarded by the proposal as this request last wrote it (`current`: its claim); the
 * request's library then seeded again with the pins written, so a later read in the request pays nothing.
 */
async function applyMovePins(
  db: Db,
  userId: string,
  g: MovePinsOp,
  current: DesignProposalRow,
  now: string,
  /** The moves whose dose a correction of the suggestion was to set and that hasn't landed: their lines' dose is not theirs. */
  unlandedDose: ReadonlySet<string> = new Set(),
): Promise<Extract<MovePinsOutcome, { status: "applied" | "refused" }>> {
  const unreadable = { status: "refused" as const, at: now, error: "library_unreadable" as const, why: "The athlete's library couldn't be read just now — try again." };
  let row: { library: unknown; pinned_now: unknown; batch: unknown } | undefined;
  let library: AccountLibrary;
  try {
    // The batch's status when it is the athlete's; another account's reads as one, never its status.
    [row] = (await db.all(sql`
      select ${personalMovesSql(userId)} as library,
        (select json_group_array(json_array(ep.exercise_id, ep.pinned, ep.excluded)) from exercise_prefs ep
          where ep.user_id = ${userId} and ep.exercise_id in (${values([...g.pin, ...g.unpin])})) as pinned_now,
        ${g.batchId ? sql`(select case when sb.user_id = ${userId} then sb.status else '~other' end from save_batches sb where sb.id = ${g.batchId})` : sql`null`} as batch
    `)) as Array<{ library: unknown; pinned_now: unknown; batch: unknown }>;
    library = await accountLibraryFrom(db, userId, row?.library);
  } catch {
    return unreadable;
  }
  if (row?.batch === "~other") return { status: "refused", at: now, error: "bad_batch", why: "That saves batch isn't the athlete's." };
  const offered = new Set(library.offered.map((e) => e.id));
  const nameOf = makeLibraryIndex(library.all);
  const named = (id: string) => nameOf(id)?.name ?? id;
  const prefs = (parsedRows(row?.pinned_now) as unknown[]).flatMap((r) => (Array.isArray(r) && typeof r[0] === "string" ? [r as [string, unknown, unknown]] : []));
  const flagged = (i: 1 | 2) => new Set(prefs.filter((r) => r[i] === 1 || r[i] === true).map((r) => r[0]));
  const pinnedNow = flagged(1);
  const setAside = flagged(2);
  const lines: string[] = [];
  const pinned: string[] = [];
  const unpinned: string[] = [];
  for (const id of g.pin) {
    if (!offered.has(id)) lines.push(`${named(id)} — not in your library any more, skipped`);
    // Set aside since it was proposed: the engine leaves it out whatever its pin, so "kept in rotation" would be false.
    else if (setAside.has(id)) lines.push(`${named(id)} — set aside as not for you since, skipped`);
    else pinned.push(id);
  }
  for (const id of g.unpin) {
    if (!offered.has(id)) lines.push(`${named(id)} — not in your library any more, skipped`);
    else if (pinnedNow.has(id)) unpinned.push(id);
    else lines.push(`${named(id)} — wasn't pinned`);
  }
  // Each write only while its claim holds: a decline that landed first wins (`claimHeld`).
  const asRead = claimHeld(userId, current.id, current.status, g.id, now);
  const writes = [...pinned.map((id) => [id, 1] as const), ...unpinned.map((id) => [id, 0] as const)];
  for (let at = 0; at < writes.length; at += MOVE_PINS_PER) {
    await db.run(sql`
      insert into exercise_prefs (id, user_id, exercise_id, rating, excluded, pinned, introduced_on, updated_at)
      select ${userId} || ':' || json_extract(j.value, '$[0]'), ${userId}, json_extract(j.value, '$[0]'), null, 0, json_extract(j.value, '$[1]'), null, ${now}
      from json_each(${JSON.stringify(writes.slice(at, at + MOVE_PINS_PER))}) j
      where ${asRead}
      on conflict (id) do update set pinned = excluded.pinned, updated_at = excluded.updated_at
    `);
  }
  // A pin decides the engine's pool of personal moves: the request's library, seeded again with what was written, so a
  // later read in this request — a workout's day, the receipt — finds it and pays nothing.
  if (writes.length > 0) await reseedAccountLibrary(db, userId, row?.library, new Map(writes.map(([id, on]) => [id, on === 1])));
  if (g.batchId) {
    const fitted = row?.batch === "saved";
    if (!fitted) lines.push("Its saves batch is no longer saved — not marked fitted in");
    // Fitted in, and so no longer fitting (spec §12.1) — and the coach's decision on each post's trail (import trail phase
    // 3): each line approved on every post of the batch naming its move. One batch, under the same guard.
    const trailLines = pinsCardLinesOf(g.lines).map((l) => (l.moveId && unlandedDose.has(l.moveId) ? { ...l, dose: undefined } : l));
    const trail = decisionTrailStatement(db, userId, { proposalId: current.id, runId: current.id.startsWith("dp-") ? current.id.slice(3) : null, pins: [{ batchId: g.batchId, lines: trailLines }], fixes: [] }, "approved", now, asRead);
    await runAtomically(db, [
      ...(trail ? [trail] : []),
      ...(fitted
        ? [db.update(saveBatches).set({ fittedAt: now, fitStartedAt: null }).where(sql`${saveBatches.id} = ${g.batchId} and ${saveBatches.userId} = ${userId} and ${saveBatches.status} = 'saved' and ${asRead}`)]
        : []),
    ]);
  }
  return { status: "applied", at: now, pinned, unpinned, lines };
}

/** An op found applied (made already) as the answer says it. */
function appliedOf(op: DesignedOp, made: Extract<OpOutcome, { status: "applied" }>, plan: Plan): Applied {
  const row = plan.rows.get(made.workoutId);
  const workout: DocWorkoutDto = row ? { ...row.dto } : { ...emptyDto(made.workoutId), ...made.written };
  return { opId: opIdOf(op), workout, warnings: [], ...(made.edited ? { edited: true } : {}), ...(made.moved ? { moved: true } : {}) };
}

const emptyDto = (id: string): DocWorkoutDto => ({
  id, date: "", time: "", title: "", intentSummary: "", category: "", sport: "", origin: "studio", contentState: "outline", completionState: "scheduled", docRev: null, minutes: 0,
});

type OpResult =
  | {
      applied: Omit<Applied, "opId">;
      /** A designed run's watch create was queued: the client drains it. */
      queued?: boolean;
      /** Its write carries no take-back receipt (an adopting revise: B-10) — none is named in the answer. */
      unreceipted?: true;
    }
  | { refusal: Omit<Refused, "opId">; /** The Studio's own error, for edit before approve to answer with. */ error: Error };

/** The plan a new workout's op was made for, as the Studio's create takes it: nothing for a one-off. */
const planOf = (op: DesignedOp): { planId?: string } => (op.planId ? { planId: op.planId } : {});

/** One op through the Studio's service: applied, or refused with its reason. */
async function applyOp(
  db: Db,
  userId: string,
  proposalId: string,
  op: DesignedOp,
  edit: Choice | undefined,
  ctx: DocWorkoutCtx,
  plan: Plan,
  receipts: ReceiptLog,
): Promise<OpResult> {
  const opId = opIdOf(op);
  const mine = edit?.opId === opId ? edit : undefined;
  const edited = mine?.doc ? !sameDocument(mine.doc, op.doc) : false;
  const doc = { ...(mine?.doc ?? op.doc), basedOn: { kind: "proposal", id: proposalId, opId } };
  const source: DocWriteSource = { sourceKind: edited ? "athlete_edit" : "coach", sourceRef: approvalRef(proposalId, opId) };
  const target: DocWorkoutTarget = op.target;
  let date = op.date;
  const row = target.kind === "revise" ? plan.rows.get(target.workoutId) : undefined;
  try {
    if (target.kind === "new") {
      date = mine?.date ?? target.date;
      const asked = mine && mine.time !== undefined ? mine.time : (target.time ?? null);
      // The athlete chose another day or time than the coach's.
      const moved = movedFrom(target, date, asked);
      // The coach's own day and time are never a time already past (fix wave 3B, B-I1; design-time.ts): untimed today,
      // placed now (a "now" design) or at the next quarter hour once the usual time has gone; a time gone by refused.
      // The athlete's own version (Edit before approve) is placed as the Studio's save places it. The day and time a phone's
      // owner chose (`at`, R1.2) are judged as a place judges them (native-library.ts): the same rule, refusals and words.
      let time = asked;
      if (!mine || mine.at) {
        // Placed by its category in the account's library (`readPlan` read it: no statement here).
        const judged = mine ? { date, ...(asked ? { time: asked } : {}) } : target;
        const placed = approveTimeOf(judged, deriveDoc(op.doc, (await loadAccountLibrary(db, userId)).all).category, { now: new Date(ctx.now), prefs: ctx.prefs });
        if ("refused" in placed) return { refusal: { error: placed.code, why: placed.refused }, error: new PastTimeError(placed.code, placed.refused) };
        time = placed.pinned ? placed.time : null;
      } else if (asked) {
        // The athlete's version runs the same check (the polish round, 6): its time, or the coach's when it left it.
        const gone = pastTime(date, asked, clockIn(ctx.prefs.timezone, new Date(ctx.now)));
        if (gone) return { refusal: { error: "past_time", why: gone }, error: new PastTimeError("past_time", gone) };
      }
      // A designed run (§8 §3) lands in the coach lane, and goes to the watch: designed-runs.ts.
      // Its take-back receipt in the create's own batch (R1), settled once an untimed one is placed.
      const hook = await receipts.docHook(opId, "create", date, null);
      if (isRunDoc(doc as WorkoutDoc)) {
        const run = await createDesignedRun(db, userId, { date, time, doc, clientId: approvalKey(proposalId, opId), ...planOf(op) }, ctx, source, hook);
        return { applied: { workout: run.workout, warnings: run.warnings.map(issueOut), ...(edited ? { edited: true } : {}), ...(moved ? { moved: true } : {}) }, queued: run.queued };
      }
      const made = await createDocWorkout(db, userId, { date, time, doc, clientId: approvalKey(proposalId, opId), ...planOf(op) }, ctx, source, hook);
      return { applied: { workout: made.workout, warnings: made.warnings.map(issueOut), ...(edited ? { edited: true } : {}), ...(moved ? { moved: true } : {}) } };
    }
    if (!row || row.archived) return refusalOf(new DocWorkoutNotFoundError(), date);
    date = row.dto.date;
    if (date < ctx.today) return refusalOf(new PastDateError(), date);
    const revised = await reviseDocWorkout(db, userId, target.workoutId, { doc, baseRev: target.baseRev }, ctx, source, await receipts.docHook(opId, "revise", date, { rev: target.baseRev }));
    return {
      applied: {
        workout: revised.workout,
        warnings: revised.warnings.map(issueOut),
        ...(edited ? { edited: true } : {}),
        ...(revised.watchHasOlder ? { watchHasOlder: true } : {}),
      },
      ...(revised.receiptWritten ? {} : { unreceipted: true as const }),
    };
  } catch (e) {
    // A revise that met the base's next revision: a double tap of this op may have written it. Read it once more.
    if (e instanceof StaleRevisionError && target.kind === "revise" && e.rev === target.baseRev + 1) {
      const again = await readPlan(db, userId, proposalId, [op], []);
      const made = madeOf(op, again, ctx.now);
      if (made) return { applied: appliedOf(op, made, again) };
    }
    return refusalOf(e, date);
  }
}

/**
 * The Studio's refusal as an op's: its code and why, in plain words — and what to do instead — anything else is thrown
 * on. A refusal `revisability` decided carries its own reason and words (doc-workouts.ts `notRevisable`); a day gone
 * found before the revise, a new workout's, or a draft that is a run carries none, and is said here (a day gone in the
 * table's instead: what `revisability` says of a row whose day has passed).
 */
function refusalOf(e: unknown, date: string): { refusal: Omit<Refused, "opId">; error: Error } {
  const r = ((): Omit<Refused, "opId"> | null => {
    if (e instanceof PastDateError) return { error: "past_date", why: e.why ?? `${dayLabel(date)} has passed.`, instead: e.instead ?? REVISABILITY_WORDS.past.instead };
    if (e instanceof StaleRevisionError) return { error: "stale_revision", why: "It was changed after the coach read it." };
    // (A day gone and a run are never thrown as this: `notRevisable`.)
    if (e instanceof NotEditableError) return { error: "not_editable", cause: e.reason === "past" || e.reason === "run" ? "unknown" : e.reason, why: e.why, instead: e.instead };
    if (e instanceof DocWorkoutNotFoundError) return { error: "not_found", why: "It's no longer in the plan." };
    if (e instanceof DocInvalidError) {
      const errors = e.issues.filter((i) => i.severity === "error");
      return { error: "invalid_doc", why: `The day now refuses it: ${errors[0]?.message ?? "it no longer passes the day's rules"}`, issues: errors.slice(0, 10).map(issueOut) };
    }
    if (e instanceof RunUnsupportedError) {
      return { error: "run_unsupported", why: e.why ?? "A run is suggested as a new workout, not as a change to a Studio one.", instead: e.instead ?? "Propose the run as a new workout." };
    }
    if (e instanceof RestoreInProgressError) return { error: "restore_in_progress", why: "The account is being restored." };
    // The plan it was made for was stopped (or is gone) since the coach proposed it: the athlete's to place, or to ask again.
    if (e instanceof PlanNotFoundError) {
      return { error: "plan_not_found", why: "The plan this workout was made for has been stopped or is gone.", instead: "Ask the coach to plan it again, or add it from the Studio." };
    }
    return null;
  })();
  if (!r) throw e;
  return { refusal: r, error: e as Error };
}

/** Two documents the same as the builder's save would send them (its "changed" test), the source and lineage aside. */
function sameDocument(raw: unknown, coach: WorkoutDoc): boolean {
  const parsed = workoutDocSchema.safeParse(raw);
  if (!parsed.success) return false;
  const plain = (d: WorkoutDoc) => {
    const x = toProposable(startEditing(d).doc);
    if (!x) return null;
    const { source: _source, basedOn: _basedOn, ...rest } = x;
    return JSON.stringify(rest);
  };
  const a = plain(parsed.data);
  return a !== null && a === plain(coach);
}

/** The newer plan that superseded an op of these last. */
function newestSupersededBy(ops: readonly AnyDesignedOp[]): string | null {
  let best: { at: string; by: string } | null = null;
  for (const op of ops) {
    const o = op.outcome;
    if (o?.status === "superseded" && (!best || o.at > best.at)) best = { at: o.at, by: o.by };
  }
  return best?.by ?? null;
}

/** A claim's `at` set back by APPLYING_STALE_MS: stale at once (the recovery rule's release). */
const staleAt = (now: string): string => new Date(Date.parse(now) - APPLYING_STALE_MS).toISOString();

/** The proposal's ops with these outcomes on the designed ones they name; every other op as it was. */
function withOutcomes(ops: unknown, outcomes: ReadonlyMap<string, AnyOutcome>): unknown[] {
  return (Array.isArray(ops) ? ops : []).map((o) => {
    if (!isDesignedOp(o)) return o;
    const outcome = outcomes.get(opIdOf(o as AnyDesignedOp));
    return outcome ? { ...(o as AnyDesignedOp), outcome } : o;
  });
}

/** The claims this request wrote (`claimed`: each change's `before`), released: still `applying`, but stale at once (their
 * `at` set back by APPLYING_STALE_MS) — one guarded write. */
async function releaseClaims(db: Db, userId: string, current: DesignProposalRow, claimed: ReadonlyMap<string, PlanBefore>, now: string): Promise<void> {
  const at = new Date(Date.parse(now) - APPLYING_STALE_MS).toISOString();
  const released = withOutcomes(current.ops, new Map([...claimed].map(([id, before]) => [id, { status: "applying" as const, at, before }])));
  await writeOps(db, userId, current, released, current.status as DesignProposalStatus, now);
}

/**
 * Write the ops' outcomes and the status, while the proposal is still as this request read it. A proposal that ends
 * `superseded` names the newer plan that superseded it last (`superseded_by`), as Task 7's supersede does. Answers the
 * `resolved_at` it wrote.
 */
async function writeOps(db: Db, userId: string, p: DesignProposalRow, next: unknown[], status: DesignProposalStatus, now: string): Promise<string | null> {
  const { statement, resolvedAt } = writeOpsStatement(db, userId, p, next, status, now);
  const written = await statement;
  if (written.length === 0) throw new ProposalChangedError();
  return resolvedAt;
}

/**
 * The gate a claimed op's writes ride (the controller's fix pass, B, 2026-11-06): its own claim — `applying` since `at`
 * — on the proposal still `status`: a few bound values. It was the proposal's whole ops JSON (80–170 KB at the caps),
 * bound once a statement and encoded by the D1 binding in the Worker each time — ten corrections measured 8–16 ms. A
 * decline, or another approve taking the claim over, rewrites the op's outcome, so the gate fails as the whole ops' did.
 */
export function claimHeld(userId: string, proposalId: string, status: string, opId: string, at: string): SQL {
  return sql`exists (select 1 from coach_proposals ch_p, json_each(case when json_valid(ch_p.ops) then ch_p.ops end) ch_o
    where ch_p.id = ${proposalId} and ch_p.user_id = ${userId} and ch_p.status = ${status} and json_extract(ch_o.value, '$.id') = ${opId}
      and json_extract(ch_o.value, '$.outcome.status') = 'applying' and json_extract(ch_o.value, '$.outcome.at') = ${at})`;
}

/** `writeOps`' write, built and not run. */
function writeOpsStatement(db: Db, userId: string, p: DesignProposalRow, next: unknown[], status: DesignProposalStatus, now: string) {
  const resolvedAt = status === "pending" ? p.resolvedAt : status === p.status ? (p.resolvedAt ?? now) : now;
  const by = status === "superseded" && status !== p.status ? newestSupersededBy(allDesignedOps(next)) : null;
  const statement = db
    .update(coachProposals)
    .set({ ops: next, status, resolvedAt, ...(by ? { supersededBy: by } : {}) })
    .where(
      and(
        eq(coachProposals.id, p.id),
        eq(coachProposals.userId, userId),
        eq(coachProposals.status, p.status),
        sql`${coachProposals.ops} = ${JSON.stringify(p.ops)}`,
      ),
    )
    .returning({ id: coachProposals.id });
  return { statement, resolvedAt };
}

/** `writeOps` with `before` in the same batch, ahead of it — each gated as the write is, so all land or none (the write
 * is the claim, last). */
async function writeOpsWith(db: Db, userId: string, p: DesignProposalRow, next: unknown[], status: DesignProposalStatus, now: string, before: AtomicStatement[]): Promise<string | null> {
  const { statement, resolvedAt } = writeOpsStatement(db, userId, p, next, status, now);
  if ((await runAtomicallyClaim(db, [...before, statement])) === 0) throw new ProposalChangedError();
  return resolvedAt;
}

/** "; 1 declined; 2 replaced by a newer plan" — what of a proposal was decided otherwise than approved. */
const decidedWords = (declined: number, superseded: number): string =>
  `${declined ? `; ${declined} declined` : ""}${superseded ? `; ${superseded} replaced by a newer plan` : ""}`;

async function receipt(db: Db, userId: string, body: string, proposalId: string): Promise<void> {
  await db.insert(coachMessages).values({ id: newId(), userId, role: "receipt", body, refs: { proposalId }, at: new Date().toISOString() });
}

/** A change as the thread's receipt names it: "Wed 13 May · Strength — skipped" (the manifest's own line). */
function changeLine(c: PlanAdjustOp): string {
  const w = describeChange(c);
  return `${w.date ? `${dayLabel(w.date)} · ` : ""}${w.summary}${w.time ? ` at ${w.time}` : ""}${w.was ? ` (was ${w.was})` : ""}`;
}

/**
 * "✓ approved — <title>: Fri 15 May · Hips · 24 min; …" — every workout and change of the proposal approved so far
 * (one titled as the proposal is, "Fri 15 May · 24 min": named once),
 * each workout as it was WRITTEN (the athlete's version and day, when edited or moved), each change as the manifest says
 * it, then any the server refused, with why; "(k of n; d declined)" while some are not approved.
 */
function approvedReceipt(title: string, ops: readonly AnyDesignedOp[], library: readonly ExerciseRecord[]): string {
  const minutesOf = (doc: WorkoutDoc) => deriveDoc(doc, library).estimatedMinutes;
  const done: string[] = [];
  const not: string[] = [];
  let declined = 0;
  let superseded = 0;
  let fixed = 0;
  let goals = 0;
  for (const any of ops) {
    if (any.outcome?.status === "superseded") superseded += 1;
    // A change to the athlete's objectives (E6): counted, its line kept in the op (the thread's coach reads the receipt).
    if (isObjectiveChangeOp(any)) {
      const g = (any as DesignedObjectiveOp).outcome;
      if (g?.status === "applied") goals += 1;
      else if (g?.status === "refused") not.push(`${any.line} (${g.why})`);
      else if (g?.status === "declined") declined += 1;
      continue;
    }
    // A correction to imported data (phase 3): counted, never its words (a post's reading names the move).
    if (isImportCorrectionOp(any)) {
      const g = (any as DesignedCorrectionOp).outcome;
      if (g?.status === "applied") fixed += 1;
      else if (g?.status === "declined") declined += 1;
      continue;
    }
    // The moves in rotation (Task 18): its title and what it changed, counted — never a move's name (a personal move's is
    // a post's reading, and the thread's coach reads the receipts).
    if (isMovePinsOp(any)) {
      const g = (any as DesignedPinsOp).outcome;
      if (g?.status === "applied") done.push(any.title === title ? pinsDoneLine(g) : `${any.title}: ${pinsDoneLine(g)}`);
      else if (g?.status === "refused") not.push(`${any.title} (${g.why})`);
      else if (g?.status === "declined") declined += 1;
      continue;
    }
    // A plan change (plans with a purpose): its title and the plan's ending in a line, named once as the others are.
    if (isPlanChangeOp(any)) {
      const g = (any as DesignedPlanChangeOp).outcome;
      if (g?.status === "applied") done.push(any.title === title ? any.summary : `${any.title}: ${any.summary}`);
      else if (g?.status === "refused") not.push(`${any.title} (${g.why})`);
      else if (g?.status === "declined") declined += 1;
      continue;
    }
    // A programme change (§8 §5): its title and what it set.
    if (isProgrammeChangeOp(any)) {
      const g = (any as DesignedProgrammeOp).outcome;
      // Named once: a change whose title is the proposal's says only what it set.
      if (g?.status === "applied") done.push(any.title === title ? programmeDoneLine(any, g) : `${any.title}: ${programmeDoneLine(any, g)}`);
      else if (g?.status === "refused") not.push(`${any.title} (${g.why})`);
      else if (g?.status === "declined") declined += 1;
      continue;
    }
    // A whole plan change (§8 §5): its title and the applier's own line.
    if (isPlanStructureOp(any)) {
      const s = (any as DesignedStructureOp).outcome;
      // Named once: a plan whose title is the proposal's says only what was added.
      if (s?.status === "applied") done.push(any.title === title ? s.summary : `${any.title}: ${s.summary}`);
      else if (s?.status === "refused") not.push(`${any.title} (${s.why})`);
      else if (s?.status === "declined") declined += 1;
      continue;
    }
    if (isPlanAdjustOp(any)) {
      const c = any.outcome;
      if (c?.status === "applied") done.push(changeLine(any));
      else if (c?.status === "refused") not.push(`${changeLine(any)} (${c.why})`);
      else if (c?.status === "declined") declined += 1;
      continue;
    }
    const op = any as DesignedOp;
    const o = op.outcome;
    // The receipt names the proposal first: a workout of that very title is not named twice (fix wave 3B, B-M8) —
    // "✓ approved — Hips and back, gently: Fri 16 Oct · 10 min".
    if (o?.status === "applied") {
      const w = o.written;
      done.push(
        w
          ? receiptLine(w.date, w.title, w.minutes, !!o.edited, w.title === title)
          : receiptLine(op.date, op.doc.title, minutesOf(op.doc), !!o.edited, op.doc.title === title),
      );
    } else if (o?.status === "refused") {
      not.push(`${receiptLine(op.date, op.doc.title, minutesOf(op.doc), false, op.doc.title === title)} (${o.why})`);
    } else if (o?.status === "declined") declined += 1;
  }
  if (fixed > 0) done.push(`${fixed} correction${fixed === 1 ? "" : "s"} to your saves`);
  if (goals > 0) done.push(`${goals} change${goals === 1 ? "" : "s"} to your objectives`);
  // The corrections count as one line of what was done (never their words); the objective changes too.
  const decided = done.length + (fixed > 1 ? fixed - 1 : 0) + (goals > 1 ? goals - 1 : 0);
  const count = decided < ops.length ? ` (${decided} of ${ops.length}${decidedWords(declined, superseded)})` : "";
  return `✓ approved — ${title}${count}: ${done.join("; ")}${not.length ? ` · not approved: ${not.join("; ")}` : ""}`;
}

// ── Decline ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The longest decline reason kept: the athlete's words, data only. */
export const DECLINE_REASON_MAX = 500;

export interface DeclineAnswer {
  status: DesignProposalStatus;
  declined: string[];
  settled: Settled[];
  /** Changes an approve is applying now (claimed within APPLYING_STALE_MS): never declined — the route answers 409
   * `in_flight` for them, the others declined (the review's fix round, 1). Present only when there are some. */
  inFlight?: string[];
}

/**
 * Decline the chosen ops (none named: all) — see the module comment: an op whose workout is there is recorded applied,
 * never declined; a change an approve is applying is in flight, never declined (`inFlight`); a change claimed past the
 * window is judged again on the plan read (the recovery rule): made, recorded applied — its skip's garden replay put on
 * record — else declined. Throws `NotOpenError`, `UnknownOpError`, `ProposalChangedError`.
 */
export async function declineDesignOps(
  db: Db,
  userId: string,
  p: DesignProposalRow,
  input: { opIds?: string[]; reason?: string },
  now: string,
): Promise<DeclineAnswer> {
  const { settled, declined: before, todo: chosenOpen } = decidable(p, input.opIds);
  for (const op of before) settled.push({ opId: opIdOf(op), outcome: op.outcome?.status === "superseded" ? "superseded" : "declined" });
  const reason = input.reason?.trim().slice(0, DECLINE_REASON_MAX);
  const declined: string[] = [];
  const applying = (o: AnyDesignedOp) => {
    const claim = claimOf(o);
    return claim !== null && claimFresh(claim, now);
  };
  // A whole plan change that has started is finished by Approve, never declined half-made (§8 §5): in flight.
  const inFlight = chosenOpen.filter((o) => applying(o) || planStarted(o)).map(opIdOf);
  const flight = inFlight.length > 0 ? { inFlight } : {};
  const todo = chosenOpen.filter((o) => !applying(o) && !planStarted(o));
  if (todo.length === 0) return { status: p.status as DesignProposalStatus, declined, settled, ...flight };
  // The plan is read for the designed workouts (whose workout may be there already) and the changes claimed past the
  // window (whose change may be made); any other change is declined as it is.
  const workouts = todo.filter(isDocWorkoutOp) as DesignedOp[];
  const stale = todo.filter((o) => claimOf(o) !== null) as DesignedPlanOp[];
  const plan = workouts.length > 0 || stale.length > 0 ? await readPlan(db, userId, p.id, workouts, [], stale) : null;
  const outcomes = new Map<string, OpOutcome | PlanOpOutcome>();
  let replayFrom: string | null = null;
  // The moves in rotation declined, naming a saves batch: its fit is released once the outcomes are written.
  let release = false;
  for (const op of todo) {
    const made = plan && isDocWorkoutOp(op) ? madeOf(op as DesignedOp, plan, now) : null;
    const change = isPlanAdjustOp(op) ? (op as DesignedPlanOp) : null;
    const claimed = plan && change ? claimMade(change, plan.rows.get(change.op.workoutId), null) : null;
    if (made) {
      outcomes.set(opIdOf(op), made);
      settled.push({ opId: opIdOf(op), outcome: "applied", workoutId: made.workoutId });
    } else if (change && claimed) {
      outcomes.set(change.id, { status: "applied", at: now, workoutId: change.op.workoutId, before: claimed.made });
      settled.push({ opId: change.id, outcome: "applied", workoutId: change.op.workoutId });
      if (claimed.replayFrom !== null) replayFrom = earliest(replayFrom, claimed.replayFrom);
    } else {
      outcomes.set(opIdOf(op), { status: "declined", at: now, ...(reason ? { reason } : {}) });
      declined.push(opIdOf(op));
      if (isMovePinsOp(op) && op.batchId) release = true;
    }
  }
  const next = withOutcomes(p.ops, outcomes);
  const status = statusOfOps(allDesignedOps(next));
  // The coach's decision on each post's trail (import trail phase 3): each declined card's lines, and each declined
  // correction — in the same batch as the write, gated on the proposal as this decline read it (as the write is).
  const declinedOps = allDesignedOps(p.ops).filter((op) => declined.includes(opIdOf(op)));
  const trail = decisionTrailStatement(
    db,
    userId,
    {
      proposalId: p.id,
      runId: p.id.startsWith("dp-") ? p.id.slice(3) : null,
      pins: (declinedOps.filter(isMovePinsOp) as DesignedPinsOp[]).flatMap((g) => (g.batchId ? [{ batchId: g.batchId, lines: pinsCardLinesOf(g.lines) }] : [])),
      fixes: declinedOps.filter(isImportCorrectionOp) as DesignedCorrectionOp[],
    },
    "declined",
    now,
    sql`exists (select 1 from coach_proposals dt_p where dt_p.id = ${p.id} and dt_p.user_id = ${userId} and dt_p.status = ${p.status} and dt_p.ops = ${JSON.stringify(p.ops)})`,
  );
  if (trail) await writeOpsWith(db, userId, p, next, status, now, [trail]);
  else await writeOps(db, userId, p, next, status, now);
  // Never an error once the outcomes are written (the approve's own rule).
  if (replayFrom !== null) await recordReplayFrom(db, userId, replayFrom).catch(() => undefined);
  // "Not now" on the card: its batch comes back with "Fit them in" (spec §12.1).
  if (release) await releaseFitStarts(db, userId, [p.id]).catch(() => undefined);
  // Closed by this decline: "Left as planned", and when a newer plan took some of it, how much.
  if (status === "declined" || status === "superseded") {
    const ops = allDesignedOps(next);
    const words = status === "superseded" ? ` (${decidedWords(ops.filter((o) => o.outcome?.status === "declined").length, ops.filter((o) => o.outcome?.status === "superseded").length).slice(2)})` : "";
    await receipt(db, userId, `Left as planned — ${p.title}${words}`, p.id);
  }
  return { status, declined, settled, ...flight };
}

// ── The expiry sweep's claims ───────────────────────────────────────────────────────────────────────────────────────

/**
 * What the expiry sweep (routes/coach.ts `sweepExpiredProposals`) writes with a proposal's expiry, for its claims (the
 * recovery rule) — null when the proposal waits: an approve is applying one of its changes (a claim within the window:
 * never expired under it), or this sweep has re-judged its share (`room.rejudges`; the next sweep comes to it). Else
 * the ops to write — none to change, for a proposal holding no claim (every thread proposal: nothing read) — or its
 * stale claims re-judged on one plan read: made, recorded applied with the claim's `before`; not made, released (no
 * outcome: open, as the proposal's other ops, which its expiry covers) — and the day the garden replays from (a skip
 * found made), for the sweep to put on record once its expiry is written.
 */
export async function expiryOfClaims(
  db: Db,
  userId: string,
  p: { id: string; ops: unknown },
  today: string,
  now: string,
  room: { rejudges: number },
): Promise<{ ops?: unknown[]; replayFrom: string | null } | null> {
  // A whole plan change or a programme change that has started waits for the athlete's next approve, never expired
  // half-made (§8 §5).
  if (allDesignedOps(p.ops).some(planStarted)) return null;
  const claimed = planOpsOf(p.ops).filter((o) => claimOf(o) !== null);
  if (claimed.length === 0) return { replayFrom: null };
  if (claimed.some((o) => claimFresh(claimOf(o)!, now))) return null;
  if (room.rejudges <= 0) return null;
  room.rejudges -= 1;
  const plan = await readPlan(db, userId, p.id, [], [], claimed);
  const made = new Map(claimed.map((o) => [o.id, claimMade(o, plan.rows.get(o.op.workoutId), today)]));
  let replayFrom: string | null = null;
  const ops = (p.ops as unknown[]).map((o) => {
    if (!isPlanAdjustOp(o) || !made.has(o.id)) return o;
    const m = made.get(o.id);
    if (m) {
      if (m.replayFrom !== null) replayFrom = earliest(replayFrom, m.replayFrom);
      return { ...o, outcome: { status: "applied", at: now, workoutId: o.op.workoutId, before: m.made } satisfies PlanOpOutcome };
    }
    const { outcome: _released, ...open } = o as DesignedPlanOp;
    return open;
  });
  return { ops, replayFrom };
}

// ── The draft ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** An op's draft, in the shape the builder loads a document (`GET /api/workouts/:id/doc`), with where it goes. */
export interface DesignDraft {
  proposalId: string;
  opId: string;
  /** The proposal's status. */
  status: string;
  doc: WorkoutDoc;
  derived: DocDerived;
  /** No planned revision of its own: a draft. */
  rev: null;
  target: DocWorkoutTarget;
  date: string;
  time: string | null;
  outcome: OpOutcome | null;
}

/** The op's draft, or null when the proposal holds no such op; derived in `library` (the account's `all`). */
export function designDraft(p: Pick<DesignProposalRow, "id" | "status" | "ops">, opId: string, library: readonly ExerciseRecord[] = EXERCISES): DesignDraft | null {
  const op = designedOps(p.ops).find((o) => opIdOf(o) === opId);
  if (!op) return null;
  return {
    proposalId: p.id,
    opId,
    status: p.status,
    doc: op.doc,
    derived: deriveDoc(op.doc, library),
    rev: null,
    target: op.target,
    date: op.date,
    time: op.time ?? null,
    outcome: op.outcome ?? null,
  };
}
