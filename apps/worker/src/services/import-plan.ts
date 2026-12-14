import { and, eq, gte, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import {
  calendarEventSuppressions,
  corosWriteJobs,
  plannedWorkoutStages,
  plannedWorkouts,
  syncIntents,
  trainingPlanVersions,
  trainingPlans,
  workoutCompletionMatches,
} from "@rg/database";
import {
  addDays,
  appAuthoredRow,
  coachDeleteWorkoutJobSchema,
  COACH_STAMPING_JOB_KINDS,
  docOriginRow,
  newId,
  nowInstant,
  programSessionPushJobSchema,
  todayInZone,
  watchAddressOf,
  WATCH_CREATE_JOB_KINDS,
  type ArchiveReason,
  type ProgramSessionPushJob,
  type PlannedStage,
  type UserPreferences,
  type WorkoutDoc,
} from "@rg/domain";
import { classifyWorkout, estimateDuration, summarizeStages } from "@rg/scheduling";
import type { SourcePlannedWorkout, TrainingPlanInfo } from "@rg/providers";
import { isSpikeStamp } from "@rg/coros";
import { isRuntimeLimit } from "./runtime-limit.js";
import { chunkIds, insertBatches, runAtomically, type AtomicStatement, type Db } from "./db.js";
import { separateDayCollisions, windowTimeFor } from "./day-placement.js";
import { loadOwnProgramNames, unstampTitle } from "./coros-stamp.js";
import { openMoveIntents, resolveIntent } from "./sync-intents.js";
import { adoptsWatchCopy, watchCopyBase } from "./watch-copy-marker.js";
import { dismissSyncNote, dismissSyncNotesOf, postSyncNote } from "./sync-notes.js";
import { stillOpen } from "./session-guard.js";
import { markMirrorOwed } from "./mirror-owed.js";
import { reconcileWorkout } from "./reconcile.js";
import { SETTLED_PUSH, sentBuildIdOf } from "./session-build.js";
import { queueUnpush, unpushJobId } from "./watch-push.js";
import { ADOPTED_COPY_JOB_SUFFIX, adoptedCopyJobId } from "./plan-mutations.js";
import { docForStages, newRowDocColumns, revisionInserts, updateDocColumns } from "./workout-doc-store.js";
import { plannedRowColumns, type PlannedRow } from "./planned-columns.js";

/**
 * Plan import + COROS reconciliation (rules 1–11 of the sync spec, see
 * docs/SYNC_AND_RECONCILIATION.md). Idempotent: re-importing the same snapshot
 * is a no-op.
 */

export interface ImportInput {
  userId: string;
  plan: TrainingPlanInfo;
  workouts: SourcePlannedWorkout[];
  /** The date range this snapshot covers (for absence detection). */
  rangeStart: string;
  rangeEnd: string;
  /**
   * The read covered COROS's whole schedule span (the cloud read's six-hourly full read), not just the hourly
   * today-14 … today+7. Only a full read proves a sent program session's copy absent, or a stamp's carrier its only
   * one (ruling 3-R16, audit 3-A life L-6): a copy the athlete moved further out is simply outside a short window.
   * Absent = a short read.
   */
  fullSchedule?: boolean;
  /**
   * The watch switch is on (`WATCH_PUSH_ENABLED`): with the athlete's COROS writes, what lets the mirror put a lost or
   * changed copy back (`sweepPutsBack`). Absent = off: the athlete is told the copy is gone, as before the mirror.
   */
  watchPush?: boolean;
  source: "bridge" | "fixture" | "official";
}

export interface ImportStats {
  planId: string;
  created: number;
  updatedDates: number;
  updatedContent: number;
  archivedMissing: number;
  /** Rows resurrected because COROS demonstrably still schedules them. */
  unarchived: number;
  /** Workouts skipped because their plan is a COROS template/sample plan. */
  skippedForeignWorkouts: number;
  /** Rows rewritten in place because COROS recycled their idInPlan slot. */
  replacedRecycled: number;
  /** Mirror copies archived so each real session shows exactly once. */
  dedupedMirrors: number;
  verifiedJobs: number;
  conflicts: number;
  /** Rows whose stage_summary was re-derived because the FORMATTER changed,
   * not the workout. Never counts as a content change (no plan version, no
   * sync note, no calendar state flip) — see the heal below. */
  rewordedSummaries: number;
  /** Sessions given a non-colliding time because their day was double-booked. */
  separatedTimes: number;
  /** Wire workouts whose stored address was claimed by more than one row. */
  contestedAddresses: number;
  unchanged: number;
  /** Rows this read could not write (their content batch and their own retry failed); the next read tries again. */
  failedWrites: number;
}

/** A planned row as the import reads it: without its workout document, which the import never reads. */
type StoredWorkout = PlannedRow;

/** An adopted row's old-copy delete the lane settled (`copyStuckAt` in the import). */
interface StuckCopy {
  jobId: string;
  workoutId: string;
  /** As read — and `queued` once this read sends it again. */
  status: "verified" | "failed" | "queued";
  payload: Record<string, unknown>;
  name: string;
  programId: string;
  requestedAt: string;
  /** Times a read found the copy still served after its delete settled and sent the delete again. */
  requeues: number;
  /** A failed delete's refusal (`stamp_mismatch`: the copy was not where the delete looked — moved in COROS, say). */
  category: string | null;
  /** The day the delete looked for the copy on. */
  happenDay: string;
  /** The name the adopted row holds the copy under, as the read found the row. */
  watchCopyName: string | null;
  /** What the lane recorded of the delete: a refusal's category, or what its verify saw. */
  detail: string | null;
}

/**
 * How many times a read sends an adopted row's old-copy delete again when COROS still serves the copy after the lane
 * verified it gone (prod 2026-11-04). Past this the delete is failed `still_on_watch`, the row keeps the name (its sheet
 * says an older copy is on the watch), and nothing sends it again on its own.
 */
export const COPY_DELETE_REQUEUES = 2;

/**
 * WHEN ARE TWO ROWS THE SAME SESSION? The one answer — used by the mirror
 * dedupe, by the healing gate that decides whether a deduped mirror may come
 * back, by rule 8's release, and by `mirror-repair.ts`, which imports it from
 * here precisely so the repair cannot drift from the rule it reverses.
 *
 * THE TITLE IS NORMALISED, and that is the whole point of this function
 * existing rather than an inline template string. A raw title is MUTABLE: `POST
 * /api/plan/repair-fidelity` strips the COROS ownership stamp off LIVE rows and
 * deliberately skips archived ones, so on 2026-08-17 seven days held
 *
 *     LIVE  "W2 Wed - Vacation Placeholder - hips & glutes"
 *     arch  "W2 Wed - Vacation Placeholder - hips & glutes — wk 2"
 *
 * — the same session, wearing two names, because one copy had been repaired and
 * the other had not. Keyed on the raw title they stop being twins: the gate
 * frees a mirror that is still perfectly well represented, the dedupe no longer
 * groups them so nothing catches it afterwards, and the athlete gets a duplicate
 * session. Both sides therefore go through `unstampTitle`, the same proven strip
 * the fidelity repair itself uses — a stamped copy and a stripped copy compare
 * equal, and an already-stripped title passes through unchanged.
 *
 * Not a regex over anything that looks stamped: `coros-stamp.ts` strips a title
 * only when it is character-for-character a program name this account emitted.
 */
export function mirrorGroupKey(
  w: { effectiveDate: string; title: string; sport: string },
  ownProgramNames: Map<string, string>,
): string {
  return `${w.effectiveDate}|${unstampTitle(w.title, ownProgramNames)}|${w.sport}`;
}

/**
 * A row the APP authored for an adaptive program or on demand (Phase 2 §2a). COROS never serves one, so it is
 * never a COROS mirror twin: every slot of a program shares the program's name and sport, and two of them on one
 * day ("I'll do both on Wednesday") are two sessions, not one served twice (audit 2a-model I1).
 */
function appAuthoredSession(w: { origin: string | null }): boolean {
  return appAuthoredRow(w);
}

/**
 * THE WATCH MIRROR PUTS THIS ROW'S COPY BACK (the watch mirrors the plan §3.8, builder check A7): a document workout
 * still to come — today or later, not kept off the watch, not under way or done — is one the mirror owes a copy
 * (`mirror.ts` `rowRefusal`, as far as the row says it: the switch, the writes and the window only delay it). Its copy
 * gone from the watch (rule 8 clears the address, and `currentCopy` reads the copy as uncovered) or changed in the COROS
 * app (the push's `noticed`, which `currentCopy` reads as not current), the mirror pushes the app's version again — the
 * sweep, or on its day the day's path (`mirrorOnDayBuild`, which the sweep asks too when the copy is the day's build);
 * the import marks the row owed so the next drain or sweep takes it first. An engine slot, a kept-off row, a day gone
 * — or the athlete's COROS writes off, or the watch switch off (`mirrorOn` false: the sweep queues nothing then, so
 * nothing would put it back, final review Minor 7): the athlete is told, and nothing sends it again on its own.
 */
function sweepPutsBack(
  w: Pick<StoredWorkout, "origin" | "workoutDocRev" | "watchOff" | "effectiveDate" | "archivedAt" | "completionState" | "contentState" | "sport" | "category">,
  today: string,
  mirrorOn: boolean,
): boolean {
  return (
    mirrorOn &&
    docOriginRow(w) &&
    w.workoutDocRev !== null &&
    !w.watchOff &&
    w.archivedAt === null &&
    w.completionState === "scheduled" &&
    w.contentState !== "started" &&
    w.contentState !== "done" &&
    w.sport !== "run" &&
    w.category !== "rest" &&
    w.category !== "race" &&
    w.effectiveDate >= today
  );
}

/**
 * WHICH stored row is this wire workout, given that its address may be claimed
 * by several (`existingByAddress` above)?
 *
 * The order below is the order the evidence is worth, strongest first, and it is
 * the same discipline `studio-push.ts` arrived at the expensive way: the
 * OWNERSHIP STAMP plus the day is the identity, an address is only a claim.
 *
 *  1. A LIVE row beats an ARCHIVED one. An archived row is the record of a
 *     workout that left; a live row is a workout that is here. When both claim
 *     one address, COROS is talking about the live one — resolving to the
 *     archived one resurrects a stranger's record and strands the real session.
 *     Archived rows stay candidates, though, and deliberately: presence-healing
 *     an archived row back into the plan is the whole point of rule 8's
 *     counterpart, and refusing them would also mean inserting a second row at
 *     an address the unique index already holds.
 *  2. The TITLE matching is the stamp: same session name, same session.
 *  3. The DAY agreeing (either side of it — what COROS last said, or where the
 *     row sits now).
 *  4. Filed under the plan row this wire workout belongs to. Last, not first,
 *     because a coach-created session that COROS verified keeps its coach plan
 *     while gaining a wire address in the COROS plan — plan agreement is
 *     ordinary evidence, not the key.
 *  5. Oldest `createdAt`, then id. Never D1's row order.
 */
function resolveClaimant(
  candidates: StoredWorkout[],
  wire: { title: string; date: string; planId: string },
): StoredWorkout | undefined {
  if (candidates.length <= 1) return candidates[0];
  const score = (w: StoredWorkout): number[] => [
    w.archivedAt ? 1 : 0,
    w.title === wire.title ? 0 : 1,
    w.lastVerifiedCorosDate === wire.date || w.effectiveDate === wire.date ? 0 : 1,
    w.planId === wire.planId ? 0 : 1,
  ];
  return [...candidates].sort((a, b) => {
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i++) {
      if (sa[i] !== sb[i]) return sa[i]! - sb[i]!;
    }
    return a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt);
  })[0];
}

/**
 * A LOCAL YOGA/MOBILITY ROW THAT COROS SERVES BACK AS STRENGTH IS THE SAME
 * PROGRAM TYPE (audit 1, ingest IMPORTANT; Ruling A2).
 *
 * COROS's program namespace is 1 Run / 2 Bike / 3 Swim / 4 Strength — there is
 * no yoga or mobility program sport — so `buildStrengthProgram` files a mobility
 * session under Strength, and every read of it comes back with sport
 * "strength". That is the one sport "flip" that is not a flip: treating it as a
 * recycled slot rewrote the coach's mobility session to category/sport
 * strength, and the sport-aware matcher then refused the Yoga-mode activity the
 * athlete actually recorded, so the garden booked a miss against a session they
 * did. Keeping the row's own category and sport keeps its intent and its garden
 * axis. (The cost, accepted by the ruling: a COROS-built mobility session that
 * reaches the app as category yoga keeps it while the wire says strength.)
 */
function mobilityFiledAsStrength(local: { category: string; sport: string }, wireSport: string): boolean {
  return wireSport === "strength" && (local.category === "yoga" || local.sport === "yoga");
}

/** COROS now holds a DIFFERENT KIND of workout at this row's address — the
 * recycled-slot tell — as opposed to the same session in its coarse filing. */
function sportFlipped(local: { category: string; sport: string }, wireSport: string): boolean {
  return local.sport !== wireSport && !mobilityFiledAsStrength(local, wireSport);
}

