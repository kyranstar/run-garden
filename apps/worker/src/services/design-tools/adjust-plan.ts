/**
 * adjust_plan(workoutId, change, why) — the main coach changes a session already on the plan inside its own proposal
 * (Stage 3 Task 8b; the lead's ruling I6, Option A): skip it (a flare day), move it, or change a watch-plan run's length.
 * Not a new authority: the thread coach proposes exactly these (`CoachOp` skip, move, adjust), and the athlete approves
 * them; each change is applied at approval through coach-apply's own applier (design-approve.ts). The change and the
 * workout it makes way for go to the athlete together — one proposal, one approval.
 *
 * THE COACH'S REACH (the new shape §5): beside skip, move and a length, the thread coach's proven single-session changes,
 * each through its own applier: EASE (a watch-plan run made easy and shorter — the length asked for, else the body
 * check's own `easedRun`: EASE_SHARE of it — by TIME when the run is on the watch (`runOnWatch`: the wire carries no
 * distance), by distance only off it; the thread coach's `ease` carrying the eased session), SWAP (a run for an easier
 * kind: an easy or a recovery run, never longer than it, the same `ease`, its op marked `verb: "swap"`), REMOVE (off the plan entirely, the athlete's own
 * remove: not rest) and RESTORE (a skipped session still to come put back, the athlete's own un-skip). A revisable
 * workout (`revisability`, @rg/domain: the Studio's own predicate — a Studio or template workout, or a coach or
 * watch-plan session that isn't a run, rest or race) is revised, never eased, swapped or re-timed here
 * (`revise_instead`); a remove takes a session off the plan, which revising can't, so only the athlete's own document
 * workout (a Studio or template one, `docOriginRow`) is refused it — skipped or revised instead — and a coach or
 * watch-plan session is removed; a programme session is skipped or moved (`programme_session`), a race stays
 * (`race_day`), an ease or a swap is a run's and easier (`not_a_run`, `not_easier`), a restore a skip's (`not_skipped`).
 *
 * ONE op per session per proposal, of kind `plan_adjust` (proposal-kinds.ts `PlanAdjustOp`): the thread coach's op,
 * the coach's `why` (model-written: data, marked wherever it is shown back to a model), advisory `issues`, and the session
 * as the plan held it — what the manifest's line says it was. A second change of the same session replaces the first.
 * Never reviewed: it is a plan change, not a document (the finish's "every op reviewed" rule counts designed workouts
 * only). The call's tool-use id is on its op: a replay finds it and answers what it stored, writing nothing.
 *
 * REFUSED, each teachable, nothing written:
 *  - a session that isn't the athlete's or is off the plan (`not_found`), or can't change by coach-apply's own rule —
 *    done, skipped, missed, its day gone (`not_changeable`; `whyNotActionable`, the applier's words), started with its save still
 *    able to land (`under_way`: session-guard.ts);
 *  - a length for a session its build decides (ruling 3-R13): a programme or on-demand session is skipped or moved,
 *    never re-timed (`programme_session`: skip it and propose the shorter workout — for a set, brief it); a revisable
 *    workout is revised (`revise_instead`);
 *  - the athlete's race skipped or moved (`race_day`: the thread coach's `never_skip_race`, and the applier refuses to
 *    move a race);
 *  - a session, or a move's day, past the run's reach (`beyond_horizon`: a set's plan read, design-context.ts
 *    `horizonDays`; now and later today, today plus seven days — a request may name another day), a move into the past
 *    (`past_date`) or to today at a time not at least 15 minutes ahead — its toTime, or the time it keeps
 *    (`past_time`, `time_too_soon`, `no_time_today`; the polish round, 1) — and a move or length that changes nothing
 *    (`no_change`);
 *  - an eleventh change (`too_many_changes`: a proposal holds at most MAX_CHANGES);
 *  - a session a workout of this proposal revises (`target_taken`: propose_workout refuses the other way round);
 *  - a proposal already with the athlete (`proposal_pending`) or closed, a restore under way.
 *
 * CONDITION CARE (fix wave 3B, B-I6). A skip or a move of a session whose programme cares for an active profile (its
 * `careProfiles`) carries the advisory `care_session`, in the profile's own words: "This skips a jaw care session."
 *
 * SANCTIONED REST. A skip is the thread coach's agreed rest, held to its rule: the first sanctioned skip in a rolling
 * week counts as a rest day for the garden, further ones are merely neutral (coach-wake.ts's SKIP TREATMENT; the
 * dossier's "sanctioned rest used n of 1"; garden-sync.ts's mercy day). A skip that takes the week past it carries the
 * thread coach's advisory note, and every result counts it (`sanctionedRest`). The week is the skip's own (R1.6): the seven
 * days ending on its session's day, holding the agreed rest that lands in them as the garden lands it and this proposal's
 * skips on those days, never a skip a week away.
 *
 * The change's words reach the model marked: a session's name is an import's, a skip's reason the model's own.
 *
 * THE LOAD (the safety audit, 2026-11-06, S4: "code counts the load and shows it beside Approve" was true of a designed
 * run, never of a change). A change that can add load — a move, a length made longer, a restore — reads the running
 * around the session's day after the change (designed-runs.ts `runLoadAtSql`, in the read below: no statement more) and
 * is judged by the validator's own rules (@rg/workout `runLoadNotes`): a hard run within 48 hours of other hard running or
 * hard leg strength — or hard leg strength moved beside hard running — (`run_hard_close`), a long run past its share of
 * the week (`run_long_share`), the week past the last four's average (`run_volume_jump`). Each breach is an advisory issue
 * beside Approve. Only what the change can cause: a move inside its week changes no week's total, so only its day is
 * judged; a longer length changes no day, so only its week. A skip, a remove, an ease, a swap or a shorter length takes
 * load away: nothing is read. Other changes of the same proposal are not counted (as a designed run's validate counts
 * none): the plan as it stands.
 *
 * Two statements: the athlete with the session (whether it is under way too: `underWaySql`), the proposal, the restore marker
 * and the week's sanctioned skips in one read — and, for an ease, a swap or a length of a session with a document, the account's library its
 * document's discipline is derived in (`revisability`'s run); for a change that can add load, the running around its day
 * — and the proposal's guarded upsert (propose_workout's own: never a pending proposal, never one another write changed
 * meanwhile).
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { accountState, coachProposals, corosWriteJobs, plannedWorkouts, plannedWorkoutStages, programs } from "@rg/database";
import { addDays, appAuthoredRow, coachOpSchema, dayLabel, docOriginRow, hasWatchAddress, humanizeWorkoutTitle, type Revisability } from "@rg/domain";
import type { ConditionProfile } from "@rg/exercise-library";
import { underWayNow, underWaySql, UNDER_WAY_WORDS } from "../session-guard.js";
import { FROZEN_STATES } from "../workout-doc-store.js";
import { runWireOf } from "../../env.js";
import { accountLibraryFrom, personalMovesSql } from "../account-library.js";
import { retimeOfRow, type RetimeExpectation, type RetimeStageFields } from "../adjust-retime.js";
import { easedRun, runOnWatch } from "../body-check.js";
import { FOLLOWS_WATCH_VERSION, NOT_ACTIONABLE, whyNotActionable } from "../coach-apply.js";
import { hardOnLegs, runCtxOf, runLoadAtSql, thresholdSql, weekOf } from "../designed-runs.js";
import { runLoadNotes, type RunCtx } from "@rg/workout";
import { horizonDays } from "../design-context.js";
import { COACH_REACH_DAYS } from "../design-limits.js";
import { clockIn, todayLeadRefusal } from "../design-time.js";
import { OPEN_PROPOSAL_STATUSES } from "../design-review.js";
import { revisabilityIn } from "../doc-workouts.js";
import { describeChange, isDocWorkoutOp, isPlanAdjustOp, planAdjustId, type PlanAdjustOp, type PlanChange, type PlanRowSnapshot } from "../proposal-kinds.js";
import { capInWords, isErr, mainRunIdOf, parseAct, prose } from "./act-common.js";
import { clipProse } from "../design-prose.js";
import { takesWatchCopy } from "../watch-copy-marker.js";
import { designProposalId, upsertProposal, type DocWorkoutOp } from "./propose.js";
import { dateField, DATE_SCHEMA, parsedArray, parsedJson, readAthlete, refuse, untrusted } from "./read-common.js";
import type { DesignTool, ToolContext, ToolErr, ToolOk } from "./types.js";

const WHY_MAX = 300;
const REASON_MAX = 200;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** A length the athlete can play: five minutes to five hours. */
const MINUTES = { min: 5, max: 300 } as const;
/** The most changes one proposal holds (the review's fix round, 4): its approve's plan read covers ten ops. */
export const MAX_CHANGES = 10;
/**
 * The sanctioned rest a rolling week holds: the thread coach's number (the dossier's "sanctioned rest used n of 1 this
 * rolling week"; garden-sync.ts: the FIRST sanctioned skip in any rolling 7 days is a rest day). A test holds the two
 * together.
 */
