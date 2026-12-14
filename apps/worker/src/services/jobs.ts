import { and, desc, eq, inArray, isNotNull, lt, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import {
  auditEvents,
  backfillState,
  corosWriteAttempts,
  corosWriteJobs,
  plannedWorkouts,
  programs,
  scheduleOverrides,
} from "@rg/database";
import {
  appAuthoredRow,
  docOriginRow,
  isStudioJobKind,
  newId,
  nowInstant,
  todayInZone,
  watchAddressOf,
  type CorosWriteResult,
  type UserPreferences,
} from "@rg/domain";
import { guardFailed, guardOrFail, rowGone, runAtomically, whileRowThere, type AlsoInBatch, type AtomicStatement, type Db, type TakeBackBatch } from "./db.js";
import { cloudPresence } from "./sync-status.js";
import { applyStudioJobResult } from "./studio-push.js";
import { intentStatements, openIntentFor, openMoveIntents, recordIntent, resolveIntent } from "./sync-intents.js";
import { keepsMark, watchCopyBase } from "./watch-copy-marker.js";
import { postSyncNote } from "./sync-notes.js";
import { runOwedUnpushes, unpushBuild, unpushBuildStatements } from "./watch-push.js";
import { pushJobId, sentBuildIdOf } from "./session-build.js";
import { adoptedCopyUnpush, enqueueUnpushIfOurs } from "./plan-mutations.js";
import { watchJobCondition } from "./watch-jobs.js";
import { markMirrorOwed, markMirrorOwedIf } from "./mirror-owed.js";

/**
 * COROS write-job lifecycle. Jobs are the only path to COROS mutations:
 * idempotent, serialized per user, executed by the desktop bridge (or a future
 * official cloud provider), and always verified by a read after the write.
 */

export const CLAIM_TIMEOUT_MS = 10 * 60_000;

export interface MoveRequest {
  userId: string;
  workoutId: string;
  toDate: string;
  toTime: string;
  source: "app" | "calendar_edit" | "reschedule";
  corosWritesEnabled: boolean;
  /**
   * A condition the row must still meet as it is moved (`stillOpen`, the athlete's own route; the coach's approve, its card's
   * row; a sync note's Undo). The whole move is then ONE batch — its row, override, intent, jobs, the watch copy taken off,
   * the build unlocked, the mirror's mark and its audit — and its row's write fails the batch when the condition no longer
   * holds (`guardOrFail`): all of it lands, or none of it, and then this throws `session_changed`. A row gone before the batch
   * fails it too (its override is written `whileRowThere`): nothing lands, and this throws `workout_not_found`, as a row
   * missing at the read does. A fault anywhere in it leaves nothing behind either, so a retry makes the whole move. Without it
   * the move is exactly as it always was, its row written last.
   */
  onlyIf?: SQL;
  /**
   * Where the client saw the session when it asked (Move's `from`), recorded in the move's own audit (`seen`): what tells
   * a resent move whose first answer was lost from another change that left the row in the same place (kit v0.14). Absent,
   * the audit is exactly as it always was.
   */
  seen?: { date: string; time: string | null };
  /**
   * R1 (services/take-back.ts): statements for the guarded move's own batch, after its audit — a receipt for the move. Only
   * with `onlyIf` (the guarded move is the one that is a single batch).
   */
  alsoInBatch?: AlsoInBatch;
  /** R1: a take-back's claim before the move's row and its check and audit after — with `onlyIf` held to the claim. */
  takeBack?: TakeBackBatch;
  /** The move's instant (a take-back's own, so its claim and its check agree); now when absent. */
  now?: string;
}

export interface MoveOutcome {
  workoutId: string;
  corosSyncState: string;
  jobId?: string;
}

async function anyDeviceOnline(db: Db, userId: string): Promise<boolean> {
  return (await cloudPresence(db, userId)).online;
}

async function writeCapableDeviceExists(db: Db, userId: string): Promise<boolean> {
  return (await cloudPresence(db, userId)).writeCapable;
}

/**
 * Supersede any older in-flight job for this workout, then queue a new
 * `move_scheduled_workout` job. `attemptCount` defaults to 0 (a fresh move),
 * but callers re-deriving a job from a prior job's failed attempt pass its
 * count forward so the retry budget spans re-derivations.
 */
async function enqueueMoveJob(
  db: Db,
  v: {
    userId: string;
    workout: typeof plannedWorkouts.$inferSelect;
    toDate: string;
    now: string;
    attemptCount?: number;
  },
): Promise<string> {
  const { jobId, statements } = moveJobStatements(db, v);
  for (const statement of statements) await statement;
  return jobId;
}

/** `enqueueMoveJob` as statements for a caller's atomic batch: the older in-flight jobs superseded, the move job queued. */
function moveJobStatements(
  db: Db,
  v: {
    userId: string;
    workout: typeof plannedWorkouts.$inferSelect;
    toDate: string;
    now: string;
    attemptCount?: number;
  },
) {
  const supersede = db
    .update(corosWriteJobs)
    .set({ status: "superseded", updatedAt: v.now })
    .where(
      and(
        eq(corosWriteJobs.workoutId, v.workout.id),
        inArray(corosWriteJobs.status, ["queued", "claimed", "in_progress", "verifying"]),
        // A pending watch CREATE must survive a move: superseding it left the
        // session app-only forever (audit#2 finding 12). The move job queues
        // BEHIND it; by execution time the create has stamped real source
        // ids, which the executor reads fresh at claim.
        ne(corosWriteJobs.kind, "coach_create_workout"),
      ),
    );
  const jobId = newId();
  const insert = db.insert(corosWriteJobs).values({
    id: jobId,
    userId: v.userId,
    workoutId: v.workout.id,
    kind: "move_scheduled_workout",
    expectedSourceVersion: v.workout.sourceVersion ?? null,
    // What the watch holds: under the athlete's "keep the watch's version" mark, the fingerprint the mark kept — never
    // the mark itself, which no program on the wire could match (review-S2 I1).
    expectedContentFingerprint: watchCopyBase(v.workout.sourceContentFingerprint),
    originalDate: v.workout.lastVerifiedCorosDate,
    destinationDate: v.toDate,
    requestedAt: v.now,
    status: "queued",
    attemptCount: v.attemptCount ?? 0,
    updatedAt: v.now,
  });
  return { jobId, statements: [supersede, insert] as const };
}

/**
 * A session the APP authored (an adaptive program's slot, an on-demand
 * session) that COROS holds at no address — ruling 2a-R4. Its date is the
 * app's and the calendar's alone: there is nothing on the watch to move, so no
 * verb may queue a COROS write for it. Before this, a moved slot compared its
 * new date with `lastVerifiedCorosDate = ''`, queued a move the executor could
 * only mark unsupported (`missing_source_id_in_plan`), and read as a sync issue
 * no Retry could clear. Once such a row is sent to the watch it holds an
 * address, and the normal write lane applies again.
 */
export function appOnlySession(w: typeof plannedWorkouts.$inferSelect): boolean {
  return appAuthoredRow(w) && watchAddressOf(w) === null;
}

/**
 * Apply a user-approved move: update Run Garden's intended schedule, queue the
 * COROS write, and report the resulting sync state. Calendar sync is the
 * caller's follow-up step.
 */
export async function applyMove(db: Db, req: MoveRequest): Promise<MoveOutcome> {
  const now = req.now ?? nowInstant();
  const rows = await db
    .select()
    .from(plannedWorkouts)
    .where(and(eq(plannedWorkouts.id, req.workoutId), eq(plannedWorkouts.userId, req.userId)))
    .limit(1);
  const workout = rows[0];
  if (!workout) throw new Error("workout_not_found");
  if (workout.category === "race") throw new Error("races_cannot_move");
  if ((req.alsoInBatch || req.takeBack) && !req.onlyIf) throw new Error("also_in_batch_needs_guard");

  const fromDate = workout.effectiveDate;
  const appAuthored = appAuthoredRow(workout);
  const dateChanged = req.toDate !== workout.lastVerifiedCorosDate;
  const writesPossible =
    !appAuthored && req.corosWritesEnabled && (await writeCapableDeviceExists(db, req.userId));
  // WHAT THE MOVE WILL WRITE, READ FIRST, so that a guarded move (`onlyIf`) can write its row before anything else. Rulings
  // 2a-R4 and 3-R3: a program session's watch copy is never re-dated — its build is made for its day (the pre-check, 2a-R7).
  // A date change takes a sent copy off the watch (a queued push is superseded, a pushed one gets its stamp-proven unpush)
  // and unlocks the sent build, so the new day builds as any moved slot does; with nothing sent it is the calendar's move
  // alone. The sent build is found as the row stands before the move, as it always was.
  //
  // A DOCUMENT WORKOUT'S COPY FOLLOWS IT (the watch mirrors the plan §3.4, builder check A4): its old copy comes off — the
  // sent build's, and an adopted row's held copy, which a move never took off before — and the row is marked owed once it
  // stands on its new day (below), so the drain or the sweep puts a provisional copy there (M2: the cheap writes here, the
  // record there). An engine slot keeps its rule: nothing ahead of its day.
  const takesCopyOff = appAuthored && fromDate !== req.toDate;
  const sent = takesCopyOff ? await sentBuildIdOf(db, workout.id) : null;
  const queuesJob = !appAuthored && dateChanged && writesPossible;
  const corosSyncState = appAuthored
    ? fromDate !== req.toDate
      ? "calendar_only"
      : // A time-only change: COROS has no time of day, so the watch copy (if any) is still right.
        workout.corosSyncState
    : !dateChanged
      ? // Same-COROS-date time change: COROS has no time-of-day, nothing to write.
        workout.corosSyncState === "needs_attention"
        ? "needs_attention"
        : "synced"
      : !writesPossible
        ? "calendar_only"
        : (await anyDeviceOnline(db, req.userId))
          ? "syncing"
          : "waiting_for_device";

  // An app session built for its old day is built for that day's date and checks: on another day that build is
  // superseded (its rows stay), and the slot is an outline until it is built again (ruling 2a-R7). A program's
  // outline is named by its program as it is now — never by the old build's "<program> · <theme>" (audit 2a-UI M13).
  const toOutline =
    fromDate !== req.toDate &&
    appAuthoredRow(workout) &&
    workout.contentState === "built";
  const [program] =
    toOutline && workout.origin === "program"
      ? await db.select({ name: programs.name }).from(programs).where(eq(programs.id, workout.planId)).limit(1)
      : [];
  const writeRow = () =>
    db
      .update(plannedWorkouts)
      .set({
        // Guarded: the condition, read on the row as it is before this write, or the batch fails (`guardOrFail`).
        effectiveDate: req.onlyIf ? guardOrFail(req.onlyIf, req.toDate) : req.toDate,
        effectiveTime: req.toTime,
        corosSyncState,
        calendarSyncState:
          workout.calendarSyncState === "user_deleted" ? "user_deleted" : "pending",
        // Rescheduling an unresolved workout answers "did this run happen?"
        // with "not yet — it's moving". Without this reset the prompt follows
        // the workout to its new (possibly future) date, which reads as the app
        // asking whether a run in the future already happened.
        ...(workout.completionState === "unresolved" ? { completionState: "scheduled" } : {}),
        ...(toOutline ? { contentState: "outline", ...(program ? { title: program.name } : {}) } : {}),
        updatedAt: now,
      })
      .where(eq(plannedWorkouts.id, workout.id));
  if (req.onlyIf) return guardedMove(db, req, { workout, now, appAuthored, dateChanged, takesCopyOff, sent, queuesJob, corosSyncState, row: writeRow() });

  await db.insert(scheduleOverrides).values({
    id: newId(),
    workoutId: workout.id,
    kind: fromDate === req.toDate ? "time_change" : "user_move",
    fromDate,
    toDate: req.toDate,
    toTime: req.toTime,
    source: req.source,
    createdAt: now,
  });

  const intentId = await recordIntent(db, {
    userId: req.userId,
    targetKind: "workout",
    targetId: workout.id,
    kind: "move",
    payload: { fromDate, toDate: req.toDate, toTime: req.toTime },
    source: req.source === "calendar_edit" ? "calendar_drag" : "user_move",
  });

  let jobId: string | undefined;
  if (appAuthored) {
    // The intent closes at once, so the catch-up pass has nothing to emit.
    await resolveIntent(db, intentId, now);
    if (takesCopyOff) {
      if (docOriginRow(workout)) {
        await enqueueUnpushIfOurs(db, req.userId, workout, now, { corosWritesEnabled: req.corosWritesEnabled }, { addressPath: false, sent });
      } else if (sent) {
        await unpushBuild(db, req.userId, workout, sent, now, { corosWritesEnabled: req.corosWritesEnabled });
      }
    }
  } else if (!dateChanged) {
    await resolveIntent(db, intentId, now);
    // Moving back to the COROS-verified date makes any in-flight move stale
    // — without this, a pending job would re-move COROS after the user
    // undid the change.
    await db
      .update(corosWriteJobs)
      .set({ status: "superseded", updatedAt: now })
      .where(
        and(
          eq(corosWriteJobs.workoutId, workout.id),
          inArray(corosWriteJobs.status, ["queued", "claimed", "in_progress", "verifying"]),
        ),
      );
  } else if (queuesJob) {
    jobId = await enqueueMoveJob(db, { userId: req.userId, workout, toDate: req.toDate, now });
  }

  await writeRow();
  // Marked once the row stands on its new day: a sweep that read it before the move does not settle the mark.
  if (fromDate !== req.toDate && docOriginRow(workout)) await markMirrorOwed(db, req.userId, workout.id, now);

  await db.insert(auditEvents).values({
    id: newId(),
    userId: req.userId,
    kind: "workout_moved",
    detail: { workoutId: workout.id, fromDate, toDate: req.toDate, toTime: req.toTime, source: req.source, jobId, ...(req.seen ? { seen: req.seen } : {}) },
    createdAt: now,
  });

  return { workoutId: workout.id, corosSyncState, jobId };
}

/**
 * A GUARDED MOVE, ONE BATCH (`MoveRequest.onlyIf`): everything `applyMove` writes, as statements, with the row's guarded write
 * (`row`) first — it fails the batch when the guard is false, so nothing else lands without it. What the statements need is
 * read before: the sent build and its push (the copy `unpushBuildStatements` takes off, as `unpushBuild` would decide it).
 */
async function guardedMove(
  db: Db,
  req: MoveRequest,
  m: {
    workout: typeof plannedWorkouts.$inferSelect;
    now: string;
    appAuthored: boolean;
    dateChanged: boolean;
    takesCopyOff: boolean;
    sent: string | null;
    queuesJob: boolean;
    corosSyncState: string;
    row: AtomicStatement;
  },
): Promise<MoveOutcome> {
  const { workout, now } = m;
  const fromDate = workout.effectiveDate;
  const prefs = { corosWritesEnabled: req.corosWritesEnabled };
  const [push] = m.takesCopyOff && m.sent ? await db.select().from(corosWriteJobs).where(eq(corosWriteJobs.id, pushJobId(m.sent))).limit(1) : [];
  // The intent closes at once for a session the app built (the catch-up pass has nothing to emit), and for a time change on
  // the COROS-verified day.
  const intent = intentStatements(
    db,
    { userId: req.userId, targetKind: "workout", targetId: workout.id, kind: "move", payload: { fromDate, toDate: req.toDate, toTime: req.toTime }, source: req.source === "calendar_edit" ? "calendar_drag" : "user_move" },
    now,
    m.appAuthored || !m.dateChanged ? now : undefined,
  );
  const job = m.queuesJob ? moveJobStatements(db, { userId: req.userId, workout, toDate: req.toDate, now }) : null;
  const copy = m.takesCopyOff && docOriginRow(workout) ? adoptedCopyUnpush(db, req.userId, workout, now, prefs) : null;
  const statements: AtomicStatement[] = [
    m.row,
    db.insert(scheduleOverrides).values({
      id: newId(),
      // The row while it is there: gone, the batch fails here (`whileRowThere`), as the row's guard can't.
      workoutId: whileRowThere(req.userId, workout.id),
      kind: fromDate === req.toDate ? "time_change" : "user_move",
      fromDate,
      toDate: req.toDate,
      toTime: req.toTime,
      source: req.source,
      createdAt: now,
    }),
    ...intent.statements,
    ...(copy ? [copy.insert] : []),
    ...(m.takesCopyOff && m.sent ? unpushBuildStatements(db, req.userId, workout, m.sent, push ?? null, now, prefs) : []),
    // Moving back to the COROS-verified date makes any in-flight move stale.
    ...(!m.appAuthored && !m.dateChanged
      ? [
          db
            .update(corosWriteJobs)
            .set({ status: "superseded", updatedAt: now })
            .where(and(eq(corosWriteJobs.workoutId, workout.id), inArray(corosWriteJobs.status, ["queued", "claimed", "in_progress", "verifying"]))),
        ]
      : []),
    ...(job ? job.statements : []),
    ...(fromDate !== req.toDate && docOriginRow(workout) ? [markMirrorOwedIf(db, req.userId, workout.id, now, sql`1 = 1`)] : []),
    db.insert(auditEvents).values({
      id: newId(),
      userId: req.userId,
      kind: "workout_moved",
      detail: { workoutId: workout.id, fromDate, toDate: req.toDate, toTime: req.toTime, source: req.source, jobId: job?.jobId, ...(req.seen ? { seen: req.seen } : {}) },
      createdAt: now,
    }),
    ...(req.alsoInBatch ? req.alsoInBatch({ now, workoutId: workout.id }) : []),
    ...(req.takeBack ? req.takeBack.after({ now, workoutId: workout.id }) : []),
  ];
  if (req.takeBack) statements.unshift(...req.takeBack.first({ now, workoutId: workout.id }));
  try {
    await runAtomically(db, statements);
  } catch (e) {
    if (guardFailed(e)) throw new Error("session_changed");
    if (rowGone(e)) throw new Error("workout_not_found");
    throw e;
  }
  return { workoutId: workout.id, corosSyncState: m.corosSyncState, ...(job ? { jobId: job.jobId } : {}) };
}

/**
 * The reconciler's job-emission pass: every open move intent that still
 * disagrees with COROS and has no in-flight job gets one. Called after
 * applyMove, after every cloud read's plan import, and when writes are enabled
 * in Settings — so intents queued while writes were off (or no device was
 * paired) heal the moment writing becomes possible.
 */
export async function emitPendingWork(
  db: Db,
  userId: string,
  opts: {
    corosWritesEnabled: boolean;
    /** The athlete's local date. When given, a move whose destination has already passed is closed without a write:
     * re-dating a past session on the watch helps nothing, and a read must never send a backlog of history to it
     * (review 2026-12-14, card 1). */
    today?: string;
  },
): Promise<number> {
  if (!opts.corosWritesEnabled) return 0;
  // A sent program session's copy whose unpush was owed while writes were off
  // (moved, or taken off — audit 3-A life L-10): queued now, so no copy stays
  // stranded on the watch. The unpush lane needs no device to be queued.
  await runOwedUnpushes(db, userId, nowInstant());
  if (!(await writeCapableDeviceExists(db, userId))) return 0;
  const now = nowInstant();
  const intents = await openMoveIntents(db, userId);
  if (intents.length === 0) return 0;
  const inflight = await db
    .select()
    .from(corosWriteJobs)
    .where(
      and(
        eq(corosWriteJobs.userId, userId),
        inArray(corosWriteJobs.status, ["queued", "claimed", "in_progress", "verifying"]),
      ),
    );
  const inflightByWorkout = new Map(inflight.map((j) => [j.workoutId, j]));
  let emitted = 0;
  for (const intent of intents) {
    const toDate = intent.payload?.["toDate"];
    if (typeof toDate !== "string") continue;
    if (opts.today !== undefined && toDate < opts.today) {
      await resolveIntent(db, intent.id, now);
      continue;
    }
    const workout = (
      await db.select().from(plannedWorkouts).where(eq(plannedWorkouts.id, intent.targetId)).limit(1)
    )[0];
    if (!workout || workout.archivedAt) {
      // An intent for a workout that no longer exists has nothing left to
      // sync — leaving it open would strand a permanent, uncloseable
      // sync_issue behind an archived (or deleted) workout.
      await resolveIntent(db, intent.id, now);
      continue;
    }
    if (appAuthoredRow(workout)) {
      // Rulings 2a-R4 and 3-R3: an app-authored session has no COROS date to
      // converge — never re-dated on the watch, sent or not (e.g. an intent the
      // one-shot legacy heal opened for a calendar_only slot). Closed, never
      // turned into a job.
      await resolveIntent(db, intent.id, now);
      continue;
    }
    if (workout.lastVerifiedCorosDate === toDate) {
      await resolveIntent(db, intent.id, now);
      continue;
    }
    const existing = inflightByWorkout.get(workout.id);
    if (existing?.destinationDate === toDate) continue;
    // A terminally failed job for exactly this destination means the retry
    // budget was already exhausted for this change — re-emitting would hand
    // it a fresh attempt count and retry an unsupported workout forever.
    // Leave the intent open; the per-workout retry-coros route supersedes
    // the failed job to clear this guard for a user-initiated retry.
    const lastJob = (
      await db
        .select()
        .from(corosWriteJobs)
        .where(eq(corosWriteJobs.workoutId, workout.id))
        .orderBy(desc(corosWriteJobs.requestedAt))
        .limit(1)
    )[0];
    if (lastJob?.status === "failed" && lastJob.destinationDate === toDate) continue;
    await enqueueMoveJob(db, { userId, workout, toDate, now });
    const online = await anyDeviceOnline(db, userId);
    await db
      .update(plannedWorkouts)
      .set({ corosSyncState: online ? "syncing" : "waiting_for_device", updatedAt: now })
      .where(eq(plannedWorkouts.id, workout.id));
    emitted += 1;
  }
  return emitted;
}

// The watch's own jobs, as SQL: a leaf (watch-jobs.ts), shared with the sheet's watch state and the account line.
export { watchJobCondition } from "./watch-jobs.js";

/**
 * How many of the account's watch jobs (`watchJobCondition`) are queued — what is left to drain; with `workoutId`, that one
 * session's only (the phone's bound drain, kit v0.14). ONE COUNT.
 */
export async function queuedWatchJobs(db: Db, userId: string, workoutId?: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(corosWriteJobs)
    .where(
      and(
        eq(corosWriteJobs.userId, userId),
        eq(corosWriteJobs.status, "queued"),
        watchJobCondition(),
        ...(workoutId !== undefined ? [eq(corosWriteJobs.workoutId, workoutId)] : []),
      ),
    );
  return Number(row?.n ?? 0);
}

/**
 * Revert stale claims, then hand the oldest queued job to the device.
 *
 * `workout` is null for the Plan Studio kinds: they act on a `studio_plan_pushes`
 * row and a job payload, not on a planned workout (COROS only grows one for
 * them once the create has synced back).
 */
export async function claimNextJob(
  db: Db,
  userId: string,
  deviceId: string,
  opts: {
    excludeKinds?: readonly string[];
    /**
     * Only the watch's own jobs (`watchJobCondition`): a program push — a provisional copy's too — a sent build's
     * unpush, an adopted row's held copy's delete — the targeted drain the app calls after a watch change (ruling
     * 3-R11), the pushes first. Nothing else is claimed, so an older queued coach job never takes the drain's one slot.
     */
    watchOnly?: boolean;
    /**
     * Only these kinds — the coach drain (`POST /api/coach/drain`): the writes an approve or a Retry queues, run one a
     * request (ruling 3-R11). A queued read or a program push never takes its slot.
     */
    onlyKinds?: readonly string[];
    /**
     * Only this session's jobs — the phone's bound watch drain (kit v0.14): what its own move queued, never another
     * session's. (The stale-claim revert above every claim stays the account's, as for every claimer: it only makes a
     * claim abandoned for 10 minutes claimable again.)
     */
    workoutId?: string;
  } = {},
): Promise<
  | (typeof corosWriteJobs.$inferSelect & {
      workout: typeof plannedWorkouts.$inferSelect | null;
    })
  | null
> {
  const now = nowInstant();
  const staleCutoff = new Date(Date.now() - CLAIM_TIMEOUT_MS).toISOString();
  await db
    .update(corosWriteJobs)
    .set({ status: "queued", claimedByDeviceId: null, claimedAt: null, updatedAt: now })
    .where(
      and(
        eq(corosWriteJobs.userId, userId),
        eq(corosWriteJobs.status, "claimed"),
        lt(corosWriteJobs.claimedAt, staleCutoff),
      ),
    );

  // excludeKinds exists because a permanently-queued job of a foreign kind
  // (the 2026-08-12 stuck backfill) must never head-of-line-block executors
  // that don't handle it — the filter has to be claim-side, a caller-side
  // skip would just re-claim the same head forever.
  const queued = await db
    .select()
    .from(corosWriteJobs)
    .where(
      and(
        eq(corosWriteJobs.userId, userId),
        eq(corosWriteJobs.status, "queued"),
        ...(opts.excludeKinds?.length ? [notInArray(corosWriteJobs.kind, [...opts.excludeKinds])] : []),
        ...(opts.onlyKinds ? [inArray(corosWriteJobs.kind, [...opts.onlyKinds])] : []),
        ...(opts.watchOnly ? [watchJobCondition()] : []),
        ...(opts.workoutId !== undefined ? [eq(corosWriteJobs.workoutId, opts.workoutId)] : []),
      ),
    )
    // The targeted drain puts a new copy on before it takes an old one off (either order is safe, A6): a replacement's
    // push runs in the first request, the old copy's delete in the next — the watch never goes without the session.
    .orderBy(...(opts.watchOnly ? [sql`case when ${corosWriteJobs.kind} = 'program_session_push' then 0 else 1 end`] : []), corosWriteJobs.requestedAt)
    .limit(1);
  const job = queued[0];
  if (!job) return null;

  // Claimed only while still queued (review 2026-12-14, card 1): two drains that read the same queued row must not both
  // run it. The loser claims nothing and returns null; its caller drains again on its next pass.
  const won = await db
    .update(corosWriteJobs)
    .set({ status: "claimed", claimedByDeviceId: deviceId, claimedAt: now, updatedAt: now })
    .where(and(eq(corosWriteJobs.id, job.id), eq(corosWriteJobs.status, "queued")))
    .returning({ id: corosWriteJobs.id });
  if (won.length === 0) return null;
  await db.insert(corosWriteAttempts).values({
    id: newId(),
    jobId: job.id,
    deviceId,
    startedAt: now,
  });

  const workout =
    isStudioJobKind(job.kind) || job.kind === "read_now" || job.kind === "backfill"
      ? null
      : ((
          await db.select().from(plannedWorkouts).where(eq(plannedWorkouts.id, job.workoutId)).limit(1)
        )[0] ?? null);
  return { ...job, status: "claimed", workout };
}

/**
 * A REMOVE-AND-ADD MOVE'S NEW PLACEMENT, FOLLOWED (review A5, seen in prod). The executor cloned the session onto its
 * new day at a new `idInPlan` and deleted the original; the row's address must follow, or the next read finds the
 * session's own copy at an address no row claims, mints a new row for it (in whatever COROS-import plan the wire's plan
 * maps to) and archives this row as that copy's `duplicate_mirror` — the one remove_and_add prod ever ran did exactly
 * that to a coach long run (10-13 → 10-15).
 *
 * The row's columns, for the verified update: `sourceWorkoutId` and `sourceIdInPlan` the clone's, and
 * `sourceProgramId` the clone's of the KIND the row already holds — that column is COROS's `program.id` on an imported
 * row (its second ownership proof) and the placement's `planProgramId` on a coach-created one (its delete triple); a
 * row holding neither of the replaced placement's keeps what it has.
 *
 * NO OTHER ROW'S STALE CLAIM MAY BLOCK IT. COROS proved the slot free plan-wide before the add, so any other row
 * recording that address is recording history: an ARCHIVED one is released (its address cleared, as rule 8 clears a
 * program row's: `sourceWorkoutId` its own id) — else the unique index (user, plan, address) refuses the re-key, and a
 * throw here would leave a moved session's job claimed. A LIVE row of the same plan still claiming it (its copy gone
 * from COROS, not yet confirmed absent) is not touched: the re-key is skipped in the same statement rather than thrown,
 * and the read resolves the clone between that address's claimants as it resolves any recycled slot.
 * One statement here (the release), the re-key inside the verified update.
 */
async function followNewPlacement(
  db: Db,
  userId: string,
  workoutId: string,
  moved: NonNullable<CorosWriteResult["readdressed"]>,
  now: string,
): Promise<Record<string, SQL>> {
  const pw = plannedWorkouts;
  const address = `${moved.planId}:${moved.idInPlan}`;
  await db
    .update(pw)
    .set({ sourceWorkoutId: sql`${pw.id}`, sourceIdInPlan: null, sourceProgramId: null, updatedAt: now })
    .where(and(eq(pw.userId, userId), eq(pw.sourceWorkoutId, address), ne(pw.id, workoutId), isNotNull(pw.archivedAt)));
  const free = sql`not exists (select 1 from ${pw} o where o.user_id = ${userId} and o.source_workout_id = ${address}
    and o.id <> ${workoutId} and o.plan_id = (select p.plan_id from ${pw} p where p.id = ${workoutId}))`;
  const programId = sql.join(
    [
      sql`case`,
      ...(moved.replaced.programId !== undefined && moved.programId !== undefined
        ? [sql`when ${pw.sourceProgramId} = ${moved.replaced.programId} then ${moved.programId}`]
        : []),
      sql`when ${pw.sourceProgramId} = ${moved.replaced.planProgramId} then ${moved.planProgramId}`,
      sql`else ${pw.sourceProgramId} end`,
    ],
    sql` `,
  );
  return {
    sourceWorkoutId: sql`case when ${free} then ${address} else ${pw.sourceWorkoutId} end`,
    sourceIdInPlan: sql`case when ${free} then ${moved.idInPlan} else ${pw.sourceIdInPlan} end`,
    sourceProgramId: sql`case when ${free} then ${programId} else ${pw.sourceProgramId} end`,
  };
}

/** Map a signed device result onto job + workout state. */
export async function applyJobResult(
  db: Db,
  userId: string,
  result: CorosWriteResult,
  prefs: UserPreferences,
): Promise<{ jobStatus: string; corosSyncState: string }> {
  const now = nowInstant();
  const rows = await db
    .select()
    .from(corosWriteJobs)
    .where(and(eq(corosWriteJobs.id, result.jobId), eq(corosWriteJobs.userId, userId)))
    .limit(1);
  const job = rows[0];
  if (!job) throw new Error("job_not_found");
  // The Plan Studio kinds have their own state machine: the move-outcome
  // vocabulary cannot express a create's `wrong_date` or a delete's
  // `stamp_mismatch`, and they own a push row rather than a planned workout.
  if (isStudioJobKind(job.kind)) {
    const studio = await applyStudioJobResult(db, userId, result);
    return { jobStatus: studio.jobStatus, corosSyncState: "unchanged" };
  }
  // `read_now` acts on no workout (its `workoutId` self-references the job
  // row to satisfy NOT NULL, per the studio kinds' same trick) — the
  // move-outcome state machine below does not apply.
  if (job.kind === "read_now") {
    await db
      .update(corosWriteJobs)
      .set({
        status: result.outcome === "verified" ? "verified" : "failed",
        attemptCount: job.attemptCount + 1,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(corosWriteJobs.id, job.id));
    return { jobStatus: result.outcome === "verified" ? "verified" : "failed", corosSyncState: "unchanged" };
  }
  // `backfill` acts on no workout either. The chunk itself was already ingested
  // via /bridge/backfill-chunk, which also queued the next chunk; this only
  // settles the job row.
  if (job.kind === "backfill") {
    const ok = result.outcome === "verified";
    await db
      .update(corosWriteJobs)
      .set({
        status: ok ? "verified" : "failed",
        attemptCount: job.attemptCount + 1,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(corosWriteJobs.id, job.id));
    // A failed chunk ends the walk — nothing else will enqueue the next one, so
    // without this the checkpoint sits at `running` forever and Settings says
    // "Reading your COROS history…" indefinitely. The commonest cause by far is
    // a desktop app older than the backfill job kind: it claims the job, does
    // not recognise it, and reports `unsupported`.
    //
    // Guard: if ANOTHER backfill job is already queued, the chunk actually
    // landed before this result failed (e.g. the result POST timed out after
    // recordChunk + advanceBackfill ran) — the walk is alive; erroring it
    // would flash "your desktop app is too old" over a working backfill.
    if (!ok) {
      const successor = await db
        .select({ id: corosWriteJobs.id })
        .from(corosWriteJobs)
        .where(
          and(
            eq(corosWriteJobs.userId, userId),
            eq(corosWriteJobs.kind, "backfill"),
            inArray(corosWriteJobs.status, ["queued", "claimed"]),
          ),
        )
        .limit(1);
      if (successor.length === 0) {
        await db
          .update(backfillState)
          .set({
            status: "error",
            lastErrorCategory: "bridge_cannot_run_backfill",
            finishedAt: now,
            updatedAt: now,
          })
          .where(eq(backfillState.userId, userId));
      }
    }
    return { jobStatus: ok ? "verified" : "failed", corosSyncState: "unchanged" };
  }
  if (["verified", "failed", "superseded", "cancelled", "restored"].includes(job.status)) {
    return { jobStatus: job.status, corosSyncState: "unchanged" };
  }

  await db
    .update(corosWriteAttempts)
    .set({
      finishedAt: now,
      outcome: result.outcome,
      pathUsed: result.pathUsed ?? null,
      errorCategory: result.errorCategory ?? null,
      observedDate: result.observedDate ?? null,
      signatureValid: true,
    })
    .where(and(eq(corosWriteAttempts.jobId, job.id), eq(corosWriteAttempts.deviceId, result.deviceId)));

  const attemptCount = job.attemptCount + 1;
  let jobStatus: string;
  let corosSyncState: string;
  const workoutUpdates: Record<string, unknown> = { updatedAt: now };

  switch (result.outcome) {
    case "verified":
    case "already_in_desired_state": {
      jobStatus = "verified";
      corosSyncState = "synced";
      workoutUpdates.lastVerifiedCorosDate = result.observedDate ?? job.destinationDate;
      workoutUpdates.corosSyncState = "synced";
      if (result.observedVersion) workoutUpdates.sourceVersion = result.observedVersion;
      // Under the mark when the row carries one: the next read must still take the watch's copy (review-S2 I1).
      if (result.observedFingerprint) {
        workoutUpdates.sourceContentFingerprint = keepsMark(plannedWorkouts.sourceContentFingerprint, result.observedFingerprint);
      }
      if (result.readdressed) Object.assign(workoutUpdates, await followNewPlacement(db, userId, job.workoutId, result.readdressed, now));
      const intent = await openIntentFor(db, userId, job.workoutId, "move");
      if (intent) await resolveIntent(db, intent.id, now);
      break;
    }
    case "upstream_changed":
    case "verification_failed": {
      if (result.observedDate) workoutUpdates.lastVerifiedCorosDate = result.observedDate;
      const intent = await openIntentFor(db, userId, job.workoutId, "move");
      if (intent && attemptCount < job.maxAttempts) {
        // Last-edit-wins, tie to the app: the user's open intent stands. The
        // job is re-derived against the newly observed origin and the
        // displaced COROS value is surfaced as an undo note — never a stuck
        // "needs attention".
        jobStatus = "superseded";
        corosSyncState = "syncing";
        workoutUpdates.corosSyncState = "syncing";
        const workout = (
          await db.select().from(plannedWorkouts).where(eq(plannedWorkouts.id, job.workoutId)).limit(1)
        )[0];
        if (workout) {
          await enqueueMoveJob(db, {
            userId,
            workout: {
              ...workout,
              lastVerifiedCorosDate: result.observedDate ?? workout.lastVerifiedCorosDate,
            },
            toDate: job.destinationDate,
            now,
            attemptCount,
          });
          // observedDate is optional on the wire (z.string().optional()) — a
          // note with an undefined displacedDate renders broken copy and
          // 400s forever on undo (invalid_note has no displacedDate string
          // to act on), so only post the note when there's an actual date —
          // and one other than the day the move asked for: on that day COROS
          // didn't move it (the date landed; the time or content didn't), and
          // the note read "COROS had moved it to" the same day.
          if (
            typeof result.observedDate === "string" &&
            result.observedDate.length > 0 &&
            result.observedDate !== job.destinationDate
          ) {
            await postSyncNote(db, {
              userId,
              workoutId: job.workoutId,
              kind: "kept_local_change",
              payload: { displacedDate: result.observedDate, keptDate: job.destinationDate },
            });
          }
        }
      } else {
        jobStatus = "failed";
        corosSyncState = "sync_issue";
        workoutUpdates.corosSyncState = "sync_issue";
      }
      break;
    }
    case "ambiguous":
    case "write_failed": {
      if (attemptCount >= job.maxAttempts) {
        jobStatus = "failed";
        corosSyncState = "sync_issue";
        workoutUpdates.corosSyncState = "sync_issue";
      } else {
        jobStatus = "queued"; // retry; the bridge re-reads before any rewrite
        corosSyncState = "syncing";
      }
      break;
    }
    case "rolled_back": {
      jobStatus = "failed";
      corosSyncState = "sync_issue";
      workoutUpdates.corosSyncState = "sync_issue";
      break;
    }
    case "unsupported": {
      jobStatus = "failed";
      corosSyncState = "sync_issue";
      workoutUpdates.corosSyncState = "sync_issue";
      break;
    }
  }

  await db
    .update(corosWriteJobs)
    .set({
      status: jobStatus,
      attemptCount,
      pathUsed: result.pathUsed ?? job.pathUsed,
      degraded: result.pathUsed === "remove_and_add" ? true : job.degraded,
      verifiedAt: jobStatus === "verified" ? now : job.verifiedAt,
      lastErrorCategory: result.errorCategory ?? job.lastErrorCategory,
      completedAt: ["verified", "failed", "needs_attention"].includes(jobStatus) ? now : null,
      claimedByDeviceId: jobStatus === "queued" ? null : job.claimedByDeviceId,
      claimedAt: jobStatus === "queued" ? null : job.claimedAt,
      updatedAt: now,
    })
    .where(eq(corosWriteJobs.id, job.id));

  await db.update(plannedWorkouts).set(workoutUpdates).where(eq(plannedWorkouts.id, job.workoutId));

  await db.insert(auditEvents).values({
    id: newId(),
    userId,
    kind: "coros_write_result",
    detail: {
      jobId: job.id,
      outcome: result.outcome,
      pathUsed: result.pathUsed,
      jobStatus,
      timezoneToday: todayInZone(prefs.timezone),
    },
    createdAt: now,
  });

  return { jobStatus, corosSyncState };
}