export async function importPlanSnapshot(
  db: Db,
  input: ImportInput,
  prefs: UserPreferences,
): Promise<ImportStats> {
  const now = nowInstant();
  const today = todayInZone(prefs.timezone);

  /**
   * A SESSION'S DAY FOLLOWS ITS COPY'S (a move in COROS) in one statement of its own, held in its WHERE to the row still
   * neither started nor done (`stillOpen`, the session guard in the write: a Start or a save landing after this import read
   * its rows leaves it as it is). The read's date goes on record with the day, so a follow that loses consumes nothing.
   * Whether it landed.
   */
  const followCopy = async (row: StoredWorkout, date: string, also: Record<string, unknown> = {}): Promise<boolean> => {
    const landed = await db
      .update(plannedWorkouts)
      .set({
        ...also,
        effectiveDate: date,
        lastVerifiedCorosDate: date,
        calendarSyncState: row.calendarSyncState === "user_deleted" ? "user_deleted" : "pending",
        updatedAt: now,
      })
      .where(and(eq(plannedWorkouts.id, row.id), stillOpen(row)))
      .returning({ id: plannedWorkouts.id });
    if (landed.length > 0) await dismissSyncNote(db, input.userId, keptDayNoteId(row.id, date));
    return landed.length > 0;
  };
  /**
   * A MOVE IN COROS A STARTED SESSION'S DAY DOESN'T FOLLOW (the session guard; the RC review's item 4): nothing of it is
   * consumed — the row keeps the date the read last verified, so once the session is no longer started the next read finds
   * the move again and follows it, as it would for any session. Meanwhile the athlete is told, once a move: "Changed in
   * COROS — Run Garden kept its version" (dismiss-only). `check`: the follow lost in its write, so the row is read again —
   * the note only for a session started now (a save landing instead keeps its day as done does, untold).
   */
  const keptItsDay = async (row: { id: string }, date: string, check: boolean): Promise<void> => {
    if (check) {
      const [state] = await db
        .select({ contentState: plannedWorkouts.contentState, completionState: plannedWorkouts.completionState })
        .from(plannedWorkouts)
        .where(eq(plannedWorkouts.id, row.id));
      if (!state || state.contentState !== "started" || state.completionState === "completed") return;
    }
    await postSyncNote(db, { id: keptDayNoteId(row.id, date), userId: input.userId, workoutId: row.id, kind: "watch_copy_changed", payload: { date } });
  };
  // The mirror writes to the watch (`sweepPutsBack`): the athlete's COROS writes on and the watch switch on.
  const mirrorOn = prefs.corosWritesEnabled && input.watchPush === true;
  const stats: ImportStats = {
    planId: "",
    created: 0,
    updatedDates: 0,
    updatedContent: 0,
    archivedMissing: 0,
    unarchived: 0,
    skippedForeignWorkouts: 0,
    replacedRecycled: 0,
    dedupedMirrors: 0,
    verifiedJobs: 0,
    conflicts: 0,
    rewordedSummaries: 0,
    separatedTimes: 0,
    contestedAddresses: 0,
    unchanged: 0,
    failedWrites: 0,
  };

  // ── Foreign-plan filter ────────────────────────────────────────────────────
  // The merged read also carries COROS's own demo plans, and those are the
  // ONLY junk observed on the wire — every entity in them is literally
  // titled "… - Sample Workout". Everything else is the user's: the
  // top-level plan, studio-stamped sessions, and the second plan COROS
  // materializes the applied schedule into. An earlier heuristic ("admit
  // non-primary plans only if they overlap the primary") backfired
  // live when COROS moved ALL the runs into that second plan and left the
  // top-level holding only lifting — the real run schedule scored zero
  // overlap and got archived. Admission is therefore permissive: skip a
  // non-primary plan only when it is majority sample-titled; skipped plans'
  // stale rows age out through absence detection, and a wrongly skipped
  // plan self-heals via presence-based un-archiving the moment it's
  // admitted again.
  //
  // The write spike's own workout is never the athlete's (Audit 2 E2E I3,
  // Ruling C3): a full read in the seconds it exists — or after a run that
  // died before its delete — would make it a planned session here and an
  // event on the real Google Calendar. Only the exact, anchored stamp
  // (`isSpikeStamp`) is skipped.
  const SAMPLE_TITLE_RE = /sample workout/i;
  const workouts = input.workouts.filter((w) => !isSpikeStamp(w.title));
  stats.skippedForeignWorkouts += input.workouts.length - workouts.length;
  const admittedPlanIds = new Set<string>([input.plan.sourcePlanId]);
  for (const sourcePlanId of new Set(workouts.map((w) => w.sourcePlanId))) {
    if (admittedPlanIds.has(sourcePlanId)) continue;
    const group = workouts.filter((w) => w.sourcePlanId === sourcePlanId);
    const sampleShare =
      group.length > 0 ? group.filter((w) => SAMPLE_TITLE_RE.test(w.title)).length / group.length : 0;
    if (sampleShare > 0.5) stats.skippedForeignWorkouts += group.length;
    else admittedPlanIds.add(sourcePlanId);
  }
  const admitted = workouts.filter((w) => admittedPlanIds.has(w.sourcePlanId));

  // ── Plan rows — one per COROS plan present in this (merged) snapshot ──────
  // schedule/query merges every plan on the account (research §3): the run
  // plan, COROS template plans, and the account's own container plan that
  // studio-pushed lifting sessions live in. Each workout arrives tagged with
  // its own sourcePlanId; a plan row is upserted per distinct id. A plan that
  // stops appearing is left active — its workouts age out via absence
  // detection (rule 8), which is evidence-based, unlike the old "archive
  // every other active plan" rule that mass-archived good workouts whenever
  // the merged response's top-level plan flipped.
  const activePlans = await db
    .select()
    .from(trainingPlans)
    .where(and(eq(trainingPlans.userId, input.userId), eq(trainingPlans.status, "active")));
  const planRowsBySourceId = new Map(activePlans.map((p) => [p.sourcePlanId, p]));

  for (const sourcePlanId of admittedPlanIds) {
    const isPrimary = sourcePlanId === input.plan.sourcePlanId;
    const existing = planRowsBySourceId.get(sourcePlanId);
    if (!existing) {
      const group = admitted.filter((w) => w.sourcePlanId === sourcePlanId);
      const allStrength = group.length > 0 && group.every((w) => w.sport === "strength");
      const id = newId();
      await db.insert(trainingPlans).values({
        id,
        userId: input.userId,
        provider: "coros",
        sourcePlanId,
        // Only the top-level plan's metadata is present in the response; other
        // plans get an honest generic name rather than a leaked i18n code.
        name: isPrimary ? input.plan.name : allStrength ? "Lifting plan" : "COROS plan",
        startDate: isPrimary ? (input.plan.startDate ?? null) : null,
        endDate: isPrimary ? (input.plan.endDate ?? null) : null,
        status: "active",
        pbVersion: isPrimary ? (input.plan.pbVersion ?? null) : null,
        sourceVersion: isPrimary ? (input.plan.sourceVersion ?? null) : null,
        createdAt: now,
        updatedAt: now,
      });
      planRowsBySourceId.set(
        sourcePlanId,
        (await db.select().from(trainingPlans).where(eq(trainingPlans.id, id)))[0]!,
      );
    } else if (
      isPrimary &&
      (existing.name !== input.plan.name || existing.pbVersion !== (input.plan.pbVersion ?? null))
    ) {
      await db
        .update(trainingPlans)
        .set({
          name: input.plan.name,
          pbVersion: input.plan.pbVersion ?? null,
          endDate: input.plan.endDate ?? existing.endDate,
          updatedAt: now,
        })
        .where(eq(trainingPlans.id, existing.id));
    }
  }
  stats.planId = planRowsBySourceId.get(input.plan.sourcePlanId)!.id;

  // Every row the account has, without its workout document (the hourly import never reads one).
  const existing = await db
    .select(plannedRowColumns())
    .from(plannedWorkouts)
    .where(eq(plannedWorkouts.userId, input.userId));

  // A STORED `${corosPlanId}:${idInPlan}` IS A CLAIM ON AN ADDRESS, NOT AN
  // IDENTITY. This map used to be keyed on `sourceWorkoutId` alone, under the
  // comment "sourceWorkoutIds are globally unique". They are not, twice over:
  // the unique index is `(userId, planId, sourceWorkoutId)`, and COROS RECYCLES
  // a plan's `idInPlan` slots after deletes, so one address is claimed over time
  // by every row that ever occupied it (`studio-push.ts` module rule 6 — a
  // stale address there read a stranger's archived run as our session going
  // missing and adopted 19 healthy rows on that finding). Prod holds ten
  // addresses claimed by both a pushed lift day and an archived run row, and two
  // claimed by an archived run row AND a live coach row; which one a
  // last-row-wins map returned was decided by D1's row order, and would resolve
  // the wrong row the moment the 90-day window rolls onto November.
  //
  // So every claimant is kept and the wire workout picks its own — by the same
  // evidence the rest of this codebase identifies a workout with.
  const existingByAddress = new Map<string, Array<typeof existing[number]>>();
  for (const w of existing) {
    const list = existingByAddress.get(w.sourceWorkoutId) ?? [];
    list.push(w);
    existingByAddress.set(w.sourceWorkoutId, list);
  }
  const existingById = new Map(existing.map((w) => [w.id, w]));

  // Our own ownership stamp is plumbing, not a session name (`coros-stamp.ts`).
  // COROS serves a program's name back verbatim and `normalize.ts` reads it as
  // the workout's title, so without this the discriminator we append to make a
  // create provable — "Legs-back jog — 2026-10-26" — lands in the row's title
  // and becomes what the athlete sees on the watch, in the app and in Google
  // Calendar. Loaded once for the window, never queried per row.
  //
  // Loaded HERE, before anything reads a title, rather than just before the
  // wire loop: `mirrorGroupKey` needs it too, and a session-identity test that
  // ran on raw titles was one repair away from putting duplicates on the
  // athlete's calendar.
  const ownProgramNames = await loadOwnProgramNames(db, input.userId, {
    start: input.rangeStart,
    end: input.rangeEnd,
  });

  // ── Sent program sessions (Phase 3, spec §4.5, ruling 3-R9) ─────────────────
  // Read once, never per row. A program push that may still hold a copy names a
  // stamp that is ours (`pushByStamp`): queued (a runtime-limit requeue records
  // nothing), claimed, in progress, verifying, verified, and failed or needing
  // attention (a `not_visible`/`wrong_date` create can land unrecorded — this
  // read is its only cleanup). Never a SETTLED one (audit 3-A life L-1(a)): a
  // superseded push's copy was proven gone before the lane settled it, so its
  // stamp is spent and the next workout to carry it — a coach session titled
  // like the program, on its day — is somebody else's; a cancelled one never
  // wrote; a restored one must drive no COROS write at all (a restore writes
  // nothing). The VERIFIED push of a row (`verifiedPushOf`) is the row's
  // recorded stamp and what the push observed: a program row claims a wire
  // workout only when it carries that stamp, and a change is measured against
  // what COROS stored, never against what we sent.
  const pushByStamp = new Map<string, { jobId: string; workoutId: string; buildId: string; payload: ProgramSessionPushJob }>();
  const verifiedPushOf = new Map<string, { jobId: string; verifiedAt: string; payload: ProgramSessionPushJob }>();
  for (const job of await db
    .select({ id: corosWriteJobs.id, workoutId: corosWriteJobs.workoutId, status: corosWriteJobs.status, payload: corosWriteJobs.payload, verifiedAt: corosWriteJobs.verifiedAt })
    .from(corosWriteJobs)
    .where(and(eq(corosWriteJobs.userId, input.userId), eq(corosWriteJobs.kind, "program_session_push")))) {
    const parsed = programSessionPushJobSchema.safeParse(job.payload);
    if (!parsed.success) continue;
    if ((SETTLED_PUSH as readonly string[]).includes(job.status)) continue;
    pushByStamp.set(parsed.data.name, { jobId: job.id, workoutId: job.workoutId, buildId: parsed.data.buildId, payload: parsed.data });
    if (job.status !== "verified") continue;
    const prev = verifiedPushOf.get(job.workoutId);
    if (!prev || (job.verifiedAt ?? "") > prev.verifiedAt) {
      verifiedPushOf.set(job.workoutId, { jobId: job.id, verifiedAt: job.verifiedAt ?? "", payload: parsed.data });
    }
  }
  /** Program rows a wire workout of this snapshot carried by their stamp: present, whatever their address says. */
  const seenProgramRows = new Set<string>();

  // ── Why a row left vs. whether it may come back ─────────────────────────────
  //
  // Two different facts, and this file used to keep them in one place:
  //
  //   EVIDENCE — `archive_reason`, and the suppression row beside it. WHY the
  //     row left. History. It never stops being true.
  //   A STANDING INSTRUCTION — may this row come back if COROS still serves it?
  //     An instruction can be withdrawn; a piece of history cannot.
  //
  // Reading the evidence as the instruction cost the athlete fifteen strength
  // sessions (2026-08-17). After the 08-14 re-push each lift day held two rows:
  // the dedupe archived the newer twin `duplicate_mirror`, then rule 8's absence
  // sweep archived the older keeper and RELEASED the mirror by deleting its
  // suppression — exactly as designed. But the belt then re-derived the block
  // from the mirror's own `archive_reason`, which the release does not clear, so
  // the release could never win and the only surviving copy of each session
  // stayed archived forever while COROS went on serving it.
  //
  // The instruction is therefore re-derived here, every import, from what is
  // true NOW. Neither reason is special-cased away; each is asked what it
  // actually says:
  //
  //   user_removed     — a person decided. Nothing an import observes can
  //                      withdraw that; only a restore, which clears the reason.
  //   program_replaced — the same, decided by an adaptive program's edit (its
  //                      slots are app-only, so COROS never serves one; listed
  //                      so the rule does not rest on that).
  //   abandoned_start_now — the same, decided by the daily reconcile's sweep of
  //                      a Start now left with nothing logged (its copy on the
  //                      watch, if it was sent, is being taken off). Only the
  //                      app's own save of the session brings it back.
  //   duplicate_mirror — "show the OTHER copy, not this one". Conditional by
  //                      construction: it says nothing at all once the other
  //                      copy is gone. When no live row still holds the session,
  //                      this mirror is the only copy left and must be free to
  //                      heal — whether the release ran, ran early, or never ran
  //                      at all (a keeper removed by hand, or archived while
  //                      outside the snapshot window, releases nothing today).
  //
  // "The other copy" is `mirrorGroupKey` — the dedupe's own definition of one
  // session, titles normalised through the ownership stamp so a repaired live
  // row and an unrepaired archived mirror are still recognised as twins.
  const liveCountByMirrorKey = new Map<string, number>();
  for (const w of existing) {
    if (w.archivedAt) continue;
    const key = mirrorGroupKey(w, ownProgramNames);
    liveCountByMirrorKey.set(key, (liveCountByMirrorKey.get(key) ?? 0) + 1);
  }
  /** Does another LIVE row still hold this row's session? */
  const liveTwinExists = (w: typeof existing[number]): boolean => {
    const total = liveCountByMirrorKey.get(mirrorGroupKey(w, ownProgramNames)) ?? 0;
    return total - (w.archivedAt ? 0 : 1) > 0;
  };

  // The evidence, from both places it is written. Only the two DECISION reasons
  // are collected: `absence_confirmed` is the opposite kind of fact — it says
  // COROS stopped serving the row, which presence in this very snapshot has just
  // disproved, and it is precisely what healing exists to reverse. The row's own
  // reason and the suppression row say the same thing when both exist; either
  // alone is enough (audit#3 D2: a row archived as a decision must stay out even
  // if its suppression row is ever swept).
  // `taken_back` (R1): the owner took back what a place or an approved coach op added — a decision, as a hand removal is.
  const DECISION_REASONS = ["user_removed", "duplicate_mirror", "program_replaced", "abandoned_start_now", "taken_back"] as const satisfies readonly ArchiveReason[];
  const archiveEvidence = new Map<string, string>();
  for (const w of existing) {
    if (w.archivedAt && (DECISION_REASONS as readonly string[]).includes(w.archiveReason ?? "")) {
      archiveEvidence.set(w.id, w.archiveReason!);
    }
  }
  for (const s of await db
    .select({ workoutId: calendarEventSuppressions.workoutId, reason: calendarEventSuppressions.reason })
    .from(calendarEventSuppressions)
    .where(inArray(calendarEventSuppressions.reason, [...DECISION_REASONS]))) {
    if (!archiveEvidence.has(s.workoutId)) archiveEvidence.set(s.workoutId, s.reason);
  }

  const healingBlocked = new Set<string>();
  for (const [workoutId, reason] of archiveEvidence) {
    const row = existingById.get(workoutId);
    // Not this user's row (the suppression table is not user-scoped) or gone
    // entirely: nothing to reason about, so nothing is unblocked.
    if (!row) {
      healingBlocked.add(workoutId);
      continue;
    }
    if (reason === "duplicate_mirror" && !liveTwinExists(row)) continue;
    healingBlocked.add(workoutId);
  }

  // The jobs in flight — and, in the same statement, every adopted row's old-copy delete the lane has settled
  // (`copyStuckAt` below): a read's statements are budgeted.
  const PENDING_JOB_STATUSES = ["queued", "claimed", "in_progress", "verifying"];
  const readJobs = await db
    .select()
    .from(corosWriteJobs)
    .where(
      and(
        eq(corosWriteJobs.userId, input.userId),
        or(
          inArray(corosWriteJobs.status, PENDING_JOB_STATUSES),
          and(
            eq(corosWriteJobs.kind, "coach_delete_workout"),
            inArray(corosWriteJobs.status, ["verified", "failed"]),
            sql`${corosWriteJobs.id} like ${`%${ADOPTED_COPY_JOB_SUFFIX}`}`,
          ),
        ),
      ),
    );
  const pendingJobs = readJobs.filter((j) => PENDING_JOB_STATUSES.includes(j.status));
  const pendingJobByWorkout = new Map(pendingJobs.map((j) => [j.workoutId, j]));
  /**
   * THE JOBS A READ MAY VERIFY BY SIGHT (`reconcileWorkout`: COROS shows the copy on the job's destination day). Never a
   * programme row's push or unpush — `program_session_push`, `unpush:<buildId>`, an adopted copy's delete (the watch
   * mirrors the plan, M7): only their own run proves them. With a mirror push queued for the day an app move took the
   * session to, the athlete moving the OLD copy onto that day in the COROS app showed "the copy on the push's day" — and
   * the read marked a push verified that never ran, or the old copy's delete done while the copy stayed on the watch.
   */
  const mirrorJob = (j: (typeof pendingJobs)[number]): boolean => {
    const row = existingById.get(j.workoutId);
    if (!row || !appAuthoredRow(row)) return false;
    return (
      j.kind === "program_session_push" ||
      (j.kind === "coach_delete_workout" && (j.id.startsWith(unpushJobId("")) || j.id === adoptedCopyJobId(j.workoutId)))
    );
  };
  const verifiableJobByWorkout = new Map(pendingJobs.filter((j) => !mirrorJob(j)).map((j) => [j.workoutId, j]));
  /**
   * AN ADOPTED ROW'S OLD COPY, ON ITS WAY OFF (workout-editability spec §4): the one delete of the copy a revise took
   * over with the row (`adoptedCopyUnpush` — Send, Remove or a plan archive queued it), in flight. By the row (the name
   * it holds stays while its delete runs) and by the address the delete aims at, `${corosPlanId}:${idInPlan}` — the
   * row's own when it was queued. From the jobs just read: no statement.
   */
  const copyDeleteInFlight = new Set<string>();
  const copyLeavingAt = new Map<string, { workoutId: string; name: string }>();
  for (const job of pendingJobs) {
    if (job.kind !== "coach_delete_workout" || job.id !== adoptedCopyJobId(job.workoutId)) continue;
    copyDeleteInFlight.add(job.workoutId);
    const parsed = coachDeleteWorkoutJobSchema.safeParse(job.payload);
    if (parsed.success) {
      copyLeavingAt.set(`${parsed.data.corosPlanId}:${parsed.data.idInPlan}`, { workoutId: job.workoutId, name: parsed.data.name });
    }
  }
  /**
   * AN ADOPTED ROW'S OLD COPY STILL ON THE WIRE AFTER ITS DELETE SETTLED (prod 2026-11-04). The lane's delete of the
   * copy is the row's to finish, and its verdict is not the last word: both of the first two live ones (COROS-plan
   * sessions a coach revise took over) settled `verified`, the name was cleared — and COROS went on serving each copy,
   * the very program at the very address, for hours. With no delete in flight (`copyLeavingAt`) and the row's address
   * moved to its new copy, nothing claimed it: each read made it a NEW row, the session twice on the plan. So a settled
   * delete — verified, or failed — keeps a claim on what it was sent to take off, by the copy's identity: its address,
   * the name it was held under, and its program (COROS's own program id for an imported session, the address's program
   * number for a copy of ours) — a recycled slot holds another program, a renamed copy another name. Only a LIVE adopted
   * row's: once the athlete removed the row that took the session over, what is left of it — the old copy, a duplicate
   * row of it — is theirs to keep, and nothing here archives it or deletes it from the watch. One claim per address,
   * the newest job's. From the read of the jobs above: no statement.
   */
  const copyStuckAt = new Map<string, StuckCopy>();
  for (const job of readJobs) {
    if (job.kind !== "coach_delete_workout" || (job.status !== "verified" && job.status !== "failed")) continue;
    if (job.id !== adoptedCopyJobId(job.workoutId)) continue;
    const row = existingById.get(job.workoutId);
    if (!row || !appAuthoredRow(row) || row.archivedAt) continue;
    const parsed = coachDeleteWorkoutJobSchema.safeParse(job.payload);
    if (!parsed.success) continue;
    const raw = job.payload as { requeues?: unknown };
    const address = `${parsed.data.corosPlanId}:${parsed.data.idInPlan}`;
    const held = copyStuckAt.get(address);
    if (held && held.requestedAt >= job.requestedAt) continue;
    copyStuckAt.set(address, {
      jobId: job.id,
      workoutId: job.workoutId,
      status: job.status === "failed" ? "failed" : "verified",
      payload: job.payload as Record<string, unknown>,
      name: parsed.data.name,
      programId: parsed.data.programId,
      requestedAt: job.requestedAt,
      requeues: typeof raw.requeues === "number" ? raw.requeues : 0,
      category: job.lastErrorCategory ?? null,
      happenDay: parsed.data.happenDay,
      watchCopyName: row.watchCopyName,
      detail: job.lastErrorCategory ?? job.lastErrorDetail ?? null,
    });
  }
  /**
   * A NAME AN ADOPTED ROW HOLDS ITS OLD COPY BY is the copy's own: its wire name, or the title this import shows that
   * copy under — our own stamp taken off (`unstampTitle`). The second is not hypothetical (prod 2026-11-04): the
   * athlete's COROS-plan sessions were sent by the app's own Studio push in August, so COROS holds them as
   * "W12 Wed - … — wk 12" while their rows read "W12 Wed - …", and an adoption recorded the row's title. Its delete,
   * proven by name, found nothing named so and settled "already gone" while the copy stayed; and no claim by name
   * matched, so the copy came back as a new row. Matched either way here; a delete this read sends again carries the
   * wire name.
   */
  const heldNameIs = (held: string | null, src: (typeof admitted)[number]): boolean =>
    held !== null && (held === src.title || held === unstampTitle(src.title, ownProgramNames));
  /** The settled delete whose copy this wire workout is — its address, its name and its program — or none. */
  const stuckCopyOf = (src: (typeof admitted)[number]): StuckCopy | undefined => {
    const held = copyStuckAt.get(src.sourceWorkoutId);
    if (!held || !heldNameIs(held.name, src)) return undefined;
    const programs = [src.sourceProgramId, src.planProgramId].filter((p): p is string => typeof p === "string" && p !== "");
    return programs.includes(held.programId) ? held : undefined;
  };
  /** Adopted rows whose old copy this read found still served after its delete settled: the name stays on them. */
  const copyStillServed = new Set<string>();

  // Bulk-loaded once — never queried per row inside the loop below.
  const intentByWorkout = new Map(
    (await openMoveIntents(db, input.userId)).flatMap((i) => {
      const toDate = i.payload?.["toDate"];
      return typeof toDate === "string" ? [[i.targetId, { id: i.id, toDate }] as const] : [];
    }),
  );

  // Approved coach edits are the app's permanent claim on a session's
  // CONTENT (audit#3 D1): rule 7 and the recycled-slot rewrite must never
  // hand these rows back to the COROS snapshot.
  //
  // OPEN intents only, and that is right for rule 7: an OPEN content intent
  // means the wire has not caught up with the app yet, and the app's copy must
  // win. Once a rewrite converges the session, the intent resolves and rule 7
  // may treat the wire as authoritative again — because by then the wire IS the
  // app's session.
  const contentIntentIds = new Set(
    (
      await db
        .select({ targetId: syncIntents.targetId })
        .from(syncIntents)
        .where(
          and(
            eq(syncIntents.userId, input.userId),
            eq(syncIntents.kind, "content"),
            isNull(syncIntents.resolvedAt),
            isNull(syncIntents.supersededBy),
          ),
        )
    ).map((r) => r.targetId),
  );

  /**
   * EVERY ROW THE APP HAS EVER AUTHORED THE CONTENT OF — open intents AND
   * resolved ones, which is the difference that matters.
   *
   * "Content intents deliberately never resolve" was true until the content
   * rewrite lane shipped: a verified write settles the disagreement and
   * resolves the intent, correctly. But `resolvedAt` says "the wire matches the
   * app now", NOT "the app never authored this". Rule 7 wants the first
   * question. The wording heal wants the second, and asking the first is how a
   * successful convergence silently degraded a card: the watch took the eased
   * session, COROS echoed it back in ITS vocabulary, the intent had just
   * resolved, and the heal rewrote the coach's
   * "10 min easy · 35 min easy · 10 min easy" to
   * "10 min Run · 35 min Run · 10 min Run" — while the stage rows the detail
   * sheet reads still said "easy".
   *
   * A row whose content the app wrote keeps the app's wording for good. COROS
   * gets no vote on how a session we authored is phrased, and the two renderers
   * are genuinely different — the coach writes `sessionSummaryLine`, the import
   * writes `summarizeStages` — so letting the import re-render an eased row
   * would flatten the coach's phrasing even when every stage agrees.
   */
  const contentClaimedIds = new Set(
    (
      await db
        .select({ targetId: syncIntents.targetId })
        .from(syncIntents)
        .where(and(eq(syncIntents.userId, input.userId), eq(syncIntents.kind, "content")))
    ).map((r) => r.targetId),
  );

  /**
   * EVERY SESSION THE APP ITSELF WROTE TO THE WATCH.
   *
   * `contentClaimedIds` covers rows an ease rewrote. It does NOT cover rows the
   * coach CREATED and pushed, which carry no content intent at all — and those
   * are the ones that broke (2026-08-18). Nine backfilled lift and mobility
   * sessions went to COROS correctly, and the next read rewrote their cards from
   * COROS's echo of our own workout:
   *
   *     Wall Sit 3×60s · Reverse Lunge 3×8/side (4s down), 90s rest
   *     3 × 1 min Wall Sit · 3 × open Reverse Lunge / open Reverse Lunge
   *
   * Restoring them was not enough: the very next read undid eight of nine,
   * because nothing marked them as ours.
   *
   * Keyed on the write jobs rather than on `structured_json`, which is null for
   * a coach-created RUN and would have protected only half the sessions, and
   * rather than on the `cw-` id prefix, which is a naming convention and not a
   * fact about authorship.
   */
  const watchWrites = await db
    .select({
      workoutId: corosWriteJobs.workoutId,
      kind: corosWriteJobs.kind,
      status: corosWriteJobs.status,
      name: sql<unknown>`json_extract(${corosWriteJobs.payload}, '$.name')`,
    })
    .from(corosWriteJobs)
    .where(
      and(
        eq(corosWriteJobs.userId, input.userId),
        inArray(corosWriteJobs.kind, [...WATCH_CREATE_JOB_KINDS, "coach_update_workout"]),
      ),
    );
  const appAuthoredIds = new Set(watchWrites.map((r) => r.workoutId));
  /**
   * `${workoutId}\n${name}`: a name a row's OWN verified coach create or rewrite stamped on COROS. That workout is the
   * row's, whatever program push names the same stamp (audit 3-A V1b: a failed push's slot attached a coach session
   * titled like the program on its day). Same query as above — never one per row.
   */
  const ownCoachStamps = new Set(
    watchWrites
      .filter((r) => (COACH_STAMPING_JOB_KINDS as readonly string[]).includes(r.kind) && r.status === "verified" && typeof r.name === "string")
      .map((r) => `${r.workoutId}\n${r.name as string}`),
  );

  /**
   * Every name a watch write of ours stamped — coach creates and rewrites, program pushes — whatever its status. A wire
   * workout carrying one is never a sent copy the athlete renamed (audit 3-B U-a): the coach's own session, landed at
   * the freed address of a copy the athlete deleted, is the coach row's.
   */
  const ourStamps = new Set(watchWrites.flatMap((r) => (typeof r.name === "string" ? [r.name] : [])));
  /** Program rows a wire workout of this read was claimed by as their renamed copy (audit 3-A life L-5). */
  const renamedSeen = new Set<string>();

  const seenSourceIds = new Set<string>();

  /**
   * A COACH SESSION'S OWN COPY AT A NEW ADDRESS (review A5, the belt to jobs.ts `followNewPlacement`'s braces). A move
   * COROS made as remove-and-add puts the session at a new idInPlan; when the row's address did not follow (the lane
   * died between the verified move and its result, or a move verified before the follow existed), this read would find
   * an unclaimed workout, mint a row for it and archive the session's row as its `duplicate_mirror` — prod's 10-13 →
   * 10-15 long run. The read follows the session there instead, but only on evidence nothing else can share:
   *  - the row is coach-created (a verified `coach_create_workout`) — so its program id is the placement's — live,
   *    scheduled, and not app-built (a program slot has its own rule, 3-R9 above);
   *  - the wire workout carries a name the row's OWN verified coach write stamped (`ownCoachStamps`; a stamp is unique
   *    plan-wide by the create's own guard), in the COROS plan of the row's address;
   *  - the row's recorded address is served by no workout of this read, its recorded day inside the read's window (so
   *    the absence is evidence, as rule 8 reads it), and no row at all claims the new one — so a copy the athlete made
   *    beside the original (two carriers, the original still at its address) is never taken;
   *  - on the row's day, with the steps the row last observed there (`watchCopyBase`: under a Keep mark, what it kept);
   *  - exactly one such row.
   * Anything short of that goes the way it always went (a new row, and the mirror dedupe), so the dedupe decides every
   * case it decided before. One statement, and only when it fires.
   */
  const servedAddresses = new Set(admitted.map((w) => w.sourceWorkoutId));
  const coachCreated = new Set(
    watchWrites.filter((r) => r.kind === "coach_create_workout" && r.status === "verified").map((r) => r.workoutId),
  );
  const rowsByOwnStamp = new Map<string, string[]>();
  for (const key of ownCoachStamps) {
    const cut = key.indexOf("\n");
    const [id, name] = [key.slice(0, cut), key.slice(cut + 1)];
    if (!coachCreated.has(id)) continue;
    rowsByOwnStamp.set(name, [...(rowsByOwnStamp.get(name) ?? []), id]);
  }
  const followedRows = new Set<string>();
  const ownCopyMoved = (src: SourcePlannedWorkout): StoredWorkout | undefined => {
    const rows = (rowsByOwnStamp.get(src.title) ?? []).flatMap((id) => {
      const w = existingById.get(id);
      return w &&
        !w.archivedAt &&
        w.completionState === "scheduled" &&
        !appAuthoredRow(w) &&
        !followedRows.has(w.id) &&
        w.sourceWorkoutId !== w.id &&
        !servedAddresses.has(w.sourceWorkoutId) &&
        // Absent only where this read looks: its recorded day inside the window (rule 8's own test of absence).
        w.lastVerifiedCorosDate >= input.rangeStart &&
        w.lastVerifiedCorosDate <= input.rangeEnd &&
        w.sourceWorkoutId.split(":")[0] === src.sourcePlanId &&
        w.effectiveDate === src.date &&
        watchCopyBase(w.sourceContentFingerprint) === src.contentFingerprint
        ? [w]
        : [];
    });
    return rows.length === 1 ? rows[0] : undefined;
  };

  /** How many wire workouts in this read carry each stamp of ours: an orphan is only ever its stamp's one carrier. */
  const stampCarriers = new Map<string, number>();
  for (const src of admitted) {
    if (pushByStamp.has(src.title)) stampCarriers.set(src.title, (stampCarriers.get(src.title) ?? 0) + 1);
  }

  /**
   * The rows whose content this read rewrites — a new workout, a recycled slot, rule 7's content change — written
   * after the loop (nothing in the loop reads them back), `IMPORT_WRITE_BATCH` rows per atomic batch: each row's write
   * (its document in the same statement) and its stages, then ONE revision statement for the batch's documents. A row
   * and its stages land together or not at all, so no read can leave a row with a new fingerprint and old or no stages
   * (the fingerprint would then match and nothing would ever heal it).
   *
   * A batch refused by a ROW's constraint (one bad row: a key it collides with) is retried row by row, at most
   * `IMPORT_ROW_RETRIES` rows a read: a row that cannot be written blocks only itself — counted in `failedWrites`,
   * logged by code — and the next read, still seeing its old fingerprint, writes it again. A row's constraint is
   * isolated however many rows of the batch meet one (after a partial read the next queues only the bad row, so
   * "every row failed" says nothing). Anything else fails the read, as before: an error that is no constraint (a
   * schema drift, the database gone), a runtime ceiling, or more retries than the cap. A row's count (`created`,
   * `updatedContent`, `replacedRecycled`) moves only once it is written.
   */
  const contentWrites: Array<{
    id: string;
    write: AtomicStatement;
    revise: boolean;
    stagesOf: SourcePlannedWorkout;
    counts: "created" | "updatedContent" | "replacedRecycled";
  }> = [];

  for (const src of admitted) {
    seenSourceIds.add(src.sourceWorkoutId);
    // The athlete-facing title for this wire workout: ours un-stamped, anyone
    // else's exactly as COROS serves it. Resolved before classification, so a
    // stamp can never influence how the session is filed either.
    const title = unstampTitle(src.title, ownProgramNames);
    const classification = classifyWorkout({
      title,
      sport: src.sport,
      stages: src.stages,
      plannedDurationSeconds: src.estimatedDurationSeconds,
      plannedDistanceMeters: src.estimatedDistanceMeters,
    });
    const category = src.isRestDay ? "rest" : classification.category;
    const estimate = estimateDuration({
      sourceEstimatedDurationSeconds: src.estimatedDurationSeconds,
      stages: src.stages,
      category,
      paceContext: { defaultPaceSecPerKm: 390 },
      bufferBeforeMinutes: prefs.bufferBeforeMinutes,
      bufferAfterMinutes: prefs.bufferAfterMinutes,
    });
    const stageSummary = src.stages.length > 0 ? summarizeStages(src.stages) : undefined;
    // The workout document of these stages (Stage 1 dual-write), for the branch below that writes them (at most one):
    // the row's own category, subtype and length set its efforts and the stand-in's length. A rest day has none; a
    // conversion that fails is NULL (logged by code) — never a failed import. Made only there: most reads write none.
    const docOfStages = (rowCategory: string): WorkoutDoc | null =>
      docForStages(src.stages, {
        title,
        sport: src.sport,
        category: rowCategory,
        qualitySubtype: classification.qualitySubtype ?? null,
        durationSeconds: src.estimatedDurationSeconds ?? estimate.workoutSeconds,
      });

    // RULING 3-R9. A program row claims a wire workout only when the workout
    // carries that row's recorded stamp: an address is a claim, and COROS
    // recycles them — the old slot may now hold the athlete's own run.
    //
    // A wire workout carrying a program stamp of ours is the slot's in exactly
    // two cases (audit 3-A life L-3): it sits at the address the slot recorded
    // for that stamp, or it is the stamp's ONLY carrier in this read (an
    // orphan: a copy the slot never learned about). Two carriers and the one
    // at the recorded address is the slot's; any other is the athlete's own —
    // a copy made in the COROS app keeps the name — and goes through the
    // ordinary flow below as a COROS workout: never attached, never taken off.
    // While the stamp is ours, a non-program row still claims a workout that is
    // its own: one its verified coach create or rewrite stamped (audit 3-A V1b),
    // or the very COROS program it was imported from (`sourceProgramId` is
    // COROS's program id, which a recycled slot does not share) — so the
    // athlete's copy stays theirs even after the original is gone.
    const pushed = pushByStamp.get(src.title);
    const atAddress = existingByAddress.get(src.sourceWorkoutId) ?? [];
    // A SENT COPY RENAMED IN THE COROS APP (audit 3-A life L-5) carries no stamp of ours, so by the rule above no slot
    // would claim it: it read as an ordinary COROS workout — the session twice that day — while its slot, the stamp
    // gone, posted "Removed from your watch". It is the slot's copy when no workout of this read carries the slot's
    // stamp and this one sits at the slot's RECORDED address, on its recorded day, under its recorded program id, and
    // is no sport of another kind (a recycled slot holds something else). Then the slot claims it as it is.
    //
    // THE ADDRESS IS NOT ENOUGH (audit 3-B S-1). COROS numbers a new placement `planProgramId = idInPlan`, so the
    // "recorded program id" is the address again: the athlete deletes the copy, adds their own workout that day, COROS
    // recycles the slot, and every check above passes — then Take off deleted the athlete's own workout. A rename
    // changes the NAME only, so the copy's steps must be exactly what the push observed: its structure (the wire
    // fingerprint without the name) and its step text. And a name one of our own writes stamped is never a rename
    // (audit 3-B U-a): the coach's session at that freed address is the coach row's.
    const renamedCopyOf =
      pushed === undefined && !ourStamps.has(src.title) && !ownProgramNames.has(src.title)
        ? atAddress.find((w) => {
            const push = appAuthoredRow(w) && !w.archivedAt ? verifiedPushOf.get(w.id) : undefined;
            if (!push || stampCarriers.has(push.payload.name)) return false;
            const observed = push.payload.observed;
            if (!observed?.structure || src.structureFingerprint !== observed.structure || src.textFingerprint !== observed.text) return false;
            const programId = src.planProgramId ?? src.sourceIdInPlan ?? "";
            return w.lastVerifiedCorosDate === src.date && !!w.sourceProgramId && w.sourceProgramId === programId && !sportFlipped(w, src.sport);
          })
        : undefined;
    const recordedHere =
      pushed !== undefined && atAddress.some((w) => appAuthoredRow(w) && verifiedPushOf.get(w.id)?.payload.name === src.title);
    const ours = pushed !== undefined && !recordedHere && stampCarriers.get(src.title) === 1 ? pushed : undefined;
    const stampIsOurs = recordedHere || ours !== undefined;
    // AN ADOPTED ROW'S OLD COPY (workout-editability spec §4, A1). A revise that took over a coach session or a COROS-plan
    // session kept its address and the name the watch holds that copy under (`watch_copy_name`: the coach's stamp, or the
    // wire's own title). No push of the app's put the copy there, so the stamp rule never let the row claim it: it read
    // as a new workout — the session twice for a coach row, and for a COROS-plan row (its plan is this wire workout's) an
    // insert `planned_workouts_source_unique` refused every read. The row claims it by that name, at its address. A
    // verified push's claim wins over a held name's at one address: the stamp is the app's own proof, the name only what
    // the copy was called. A copy renamed in the COROS app carries neither and is NOT claimed — it reads as a new workout,
    // as a renamed coach copy always has (for a COROS-plan row once the row lets go of the address, below).
    const claimsByPush = (w: StoredWorkout): boolean => appAuthoredRow(w) && verifiedPushOf.get(w.id)?.payload.name === src.title;
    const pushClaims = atAddress.some(claimsByPush);
    const claimants = renamedCopyOf ? [renamedCopyOf] : atAddress.filter((w) =>
      appAuthoredRow(w)
        ? claimsByPush(w) || (!pushClaims && heldNameIs(w.watchCopyName, src))
        : !stampIsOurs ||
          ownCoachStamps.has(`${w.id}\n${src.title}`) ||
          (w.sourceProgramId !== null && w.sourceProgramId === src.sourceProgramId),
    );
    if (claimants.length > 1) stats.contestedAddresses += 1;
    const current = resolveClaimant(claimants, {
      title,
      date: src.date,
      planId: planRowsBySourceId.get(src.sourcePlanId)!.id,
    });
    const programRow = current !== undefined && appAuthoredRow(current);
    if (programRow) seenProgramRows.add(current.id);
    if (renamedCopyOf && current === renamedCopyOf) {
      // Its new name, on record for the unpush (it is no stamp: nothing is ever claimed by it).
      renamedSeen.add(current.id);
      const push = verifiedPushOf.get(current.id)!;
      if (push.payload.renamed !== src.title) {
        push.payload = { ...push.payload, renamed: src.title };
        await db
          .update(corosWriteJobs)
          .set({ payload: push.payload as unknown as Record<string, unknown>, updatedAt: now })
          .where(eq(corosWriteJobs.id, push.jobId));
      }
    }

    // A row whose CONTENT the app claims and COROS has not got is
    // `calendar_only`, whatever the DATES say (2026-08-17). `ease` writes
    // exactly that state, correctly, and every branch below that flipped it
    // back to `synced` on date agreement alone was writing a false statement
    // into the database eleven minutes later — the two sides agreeing about
    // WHEN is not the two sides agreeing about WHAT.
    const syncedUnlessClaimed = (): string =>
      current && contentIntentIds.has(current.id) ? "calendar_only" : "synced";

    // Recycled wire id: COROS reuses a plan's idInPlan slots after deletes,
    // so the same `${planId}:${idInPlan}` can suddenly mean a different
    // workout (live-observed: lifting creates landing in slots freed by
    // removed runs, which content-updated run rows into lifting titles while
    // keeping sport "run"). A sport flip is the tell — this is replacement,
    // not an edit. The row is rewritten in place as the new workout (the
    // unique index owns the slot); completed history is the one thing never
    // rewritten — those rows keep their story and the slot's new occupant
    // stays out of the app until the row ages out.
    //
    // `sportFlipped`, not `!==`: a mobility session served back as strength is
    // its own coarse filing, not a replacement (Ruling A2).
    if (
      current &&
      !programRow &&
      sportFlipped(current, src.sport) &&
      current.completionState === "completed"
    ) {
      stats.skippedForeignWorkouts += 1;
      continue;
    }
    if (current && !programRow && sportFlipped(current, src.sport) && contentIntentIds.has(current.id)) {
      // Not a recycled slot: the coach's approved ease flipped this row's
      // sport locally. Same content claim as rule 7 — the app wins.
      stats.unchanged += 1;
      continue;
    }
    if (current && !programRow && sportFlipped(current, src.sport)) {
      // The athlete's window. Whether this session can actually HAVE it — or
      // has to queue up behind what already occupies the day — is settled once
      // for the whole snapshot by `separateDayCollisions` below, which can see
      // the coach's rows as well as the wire's.
      const effectiveTime = windowTimeFor({ category, date: src.date }, prefs);
      const doc = docOfStages(category);
      contentWrites.push({
        id: current.id,
        revise: doc !== null,
        stagesOf: src,
        counts: "replacedRecycled",
        write: db
          .update(plannedWorkouts)
          .set({
            title,
            category,
            qualitySubtype: classification.qualitySubtype ?? null,
            sport: src.sport,
            originalPlanDate: src.date,
            lastVerifiedCorosDate: src.date,
            effectiveDate: src.date,
            effectiveTime,
            sourceProgramId: src.sourceProgramId ?? null,
            sourceContentFingerprint: src.contentFingerprint,
            sourceVersion: src.sourceVersion ?? null,
            sourceEstimatedDurationSeconds: src.estimatedDurationSeconds ?? null,
            fallbackEstimatedDurationSeconds:
              estimate.source === "coros_native" ? null : estimate.workoutSeconds,
            calendarBlockDurationSeconds: estimate.calendarSeconds,
            durationEstimate: estimate as unknown as Record<string, unknown>,
            expectedDistanceMeters: src.estimatedDistanceMeters ?? null,
            stageSummary: stageSummary ?? null,
            calendarSyncState:
              current.calendarSyncState === "user_deleted"
                ? "user_deleted"
                : category === "rest"
                  ? "not_created"
                  : "pending",
            corosSyncState: "synced",
            completionState: "scheduled",
            archivedAt: null,
            archiveReason: null,
            missingReads: 0,
            // A skipped or missed row recycled as another workout is that workout now: its document follows.
            ...updateDocColumns(doc, { reopens: true }),
            ...adoptsWatchCopy(current),
            updatedAt: now,
          })
          .where(eq(plannedWorkouts.id, current.id)),
      });
      continue;
    }

    if (!current && ours) {
      // A COPY THE ROW NEVER LEARNED ABOUT (spec §4.5): the executor wrote it
      // and died before recording it. It is attached to the slot it was sent
      // for while that slot still holds the build it carries; otherwise (the
      // slot gone, or holding another build) it is taken off the watch — the
      // stamp from the push's own payload, the address from the wire, because
      // no verified push recorded either. Never a new row.
      //
      // Only on a FULL read (ruling 3-R16): "the only carrier" is a claim about
      // COROS's whole schedule, and a short read sees a week of it. Until then
      // the workout is left alone — it carries our stamp, so it is no new row.
      if (!input.fullSchedule) continue;
      const slot = existingById.get(ours.workoutId);
      const programId = src.planProgramId ?? src.sourceIdInPlan ?? "";
      const holds = slot && !slot.archivedAt ? (await sentBuildIdOf(db, slot.id)) === ours.buildId : false;
      if (slot && holds) {
        // The slot follows its copy to the copy's day (3-R16) — the athlete may
        // have moved it in COROS while a read missed it — and a "Removed from
        // your watch" posted while it was missed was false. A DONE slot stays:
        // its credit is on its day, and re-dating it would credit it again as the
        // garden walks on; the read is on record. Nor does a STARTED one (the session guard; 3-R16's "a started one
        // follows" withdrawn), read so or started since (`followCopy`, held in its write): its day stays and its move is
        // owed (`keptItsDay`). The copy is attached either way.
        const follows = src.date !== slot.effectiveDate && slot.completionState !== "completed";
        await db
          .update(plannedWorkouts)
          .set({
            sourceWorkoutId: src.sourceWorkoutId,
            sourceIdInPlan: src.sourceIdInPlan ?? null,
            sourceProgramId: programId || null,
            ...(follows ? {} : { lastVerifiedCorosDate: src.date }),
            sourceContentFingerprint: src.contentFingerprint,
            corosSyncState: "synced",
            missingReads: 0,
            updatedAt: now,
          })
          .where(eq(plannedWorkouts.id, slot.id));
        seenProgramRows.add(slot.id);
        await dismissSyncNotesOf(db, input.userId, slot.id, "watch_copy_removed");
        const started = slot.contentState === "started";
        if (follows && !started && (await followCopy(slot, src.date))) {
          await postSyncNote(db, {
            userId: input.userId,
            workoutId: slot.id,
            kind: "watch_copy_moved",
            payload: { previousDate: slot.effectiveDate, newDate: src.date },
          });
          stats.updatedDates += 1;
        } else if (follows) {
          await keptItsDay(slot, src.date, !started);
        }
      } else if (
        prefs.corosWritesEnabled &&
        src.sourceIdInPlan &&
        programId &&
        // INSERT-ONLY (audit 3-A life L-7): an `unpush:<B>` that already exists —
        // verified, or failed for good — is the lane's verdict, and a read never
        // re-queues it. Only the athlete's Take off revives one (`unpushBuild`).
        (await db.select({ id: corosWriteJobs.id }).from(corosWriteJobs).where(eq(corosWriteJobs.id, unpushJobId(ours.buildId)))).length === 0
      ) {
        await queueUnpush(
          db,
          input.userId,
          ours.buildId,
          {
            workoutId: ours.workoutId,
            happenDay: src.date,
            name: src.title,
            idInPlan: src.sourceIdInPlan,
            programId,
            corosPlanId: src.sourcePlanId,
          },
          now,
        );
      }
      continue;
    }

    // AN ADOPTED ROW'S OLD COPY AFTER ITS NEW VERSION WENT ON (spec §4). Send queues the old copy's delete before the
    // push, and the sheet's drain runs the push first: verified, it moves the row's address to the new copy. The old copy
    // then sits at an address no row holds, under the name its delete takes it off by. It is still the row's, on its way
    // off the watch: no new row (the session twice), nothing written; the delete's verify clears the name.
    const leaving = current ? undefined : copyLeavingAt.get(src.sourceWorkoutId);
    if (leaving && heldNameIs(leaving.name, src)) {
      stats.unchanged += 1;
      continue;
    }

    // …AND STILL THERE ONCE ITS DELETE SETTLED (`copyStuckAt`; prod 2026-11-04). The same copy — its address, name and
    // program — is still the adopted row's: never a new row. A row this read's predecessors already made of it (a
    // COROS-plan row created after the delete was queued: the session twice) is that copy too, and leaves the plan as
    // a hand removal does — the athlete replaced it — so no presence heal brings it back. The row that took it over
    // keeps the name, so it reads older on watch; a verified delete is sent again, a few times at most, while the copy
    // is today's or later (a past day's copy stays where it is — the session is over).
    const stuck = stuckCopyOf(src);
    // (A duplicate already done, skipped or missed keeps its history: it is read as any row is.)
    const duplicateOfStuck =
      !!current &&
      !appAuthoredRow(current) &&
      current.id !== (stuck?.workoutId ?? "") &&
      current.createdAt > (stuck?.requestedAt ?? "￿") &&
      (current.archivedAt !== null || current.completionState === "scheduled");
    if (stuck && (!current || duplicateOfStuck)) {
      if (current && !current.archivedAt) {
        await db
          .update(plannedWorkouts)
          .set({ archivedAt: now, updatedAt: now, archiveReason: "user_removed" })
          .where(and(eq(plannedWorkouts.id, current.id), isNull(plannedWorkouts.archivedAt)));
        await db.insert(calendarEventSuppressions).values({ id: newId(), workoutId: current.id, eventId: null, reason: "user_removed", createdAt: now });
        current.archivedAt = now;
        current.archiveReason = "user_removed";
        stats.dedupedMirrors += 1;
      }
      copyStillServed.add(stuck.workoutId);
      if (src.date >= today && stuck.watchCopyName !== src.title) {
        await db
          .update(plannedWorkouts)
          .set({ watchCopyName: src.title, updatedAt: now })
          .where(and(eq(plannedWorkouts.id, stuck.workoutId), or(isNull(plannedWorkouts.watchCopyName), eq(plannedWorkouts.watchCopyName, stuck.name))));
        stuck.watchCopyName = src.title;
      }
      // A verified delete whose copy is still here — or one refused because the copy was not on the day it looked (the
      // athlete moved it in COROS: the same program, the same name, another day) — goes again, for the day it is on now.
      // (Or sought under the title the row shows rather than its wire name — the adoption's name before 2026-11-05.)
      const movedAway = stuck.status === "failed" && stuck.category === "stamp_mismatch" && (src.date !== stuck.happenDay || stuck.name !== src.title);
      if ((stuck.status === "verified" || movedAway) && src.date >= today && prefs.corosWritesEnabled) {
        const again = stuck.requeues < COPY_DELETE_REQUEUES;
        const said = movedAway
          ? src.date !== stuck.happenDay
            ? `on the watch on ${src.date}, not ${stuck.happenDay} where its delete looked`
            : "on the watch under its wire name, not the name its delete looked for"
          : `still on the watch after its delete was verified${stuck.detail ? ` (${stuck.detail})` : ""}`;
        await db
          .update(corosWriteJobs)
          .set(
            again
              ? {
                  status: "queued",
                  claimedByDeviceId: null,
                  claimedAt: null,
                  verifiedAt: null,
                  completedAt: null,
                  payload: { ...stuck.payload, name: src.title, happenDay: src.date, attempts: 0, requeues: stuck.requeues + 1 },
                  lastErrorCategory: null,
                  lastErrorDetail: said,
                  updatedAt: now,
                }
              : { status: "failed", lastErrorCategory: "still_on_watch", lastErrorDetail: said, completedAt: now, updatedAt: now },
          )
          .where(and(eq(corosWriteJobs.id, stuck.jobId), eq(corosWriteJobs.status, stuck.status)));
        // Once per job per read: a second carrier of the same address (none should exist) changes nothing more.
        stuck.status = again ? "queued" : "failed";
      }
      stats.unchanged += 1;
      continue;
    }

    const moved = !current && atAddress.length === 0 ? ownCopyMoved(src) : undefined;
    if (moved) {
      // The coach session's own copy, at the address COROS gave it (`ownCopyMoved`): the row follows it.
      const followed = {
        sourceWorkoutId: src.sourceWorkoutId,
        sourceIdInPlan: src.sourceIdInPlan ?? null,
        sourceProgramId: src.planProgramId ?? src.sourceIdInPlan ?? null,
        lastVerifiedCorosDate: src.date,
        missingReads: 0,
      };
      await db
        .update(plannedWorkouts)
        .set({ ...followed, updatedAt: now })
        .where(eq(plannedWorkouts.id, moved.id));
      // The read's own picture of the row follows too: rule 8 below then finds it served, never missing.
      Object.assign(moved, followed);
      followedRows.add(moved.id);
      stats.unchanged += 1;
      continue;
    }

    if (!current) {
      // New workout from COROS.
      const planId = planRowsBySourceId.get(src.sourcePlanId)!.id;
      // …BUT NEVER AN INSERT THE UNIQUE INDEX MUST REFUSE (workout-editability spec §4). An app-authored row of this very
      // plan holding the address is an adopted COROS-plan session whose old copy this is not — renamed in the COROS app,
      // or the slot recycled once the copy left. `planned_workouts_source_unique` would refuse the insert every read
      // (`failedWrites`; past `IMPORT_ROW_RETRIES`, the read). The workout stays out of the app, as a recycled slot's new
      // occupant does, until that row lets go of the address — its copy's delete, or rule 8's second full read without
      // it — and then reads as new. (No other app-authored row is filed under a COROS plan: a programme's and a Studio
      // workout's plan is their own.)
      if (atAddress.some((w) => appAuthoredRow(w) && w.planId === planId)) {
        stats.skippedForeignWorkouts += 1;
        continue;
      }
      const id = newId();
      // The athlete's window. Whether this session can actually HAVE it — or
      // has to queue up behind what already occupies the day — is settled once
      // for the whole snapshot by `separateDayCollisions` below, which can see
      // the coach's rows as well as the wire's.
      const effectiveTime = windowTimeFor({ category, date: src.date }, prefs);
      const doc = docOfStages(category);
      contentWrites.push({
        id,
        revise: doc !== null,
        stagesOf: src,
        counts: "created",
        write: db.insert(plannedWorkouts).values({
          id,
          userId: input.userId,
          planId,
          sourceWorkoutId: src.sourceWorkoutId,
          sourceProgramId: src.sourceProgramId ?? null,
          sourceIdInPlan: src.sourceIdInPlan ?? null,
          title,
          category,
          qualitySubtype: classification.qualitySubtype ?? null,
          sport: src.sport,
          originalPlanDate: src.date,
          lastVerifiedCorosDate: src.date,
          effectiveDate: src.date,
          effectiveTime,
          sourceContentFingerprint: src.contentFingerprint,
          sourceVersion: src.sourceVersion ?? null,
          sourceEstimatedDurationSeconds: src.estimatedDurationSeconds ?? null,
          fallbackEstimatedDurationSeconds:
            estimate.source === "coros_native" ? null : estimate.workoutSeconds,
          calendarBlockDurationSeconds: estimate.calendarSeconds,
          durationEstimate: estimate as unknown as Record<string, unknown>,
          expectedDistanceMeters: src.estimatedDistanceMeters ?? null,
          stageSummary: stageSummary ?? null,
          calendarSyncState: category === "rest" ? "not_created" : "pending",
          // We just read this workout's date FROM COROS, so by construction the
          // two sides agree. `calendar_only` is reserved for a local date change
          // that couldn't be written back — never for freshly imported rows.
          corosSyncState: "synced",
          completionState: "scheduled",
          ...newRowDocColumns(doc),
          createdAt: now,
          updatedAt: now,
        }),
      });
      continue;
    }

    // Completed history is immutable: when COROS reuses a slot for a NEW
    // same-sport workout (different date AND different content), rewriting a
    // completed row would silently turn last week's finished run into next
    // week's scheduled one while keeping its completion. Leave the history
    // alone; the recycled entity stays out of the app until the row ages out.
    if (
      current.completionState === "completed" &&
      src.date !== current.lastVerifiedCorosDate &&
      src.contentFingerprint !== current.sourceContentFingerprint
    ) {
      stats.skippedForeignWorkouts += 1;
      continue;
    }

    const updates: Record<string, unknown> = {};
    let touched = false;
    /** Rule 7 rewrote the content: the update, its stages and its document go in the content batch. */
    let restaged = false;
    let revised: WorkoutDoc | null = null;

    // Reset absence counter — it's present in this read.
    if (current.missingReads > 0) {
      updates.missingReads = 0;
      touched = true;
    }

    // Presence heals absence: a row archived by absence detection (or by the
    // old plan-switch rule) that COROS demonstrably still schedules comes
    // back, along with its calendar event. What may NOT come back is decided
    // above, by asking each archive reason what it still instructs — not by
    // reading the reason itself as a standing instruction.
    if (current.archivedAt && current.completionState === "scheduled" && !healingBlocked.has(current.id)) {
      updates.archivedAt = null;
      // Cleared together: an un-archived row carrying "why it left" is the
      // half-state that re-armed the belt and cost fifteen sessions.
      updates.archiveReason = null;
      updates.calendarSyncState = current.calendarSyncState === "user_deleted" ? "user_deleted" : "pending";
      stats.unarchived += 1;
      touched = true;
    }
    // Presence in the plan proves any removal-suppression wrong, whether or
    // not this snapshot is the one un-archiving the row (audit#2 #4: six
    // active future workouts — race week included — were barred from the
    // calendar by suppressions stranded when rows were unarchived earlier).
    // `duplicate_mirror` is in the list for the same reason: a mirror whose
    // keeper died can be the only copy left AND still carry the suppression
    // that hides its calendar event, when nothing released it.
    if (!healingBlocked.has(current.id)) {
      await db
        .delete(calendarEventSuppressions)
        .where(
          and(
            eq(calendarEventSuppressions.workoutId, current.id),
            inArray(calendarEventSuppressions.reason, ["workout_removed", "duplicate_mirror"]),
          ),
        );
    }

    const pendingJob = pendingJobByWorkout.get(current.id);
    const verifiableJob = verifiableJobByWorkout.get(current.id);
    const corosDate = src.date;
    /** What `followCopy` wrote of this row, for what reads the row as this import leaves it. */
    let followed: Partial<StoredWorkout> = {};

    const action = reconcileWorkout({
      workoutId: current.id,
      effectiveDate: current.effectiveDate,
      lastVerifiedCorosDate: current.lastVerifiedCorosDate,
      observedDate: corosDate,
      openIntent: intentByWorkout.get(current.id) ?? null,
      pendingJob: verifiableJob
        ? { id: verifiableJob.id, destinationDate: verifiableJob.destinationDate }
        : null,
    });

    switch (action.act) {
      case "verify_job": {
        if (action.jobId) {
          await db
            .update(corosWriteJobs)
            .set({ status: "verified", verifiedAt: now, completedAt: now, updatedAt: now })
            .where(eq(corosWriteJobs.id, action.jobId));
        }
        if (action.intentId) await resolveIntent(db, action.intentId, now);
        updates.lastVerifiedCorosDate = corosDate;
        // The DATE landed. If the app also holds this session's content, the
        // row is still only on the calendar — see `syncedUnlessClaimed`.
        updates.corosSyncState = syncedUnlessClaimed();
        stats.verifiedJobs += 1;
        touched = true;
        break;
      }
      case "app_wins": {
        // Last-edit-wins, tie to the app (spec §2): the open intent is the
        // most recent thing the user did; COROS's displaced value becomes an
        // undo note, and emitPendingWork (run by the cloud read right after
        // this import, coros-read.ts) re-derives the write against the new origin.
        updates.lastVerifiedCorosDate = corosDate;
        updates.corosSyncState = "calendar_only"; // until the re-emit lands
        if (action.supersedeJobId) {
          await db
            .update(corosWriteJobs)
            .set({ status: "superseded", updatedAt: now })
            .where(eq(corosWriteJobs.id, action.supersedeJobId));
        }
        await postSyncNote(db, {
          userId: input.userId,
          workoutId: current.id,
          kind: "kept_local_change",
          payload: { displacedDate: action.note.displacedDate, keptDate: action.keepDate },
        });
        stats.conflicts += 1;
        touched = true;
        break;
      }
      case "adopt_coros": {
        // A FINISHED session's day doesn't follow COROS: its credit is on its day, and re-dating it would credit it again as the
        // garden walks on (or lose it, moved back). The read is still on record, so the next read finds nothing new; no note,
        // since the app kept its day and there's nothing to undo.
        if (current.completionState === "completed") {
          updates.lastVerifiedCorosDate = corosDate;
          updates.corosSyncState = syncedUnlessClaimed();
          touched = true;
          break;
        }
        // Nor does one STARTED (the session guard): moving it moves a session from under the device playing it, and its
        // save is filed on its own days. Read so, or started (or done) since this import read it — the follow is held in
        // its own write (`followCopy`) — its day stays and its move is owed (`keptItsDay`).
        const started = current.contentState === "started";
        const also = { corosSyncState: syncedUnlessClaimed(), ...(current.completionState === "unresolved" ? { completionState: "scheduled" } : {}) };
        if (started || !(await followCopy(current, corosDate, also))) {
          await keptItsDay(current, corosDate, !started);
          break;
        }
        followed = { effectiveDate: corosDate, lastVerifiedCorosDate: corosDate };
        if (action.note) {
          await postSyncNote(db, {
            userId: input.userId,
            workoutId: current.id,
            // A sent program session's move only informs (ruling 3-R15): its
            // Undo would be a move of a sent slot, which takes the copy off the
            // watch (3-R3) — a delete behind a button labelled Undo.
            kind: programRow ? "watch_copy_moved" : "adopted_coros_change",
            payload: { previousDate: action.note.previousDate, newDate: corosDate },
          });
        }
        stats.updatedDates += 1;
        touched = true;
        break;
      }
      case "none": {
        if (
          !pendingJob &&
          current.effectiveDate === corosDate &&
          (current.corosSyncState === "calendar_only" ||
            current.corosSyncState === "needs_attention" ||
            current.corosSyncState === "sync_issue")
        ) {
          const open = intentByWorkout.get(current.id);
          if (open && open.toDate === corosDate) await resolveIntent(db, open.id, now);
          // Healing: both sides provably agree about the DATE, so whatever
          // flagged this row's placement is over. It does NOT heal a row the
          // app holds the content of: the coach eased this session, `ease`
          // wrote `calendar_only` because COROS has the OLD body, and the very
          // next import used to overwrite that with "synced" — eleven minutes
          // later, on the athlete's real rows. Date agreement is not content
          // agreement, and the stored column has to stop saying otherwise.
          if (!contentIntentIds.has(current.id)) {
            updates.corosSyncState = "synced";
            touched = true;
          }
        }
        break;
      }
    }

    if (programRow) {
      // A SENT PROGRAM SESSION'S CONTENT IS ITS LOCKED BUILD'S (ruling 3-R9).
      // Rule 7, the recycled-slot rewrite and the wording heal never write its
      // title, category, sport, stages or summary — the 2026-08-18 echo lesson.
      // The row records the wire as observed; when that differs from what the
      // push observed, the athlete is told once, and the app keeps its version.
      if (src.contentFingerprint !== current.sourceContentFingerprint) {
        updates.sourceContentFingerprint = src.contentFingerprint;
        touched = true;
      }
      // The text fingerprint rides the normalized workout (`normalizeCorosSchedule`): the cloud read strips `raw`,
      // so a note that needed `raw.program` could never post live (audit 3-A life L-8).
      const push = verifiedPushOf.get(current.id);
      if (push?.payload.observed && src.textFingerprint !== undefined && !current.archivedAt) {
        const seen = { wire: src.contentFingerprint, text: src.textFingerprint };
        const { observed, noticed } = push.payload;
        const changed = seen.wire !== observed.wire || seen.text !== observed.text;
        const told = noticed !== undefined && noticed.wire === seen.wire && noticed.text === seen.text;
        if (changed && !told) {
          await postSyncNote(db, { userId: input.userId, workoutId: current.id, kind: "watch_copy_changed", payload: { date: src.date } });
          await db
            .update(corosWriteJobs)
            .set({ payload: { ...push.payload, noticed: seen } as unknown as Record<string, unknown>, updatedAt: now })
            .where(and(eq(corosWriteJobs.id, push.jobId), eq(corosWriteJobs.status, "verified")));
          // A document workout still to come: the app is the truth, and the mirror's sweep replaces the copy on its next
          // pass (§3.8) — `noticed` makes the copy not current (`currentCopy`), the owed mark puts it first in line. One
          // statement, on the one read that tells the athlete.
          if (sweepPutsBack({ ...current, ...followed, ...(updates as Partial<StoredWorkout>) }, today, mirrorOn)) {
            await markMirrorOwed(db, input.userId, current.id, now);
          }
        }
      }
    } else if (src.contentFingerprint !== current.sourceContentFingerprint && contentIntentIds.has(current.id)) {
      // Rule 7 exception (audit#3 D1): the coach eased this session and the
      // athlete approved — the app's content wins over the snapshot, every
      // snapshot, or the approval silently un-happens within one pull.
      //
      // THE FINGERPRINT STILL MOVES, THOUGH (2026-08-17), and only the
      // fingerprint. What the app's claim wins is the CONTENT — the title, the
      // stages, the estimates, all left exactly as the ease wrote them. What
      // this column records is something else entirely: "the upstream copy as
      // the app last observed it", and this branch has just observed it. Not
      // updating it left the column frozen at whatever it held when the ease
      // landed, which for an eased row is a hash of the LOCAL session
      // (`sessionColumns` used to write one there), i.e. a statement about
      // COROS that was never true.
      //
      // It is load-bearing now: the second ownership proof re-reads this column
      // before rewriting an imported session on the watch
      // (`coach-apply.ts` `ownershipProofFor`). A row whose recorded fingerprint
      // is a local hash can never match the wire, so it could never converge —
      // and this is the read that repairs it. Identity is proven separately and
      // independently, by COROS's own `program.id`, so refreshing the content
      // record here cannot launder a recycled slot into looking like ours.
      updates.sourceContentFingerprint = src.contentFingerprint;
      touched = true;
      stats.unchanged += 1;
    } else if (src.contentFingerprint !== current.sourceContentFingerprint) {
      // Rule 7: content changed upstream — update, preserve time of day.
      updates.title = title;
      // …except the program TYPE a mobility row reads back under: the
      // classifier puts the wire's sport hint first and would file it as
      // strength on the first upstream edit (Ruling A2).
      updates.category = mobilityFiledAsStrength(current, src.sport) ? current.category : category;
      updates.qualitySubtype = classification.qualitySubtype ?? null;
      updates.sourceContentFingerprint = src.contentFingerprint;
      updates.sourceVersion = src.sourceVersion ?? null;
      updates.sourceEstimatedDurationSeconds = src.estimatedDurationSeconds ?? null;
      updates.fallbackEstimatedDurationSeconds =
        estimate.source === "coros_native" ? null : estimate.workoutSeconds;
      updates.calendarBlockDurationSeconds = estimate.calendarSeconds;
      updates.durationEstimate = estimate as unknown as Record<string, unknown>;
      updates.expectedDistanceMeters = src.estimatedDistanceMeters ?? null;
      updates.stageSummary = stageSummary ?? null;
      Object.assign(updates, adoptsWatchCopy(current));
      revised = docOfStages(updates.category as string);
      Object.assign(updates, updateDocColumns(revised));
      if (current.calendarSyncState === "synced") updates.calendarSyncState = "pending";
      restaged = true;
      touched = true;
    } else if (
      stageSummary !== undefined &&
      current.stageSummary !== stageSummary &&
      !contentClaimedIds.has(current.id) &&
      !appAuthoredIds.has(current.id)
    ) {
      // WORDING HEAL (2026-08-17). The fingerprints agree, so COROS is serving
      // the same workout this row already holds and the stored stage rows are
      // the ones this summary was built from — the only thing that can have
      // moved is how we WRITE it. Sub-minute stages used to round to whole
      // minutes, so every row imported before the fix says "4 × 0 min Training /
      // 1 min Rest" for a 15s-on/45s-off stride set, and would say it forever:
      // nothing else rewrites this column while a workout is unchanged upstream.
      // Today's card would then read "1 min" where the sheet it opens reads
      // "30s".
      //
      // Deliberately narrow. It writes one derived string and nothing else: no
      // dates, no state, no fingerprint, no `updatedContent`, so it can't
      // capture a plan version, post a sync note, or flip a calendar row to
      // pending. It is idempotent (second read: values equal, no write).
      //
      // IT STANDS DOWN FOR ANY ROW THE APP AUTHORED, resolved intent included —
      // `contentClaimedIds`, not `contentIntentIds`, and that one word is the
      // whole fix (2026-08-18). Re-deriving from COROS's untouched snapshot is
      // how audit#3 D1 silently reverted an ease; re-deriving from COROS's ECHO
      // of our own session is how a SUCCESSFUL convergence degraded one. The
      // watch took the eased session, the write resolved the intent, and the
      // next read turned the coach's "10 min easy · 35 min easy · 10 min easy"
      // into "10 min Run · 35 min Run · 10 min Run" while the stage rows behind
      // the card still said "easy" — a card disagreeing with the sheet it opens.
      // The two renderers really are different (`sessionSummaryLine` for the
      // coach, `summarizeStages` here), so this is not only about vocabulary:
      // the import must not re-render a session it did not write.
      updates.stageSummary = stageSummary;
      stats.rewordedSummaries += 1;
      touched = true;
    }

    if (touched) {
      updates.updatedAt = now;
      const update = db.update(plannedWorkouts).set(updates).where(eq(plannedWorkouts.id, current.id));
      if (restaged) contentWrites.push({ id: current.id, revise: revised !== null, stagesOf: src, counts: "updatedContent", write: update });
      else await update;
    } else {
      stats.unchanged += 1;
    }
  }

  // The rewritten rows, their stages and their documents' revisions (each row's own upstream version,
  // `source_content_fingerprint`, is its revision's source_ref) — before anything below reads planned rows back.
  const writeContent = (rows: typeof contentWrites) =>
    runAtomically(db, [
      ...rows.flatMap((w) => [w.write, ...stageStatements(db, w.id, w.stagesOf)]),
      ...revisionInserts(db, {
        userId: input.userId,
        workoutIds: rows.filter((w) => w.revise).map((w) => w.id),
        sourceKind: "coros_import",
        sourceRef: sql`${plannedWorkouts.sourceContentFingerprint}`,
        now,
      }),
    ]);
  const written = (rows: typeof contentWrites) => {
    for (const row of rows) stats[row.counts] += 1;
  };
  let retries = 0;
  for (let i = 0; i < contentWrites.length; i += IMPORT_WRITE_BATCH) {
    const batch = contentWrites.slice(i, i + IMPORT_WRITE_BATCH);
    try {
      await writeContent(batch);
      written(batch);
      continue;
    } catch (e) {
      // Only a row's own constraint is one bad row; anything else is the read failing.
      if (!rowConstraint(e) || isRuntimeLimit(e)) throw e;
      if (retries + batch.length > IMPORT_ROW_RETRIES) throw e;
      retries += batch.length;
      for (const row of batch) {
        try {
          await writeContent([row]);
          written([row]);
        } catch (rowError) {
          // Decided on the error, never on how many rows met it: a read that queues only the bad row (every read
          // after the one that wrote its neighbours) must still be a read — activities, health and the garden run.
          if (!rowConstraint(rowError) || isRuntimeLimit(rowError)) throw rowError;
          stats.failedWrites += 1;
          console.warn(`import row write failed: ${writeFailureCode(rowError)}`);
        }
      }
    }
  }

  // A RENAMED COPY'S NAME HOLDS ONLY WHILE EACH READ FINDS THAT COPY AGAIN (audit 3-B S-2). The unpush deletes by
  // it, and the delete proves nothing else: a copy renamed back to the stamp left Take off failing `stamp_mismatch`
  // for good, and a renamed copy the athlete deleted — then a workout of theirs under that very name — was the
  // name's one carrier that day, and went. A read whose window holds the slot's address and did not claim the renamed
  // copy (the stamp is back, something else is there, or nothing is) drops the name; the stamp is the proof again.
  for (const [workoutId, push] of verifiedPushOf) {
    if (push.payload.renamed === undefined || renamedSeen.has(workoutId)) continue;
    const row = existingById.get(workoutId);
    const address = row ? watchAddressOf(row) : null;
    if (!address || address.happenDay < input.rangeStart || address.happenDay > input.rangeEnd) continue;
    const { renamed: _dropped, ...kept } = push.payload;
    push.payload = kept;
    await db
      .update(corosWriteJobs)
      .set({ payload: kept as unknown as Record<string, unknown>, updatedAt: now })
      .where(eq(corosWriteJobs.id, push.jobId));
  }

  // AN ADOPTED ROW'S OLD COPY IS HELD ONLY WHILE A READ CAN FIND IT (workout-editability spec §4). `watch_copy_name` says
  // the watch holds the row's old copy under that name: the row reads older on watch, and Send, Remove and a plan archive
  // take the copy off by it. A FULL read whose window holds the row's address, with no workout there under the name,
  // proves the copy gone — deleted in the COROS app, or renamed there (it then reads as new, above) — and the name goes:
  // one statement for every such row (a chunk per `IN_ARRAY_CHUNK` ids). Never on a short read (ruling 3-R16: a copy
  // moved further out is only outside the window), never for a row whose COROS plan this read did not hold, and never
  // while the copy's delete is in flight: the absence is then the delete's own doing, and its verify clears the name
  // (`coros-write-cloud.ts`) — judged again in the statement, as the jobs stand at the write. A row the app has pushed
  // since holds its new copy's address: the old copy's delete was queued with that push (Send), so with none in flight
  // it has run its course — verified (the name went with it) or failed for good, when the copy, if it is still there, is
  // a COROS workout like any other — and the name goes too. Only the name: the address is rule 8's below.
  if (input.fullSchedule) {
    // Under its wire name, or the title the import shows it by (`heldNameIs`).
    const servedUnder = new Set(
      admitted.flatMap((src) => [`${src.sourceWorkoutId}\n${src.title}`, `${src.sourceWorkoutId}\n${unstampTitle(src.title, ownProgramNames)}`]),
    );
    const copiesGone = existing.flatMap((w) => {
      // (A copy this read found still served after its delete settled is still there, wherever the row's address is.)
      if (!appAuthoredRow(w) || w.watchCopyName === null || copyDeleteInFlight.has(w.id) || copyStillServed.has(w.id)) return [];
      const address = watchAddressOf(w);
      if (!address || address.happenDay < input.rangeStart || address.happenDay > input.rangeEnd) return [];
      if (!admittedPlanIds.has(address.corosPlanId)) return [];
      return servedUnder.has(`${w.sourceWorkoutId}\n${w.watchCopyName}`) ? [] : [w.id];
    });
    for (const ids of chunkIds(copiesGone)) {
      await db
        .update(plannedWorkouts)
        .set({ watchCopyName: null, updatedAt: now })
        .where(
          and(
            eq(plannedWorkouts.userId, input.userId),
            inArray(plannedWorkouts.id, ids),
            notExists(
              db
                .select({ one: sql`1` })
                .from(corosWriteJobs)
                .where(
                  and(
                    eq(corosWriteJobs.id, sql`${plannedWorkouts.id} || ${ADOPTED_COPY_JOB_SUFFIX}`),
                    inArray(corosWriteJobs.status, ["queued", "claimed", "in_progress", "verifying"]),
                  ),
                ),
            ),
          ),
        );
    }
  }

  // ── Rule 8: workouts that disappeared upstream (double-read confirmation) ──
  for (const w of existing) {
    if (appAuthoredRow(w)) {
      // A SENT PROGRAM SESSION IS NEVER ARCHIVED BY ABSENCE (ruling 3-R9). Its
      // copy is absent when no wire workout carried its stamp — its address
      // proves nothing, COROS recycles them. After two reads without it the
      // address is cleared (the slot is the app's, and doable) and the athlete
      // told once; nothing sends it again on its own. Counted on FULL reads only
      // (ruling 3-R16, audit 3-A life L-6): between them the read covers today+7
      // at most, and a copy the athlete moved further out in COROS is simply
      // outside the window — two hourly reads told them it was gone.
      // A DOCUMENT WORKOUT STILL TO COME is the watch mirror's to put back (the
      // watch mirrors the plan §3.8, A7; `sweepPutsBack`): the address is
      // cleared all the same and its push left verified — the sweep's
      // `currentCopy` reads the cleared address as no copy, and pushes it again
      // (on its day through the day's path, the day's build pushed again) — but
      // the athlete is not told it is gone (it is about to come back): the row
      // is marked owed instead, one statement for the note's one.
      if (seenProgramRows.has(w.id) || w.archivedAt || w.completionState !== "scheduled") continue;
      if (!input.fullSchedule) continue;
      const address = watchAddressOf(w);
      if (!address || address.happenDay < input.rangeStart || address.happenDay > input.rangeEnd) continue;
      const reads = w.missingReads + 1;
      if (reads >= 2) {
        await db
          .update(plannedWorkouts)
          .set({
            sourceWorkoutId: w.id,
            sourceIdInPlan: null,
            sourceProgramId: null,
            lastVerifiedCorosDate: "",
            corosSyncState: "calendar_only",
            missingReads: 0,
            updatedAt: now,
          })
          .where(eq(plannedWorkouts.id, w.id));
        if (sweepPutsBack(w, today, mirrorOn)) await markMirrorOwed(db, input.userId, w.id, now);
        else await postSyncNote(db, { userId: input.userId, workoutId: w.id, kind: "watch_copy_removed", payload: { date: address.happenDay } });
      } else {
        await db.update(plannedWorkouts).set({ missingReads: reads, updatedAt: now }).where(eq(plannedWorkouts.id, w.id));
      }
      continue;
    }
    if (seenSourceIds.has(w.sourceWorkoutId)) continue;
    if (w.archivedAt) continue;
    if (w.completionState !== "scheduled") continue;
    // Provenance guard (audit#2 finding 1): a row COROS never verified —
    // coach/app-authored (sourceWorkoutId is its own row id) or one whose
    // create hasn't verified yet — can NEVER be "absent from COROS"; the
    // sweep was silently archiving coach-approved sessions within hours.
    if (w.sourceWorkoutId === w.id || w.lastVerifiedCorosDate === "") continue;
    if (w.lastVerifiedCorosDate < input.rangeStart || w.lastVerifiedCorosDate > input.rangeEnd) {
      continue; // outside this snapshot's window; absence proves nothing
    }
    const reads = w.missingReads + 1;
    if (reads >= 2) {
      await db
        .update(plannedWorkouts)
        .set({ archivedAt: now, missingReads: reads, updatedAt: now, archiveReason: "absence_confirmed" })
        .where(eq(plannedWorkouts.id, w.id));
      await db.insert(calendarEventSuppressions).values({
        id: newId(),
        workoutId: w.id,
        eventId: null,
        reason: "workout_removed",
        createdAt: now,
      });
      stats.archivedMissing += 1;
      // If this row had shadowed a mirror copy, release the mirror so the
      // next snapshot's presence-healing can take over seamlessly. It clears
      // the suppression only — the mirror's own `archive_reason` STAYS, because
      // it is the record of why that row left and remains true. What changed
      // (2026-08-17) is that the healing gate no longer reads that record as an
      // instruction, so this release can finally do what it always said it did.
      const partnerIds = existing
        .filter(
          (p) =>
            p.id !== w.id &&
            !appAuthoredSession(p) &&
            mirrorGroupKey(p, ownProgramNames) === mirrorGroupKey(w, ownProgramNames),
        )
        .map((p) => p.id);
      if (partnerIds.length > 0) {
        await db
          .delete(calendarEventSuppressions)
          .where(
            and(
              inArray(calendarEventSuppressions.workoutId, partnerIds),
              eq(calendarEventSuppressions.reason, "duplicate_mirror"),
            ),
          );
      }
    } else {
      await db
        .update(plannedWorkouts)
        .set({ missingReads: reads, updatedAt: now })
        .where(eq(plannedWorkouts.id, w.id));
    }
  }

  // ── Mirror de-duplication ──────────────────────────────────────────────────
  // COROS surfaces the applied plan twice: the plan definition AND its
  // materialized instances in a second plan (live-verified — the exact same
  // titles and dates under two plan ids). Whatever the wire says, the user
  // must see each session exactly once. Among active scheduled duplicates of
  // the same (date, title, sport), the oldest row keeps its history, links
  // and calendar event; newer copies are archived with a `duplicate_mirror`
  // suppression, which presence-healing respects until the keeper dies.
  const activeNow = await db
    .select(plannedRowColumns())
    .from(plannedWorkouts)
    .where(and(eq(plannedWorkouts.userId, input.userId), isNull(plannedWorkouts.archivedAt)));
  const byMirrorKey = new Map<string, typeof activeNow>();
  for (const w of activeNow) {
    // A program or on-demand session is never anyone's mirror twin (`appAuthoredSession`).
    if (appAuthoredSession(w)) continue;
    // Same normalised key the healing gate uses, so the two can never disagree
    // about what one session is — the property the gate's safety rests on: a
    // mirror the gate wrongly frees is re-archived here, in the same import.
    const key = mirrorGroupKey(w, ownProgramNames);
    const list = byMirrorKey.get(key) ?? [];
    list.push(w);
    byMirrorKey.set(key, list);
  }
  // Resolution outranks scheduling: a completed/skipped/missed row is the
  // day's truth, and a scheduled mirror twin beside it is pure noise (it
  // would even re-ask "did this run happen?"). Among equals, the copy this
  // read SERVED beats one it could have served and did not — rule 8's own
  // test of absence, so a row on its way out is never the keeper. Keeping the
  // oldest regardless kept exactly that row: the next read archived it by
  // absence (the day lost its session), the read after healed the twin — the
  // day's plan changed three times, a calendar write each (cron reliability
  // part 3: two "Rest" rows on one day). Then oldest wins.
  const RESOLUTION_RANK: Record<string, number> = {
    completed: 0,
    skipped: 2,
    missed: 3,
    unresolved: 4,
    scheduled: 5,
  };
  const missedByThisRead = (w: StoredWorkout): number =>
    w.completionState === "scheduled" &&
    !seenSourceIds.has(w.sourceWorkoutId) &&
    w.sourceWorkoutId !== w.id &&
    w.lastVerifiedCorosDate !== "" &&
    w.lastVerifiedCorosDate >= input.rangeStart &&
    w.lastVerifiedCorosDate <= input.rangeEnd
      ? 1
      : 0;
  for (const copies of byMirrorKey.values()) {
    if (copies.length < 2) continue;
    const sorted = [...copies].sort((a, b) => {
      const rank = (RESOLUTION_RANK[a.completionState] ?? 9) - (RESOLUTION_RANK[b.completionState] ?? 9);
      if (rank !== 0) return rank;
      const missed = missedByThisRead(a) - missedByThisRead(b);
      if (missed !== 0) return missed;
      return a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt);
    });
    const keeper = sorted[0]!;
    // The keeper-holds-the-match probe is lazy: at most one query per group,
    // and only for the both-resolved exception below.
    let keeperHoldsMatch: boolean | null = null;
    for (const dup of sorted.slice(1)) {
      // Resolved rows carry history and are never dedupe casualties — with
      // one exception (audit#3 D3, live prod case 2026-07-29): a skipped or
      // missed twin beside a COMPLETED keeper that provably holds the day's
      // completion match is the same session double-materialized. The mirror
      // arrived after the first copy resolved, so the scheduled-only dedupe
      // could never clean it, and the day double-counts adherence forever.
      const scheduledCasualty =
        dup.completionState === "scheduled" || dup.completionState === "unresolved";
      const resolvedTwinOfCompletion =
        (dup.completionState === "skipped" || dup.completionState === "missed") &&
        keeper.completionState === "completed";
      if (!scheduledCasualty && !resolvedTwinOfCompletion) continue;
      if (resolvedTwinOfCompletion) {
        if (keeperHoldsMatch === null) {
          keeperHoldsMatch =
            (
              await db
                .select({ id: workoutCompletionMatches.id })
                .from(workoutCompletionMatches)
                .where(
                  and(
                    eq(workoutCompletionMatches.workoutId, keeper.id),
                    isNull(workoutCompletionMatches.undoneAt),
                  ),
                )
                .limit(1)
            ).length > 0;
        }
        if (!keeperHoldsMatch) continue;
      }
      await db
        .update(plannedWorkouts)
        .set({ archivedAt: now, updatedAt: now, archiveReason: "duplicate_mirror" })
        .where(eq(plannedWorkouts.id, dup.id));
      await db.insert(calendarEventSuppressions).values({
        id: newId(),
        workoutId: dup.id,
        eventId: null,
        reason: "duplicate_mirror",
        createdAt: now,
      });
      stats.dedupedMirrors += 1;
    }
  }

  // ── Placement: no two of a day's sessions at the same time ─────────────────
  // LAST, deliberately. By here every create, rewrite, adoption, un-archive and
  // dedupe has landed, so this is the only point in the import where the day is
  // whole — and the day includes the coach's own rows, which the wire loop above
  // never sees. `day-placement.ts` owns the rule; it touches a day only when
  // that day's calendar blocks actually collide, and re-derives the same times
  // from the same set, so it cannot churn the athlete's calendar hourly.
  const windowDates: string[] = [];
  for (let d = input.rangeStart < today ? today : input.rangeStart; d <= input.rangeEnd; d = addDays(d, 1)) {
    windowDates.push(d);
  }
  stats.separatedTimes = (
    await separateDayCollisions(db, input.userId, windowDates, prefs, { from: today, now })
  ).length;

  // Plan version capture when the content fingerprint of the set changed.
  // Versions track the PRIMARY (top-level) plan — the one whose metadata the
  // merged response actually describes.
  const primaryPlanId = stats.planId;
  const versionCount = await db
    .select({ id: trainingPlanVersions.id })
    .from(trainingPlanVersions)
    .where(eq(trainingPlanVersions.planId, primaryPlanId));
  if (stats.created + stats.updatedContent + stats.archivedMissing > 0 || versionCount.length === 0) {
    await db.insert(trainingPlanVersions).values({
      id: newId(),
      planId: primaryPlanId,
      versionNum: versionCount.length + 1,
      capturedAt: now,
      contentFingerprint: `${input.plan.sourceVersion ?? ""}:${input.workouts.length}`,
      summary: {
        workouts: input.workouts.length,
        created: stats.created,
        updatedContent: stats.updatedContent,
        archived: stats.archivedMissing,
      },
    });
  }

  return stats;
}