export const SANCTIONED_REST_PER_ROLLING_WEEK = 1;

/** An eased run's share of its length, by default (the new shape §5; the body check's own ease: about 70%). */
export const EASE_SHARE = 0.7;
/** The easier kinds a run may be swapped for (the new shape §5), each a run of that kind at an easy effort. */
const SWAP_TO = ["easy", "recovery"] as const;
/** How hard a run's kind is: a swap goes down it, never up or across. */
const RUN_RANK: Readonly<Record<string, number>> = { race: 5, quality: 4, long: 3, easy: 2, recovery: 1 };
/** An eased or swapped run's name, by its kind. */
const RUN_TITLE: Readonly<Record<string, string>> = { easy: "Easy run", long: "Long run", recovery: "Recovery run" };

const minutesField = z.number().int().min(MINUTES.min).max(MINUTES.max);
const change = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("skip"), reason: prose(REASON_MAX) }).strict(),
  z.object({ kind: z.literal("move"), toDate: dateField, toTime: z.string().regex(CLOCK, "must be a time like 17:30").optional() }).strict(),
  z.object({ kind: z.literal("adjust"), durationMinutes: minutesField }).strict(),
  // The new shape §5: the thread coach's single-session changes.
  z.object({ kind: z.literal("ease"), durationMinutes: minutesField.optional(), distanceKm: z.number().min(1).max(60).optional() }).strict(),
  z.object({ kind: z.literal("swap"), to: z.enum(SWAP_TO), durationMinutes: minutesField }).strict(),
  z.object({ kind: z.literal("remove") }).strict(),
  z.object({ kind: z.literal("restore") }).strict(),
]);
/** The words the athlete reads (a skip's reason, the change's why) are free text (Task 13's fix wave, §2.1; round 2, Minor
 * 8): kept up to four times their caps and clipped where they are stored, refused only past that, in words. */
const input = z.object({ workoutId: z.string().trim().min(1).max(120), change, why: prose(WHY_MAX) }).strict();

/** The session as the read gives it. */
interface Row {
  id: string;
  date: string;
  time: string | null;
  title: string;
  category: string;
  subtype: string | null;
  origin: string | null;
  completion: string;
  /** Under way or done in the app (`revisability`'s under_way). */
  content?: string | null;
  /** What says whether it is under way now (`underWaySql`, read with it). */
  underWay?: unknown;
  archived: string | null;
  sourceSec: number | null;
  fallbackSec: number | null;
  swid: string | null;
  sidp: string | null;
  spid: string | null;
  lvd: string | null;
  /** Its programme's care, when it has one (`config.careProfiles`): the profiles its sessions care for. */
  care: unknown;
  /** Its discipline and planned distance (an ease's), and whether the app put it on the watch (a remove's line). */
  sport?: string | null;
  meters?: number | null;
  pushed?: number | null;
  /** An ease's too (`easedRun`): its calendar block, whether COROS holds it as the import saw it, and its stages — a
   * length's too (`retimeOfRow`): each stage's place, kind, count, length and label. */
  blockSec?: number | null;
  sync?: string | null;
  stages?: unknown;
  /** Its workout document (a length re-times a designed run by it). */
  doc?: string | null;
  /** Its content fingerprint: a "Keep the watch's version" mark takes no length alone (watch-copy-marker.ts). */
  fp?: string | null;
}

