import { and, desc, eq, gte, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import {
  corosWriteJobs,
  plannedWorkouts,
  providerConnections,
  studioPlanPushes,
  studioPlans,
} from "@rg/database";
import { todayInZone, type LocalDate, type UserPreferences, type WorkoutSyncView } from "@rg/domain";
import { openMoveIntents } from "./sync-intents.js";
import { SETTLED_COMPLETION_STATES, watchEarlierVersions, type WatchEarlierVersion } from "./watch-version.js";
import { studioPlanRetired } from "./studio-push.js";
import { WATCH_JOB_UNDERWAY, watchJobCondition } from "./watch-jobs.js";
import type { Db } from "./db.js";
import { notQaAccount } from "../auth/qa-identity.js";

/** Legacy constant — last consumers (device routes) die in Phase C Task 4. */
export const DEVICE_ONLINE_WINDOW_MS = 3 * 60_000;
const IN_FLIGHT = ["queued", "claimed", "in_progress", "verifying"] as const;

export interface CloudPresence {
  registered: boolean;
  online: boolean;
  writeCapable: boolean;
}

/** THE liveness computation — the only copy in the codebase. The COROS
 * cloud connection IS the executor: connected means the worker itself can
 * read and write, so online and write-capable are the same fact. The LifeOS QA account (auth/qa-identity.ts) is never
 * present, whatever its rows say: nothing is queued for a watch it can't have. */
export async function cloudPresence(db: Db, userId: string): Promise<CloudPresence> {
  const [row] = await db
    .select({ status: providerConnections.status })
    .from(providerConnections)
    .where(and(eq(providerConnections.userId, userId), eq(providerConnections.provider, "coros"), notQaAccount(providerConnections.userId)))
    .limit(1);
  const online = row?.status === "connected";
  return { registered: online, online, writeCapable: online };
}

export interface OpenFailedCoachWrite {
  id: string;
  workoutId: string;
  requestedAt: string;
}

/**
 * THE FAILED COACH WRITES THAT ARE STILL AN ISSUE — what the banner's
 * `issueCount` counts and exactly what POST /api/sync/retry revives. One
 * function, so the number on the screen and the thing Retry does cannot drift.
 *
 * A terminally failed `coach_create_workout` / `coach_update_workout` counts
 * only while ALL of these hold:
 *
 *  · its session is live (not archived);
 *  · nothing newer for the same session verified since — job ids are
 *    content-derived, so converging a session mints a new id and the old
 *    attempt's row stays `failed` for ever (2026-08-18: "1 change couldn't
 *    sync" about a watch already correct, the misleading no-op C15 removed);
 *  · its session can still be WRITTEN: dated the athlete's today or later, in
 *    their timezone, and not completed, missed or skipped.
 *
 * The last is the 2026-10-09 owner report. Four coach writes failed
 * `verification_failed` on 2026-09-19..21 for sessions on 09-22, 09-23, 09-23
 * and 09-30; weeks later all four were past and missed, none archived, nothing
 * newer verified — and "4 changes couldn't sync" stood for ever. A past
 * session's watch copy can never be rewritten and Retry has nothing to do for
 * it, so it is not an issue; the same reasoning `watchEarlierVersions` applies to a
 * past or finished session's earlier watch copy (`stillToRun`).
 */
export async function openFailedCoachWrites(
  db: Db,
  userId: string,
  today: LocalDate,
): Promise<OpenFailedCoachWrite[]> {
  const kinds = ["coach_create_workout", "coach_update_workout"];
  const [failed, verified] = await Promise.all([
    db
      .select({ id: corosWriteJobs.id, workoutId: corosWriteJobs.workoutId, requestedAt: corosWriteJobs.requestedAt })
      .from(corosWriteJobs)
      .innerJoin(plannedWorkouts, eq(corosWriteJobs.workoutId, plannedWorkouts.id))
      .where(
        and(
          eq(corosWriteJobs.userId, userId),
          inArray(corosWriteJobs.kind, kinds),
          eq(corosWriteJobs.status, "failed"),
          isNull(plannedWorkouts.archivedAt),
          gte(plannedWorkouts.effectiveDate, today),
          notInArray(plannedWorkouts.completionState, [...SETTLED_COMPLETION_STATES]),
        ),
      ),
    db
      .select({ workoutId: corosWriteJobs.workoutId, requestedAt: corosWriteJobs.requestedAt })
      .from(corosWriteJobs)
      .where(
        and(
          eq(corosWriteJobs.userId, userId),
          inArray(corosWriteJobs.kind, kinds),
          eq(corosWriteJobs.status, "verified"),
        ),
      ),
  ]);
  const settledAfter = new Map<string, string>();
  for (const j of verified) {
    const prev = settledAfter.get(j.workoutId);
    if (prev === undefined || j.requestedAt > prev) settledAfter.set(j.workoutId, j.requestedAt);
  }
  return failed.filter((j) => {
    const newerSuccess = settledAfter.get(j.workoutId);
    return newerSuccess === undefined || newerSuccess < j.requestedAt;
  });
}

export type SyncStatusState = "in_sync" | "syncing" | "not_synced" | "sync_issue";

export interface SyncStatus {
  state: SyncStatusState;
  pendingCount: number;
  issueCount: number;
  /**
   * Sessions whose content Run Garden has rewritten and COROS has not been given
   * yet (open `content` intents) — only those still to run, with no write for
   * them on its way (`watchEarlierVersions`): a past or finished session's watch
   * copy is a record, and one being sent is `pendingCount`. NOT folded into
   * `issueCount`: an issue is something the Retry button acts on, and what to do
   * about these is each session's own (send the app's version, or keep the
   * watch's), in its sheet.
   */
  contentStaleCount: number;
  /** Those sessions, soonest first — the line lists them, each opening its sheet. */
  contentStaleSessions: WatchEarlierVersion[];
  /**
   * THE WATCH CATCHING UP (the watch mirrors the plan §3.9): how many sessions have a watch job on its way — a push of
   * their copy, or a delete of an old one (`watchJobCondition`) — so the line says "N sessions updating on your watch"
   * while it does, and nothing of it once the jobs have run. ONE COUNT (`watchUpdatingSessions`). What `contentStale…`
   * counted of the app's own sessions is now this: the mirror replaces their copies (their claims resolve as the new copy
   * verifies, and they are left out of that list); the coach's sessions keep their own line there.
   */
  watchUpdatingCount: number;
  lastCorosReadAt: string | null;
  writesEnabled: boolean;
  registered: boolean;
}

export async function computeSyncStatus(
  db: Db,
  userId: string,
  prefs: UserPreferences,
): Promise<SyncStatus> {
  // Polled every 30s from a worker that can sit cross-region from D1: every
  // sequential await here is a full round trip. All seven reads below are
  // independent of one another (only failedStudio, in the second wave,
  // depends on a result), so they go out as one Promise.all wave.
  const today = todayInZone(prefs.timezone);
  const [
    presence,
    pending,
    failedJobs,
    openIntents,
    contentStaleSessions,
    failedCoachWrites,
    studioPlanRows,
    corosConnRows,
    watchUpdating,
  ] =
    await Promise.all([
      cloudPresence(db, userId),
      db
        .select({ id: corosWriteJobs.id, workoutId: corosWriteJobs.workoutId })
        .from(corosWriteJobs)
        .where(
          and(
            eq(corosWriteJobs.userId, userId),
            inArray(corosWriteJobs.status, [...IN_FLIGHT]),
            // A queued read_now job is the bridge's own catch-up read, not a
            // user-visible "change" — the bridge-side claim pendingCount
            // (devices.ts) keeps counting it since it drives adaptive polling.
            ne(corosWriteJobs.kind, "read_now"),
          ),
        ),
      // Issues = terminal move failures the user can still retry (their intent
      // is open) + terminally failed studio rows. Archived workouts are
      // excluded: a failed job behind a workout that's been removed from the
      // plan has nothing left to retry, so it must never count toward
      // issueCount.
      db
        .select({ workoutId: corosWriteJobs.workoutId })
        .from(corosWriteJobs)
        .innerJoin(plannedWorkouts, eq(corosWriteJobs.workoutId, plannedWorkouts.id))
        .where(
          and(
            eq(corosWriteJobs.userId, userId),
            eq(corosWriteJobs.status, "failed"),
            isNull(plannedWorkouts.archivedAt),
          ),
        ),
      openMoveIntents(db, userId),
      // The one divergence this line CAN detect that isn't a job: an approved
      // ease rewrote a session COROS still holds in its old form. Only sessions
      // still to run: a finished one (2026-08-18, a run done hours earlier) or a
      // past one (2026-10-19, three sessions weeks past and missed, for ever)
      // has a watch copy that is history, not a job.
      watchEarlierVersions(db, userId, today),
      // A terminally-failed coach watch-push is an issue the user can see and
      // act on (audit#2 #6) — it has no move intent, so count it directly.
      // A failed CONTENT REWRITE counts the same way and for the same reason:
      // the athlete's watch is holding a session the app has replaced, the
      // failure is terminal, and it is exactly the divergence they complained
      // about. Leaving it out would have made the one kind that closes that gap
      // the one kind whose failure was silent. Only while the session can still
      // be written, and not once a later write superseded it — see
      // `openFailedCoachWrites`, which POST /api/sync/retry acts on too.
      openFailedCoachWrites(db, userId, today),
      // Scoped to the NEWEST studio plan — the same predicate POST
      // /api/sync/retry acts on. Counting retired plans' failed rows (usually
      // failed deletes) inflates a badge the Retry button can never clear,
      // the exact misleading no-op C15 was fixed to remove.
      db
        .select({ id: studioPlans.id })
        .from(studioPlans)
        .where(eq(studioPlans.userId, userId))
        .orderBy(desc(studioPlans.createdAt))
        .limit(1),
      // The honest freshness is the connection's own lastSyncAt, stamped by
      // every successful pull (audit finding 11). sync_runs kind='coros_read'
      // (the half-hourly sweep's run row, cron reliability part 3) records
      // that the sweep ran and what it did, not that a pull succeeded.
      db
        .select({ lastSyncAt: providerConnections.lastSyncAt })
        .from(providerConnections)
        .where(and(eq(providerConnections.userId, userId), eq(providerConnections.provider, "coros")))
        .limit(1),
      watchUpdatingSessions(db, userId),
    ]);

  const openIntentTargets = new Set(openIntents.map((i) => i.targetId));
  const failedMoveCount = new Set(
    failedJobs.map((j) => j.workoutId).filter((id) => openIntentTargets.has(id)),
  ).size;
  const failedCoachCreates = failedCoachWrites.length;
  // An open move with no live job and no failed one is a change the watch has not had yet (review 2026-12-14, card 1):
  // the next cloud read emits its write. It counts as pending, so the line says "syncing", never "in sync", over it.
  const jobTargets = new Set([...pending.map((j) => j.workoutId), ...failedJobs.map((j) => j.workoutId)]);
  const owedMoves = openIntentTargets.size === 0 ? 0 : [...openIntentTargets].filter((id) => !jobTargets.has(id)).length;
  const pendingCount = pending.length + owedMoves;
  const currentStudioPlan = studioPlanRows[0];
  const [corosConn] = corosConnRows;

  const failedRows = currentStudioPlan
    ? await db
        .select({
          id: studioPlanPushes.id,
          happenDay: studioPlanPushes.happenDay,
          corosHappenDay: studioPlanPushes.corosHappenDay,
          corosIdInPlan: studioPlanPushes.corosIdInPlan,
          corosProgramId: studioPlanPushes.corosProgramId,
          corosPlanId: studioPlanPushes.corosPlanId,
        })
        .from(studioPlanPushes)
        .where(
          and(
            eq(studioPlanPushes.planId, currentStudioPlan.id),
            eq(studioPlanPushes.status, "failed"),
          ),
        )
    : [];
  // A RETIRED plan keeps what is behind today on the watch as it is (`retireStudioPlan`): a failed row there with an
  // address is a copy left alone on purpose, which Retry keeps too — never an issue the athlete could clear. One read
  // more, only when the plan has a failed row.
  const keptBehind = (r: (typeof failedRows)[number]) =>
    Boolean(r.corosIdInPlan && r.corosProgramId && r.corosPlanId) && (r.corosHappenDay ?? r.happenDay) < today;
  const failedStudio =
    currentStudioPlan && failedRows.some(keptBehind) && (await studioPlanRetired(db, userId, currentStudioPlan.id))
      ? failedRows.filter((r) => !keptBehind(r))
      : failedRows;
  const issueCount = failedMoveCount + failedStudio.length + failedCoachCreates;

  const state: SyncStatusState =
    !prefs.corosWritesEnabled || !presence.writeCapable
      ? "not_synced"
      : issueCount > 0
        ? "sync_issue"
        : pendingCount > 0
          ? "syncing"
          : "in_sync";

  return {
    state,
    pendingCount,
    issueCount,
    contentStaleCount: contentStaleSessions.length,
    contentStaleSessions,
    watchUpdatingCount: watchUpdating,
    lastCorosReadAt: corosConn?.lastSyncAt ?? null,
    writesEnabled: prefs.corosWritesEnabled,
    registered: presence.registered,
  };
}

/**
 * How many sessions have a watch job on its way (`watchJobCondition`, `WATCH_JOB_UNDERWAY`): a program push — a
 * provisional copy's too — or a delete of a copy (`unpush:<buildId>`, `<id>-unpush-copy`). A replacement is two jobs of
 * one session: counted once. ONE COUNT.
 */
export async function watchUpdatingSessions(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(distinct ${corosWriteJobs.workoutId})` })
    .from(corosWriteJobs)
    .where(and(eq(corosWriteJobs.userId, userId), inArray(corosWriteJobs.status, [...WATCH_JOB_UNDERWAY]), watchJobCondition()));
  return Number(row?.n ?? 0);
}

/**
 * Per-workout view, in the CorosSyncState vocabulary CorosPill already speaks
 * plus the one value only a derivation can produce (`WorkoutSyncView`). The
 * line-level `SyncStatusState` is a separate type with its own four values.
 *
 * THIS USED TO BE A DATE COMPARISON AND NOTHING ELSE. `effectiveDate ===
 * lastVerifiedCorosDate && !pending` returned "synced", which meant it had no
 * opinion whatsoever about the session's CONTENT — and it took a
 * `hasOpenIntent` argument it never read, so the shape of the fix was already
 * in the signature.
 *
 * That mattered because easing a pushed session changes content and nothing
 * else: the date does not move, there is no COROS job kind that writes
 * content, so no job is enqueued, nothing is pending and nothing has failed.
 * The pill read "synced", `hideWhenHealthy` then hid it, and the session
 * sheet's banner was gated on the same date comparison so it did not render
 * either. Zero indicators, and an athlete who had been told their calf-sparing
 * 30 minutes was on their watch arrived at 5×3min at threshold.
 *
 * The signal was already recorded: `ease` writes an open `content` intent
 * (sync-intents.ts), designed never to resolve, because nothing on COROS can
 * ever confirm it. So the states now mean, in words:
 *
 *   · `synced`             — COROS has this session, on this day, as written.
 *   · `content_stale`      — COROS has it on the right day, but the version
 *                            there is the one Run Garden replaced.
 *   · `calendar_only`      — Run Garden and Calendar have a change COROS
 *                            does not; nothing is on its way.
 *   · `syncing` / `waiting_for_device` — a write is queued, running or
 *                            waiting on the COROS connection.
 *   · `sync_issue`         — the last write failed and can be retried.
 *
 * The date comparison keeps its precedence over content: a session that is on
 * the WRONG DAY on the watch is told about as a wrong day, because that is the
 * fact the athlete acts on. (A session that is both moved and eased therefore
 * reads `calendar_only` — the loudest true thing — and the sheet's banner
 * names the date. See the report: this is a deliberate single-valued pill, not
 * an oversight.)
 */
export function deriveWorkoutSync(v: {
  effectiveDate: string;
  lastVerifiedCorosDate: string;
  /** An open `content` intent on a session still to run (`stillToRun`): an
   * approved ease rewrote this session after COROS was last given it, and the
   * athlete can still do something about it. A verified rewrite closes it.
   * Also an adopted row's copy still held (`watch_copy_name`, routes/plan.ts):
   * the watch has the version the revise replaced until its delete verifies. */
  hasOpenContentIntent: boolean;
  /** The athlete chose the watch's version and the next COROS read takes it
   * (watch-version.ts `TAKE_WATCH_COPY`): the two still differ until then. */
  takingWatchCopy?: boolean;
  hasPendingJob: boolean;
  hasFailedJob: boolean;
  presence: CloudPresence;
  writesEnabled: boolean;
  /** Completed: its day is its credit's, and COROS's copy is the record of it. Nothing is sent for it, so its date differing
   * from COROS's (the import keeps a done row's day, JOINT Fix 6) is no change waiting: unless a write is on its way, synced. */
  done?: boolean;
}): WorkoutSyncView {
  if (v.done && !v.hasPendingJob) return "synced";
  if (v.effectiveDate === v.lastVerifiedCorosDate && !v.hasPendingJob) {
    return v.hasOpenContentIntent ? "content_stale" : v.takingWatchCopy ? "taking_watch_copy" : "synced";
  }
  // "waiting_for_device" survives in the legacy per-workout vocabulary (the
  // CorosPill labels key on it) but now means "no cloud connection to run it".
  if (v.hasPendingJob) return v.presence.online ? "syncing" : "waiting_for_device";
  if (v.hasFailedJob) return "sync_issue";
  return "calendar_only";
}