/** How many rows one content batch writes (each with its stages: a few statements a row, inside D1's batch). */
export const IMPORT_WRITE_BATCH = 10;
/** How many rows one read may retry one by one after a row's constraint refused their batch; past it, the read fails. */
export const IMPORT_ROW_RETRIES = 10;

/**
 * A row's own constraint refused it (SQLite's constraint codes: a UNIQUE or PRIMARY KEY collision, a NOT NULL, a
 * CHECK, a FOREIGN KEY) — the one failure a single bad row can cause. D1 says it in the message
 * (`… constraint failed … SQLITE_CONSTRAINT`), better-sqlite3 in `code` too.
 */
/** The one note a refused follow posts (`keptItsDay`): one per session and COROS day, however many reads see it. */
const keptDayNoteId = (workoutId: string, date: string): string => `kept-day-${workoutId}-${date}`;

function rowConstraint(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const code = (e as { code?: unknown }).code;
  if (typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT")) return true;
  return /\b(?:UNIQUE|NOT NULL|FOREIGN KEY|CHECK|PRIMARY KEY) constraint failed\b|\bSQLITE_CONSTRAINT/.test(e.message);
}

/** Why a row could not be written, by code only: the error's class and, for a constraint, which kind — never a value. */
function writeFailureCode(e: unknown): string {
  const name = e instanceof Error && /^\w{1,40}$/.test(e.name) ? e.name : "unknown";
  const constraint = e instanceof Error ? /\b(UNIQUE|NOT NULL|FOREIGN KEY|CHECK) constraint\b/.exec(e.message)?.[1] : undefined;
  return constraint ? `${name}:${constraint.replace(" ", "_")}` : name;
}

/** A row's stages, replacing whatever it held, as statements for its content batch. */
function stageStatements(db: Db, workoutId: string, src: SourcePlannedWorkout): AtomicStatement[] {
  const remove = db.delete(plannedWorkoutStages).where(eq(plannedWorkoutStages.workoutId, workoutId));
  if (src.stages.length === 0) return [remove];
  const stageRows = importedStageRows(workoutId, src.stages);
  return [remove, ...insertBatches(stageRows).map((batch) => db.insert(plannedWorkoutStages).values(batch))];
}

/** COROS's stages as the import stores them: one row each, a child under its container (pure; §8 phase 2's round trip reads it too). */
export function importedStageRows(workoutId: string, stages: SourcePlannedWorkout["stages"]) {
  return stages.map((s) => ({
    id: `${workoutId}:${s.id}`,
    workoutId,
    parentStageId: s.parentStageId ? `${workoutId}:${s.parentStageId}` : null,
    ord: s.order,
    kind: s.kind,
    repeatCount: s.repeatCount ?? null,
    durationType: s.durationType,
    durationSeconds: s.durationSeconds ?? null,
    distanceMeters: s.distanceMeters ?? null,
    targetType: s.targetType ?? null,
    targetLow: s.targetLow ?? null,
    targetHigh: s.targetHigh ?? null,
    paceZone: s.paceZone ?? null,
    hrZone: s.hrZone ?? null,
    label: s.label ?? null,
    // ── THE STRENGTH PRESCRIPTION, PERSISTED (2026-08-17) ────────────────────
    //
    // The last link of a chain that was broken in three places at once: the push
    // path wrote a strength step's reps, load, rest and disclosure prose, the
    // normalizer discarded them, and there was nowhere to put them if it hadn't.
    // The athlete's Goblet Squat came home from the watch as a bare movement
    // name because of all three, and fixing two of them left the numbers
    // arriving here and going no further.
    //
    // `?? null` on each, and `null` means "the wire said nothing", never zero: a
    // step with no rest is COROS's own "skip rests", and a step with no load is
    // not a step loaded with nothing. `loadBodyweight` is its own column for
    // exactly that reason — bodyweight is `intensityCustom: 1` with the value
    // ABSENT, so it is unreachable from a nullable number.
    reps: s.reps ?? null,
    loadKg: s.loadKg ?? null,
    // One name, everywhere: `loadBodyweight` in `plannedStageSchema`, in
    // `NormalizedPlannedStage`, and in this column. It briefly had two — the
    // normalizer said `bodyweight` while the schema said `loadBodyweight` — and
    // reading only the schema's spelling compiled cleanly while dropping every
    // bodyweight step on the floor. That is the silent-loss shape this whole
    // pass exists to close, so it was renamed rather than bridged.
    loadBodyweight: s.loadBodyweight ?? null,
    restSeconds: s.restSeconds ?? null,
    note: s.note ?? null,
  }));
}