const minutesOf = (r: Row): number | null => {
  const sec = r.sourceSec ?? r.fallbackSec;
  return typeof sec === "number" ? Math.round(sec / 60) : null;
};

/** The session as the manifest says it was. */
function snapshotOf(r: Row): PlanRowSnapshot {
  return {
    date: r.date,
    time: r.time ?? "",
    title: humanizeWorkoutTitle(r.title, r.category, r.subtype),
    minutes: minutesOf(r),
    category: r.category,
    origin: r.origin,
    onWatch: hasWatchAddress({ sourceWorkoutId: r.swid, sourceIdInPlan: r.sidp, sourceProgramId: r.spid, lastVerifiedCorosDate: r.lvd }),
    ...(r.pushed ? { appPushed: true } : {}),
  };
}

/** The first active profile a session's programme cares for (its `careProfiles`), or null: no care, or none on. */
function careOf(row: Row, active: readonly ConditionProfile[]): ConditionProfile | null {
  let ids: unknown = row.care;
  if (typeof ids === "string") {
    try {
      ids = JSON.parse(ids);
    } catch {
      ids = null;
    }
  }
  if (!Array.isArray(ids)) return null;
  const listed = ids as unknown[];
  return active.find((p) => listed.includes(p.id)) ?? null;
}

/** The profile's own words for its care, as a session's kind: "jaw care" (its care block's label), else "TMJ care". */
const careWords = (p: ConditionProfile): string =>
  p.care ? p.care.block.label.replace(/^([A-Z])(?=[a-z])/, (c) => c.toLowerCase()) : `${p.label} care`;

/** A set's main coach briefs; for now or later today it proposes (the review's fix round, 5). */
const isSet = (ctx: ToolContext): boolean => ctx.run.scope.kind === "week" || ctx.run.scope.kind === "next_n";

/** For a set the main coach briefs the shorter workout; for now or later today it proposes it. */
const shorterWorkout = (ctx: ToolContext): string =>
  isSet(ctx)
    ? "Skip it with adjust_plan and brief the shorter workout in plan_set; both are sent to the athlete together."
    : "Skip it with adjust_plan and propose the shorter workout with propose_workout; both are sent to the athlete together.";

/** For a set the main coach briefs a Studio workout's replacement; for now or later today it revises it. */
const reviseIt = (ctx: ToolContext): string =>
  isSet(ctx) ? "Brief its replacement in plan_set: a designer revises the workout itself." : "Revise it with propose_workout's revise target.";
/** A Studio or template workout isn't removed here: it is skipped — or revised, as above. */
const skipOrReviseIt = (ctx: ToolContext): string => {
  const revise = reviseIt(ctx);
  return `Skip it with adjust_plan, or ${revise.charAt(0).toLowerCase()}${revise.slice(1)}`;
};

/** The last day a change may touch (a session, or a move's day): an auto run's reach (COACH_REACH_DAYS: the request names
 * its days); a week's or the next N's plan read; now and later today, today plus seven days — a request may name another
 * day (the review's fix round, 4). */
function lastDay(ctx: ToolContext, today: string): string {
  if (ctx.run.scope.kind === "auto") return addDays(today, COACH_REACH_DAYS - 1);
  return isSet(ctx) ? addDays(today, horizonDays(ctx.run.scope.kind, ctx.run.scope.n ?? 3) - 1) : addDays(today, 7);
}

const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** The changes a revisable workout never takes here: it is revised (`revise_instead`). A remove isn't one: revising
 * can't take a session off the plan, so only a document workout of the athlete's is refused it (`docOriginRow`). */
const REVISED_NOT: ReadonlySet<string> = new Set(["ease", "swap", "adjust"]);

/**
 * Why this change can't be made to this session, by the applier's and the thread coach's own rules — and, for the
 * changes a revisable workout never takes, `revisability`'s (`verdict`: read for those alone) — null when it can.
 */
function refusalOf(
  ctx: ToolContext,
  row: Row | null,
  c: z.output<typeof change>,
  today: string,
  workoutId: string,
  clock: { minutes: number },
  verdict: Revisability | null,
): ToolErr | null {
  if (!row || row.archived) {
    return refuse("not_found", `No planned session of the athlete's has id ${JSON.stringify(workoutId)}.`, "Use an id from read_plan.");
  }
  // Started, and its save could still land: it may be running on another device (R-APP-N2). Its state answers first when that
  // is done with (done, skipped, missed) — so a restore of a skipped session isn't held by a Start.
  if (!(FROZEN_STATES as readonly string[]).includes(row.completion) && underWayNow({ contentState: row.content ?? null, effectiveDate: row.date }, row.underWay, today)) {
    return refuse("under_way", UNDER_WAY_WORDS, "Leave this session as it is, and change one still to come.");
  }
  // A restore reaches a skipped session (the thread coach's one op whose purpose is a resolved row), still to come.
  if (c.kind === "restore") {
    if (row.completion !== "skipped") {
      return refuse("not_skipped", `That session is ${row.completion === "scheduled" || row.completion === "planned" ? "on the plan" : `already ${row.completion}`}: only a skipped one is put back.`, "Restore a skipped session — read_plan marks them.");
    }
    if (row.date < today) return refuse("not_changeable", `That session ${NOT_ACTIONABLE.past}: only a skip still to come is put back.`, "Restore a skipped session of today or later.");
  } else {
    const why = whyNotActionable({ archivedAt: row.archived, completionState: row.completion, effectiveDate: row.date }, today);
    if (why !== undefined) {
      return refuse("not_changeable", `That session ${why}.`, "Change a session still to come — read_plan lists them.");
    }
  }
  const last = lastDay(ctx, today);
  if (row.date > last) {
    return refuse("beyond_horizon", `That session is on ${row.date}, past the plan this run reads (to ${last}).`, `Change a session up to ${last} — read_plan lists them.`);
  }
  // The thread coach's single-session changes (the new shape §5): a revisable workout is revised (`revisability`: a
  // Studio or template workout, or a coach or watch-plan session that isn't a run, rest or race — the revise adopts it),
  // a programme session (its reason, `programme`: its origin) skipped or moved — and the race stays. A document workout
  // that can't be revised just now (under way) is still its document's. A remove takes a session off the plan, which no
  // revise does: only the athlete's own document workout (`docOriginRow`) is refused it here, as before the adoption — a
  // coach or watch-plan session's remove is never refused for being revisable (a race still stays, below; the approve's
  // `planVerdict` lets the rest).
  const revised = (c.kind !== "remove" && verdict?.ok === true) || docOriginRow({ origin: row.origin });
  if (c.kind === "ease" || c.kind === "swap" || c.kind === "remove") {
    if (revised) {
      return refuse("revise_instead", `That workout is revised, not ${c.kind === "remove" ? "removed" : "eased"} here: its document is what changes.`, c.kind === "remove" ? skipOrReviseIt(ctx) : reviseIt(ctx));
    }
    if (appAuthoredRow({ origin: row.origin })) {
      return refuse("programme_session", `A programme session is skipped or moved, never ${c.kind === "remove" ? "removed" : "eased or swapped"}.`, c.kind === "remove" ? "Skip it with adjust_plan instead." : shorterWorkout(ctx));
    }
    if (row.category === "race") return refuse("race_day", `${dayLabel(row.date)} holds the athlete's race: it stays as it is.`, "Leave the race on the plan and design around it.");
  }
  if (c.kind === "ease" || c.kind === "swap") {
    if (!(row.category in RUN_RANK) || (row.sport ?? "run") !== "run") {
      return refuse("not_a_run", `That session is ${row.category}, not a run: ease and swap change a watch-plan run.`, "Skip it, or propose an easier workout beside it.");
    }
    const now = minutesOf(row);
    if (c.kind === "ease") {
      const shorter = c.durationMinutes !== undefined ? now === null || c.durationMinutes < now : true;
      const nearer = c.distanceKm !== undefined ? !row.meters || c.distanceKm * 1000 < row.meters : true;
      if (!shorter || !nearer) {
        return refuse("not_easier", `That run is ${now ?? "?"} min${row.meters ? `, ${Math.round(row.meters / 100) / 10} km` : ""}: an ease makes it shorter.`, "Give a shorter durationMinutes or distanceKm, or leave both out for about 70% of it.");
      }
      if (now === null && c.durationMinutes === undefined) {
        return refuse("no_length", "That run states no length to ease from.", "Give durationMinutes.");
      }
    } else if ((RUN_RANK[c.to] ?? 0) >= (RUN_RANK[row.category] ?? 0)) {
      return refuse("not_easier", `That run is already ${row.category}: a swap is for an easier kind.`, `Swap it for a kind easier than ${row.category}, or ease it.`);
    }
  }
  if (c.kind === "skip" && row.category === "race") {
    return refuse("race_day", `${dayLabel(row.date)} holds the athlete's race: a skip would take it off the plan.`, "Leave the race on the plan and design around it; the athlete decides about their race.");
  }
  if (c.kind === "move" && row.category === "race") {
    return refuse("race_day", "A race can't be moved: its day is the race's.", "Leave the race where it is and design around it.");
  }
  if (c.kind === "adjust") {
    // Ruling 3-R13: a session the app builds has its build's length — and a revisable workout's is its document's.
    if (revised) return refuse("revise_instead", "That workout's length is its document's: it is revised, not re-timed here.", reviseIt(ctx));
    if (appAuthoredRow({ origin: row.origin })) return refuse("programme_session", "A programme session can't be re-timed.", shorterWorkout(ctx));
    if (minutesOf(row) === c.durationMinutes) {
      return refuse("no_change", `That session is already ${c.durationMinutes} min.`, "Leave it as it is, or choose another length.");
    }
  }
  if (c.kind === "move") {
    if (c.toDate < today) return refuse("past_date", `${c.toDate} is before today (${today}) where the athlete is.`, "Move it to today or a later day.");
    if (c.toDate > last) return refuse("beyond_horizon", `${c.toDate} is past the plan this run reads (to ${last}).`, `Move it to a day up to ${last}.`);
    if (c.toDate === row.date && (c.toTime ?? row.time) === row.time) {
      return refuse("no_change", `That session is already on ${c.toDate}${row.time ? ` at ${row.time}` : ""}.`, "Leave it as it is, or choose another day or time.");
    }
    // Never at a past time (the polish round, 1): a move to today — at its toTime, or at the time it keeps, as the
    // applier keeps it — lands at least 15 minutes after now in the athlete's zone.
    if (c.toDate === today) {
      const kept = c.toTime ?? row.time ?? "07:00";
      const late = todayLeadRefusal(kept, clock);
      if (late) {
        const which = c.toTime ? "" : ` (with no toTime it keeps its own time, ${kept})`;
        return refuse(
          late.error,
          `${late.why}${which}`,
          late.earliest ? `Give change.toTime, HH:MM, ${late.earliest} or later — or move it to another day.` : "No time is left today: move it to another day, or leave it.",
        );
      }
    }
  }
  return null;
}

/**
 * `revisability` of the session as read (doc-workouts.ts `revisabilityIn`, the Studio's own reading): a document's
 * discipline derived in the account's library, read with it (`raw`: personalMovesSql's column, there for a session with a
 * document) — no statement.
 */
async function revisabilityOfRow(ctx: ToolContext, row: Row, today: string, raw: unknown): Promise<Revisability> {
  const all = row.doc ? (await accountLibraryFrom(ctx.db, ctx.userId, raw)).all : [];
  return revisabilityIn(
    { origin: row.origin, category: row.category, sport: row.sport ?? null, completionState: row.completion, contentState: row.content ?? null, effectiveDate: row.date, workoutDoc: row.doc ?? null },
    today,
    all,
  );
}

/**
 * The thread coach's own op for a change (its schema's parse): a skip, move or length as asked; an ease or a swap as the
 * thread coach's `ease` carrying the eased session — a run of an easy effort, its kind kept (an easy, long or recovery
 * run; a harder one eased is an easy run) or the easier kind swapped to, at the length or distance asked for, else about
 * EASE_SHARE of its own (by distance when it states one); a remove or a restore as they are.
 */
function coachOpOf(c: z.output<typeof change>, row: Row, workoutId: string): PlanChange {
  if (c.kind !== "ease" && c.kind !== "swap") return coachOpSchema.parse({ ...c, workoutId }) as PlanChange;
  const op = (session: Record<string, unknown>) => coachOpSchema.parse({ kind: "ease", workoutId, session }) as PlanChange;
  const timed = (category: string, title: string, minutes: number) => ({
    category,
    title,
    durationMinutes: minutes,
    run: { blocks: [{ kind: "duration", value: minutes, intensity: "easy" }] },
  });
  const now = minutesOf(row);
  // A swap never lengthens the session it replaces: its length is capped at the original's.
  if (c.kind === "swap") return op(timed(c.to, RUN_TITLE[c.to] ?? "Easy run", now !== null ? Math.min(c.durationMinutes, now) : c.durationMinutes));
  // The ease is the body check's own (`easedRun`, one rule): about 70% of the run, its kind kept or made easy — by TIME
  // when the run is on the watch (the wire carries no distance: a distance block would leave the watch holding the old
  // run, or take it off), by its distance when off the watch and the plan prescribes it so.
  const onWatch = runOnWatch({ sourceWorkoutId: row.swid ?? "", sourceIdInPlan: row.sidp, sourceProgramId: row.spid, lastVerifiedCorosDate: row.lvd ?? "", corosSyncState: row.sync ?? "" });
  const eased = easedRun(
    {
      title: row.title,
      category: row.category,
      qualitySubtype: row.subtype,
      sourceEstimatedDurationSeconds: row.sourceSec,
      fallbackEstimatedDurationSeconds: row.fallbackSec,
      calendarBlockDurationSeconds: row.blockSec ?? (now ?? MINUTES.min) * 60,
      expectedDistanceMeters: row.meters ?? null,
    },
    parsedStages(row.stages),
    onWatch,
  );
  const category = eased?.session.category ?? (row.category === "long" || row.category === "recovery" ? row.category : "easy");
  const title = eased?.session.title ?? RUN_TITLE[category] ?? "Easy run";
  if (c.durationMinutes !== undefined) return op(timed(category, title, c.durationMinutes));
  if (c.distanceKm !== undefined) {
    // The distance asked for, at the run's own pace: its time on the watch, its distance off it.
    const pace = now !== null && row.meters ? (now * 60) / row.meters : null;
    const minutes = pace !== null ? Math.max(MINUTES.min, Math.round((c.distanceKm * 1000 * pace) / 60)) : (eased?.session.durationMinutes ?? MINUTES.min);
    if (onWatch) return op(timed(category, title, minutes));
    return op({ category, title, durationMinutes: minutes, run: { blocks: [{ kind: "distance", value: Math.round(c.distanceKm * 1000), intensity: "easy" }] } });
  }
  return eased ? op(eased.session) : op(timed(category, title, Math.max(MINUTES.min, Math.round((now ?? MINUTES.min) * EASE_SHARE))));
}

/**
 * A length by the rule (the owner's decision, 2026-10-20; adjust-retime.ts): the structured run re-timed from the row
 * and its stages as they stand — what the card says and the applier checks again at the tap — or `length_only`.
 */
function retimeOf(row: Row, minutes: number, threshold: unknown, ctx: ToolContext) {
  const t = parsedJson(threshold) as { v?: unknown } | null;
  const stages = (parsedArray(row.stages) as Array<Record<string, unknown>>).flatMap((s): RetimeStageFields[] => {
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    const num = (v: unknown) => (typeof v === "number" ? v : null);
    return typeof s.id === "string" && typeof s.kind === "string" && typeof s.durationType === "string"
      ? [{ id: s.id, parentStageId: str(s.parentStageId), ord: num(s.ord) ?? 0, kind: s.kind, repeatCount: num(s.repeatCount), durationType: s.durationType, durationSeconds: num(s.durationSeconds), distanceMeters: num(s.distanceMeters), label: str(s.label) }]
      : [];
  });
  return retimeOfRow(
    {
      id: row.id,
      sport: row.sport ?? "run",
      title: row.title,
      category: row.category,
      qualitySubtype: row.subtype,
      sourceEstimatedDurationSeconds: row.sourceSec,
      fallbackEstimatedDurationSeconds: row.fallbackSec,
      calendarBlockDurationSeconds: row.blockSec ?? (row.fallbackSec ?? 0),
      workoutDoc: row.doc ?? null,
    },
    stages,
    minutes,
    { thresholdSecPerKm: typeof t?.v === "number" ? t.v : null, runWire: runWireOf(ctx.env) },
  );
}

/** A row's stages as the read gives them (JSON): what `easedRun` reads of them. */
function parsedStages(raw: unknown): Array<{ id: string; parentStageId: string | null; durationType: string }> {
  const list = typeof raw === "string" ? (parsedJson(raw) as unknown) : raw;
  return (Array.isArray(list) ? list : []).flatMap((s) => {
    const x = s as { id?: unknown; parentStageId?: unknown; durationType?: unknown } | null;
    return typeof x?.id === "string" && typeof x.durationType === "string"
      ? [{ id: x.id, parentStageId: typeof x.parentStageId === "string" ? x.parentStageId : null, durationType: x.durationType }]
      : [];
  });
}

/** The changes that can add load (S4): a move, a length, a restore — a length only when longer, judged once read. */
const LOADS: ReadonlySet<string> = new Set(["move", "adjust", "restore"]);
const HARD_RUNS: ReadonlySet<string> = new Set(["quality", "race"]);

/**
 * The load a change adds, in the validator's words (see THE LOAD in the header): the session as it will stand — its day
 * (a move's), its minutes (a length's, else its own) — against the running around that day (`raw`: `runLoadAtSql`'s
 * column). A run is judged as a run; a strength session hard on the legs (its document's) against hard running alone; any
 * other session not at all. Only what the change can cause.
 */
function loadIssues(row: Row, c: z.output<typeof change>, raw: unknown, retimed: number | null): Array<{ code: string; message: string }> {
  if (!LOADS.has(c.kind) || raw === null || raw === undefined) return [];
  const before = minutesOf(row);
  const minutes = c.kind === "adjust" ? (retimed ?? c.durationMinutes) : before;
  if (c.kind === "adjust" && before !== null && minutes !== null && minutes <= before) return [];
  const date = c.kind === "move" ? c.toDate : row.date;
  const run: RunCtx = runCtxOf(raw);
  const isRun = (row.sport ?? "run") === "run";
  const legs = !isRun && row.sport === "strength" && hardOnLegs(row.doc ?? null);
  if (!isRun && !legs) return [];
  const notes = runLoadNotes({ date, minutes: minutes ?? 0, hard: legs || HARD_RUNS.has(row.category), long: row.category === "long", ...(legs ? { legs } : {}) }, run);
  // What the change can cause: a move inside its week, its day alone; a longer length, its week alone. A session that
  // states no length has no minutes to count toward its week.
  const sameWeek = c.kind === "move" && weekOf(c.toDate).start === weekOf(row.date).start;
  return notes
    .filter((n) => (n.code === "run_hard_close" ? c.kind !== "adjust" : !sameWeek && minutes !== null))
    .map((n) => ({ code: n.code, message: n.message }));
}

/** The rolling week's sanctioned rest, as a result counts it. */
interface SanctionedRest {
  usedThisWeek: number;
  inProposal: number;
  allowance: number;
}

/** What a stored change answers: the change as the manifest says it — its words marked (a session's name is an
 * import's, a skip's reason the model's; the review's fix round, 6) — and the coach's why, marked. */
function storedAnswer(proposalId: string, op: PlanAdjustOp, o: { replaced?: boolean; sanctionedRest?: SanctionedRest } = {}): ToolOk {
  const words = describeChange(op);
  return {
    data: {
      stored: true,
      proposalId,
      opId: op.id,
      ...(o.replaced ? { replaced: true } : {}),
      change: {
        date: words.date,
        ...(words.time ? { time: words.time } : {}),
        summary: untrusted(words.summary),
        was: words.was,
        effect: words.effect === null ? null : untrusted(words.effect),
      },
      why: untrusted(op.why),
      issues: op.issues,
      ...(o.sanctionedRest ? { sanctionedRest: o.sanctionedRest } : {}),
      next: "It is sent to the athlete with your proposal, never reviewed: the athlete approves or declines it with the rest.",
    },
    summary: `Plan change: ${words.title}${op.op.kind === "move" ? "" : ` (${dayLabel(op.date)})`}`,
    receipt: { proposalId, opId: op.id, workoutId: op.op.workoutId, change: op.op.kind },
  };
}

export const adjustPlan: DesignTool = {
  name: "adjust_plan",
  description:
    "The main coach: change a session on the plan, in your proposal — skip, move, re-time, ease or swap a watch-plan run for an easier one, remove it, or restore a skipped one (a programme session is only skipped or moved; a Studio workout is revised with propose_workout). One change per session; a second replaces it. Never reviewed: the athlete approves each.",
  inputSchema: {
    type: "object",
    properties: {
      workoutId: { type: "string", description: "The session's id (read_plan)." },
      change: {
        anyOf: [
          {
            type: "object",
            properties: { kind: { const: "skip" }, reason: { type: "string", description: `Why you're taking it off, for the athlete: ${capInWords(REASON_MAX)}.` } },
            required: ["kind", "reason"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: { kind: { const: "move" }, toDate: DATE_SCHEMA, toTime: { type: "string", description: "HH:MM, the athlete's local time (optional)." } },
            required: ["kind", "toDate"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: { kind: { const: "adjust" }, durationMinutes: { type: "integer", minimum: MINUTES.min, maximum: MINUTES.max } },
            required: ["kind", "durationMinutes"],
            additionalProperties: false,
          },
          {
            type: "object",
            description: "A watch-plan run made easy and shorter: the length given, else about 70% of it — by time on the watch (a distance given is its time at the run's pace).",
            properties: { kind: { const: "ease" }, durationMinutes: { type: "integer", minimum: MINUTES.min, maximum: MINUTES.max }, distanceKm: { type: "number" } },
            required: ["kind"],
            additionalProperties: false,
          },
          {
            type: "object",
            description: "A watch-plan run swapped for an easier kind of run, never longer than it.",
            properties: { kind: { const: "swap" }, to: { enum: [...SWAP_TO] }, durationMinutes: { type: "integer", minimum: MINUTES.min, maximum: MINUTES.max } },
            required: ["kind", "to", "durationMinutes"],
            additionalProperties: false,
          },
          { type: "object", description: "Off the plan entirely (not rest).", properties: { kind: { const: "remove" } }, required: ["kind"], additionalProperties: false },
          { type: "object", description: "A skipped session back on the plan.", properties: { kind: { const: "restore" } }, required: ["kind"], additionalProperties: false },
        ],
      },
      why: { type: "string", description: `Why, in one plain line the athlete reads beside the change: ${capInWords(WHY_MAX)}.` },
    },
    required: ["workoutId", "change", "why"],
    additionalProperties: false,
  },
  statementCost: 2,
  // REBASED 2026-11-06 (audit fixes, safety): a move, a longer length or a restore reads the running around its day in
  // the athlete statement (no statement more) and judges it — design-cpu-bench 8x, a run moved into the next week beside a
  // Studio strength day: 0.24 ms scaled p50 (a loaded runner) — 0.3 still holds.
  cpuWeight: 0.3,
  roles: ["main"],
  async run(ctx, raw) {
    const parsed = parseAct(
      input,
      raw,
      "workoutId, change ({ kind: skip, reason } or { kind: move, toDate, toTime? } or { kind: adjust, durationMinutes } or { kind: ease, durationMinutes?, distanceKm? } or { kind: swap, to, durationMinutes } or { kind: remove } or { kind: restore }) and why",
    );
    if (isErr(parsed)) return parsed;
    // Clipped where the athlete reads them (§2.1): the change's why, a skip's reason.
    const p = {
      ...parsed,
      why: clipProse(parsed.why, WHY_MAX),
      change: parsed.change.kind === "skip" ? { ...parsed.change, reason: clipProse(parsed.change.reason, REASON_MAX) } : parsed.change,
    };
    const mainRunId = mainRunIdOf(ctx);
    if (ctx.run.role !== "main" || !mainRunId) return refuse("not_for_role", "Only the main coach changes the plan.", "Say in your finish line what you would change.");
    const proposalId = designProposalId(mainRunId);
    const pw = plannedWorkouts;
    const { athlete, extra } = await readAthlete(ctx.db, ctx.userId, ctx.now, {
      row: sql`(select json_object('id', ${pw.id}, 'date', ${pw.effectiveDate}, 'time', ${pw.effectiveTime}, 'title', ${pw.title},
          'category', ${pw.category}, 'subtype', ${pw.qualitySubtype}, 'origin', ${pw.origin}, 'completion', ${pw.completionState}, 'content', ${pw.contentState}, 'underWay', ${underWaySql()},
          'archived', ${pw.archivedAt}, 'sourceSec', ${pw.sourceEstimatedDurationSeconds}, 'fallbackSec', ${pw.fallbackEstimatedDurationSeconds},
          'swid', ${pw.sourceWorkoutId}, 'sidp', ${pw.sourceIdInPlan}, 'spid', ${pw.sourceProgramId}, 'lvd', ${pw.lastVerifiedCorosDate},
          'sport', ${pw.sport}, 'meters', ${pw.expectedDistanceMeters}, 'blockSec', ${pw.calendarBlockDurationSeconds}, 'sync', ${pw.corosSyncState},
          'stages', (select json_group_array(json_object('id', st.id, 'parentStageId', st.parent_stage_id, 'durationType', st.duration_type,
              'ord', st.ord, 'kind', st.kind, 'repeatCount', st.repeat_count, 'durationSeconds', st.duration_seconds,
              'distanceMeters', st.distance_meters, 'label', st.label))
            from ${plannedWorkoutStages} st where st.workout_id = ${pw.id}),
          'doc', ${pw.workoutDoc}, 'fp', ${pw.sourceContentFingerprint},
          'pushed', exists(select 1 from ${corosWriteJobs} j where j.id = ${pw.id} || '-push' and j.user_id = ${ctx.userId}),
          'care', (select case when json_valid(${programs.config}) then json_extract(${programs.config}, '$.careProfiles') end
            from ${programs} where ${programs.id} = ${pw.planId} and ${programs.userId} = ${ctx.userId}))
        from ${pw} where ${pw.id} = ${p.workoutId} and ${pw.userId} = ${ctx.userId})`,
      propOps: sql`(select ${coachProposals.ops} from ${coachProposals} where ${coachProposals.id} = ${proposalId} and ${coachProposals.userId} = ${ctx.userId})`,
      propStatus: sql`(select ${coachProposals.status} from ${coachProposals} where ${coachProposals.id} = ${proposalId} and ${coachProposals.userId} = ${ctx.userId})`,
      restoring: sql`(select ${accountState.restoreId} from ${accountState} where ${accountState.userId} = ${ctx.userId})`,
      // A length re-times a designed run's distances at their paces, from the athlete's threshold.
      threshold: thresholdSql(ctx.userId),
      // The running around the session's day after a change that can add load (S4): the validator's rules read it.
      ...(LOADS.has(p.change.kind) ? { load: runLoadAtSql(ctx.userId, p.workoutId, p.change.kind === "move" ? p.change.toDate : null) } : {}),
      // The thread coach's agreed rest, the days it lands on as the garden lands it (garden-sync.ts: its own day, or the day it
      // was resolved when that is later), from a week before the UTC day on — ahead too, for a skip ahead's own week (R1.6).
      // The athlete's today is known only after this read: a day more holds it. Counted below, a skip's own rolling week each.
      sanctioned: sql`(select json_group_array(max(${pw.effectiveDate}, coalesce(${pw.resolutionDate}, ${pw.effectiveDate}))) from ${pw} where ${pw.userId} = ${ctx.userId}
        and ${pw.sanctionedBy} = 'coach' and ${pw.completionState} in ('skipped', 'missed')
        and max(${pw.effectiveDate}, coalesce(${pw.resolutionDate}, ${pw.effectiveDate})) >= ${addDays(ctx.now.toISOString().slice(0, 10), -8)})`,
      // A change a revisable workout never takes: whether the session is one (`revisability`) reads its document's
      // discipline, derived in the account's library — read here, in the same statement, for a session with a document.
      ...(REVISED_NOT.has(p.change.kind)
        ? {
            library: sql`case when exists (select 1 from ${pw} where ${pw.id} = ${p.workoutId} and ${pw.userId} = ${ctx.userId} and ${pw.workoutDoc} is not null)
              then ${personalMovesSql(ctx.userId)} end`,
          }
        : {}),
    });
    const opsText = typeof extra.propOps === "string" ? extra.propOps : null;
    const all = ((opsText ? parsedJson(opsText) : null) as unknown[] | null) ?? [];
    const changes = all.filter(isPlanAdjustOp);

    // A replay of this very call: what it stored — or, when a later change of the session replaced it, that.
    if (ctx.toolUseId) {
      const stored = changes.find((c) => c.toolUseId === ctx.toolUseId);
      if (stored) return storedAnswer(proposalId, stored);
      if (changes.some((c) => c.replaces?.includes(ctx.toolUseId!))) {
        return { data: { stored: true, proposalId, superseded: true, note: "a later change of this session replaced this one" }, summary: "An earlier change, already replaced" };
      }
    }

    const status = typeof extra.propStatus === "string" ? extra.propStatus : null;
    if (status === "pending") return refuse("proposal_pending", "Your proposal is already with the athlete.", "Call finish.");
    if (status !== null && !(OPEN_PROPOSAL_STATUSES as readonly string[]).includes(status)) {
      return refuse("proposal_closed", `This design's proposal is already ${status}.`, "Finish: say what you would change, and the athlete can ask again.");
    }
    if (typeof extra.restoring === "string" && extra.restoring.length > 0) {
      return refuse("restoring", "The athlete's account is being restored right now.", "Finish, and say the change can be asked for again once the restore is done.");
    }
    const row = parsedJson(extra.row) as Row | null;
    const verdict = row && !row.archived && REVISED_NOT.has(p.change.kind) ? await revisabilityOfRow(ctx, row, athlete.today, extra.library) : null;
    const refused = refusalOf(ctx, row, p.change, athlete.today, p.workoutId, clockIn(athlete.tz, ctx.now), verdict);
    if (refused) return refused;
    if (all.some((o) => isDocWorkoutOp(o) && (o as DocWorkoutOp).target.kind === "revise" && (o as DocWorkoutOp & { target: { workoutId: string } }).target.workoutId === p.workoutId)) {
      return refuse("target_taken", "A workout of this proposal already revises that session.", "Change the revision instead, or leave the session as it is.");
    }
    // A change of a session already changed replaces it; a new one must fit (the review's fix round, 4).
    if (!changes.some((c) => c.op.workoutId === p.workoutId) && changes.length >= MAX_CHANGES) {
      return refuse(
        "too_many_changes",
        `This proposal already holds ${MAX_CHANGES} changes to planned sessions, the most one proposal holds.`,
        "Leave this session as it is, or change one already in the proposal instead (a second change of a session replaces its first).",
      );
    }

    // A STRUCTURED RUN'S LENGTH IS RE-TIMED BY THE RULE (the owner's decision, 2026-10-20): what the card says, kept on
    // the op for the applier to find again at the tap — or refused in the rule's words; null: the length alone.
    let retime: RetimeExpectation | null | undefined;
    if (p.change.kind === "adjust") {
      const r = retimeOf(row!, p.change.durationMinutes, extra.threshold, ctx);
      if (r.kind === "refused") return refuse(r.refusal, r.reason, "Ease it with adjust_plan (easy and shorter), or design the run you want and skip this one.");
      if (r.kind === "unchanged") {
        return refuse("no_change", `Re-timed by its structure, that run stays ${r.minutes} min: its reps come no nearer ${p.change.durationMinutes}.`, "Leave it as it is, choose another length, or ease it.");
      }
      retime = r.kind === "retimed" ? r.expect : null;
      // A session taking the watch's version (review L1): the next read takes the watch's copy whole, its length with
      // it — a length alone would be undone without a word, while its card said only the plan's length changes.
      if (retime === null && takesWatchCopy(row!.fp)) {
        return refuse(
          "follows_watch_version",
          `${FOLLOWS_WATCH_VERSION.charAt(0).toUpperCase()}${FOLLOWS_WATCH_VERSION.slice(1)}.`,
          "Leave its length as it is: it can be changed once Run Garden has read the watch's version at the next sync.",
        );
      }
    }
    // The thread coach's own op, as its schema stores one (an ease's or a swap's eased session built from the row).
    const op = coachOpOf(p.change, row!, p.workoutId);
    const snapshot = snapshotOf(row!);
    const at = ctx.now.toISOString();
    const toolUseId = ctx.toolUseId ?? `call-${at}`;
    const id = planAdjustId(p.workoutId);
    const before = changes.find((c) => c.id === id);
    // The rolling week's sanctioned rest (the thread coach's rule), by date (R1.6): the week that ends on this session's day
    // (today's, for one already behind), as the garden counts a skip's — the agreed rest landing in it, and this proposal's own
    // skips on its days once this change is in it. A skip a week or more away is another week's.
    const weekTo = snapshot.date > athlete.today ? snapshot.date : athlete.today;
    const weekFrom = addDays(weekTo, -6);
    const inWeek = (d: unknown): d is string => typeof d === "string" && d >= weekFrom && d <= weekTo;
    const usedThisWeek = (parsedArray(extra.sanctioned) as unknown[]).filter(inWeek).length;
    const inProposal = changes.filter((c) => c.id !== id && c.op.kind === "skip" && inWeek(c.date > athlete.today ? c.date : athlete.today)).length + (op.kind === "skip" ? 1 : 0);
    const sanctionedRest: SanctionedRest = { usedThisWeek, inProposal, allowance: SANCTIONED_REST_PER_ROLLING_WEEK };
    const restNote =
      op.kind === "skip" && usedThisWeek + inProposal > SANCTIONED_REST_PER_ROLLING_WEEK
        ? [{ code: "sanctioned_rest", message: `This would be the ${ordinal(usedThisWeek + inProposal)} sanctioned skip in a rolling week: only the first counts as a rest day for the garden; further ones are merely neutral.` }]
        : [];
    // A session of a programme that cares for an active profile (fix wave 3B, B-I6): skipped or moved, said plainly.
    const cared = careOf(row!, athlete.profiles);
    const careNote =
      cared && (op.kind === "skip" || op.kind === "move") ? [{ code: "care_session", message: `This ${op.kind === "skip" ? "skips" : "moves"} a ${careWords(cared)} session.` }] : [];
    const next: PlanAdjustOp = {
      kind: "plan_adjust",
      id,
      op,
      ...(p.change.kind === "swap" ? { verb: "swap" as const } : {}),
      ...(retime !== undefined ? { retime } : {}),
      why: p.why,
      issues: [
        // Re-timed by the rule, the watch gets the new version; a length alone leaves the watch's copy as it is.
        ...(op.kind === "adjust" && !retime && snapshot.onWatch ? [{ code: "watch_unchanged", message: "The watch keeps its copy as it is: only the plan's length changes." }] : []),
        ...careNote,
        ...restNote,
        // The load it adds, in the validator's words (S4).
        ...loadIssues(row!, p.change, extra.load, retime ? retime.minutes : null),
      ],
      date: snapshot.date,
      row: snapshot,
      toolUseId,
      ...(before ? { replaces: [...(before.replaces ?? []), before.toolUseId] } : {}),
      at,
    };
    const ops = before ? all.map((o) => (o === before ? next : o)) : [...all, next];
    if (!(await upsertProposal(ctx, proposalId, ops, opsText, at))) {
      return refuse("proposal_changed", "The proposal was changed while the change was being stored.", "Call adjust_plan again with the same change.");
    }
    return storedAnswer(proposalId, next, { replaced: !!before, sanctionedRest });
  },
};
