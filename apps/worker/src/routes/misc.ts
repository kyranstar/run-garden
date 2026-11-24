import { Hono, type Context } from "hono";
import { and, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import {
  accountState,
  activities,
  activityLaps,
  computedMetrics,
  corosWriteJobs,
  dailyHealth,
  dismissedInsights,
  gardenState,
  nativeDevices,
  nativePairings,
  nativePairLimits,
  nativeDeviceSharing,
  oauthStates,
  plannedWorkouts,
  providerConnections,
  sessions,
  sleepRecords,
  syncErrors,
  syncRuns,
  SCHEMA_VERSION,
  users,
  weeklyReviews,
  workoutCompletionMatches,
} from "@rg/database";
import {
  addDays,
  coachPreferencesSchema,
  DEFAULT_CALENDAR_NAME,
  humanizeWorkoutTitle,
  looksLikeCodeTitle,
  newId,
  nowInstant,
  sportLabel,
  startOfIsoWeek,
  todayInZone,
  musicPreferencesSchema,
  userPreferencesSchema,
  type ActivityLap,
  type PlannedWorkout,
  type WorkoutCategory,
} from "@rg/domain";
import {
  computeAerobicEfficiency,
  computeConsistency,
  computeDecoupling,
  computeEasyDiscipline,
  computeHardDayStacking,
  computeHrvTrend,
  computeSleepNights,
  computeLoadRatio,
  computeLowIntensityShare,
  computeMonotony,
  computePacing,
  computeRamp,
  computeRecords,
  computeRestingHr,
  computeWeeklyTraining,
  easyCeiling,
  estimateHrMax,
  intensityBand,
  intensityBandStable,
  interpret,
  loadCoverage,
  mergeRecords,
  pickEvidenceCard,
  stableHash,
  usableHrMaxReadings,
  watchEasyCeiling,
  CEILING_PROBE_BPM,
  MIN_HRMAX_READINGS,
  DISCIPLINES,
  disciplineOf,
  sessionNoun,
  supportsMetric,
  type Discipline,
  type InterpretedMetric,
  type IntensityRunInput,
  type MetricDetail,
  type MetricRunDetail,
  type StoredRecord,
  type TimeOfDayPair,
} from "@rg/analytics";
import { SIMULATION_VERSION } from "@rg/garden-engine";
import { NORMALIZER_VERSION } from "@rg/providers";
import { ESTIMATOR_VERSION } from "@rg/scheduling";
import { EQUIPMENT_IDS } from "@rg/exercise-library";
import type { AppContext } from "../auth/middleware.js";
import { chunkIds, runAtomically, type Db } from "../services/db.js";
import { buildTerrainReport } from "../services/terrain.js";
import { waitUntilSafe } from "../services/wait-until.js";
import { requireUser } from "../auth/middleware.js";
import { checkWorkoutDocParity } from "../services/workout-doc-parity.js";
import { plannedRowColumns, type PlannedRow } from "../services/planned-columns.js";
import { googleCalendarClient } from "../services/google-calendar.js";
import { loadPreferences, savePreferences, syncCalendar } from "../services/calendar-sync.js";
import { takeEveryCueOff } from "../services/condition-cues.js";
import type { Env } from "../env.js";
import { emitPendingWork } from "../services/jobs.js";
import { llmBudgetStatus, LLM_BUDGET } from "../services/llm.js";
import { autoReadsPaused } from "../services/coach-reads.js";
import { loadOutOfCredits } from "../services/ai-credits.js";
import {
  ingestActivities,
  repairDurations,
  repairTimestamps,
  rowToNormalized,
} from "../services/completion.js";
import { gardenSeesSql, isExtraSession, REQUEST_GARDEN_STEP, resimulateFrom } from "../services/garden-sync.js";
import { findGardenHoles } from "../services/garden-holes.js";
import { performedByActivity } from "../services/logged-sets.js";
import { loadProgress } from "../services/progress.js";
import { enqueueBackfill, runBackfillChunkCloud } from "../services/backfill.js";
import { deleteOrphanedChildren, wipeAccountData } from "../services/account-tables.js";
import {
  BadCursor,
  EXPORT_PAGE_SIZE,
  exportManifest,
  exportTablePage,
  NotExportable,
} from "../services/account-export.js";
import {
  beginRestore,
  checkRestorePage,
  openCheckSession,
  finishRestore,
  restorableTables,
  restoreRows,
  restoreSkips,
  startFresh,
} from "../services/account-restore.js";
import { loadAccountState, restoreInProgress, restoreStatusOf } from "../services/account-state.js";

// ── Calendar management ──────────────────────────────────────────────────────

export const calendarRoutes = new Hono<AppContext>();
calendarRoutes.use("*", requireUser);

calendarRoutes.get("/calendars", async (c) => {
  const client = await googleCalendarClient(c.get("db"), c.env, c.get("userId"));
  if (!client) return c.json({ error: "google_not_connected" }, 412);
  return c.json({ calendars: await client.listCalendars() });
});

calendarRoutes.post("/choose", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const { calendarId, createNew } = await c.req.json<{ calendarId?: string; createNew?: boolean }>();
  const prefs = await loadPreferences(db, userId);
  const client = await googleCalendarClient(db, c.env, userId);
  if (!client) return c.json({ error: "google_not_connected" }, 412);

  // Adopt the timezone from the user's primary Google Calendar (best effort).
  let timezone = prefs.timezone;
  try {
    const cals = await client.listCalendars();
    const primaryTz = cals.find((cal) => cal.primary)?.timeZone;
    if (primaryTz) timezone = primaryTz;
  } catch {
    /* keep the existing timezone */
  }

  let chosen = calendarId;
  if (createNew) {
    const created = await client.createCalendar(DEFAULT_CALENDAR_NAME, timezone);
    chosen = created.id;
  }
  if (!chosen) return c.json({ error: "no_calendar" }, 400);
  await savePreferences(db, userId, { ...prefs, calendarId: chosen, timezone });
  const stats = await syncCalendar(db, c.env, userId, { fullResync: true });
  return c.json({ ok: true, calendarId: chosen, stats });
});

calendarRoutes.post("/sync", async (c) => {
  const stats = await syncCalendar(c.get("db"), c.env, c.get("userId"), {
    fullResync: c.req.query("full") === "1",
  });
  return c.json(stats);
});

/** Preview of the exact next 7 days (onboarding step 7). */
calendarRoutes.get("/preview", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const prefs = await loadPreferences(db, userId);
  const today = todayInZone(prefs.timezone);
  const rows = await db
    .select()
    .from(plannedWorkouts)
    .where(
      and(
        eq(plannedWorkouts.userId, userId),
        gte(plannedWorkouts.effectiveDate, today),
        lte(plannedWorkouts.effectiveDate, addDays(today, 7)),
        isNull(plannedWorkouts.archivedAt),
      ),
    )
    .orderBy(plannedWorkouts.effectiveDate, plannedWorkouts.effectiveTime);
  return c.json({
    days: rows.map((w) => ({
      id: w.id,
      title: humanizeWorkoutTitle(w.title, w.category, w.qualitySubtype),
      category: w.category,
      date: w.effectiveDate,
      time: w.effectiveTime,
      workoutSeconds: w.sourceEstimatedDurationSeconds ?? w.fallbackEstimatedDurationSeconds,
      calendarSeconds: w.calendarBlockDurationSeconds,
      corosSyncState: w.corosSyncState,
      morning: w.effectiveTime < "12:00",
      eveningReminderTime: prefs.eveningReminderTime,
      preRunReminderMinutes:
        w.effectiveTime < "12:00" ? prefs.preRunReminderMinutes : prefs.eveningPreRunReminderMinutes,
    })),
    eventCount: rows.filter((w) => w.category !== "rest").length,
  });
});

// COROS structured names are frequently opaque codes ("T1004") — the DTO
// boundary hands the UI human words instead; the sport is the honest
// fallback for an activity, the category for a planned workout.
function activityDisplayTitle(title: string | null, sport: string): string {
  return title && !looksLikeCodeTitle(title) ? title : sportLabel(sport);
}

// ── Activities ───────────────────────────────────────────────────────────────

export const activityRoutes = new Hono<AppContext>();
activityRoutes.use("*", requireUser);

activityRoutes.get("/", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? 30)));
  const rows = await db
    .select()
    .from(activities)
    .where(eq(activities.userId, userId))
    .orderBy(desc(activities.startTime))
    .limit(limit);

  // Attach the planned workout each activity completed (if any), so the UI can
  // distinguish plan runs from unplanned ("bonus") runs.
  // Chunked: `?limit=100` is caller-controllable and each id binds one
  // variable, which lands exactly on D1's ~100 cap.
  const matchIds = rows.map((r) => r.completionMatchId).filter((x): x is string => !!x);
  const matches = (
    await Promise.all(
      chunkIds(matchIds).map((ids) =>
        db.select().from(workoutCompletionMatches).where(inArray(workoutCompletionMatches.id, ids)),
      ),
    )
  ).flat();
  const woIds = matches.map((m) => m.workoutId);
  const wos = (
    await Promise.all(
      chunkIds(woIds).map((ids) => db.select().from(plannedWorkouts).where(inArray(plannedWorkouts.id, ids))),
    )
  ).flat();
  const woById = new Map(wos.map((w) => [w.id, w]));
  const matchById = new Map(matches.map((m) => [m.id, m]));

  // Compact lap profiles for the list's pace-shape micro chart: seconds +
  // pace per lap, in lap order. One chunked query for the whole page. The
  // performed session behind each row rides alongside (Phase 2d Task 2): its
  // logged sets (the athlete's own as typed, the watch's copy in the
  // athlete's unit) and what it was — source, mode, theme, check values.
  const [lapChunks, performed] = await Promise.all([
    Promise.all(
      chunkIds(rows.map((r) => r.id)).map((ids) =>
        db
          .select({
            activityId: activityLaps.activityId,
            lapIndex: activityLaps.lapIndex,
            durationSeconds: activityLaps.durationSeconds,
            avgPaceSecPerKm: activityLaps.avgPaceSecPerKm,
            splitType: activityLaps.splitType,
          })
          .from(activityLaps)
          .where(inArray(activityLaps.activityId, ids)),
      ),
    ),
    loadPreferences(db, userId).then((prefs) =>
      performedByActivity(db, userId, rows.map((r) => r.id), prefs.weightUnit),
    ),
  ]);
  const lapsByActivity = new Map<string, Array<{ lapIndex: number; s: number; p: number | null }>>();
  const byActivityRaw = new Map<string, Array<(typeof lapChunks)[number][number]>>();
  for (const l of lapChunks.flat()) {
    const list = byActivityRaw.get(l.activityId) ?? [];
    list.push(l);
    byActivityRaw.set(l.activityId, list);
  }
  for (const [activityId, rows] of byActivityRaw) {
    lapsByActivity.set(
      activityId,
      preferLapView(rows).map((l) => ({ lapIndex: l.lapIndex, s: l.durationSeconds, p: l.avgPaceSecPerKm })),
    );
  }

  return c.json({
    activities: rows.map((a) => {
      const match = a.completionMatchId ? matchById.get(a.completionMatchId) : undefined;
      const wo = match ? woById.get(match.workoutId) : undefined;
      const laps = (lapsByActivity.get(a.id) ?? [])
        .sort((x, y) => x.lapIndex - y.lapIndex)
        .slice(0, 40)
        .map((l) => ({ s: Math.round(l.s), p: l.p }));
      return {
        id: a.id,
        startTime: a.startTime,
        startTimeLocal: a.startTimeLocal,
        date: (a.startTimeLocal ?? a.startTime).slice(0, 10),
        title: activityDisplayTitle(a.title, a.sport),
        sport: a.sport,
        durationSeconds: a.durationSeconds,
        distanceMeters: a.distanceMeters,
        avgPaceSecPerKm: a.avgPaceSecPerKm,
        elevationGainMeters: a.elevationGainMeters,
        trainingLoad: a.trainingLoad,
        // The watch's, on a merged app + watch row (COROS is the metric authority); none on an import.
        avgHeartRate: a.avgHeartRate ?? null,
        feel: a.telemetry?.feelRating ?? null,
        laps: laps.length > 1 ? laps : null,
        logged: performed.get(a.id)?.logged ?? null,
        performed: performed.get(a.id)?.performed ?? null,
        matched: wo
          ? {
              workoutId: wo.id,
              title: humanizeWorkoutTitle(wo.title, wo.category, wo.qualitySubtype),
              category: wo.category,
              date: wo.effectiveDate,
            }
          : null,
        // A session off the plan, which the garden counts on its own (garden-sync's rule): the feed says so.
        extra: isExtraSession(a),
      };
    }),
  });
});

/**
 * Backfill: queue a deep walk of COROS history — every run, lift, and yoga
 * session the account holds, not just the rolling 14-day window. The walk
 * itself runs on the desktop bridge, one 90-day chunk per job.
 */
activityRoutes.post("/backfill", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  // Self-heal stored data first (centisecond durations/timestamps, stuck
  // provisional matches) — independent of whether a device is available.
  await repairDurations(db, userId);
  const repairedDates = await repairTimestamps(db, userId);
  const prefs = await loadPreferences(db, userId);
  if (repairedDates.length > 0) {
    await resimulateFrom(db, userId, repairedDates[0]!, prefs, new Date(), REQUEST_GARDEN_STEP).catch(() => undefined);
  }

  const result = await enqueueBackfill(db, userId, todayInZone(prefs.timezone));
  // Cloud-connected: the first chunk starts immediately — progress in
  // seconds, no Mac required (cloud-direct spec §3).
  if (result.enqueued) {
    waitUntilSafe(c, runBackfillChunkCloud(db, c.env, userId, prefs).catch(() => undefined),);
  }
  return c.json({
    ok: true,
    enqueued: result.enqueued,
    reason: result.reason,
  });
});

/** Unmatched run activities that could complete an open workout — never one the garden does not see (imported
 * history; an app session before APP_SESSION_EPOCH), which the match route refuses (Audit 2d I-2). */
activityRoutes.get("/unmatched", async (c) => {
  const rows = await c
    .get("db")
    .select()
    .from(activities)
    .where(and(eq(activities.userId, c.get("userId")), isNull(activities.completionMatchId), gardenSeesSql()))
    .orderBy(desc(activities.startTime))
    .limit(20);
  return c.json({
    activities: rows
      .filter((a) => a.sport === "run" || a.sport === "strength" || a.sport === "yoga")
      .map((a) => ({ ...a, title: activityDisplayTitle(a.title, a.sport) })),
  });
});

// ── Insights ─────────────────────────────────────────────────────────────────

export const insightRoutes = new Hono<AppContext>();
insightRoutes.use("*", requireUser);

/**
 * `computed_metrics.metric_key` under which the never-regressing record set
 * lives, one key per discipline. The pre-discipline `records:v1` row is left
 * in place, inert — its bare-id records still resolve through evidence.ts's
 * `findRecord`, but nothing writes it any more.
 */
const recordsMetricKey = (d: Discipline): string => `records:v2:${d}`;
/**
 * The pre-discipline key. Nothing writes it any more, but its records — earned
 * when every record was implicitly a running one — still seed the run
 * discipline, so the never-regress guarantee survives the key change.
 */
const LEGACY_RECORDS_KEY = "records:v1";
/** Categories whose pace is steady enough to compare halves of. */
const STEADY_CATEGORIES: ReadonlySet<WorkoutCategory> = new Set(["easy", "long", "recovery"]);
/** A run this long is a hard day on its own, whatever it was matched to. */
const LONG_RUN_HARD_SECONDS = 6000;
/** Fraction of trailing-28-day duration (the window the load metrics weight —
 * see `loadCoverage`, audit#2 (b)) that must carry COROS training load before
 * load (not minutes) is the basis. */
const LOAD_COVERAGE_THRESHOLD = 0.9;
/** A recovery reading older than this date-stamps the card and drops its band. */
const RECOVERY_STALE_DAYS = 2;
/** Trailing window (inclusive of today) behind the low-intensity headline: 4 weeks. */
const INTENSITY_HEADLINE_DAYS = 27;
/** Usable max-HR readings needed in the 26-week window before the ceiling is quoted without a caveat. */
const MIN_HRMAX_RUNS = 10;

/**
 * One lap VIEW per activity (0018): both the structured-workout laps and the
 * per-km auto-laps are stored, and any reader that sums or iterates laps must
 * pick one or count the effort twice. Workout laps win (they carry the
 * session's shape and the exercise keys); auto-km is the fallback — which is
 * also every pre-0018 row (splitType "auto_km" or null).
 */
/** Sports whose laps are sets and holds, not a partition of the session's time (audit D3). */
const SET_LAP_SPORTS: ReadonlySet<string> = new Set(["strength", "yoga"]);

export function preferLapView<T extends { splitType?: string | null }>(rows: T[]): T[] {
  const workout = rows.filter((r) => r.splitType === "workout");
  return workout.length > 0 ? workout : rows;
}

function rowToLap(row: typeof activityLaps.$inferSelect): ActivityLap {
  return {
    id: row.id,
    activityId: row.activityId,
    lapIndex: row.lapIndex,
    durationSeconds: row.durationSeconds,
    distanceMeters: row.distanceMeters ?? undefined,
    avgHeartRate: row.avgHeartRate ?? undefined,
    avgPaceSecPerKm: row.avgPaceSecPerKm ?? undefined,
    splitType: row.splitType ?? undefined,
  };
}

function rowToPlannedWorkout(row: PlannedRow): PlannedWorkout {
  return {
    id: row.id,
    sourceProvider: "coros",
    sourcePlanId: row.planId,
    sourceWorkoutId: row.sourceWorkoutId,
    sourceProgramId: row.sourceProgramId ?? undefined,
    sourceIdInPlan: row.sourceIdInPlan ?? undefined,
    title: row.title,
    category: row.category as WorkoutCategory,
    qualitySubtype: (row.qualitySubtype ?? undefined) as PlannedWorkout["qualitySubtype"],
    sport: row.sport,
    originalPlanDate: row.originalPlanDate,
    lastVerifiedCorosDate: row.lastVerifiedCorosDate,
    effectiveDate: row.effectiveDate,
    effectiveTime: row.effectiveTime,
    sourceContentFingerprint: row.sourceContentFingerprint,
    sourceVersion: row.sourceVersion ?? undefined,
    sourceEstimatedDurationSeconds: row.sourceEstimatedDurationSeconds ?? undefined,
    fallbackEstimatedDurationSeconds: row.fallbackEstimatedDurationSeconds ?? undefined,
    calendarBlockDurationSeconds: row.calendarBlockDurationSeconds,
    durationEstimate: (row.durationEstimate ?? undefined) as PlannedWorkout["durationEstimate"],
    expectedDistanceMeters: row.expectedDistanceMeters ?? undefined,
    stageSummary: row.stageSummary ?? undefined,
    stages: [],
    calendarSyncState: row.calendarSyncState as PlannedWorkout["calendarSyncState"],
    corosSyncState: row.corosSyncState as PlannedWorkout["corosSyncState"],
    completionState: row.completionState as PlannedWorkout["completionState"],
    archivedAt: row.archivedAt,
  };
}

/**
 * Records as they were last persisted. Defensive rather than trusting: this
 * JSON outlives every deploy, so a row written by an older shape must degrade
 * to "no stored record" instead of throwing a 500 at a user who just wanted
 * to look at their week.
 */
function parseStoredRecords(value: unknown): StoredRecord[] {
  const raw = (value as { records?: unknown } | null | undefined)?.records;
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is StoredRecord => {
    if (r == null || typeof r !== "object") return false;
    const rec = r as Partial<StoredRecord>;
    return (
      typeof rec.id === "string" &&
      typeof rec.title === "string" &&
      typeof rec.value === "string" &&
      typeof rec.achievedOn === "string" &&
      typeof rec.rule === "string" &&
      typeof rec.numeric === "number" &&
      Number.isFinite(rec.numeric)
    );
  });
}

/** Append a disclosure (load basis, excluded time) to a card's sample note. */
function withNote(metric: InterpretedMetric, extra: string): InterpretedMetric {
  return extra ? { ...metric, sampleNote: `${metric.sampleNote} ${extra}` } : metric;
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : `${n}`;
}

function days(n: number): string {
  return `${n} day${n === 1 ? "" : "s"}`;
}

insightRoutes.get("/", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  // An unrecognized discipline falls back to run rather than erroring — a
  // stale bookmark should show something, not a 400.
  const requested = c.req.query("discipline");
  const discipline: Discipline =
    requested === "strength" || requested === "yoga" || requested === "run" ? requested : "run";
  const prefs = await loadPreferences(db, userId);
  const today = todayInZone(prefs.timezone);
  const twelveWeeksAgo = addDays(startOfIsoWeek(today), -7 * 12);
  const twentySixWeeksAgo = addDays(startOfIsoWeek(today), -7 * 26);
  const range = { start: twelveWeeksAgo, end: today };
  // The Progress tiles (Phase 2d Task 3): the same under every discipline, read from their own eight-week window
  // alongside everything below.
  const progressRead = loadProgress(db, userId, today, prefs.weightUnit);

  // Every independent query at once. Activities are stored as UTC instants but
  // bucketed by LOCAL date, so the fetch is padded a day on the early side and
  // re-filtered on local date below — without the pad, a late-evening run near
  // the window edge appears or vanishes depending on the user's UTC offset.
  const [workoutRows, actRows, dismissed, healthRows, reviews, storedRows, hrMaxRows, sleepRows] =
    await Promise.all([
    db
      .select(plannedRowColumns())
      .from(plannedWorkouts)
      .where(
        and(
          eq(plannedWorkouts.userId, userId),
          gte(plannedWorkouts.effectiveDate, twelveWeeksAgo),
          isNull(plannedWorkouts.archivedAt),
        ),
      ),
    db
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.userId, userId),
          gte(activities.startTime, `${addDays(twelveWeeksAgo, -1)}T00:00:00Z`),
        ),
      ),
    db.select().from(dismissedInsights).where(eq(dismissedInsights.userId, userId)),
    db
      .select()
      .from(dailyHealth)
      .where(
        and(
          eq(dailyHealth.userId, userId),
          gte(dailyHealth.date, addDays(today, -60)),
          lte(dailyHealth.date, today),
        ),
      ),
    db
      .select()
      .from(weeklyReviews)
      .where(eq(weeklyReviews.userId, userId))
      .orderBy(desc(weeklyReviews.weekStart))
      .limit(6),
    // Both the per-discipline key and the pre-discipline one. Records are a
    // never-regressing set, so an achievement earned before insights became
    // per-discipline must not disappear the moment the key changed; for the
    // run discipline the legacy row seeds the new one. Filtered below.
    db
      .select()
      .from(computedMetrics)
      .where(
        and(
          eq(computedMetrics.userId, userId),
          inArray(computedMetrics.metricKey, [recordsMetricKey(discipline), LEGACY_RECORDS_KEY]),
        ),
      ),
    // One column, over 26 weeks of runs: the easy ceiling every
    // execution metric is measured against deserves a longer, steadier history
    // than the 12-week display window, and there is no reason to load 26 weeks
    // of full activity rows to read one number off each.
    db
      .select({ maxHeartRate: activities.maxHeartRate })
      .from(activities)
      .where(
        and(
          eq(activities.userId, userId),
          eq(activities.sport, "run"),
          gte(activities.startTime, `${addDays(twentySixWeeksAgo, -1)}T00:00:00Z`),
        ),
      ),
    db
      .select()
      .from(sleepRecords)
      .where(
        and(
          eq(sleepRecords.userId, userId),
          gte(sleepRecords.date, addDays(today, -30)),
          lte(sleepRecords.date, today),
        ),
      )
      ,
  ]);

  // Laps and matches are scoped BY ID to what was just fetched. The previous
  // full-table scans were both the slowest queries in the app and the only
  // place another account's rows could reach this response. Chunked because an
  // `inArray` binds one variable per id and D1 caps a statement at ~100.
  const [lapChunks, matchChunks] = await Promise.all([
    Promise.all(
      chunkIds(actRows.map((a) => a.id)).map((ids) =>
        db.select().from(activityLaps).where(inArray(activityLaps.activityId, ids)),
      ),
    ),
    Promise.all(
      chunkIds(workoutRows.map((w) => w.id)).map((ids) =>
        db
          .select()
          .from(workoutCompletionMatches)
          .where(
            and(
              inArray(workoutCompletionMatches.workoutId, ids),
              isNull(workoutCompletionMatches.undoneAt),
            ),
          ),
      ),
    ),
  ]);
  const lapRows = lapChunks.flat();
  const matchRows = matchChunks.flat();

  const workouts = workoutRows.map(rowToPlannedWorkout);
  const workoutById = new Map(workouts.map((w) => [w.id, w]));
  const categoryByMatchId = new Map<string, WorkoutCategory>();
  for (const m of matchRows) {
    const category = workoutById.get(m.workoutId)?.category;
    if (category != null) categoryByMatchId.set(m.id, category);
  }
  /**
   * An activity's category, or "unknown". Nothing ever defaults to "easy":
   * guessing that an unmatched run was easy silently fed hard efforts into
   * the easy-run metrics, which is exactly the number a runner would act on.
   * Every category-gated metric rejects "unknown" on its own terms.
   */
  const categoryOf = (a: (typeof actRows)[number]): WorkoutCategory =>
    a.completionMatchId ? (categoryByMatchId.get(a.completionMatchId) ?? "unknown") : "unknown";

  const lapsByActivity = new Map<string, ActivityLap[]>();
  // One view per activity (0018) — the metrics below sum lap seconds.
  const lapRowsByActivity = new Map<string, typeof lapRows>();
  for (const row of lapRows) {
    const list = lapRowsByActivity.get(row.activityId) ?? [];
    list.push(row);
    lapRowsByActivity.set(row.activityId, list);
  }
  for (const row of [...lapRowsByActivity.values()].flatMap((rows) => preferLapView(rows))) {
    const lap = rowToLap(row);
    const list = lapsByActivity.get(lap.activityId);
    if (list) list.push(lap);
    else lapsByActivity.set(lap.activityId, [lap]);
  }
  const lapsOf = (activityId: string): ActivityLap[] => lapsByActivity.get(activityId) ?? [];

  const localDate = (a: (typeof actRows)[number]): string =>
    (a.startTimeLocal ?? a.startTime).slice(0, 10);
  const allSport = actRows.filter((a) => {
    const date = localDate(a);
    return date >= twelveWeeksAgo && date <= today;
  });
  // Scoped to the requested discipline for every execution/aerobic/pacing
  // metric and for records; the load signals below deliberately keep all sports
  // (a hard lift is load your legs still have to absorb) and say so in their
  // notes. `runRows` keeps its name because for the run discipline — the
  // default, and the only one with pace-based metrics — that is exactly what it
  // holds.
  const runRows = allSport.filter((a) => a.sport === discipline);
  const runs = runRows.map(rowToNormalized);
  // Only offer a discipline the user could actually look at.
  const availableDisciplines = DISCIPLINES.filter((d) => allSport.some((a) => a.sport === d));
  const isRun = discipline === "run";

  // ── Load basis: one basis for the whole window, never a mix ──
  // Coverage is judged over the trailing 28 days the load metrics actually
  // weight, not the full 12-week display window (audit#2 (b)): three legacy
  // pre-telemetry runs from two months back once forced the minutes basis —
  // where 143 minutes of yoga counts like tempo — onto a window whose recent
  // month was 95% load-covered. The chosen basis still applies to EVERY day
  // fed into the load metrics; only the eligibility test narrows.
  const coverage = loadCoverage(
    allSport.map((a) => ({
      date: localDate(a),
      durationSeconds: a.durationSeconds,
      trainingLoad: a.trainingLoad,
    })),
    today,
  );
  const useTrainingLoad =
    coverage.totalSeconds > 0 && coverage.fraction >= LOAD_COVERAGE_THRESHOLD;
  const loadBasisNote = useTrainingLoad
    ? "Basis: COROS training load, all sports (coverage judged over the last 28 days)."
    : "Basis: minutes of activity (too little of the last 28 days carries COROS training load), all sports.";

  const loadByDay = new Map<string, number>();
  for (const a of allSport) {
    const day = localDate(a);
    const load = useTrainingLoad ? (a.trainingLoad ?? 0) : a.durationSeconds / 60;
    loadByDay.set(day, (loadByDay.get(day) ?? 0) + load);
  }
  const loadsByDay = [...loadByDay.entries()].map(([date, load]) => ({ date, load }));

  const runSecondsByDay = new Map<string, number>();
  for (const a of runRows) {
    const day = localDate(a);
    runSecondsByDay.set(day, (runSecondsByDay.get(day) ?? 0) + a.durationSeconds);
  }
  const secondsByDay = [...runSecondsByDay.entries()].map(([date, seconds]) => ({ date, seconds }));

  // ── Zones ──
  // The easy ceiling, in order of trust (audit#2 resolved question (a2)):
  // the watch's OWN Z2 upper bound, read off the most recent run carrying a
  // time-in-zone record — the device's configured boundary, no estimation —
  // and only for zone-less histories the max-HR estimate over 26 weeks of
  // runs (a longer, steadier basis than the 12-week display window: this is
  // the line every execution metric is measured against, so it should move
  // slowly). When the estimate rests on too few readings to stand behind, it
  // is still used — but it says so, on every card that uses it. Counted with
  // the estimator's own filter, not "runs with any heart rate": average-only
  // runs tell you nothing about a maximum, so letting them count would
  // suppress the caveat while the ceiling still rested on two readings.
  const hrMaxSampleCount = usableHrMaxReadings(hrMaxRows).length;
  const hrMaxEstimate = estimateHrMax(hrMaxRows);
  const hrMax = hrMaxEstimate ?? 190;
  const watchCeiling = watchEasyCeiling(actRows.filter((a) => a.sport === "run"));
  const ceiling = watchCeiling ?? easyCeiling(hrMax);
  const ceilingNote =
    watchCeiling != null
      ? ""
      : hrMaxEstimate == null
        ? `Easy ceiling from a default max heart rate of 190 — only ${hrMaxSampleCount} usable max-heart-rate reading${hrMaxSampleCount === 1 ? "" : "s"} in the last 26 weeks (the estimate needs ${MIN_HRMAX_READINGS}).`
        : hrMaxSampleCount < MIN_HRMAX_RUNS
          ? `Ceiling estimated from only ${hrMaxSampleCount} run${hrMaxSampleCount === 1 ? "" : "s"} with a usable max heart rate in the last 26 weeks.`
          : "";

  // The watch's per-run time-in-zone record rides along (audit#2 (a1)):
  // where it exists it IS the low/high classification, and the lap/avg-HR
  // bucketing against the ceiling is the fallback for zone-less runs.
  // A lift's or a flow's laps are its sets and rests, never a partition of its time (audit D3): COROS sends every set
  // twice, and the rows stored before 2026-10-23 keep both copies — their seconds doubled the strength week's bar.
  // Its zones or its average decide.
  const toIntensityInput = (a: (typeof actRows)[number]): IntensityRunInput => ({
    activityId: a.id,
    durationSeconds: a.durationSeconds,
    avgHeartRate: a.avgHeartRate,
    laps: (SET_LAP_SPORTS.has(a.sport) ? [] : lapsOf(a.id)).map((l) => ({
      avgHeartRate: l.avgHeartRate ?? null,
      durationSeconds: l.durationSeconds,
    })),
    hrZones: a.telemetry?.hrZones,
  });
  // Two calls, two jobs. The headline the user reads is the last 4 weeks —
  // a 12-week average would let a disciplined block from two months ago hide
  // a month of running everything too hard. The full-window call exists only
  // to give the weekly stacked bars a zone split for every week they draw.
  const intensityHeadlineStart = addDays(today, -INTENSITY_HEADLINE_DAYS);
  const recentIntensityInputs = runRows
    .filter((a) => localDate(a) >= intensityHeadlineStart)
    .map(toIntensityInput);
  const recentIntensity = computeLowIntensityShare(recentIntensityInputs, ceiling);
  // Honest suppression (audit#2 (a4)): a band that flips when the ceiling is
  // probed ±5 bpm is a fact about the ceiling, not the runner — the headline
  // number still shows, the verdict is withheld. Zone-backed time is immune
  // (the watch's own seconds don't move with the ceiling), so this only ever
  // bites when fallback-bucketed time sits near the line.
  const recentIntensityConfident = intensityBandStable(recentIntensityInputs, ceiling);
  const windowIntensity = computeLowIntensityShare(runRows.map(toIntensityInput), ceiling);

  // A day is hard when it carried a matched quality/race session, a run whose
  // category we can't vouch for but whose heart rate was above the easy
  // ceiling, or simply a very long run.
  const hardDates: string[] = [];
  for (const a of runRows) {
    const category = categoryOf(a);
    const hard =
      category === "quality" ||
      category === "race" ||
      a.durationSeconds >= LONG_RUN_HARD_SECONDS ||
      (category === "unknown" && a.avgHeartRate != null && a.avgHeartRate > ceiling);
    if (hard) hardDates.push(localDate(a));
  }

  const runSamples = runRows.map((a) => ({
    activity: rowToNormalized(a),
    laps: lapsOf(a.id),
    category: categoryOf(a),
  }));
  const efficiency = computeAerobicEfficiency(runSamples);
  const decoupling = computeDecoupling(runSamples);

  const easyRunRows = runRows.filter((a) => {
    const category = categoryOf(a);
    return (category === "easy" || category === "recovery") && (a.avgHeartRate ?? 0) > 0;
  });
  const easyDiscipline = computeEasyDiscipline(
    easyRunRows.map((a) => ({
      activityId: a.id,
      date: localDate(a),
      avgHr: a.avgHeartRate ?? 0,
    })),
    ceiling,
  );

  // ── Pacing: steady runs only. Comparing halves of an interval session
  // measures the workout's design, not the runner's pacing. ──
  interface SplitRun {
    activityId: string;
    date: string;
    title?: string;
    firstHalfPace: number;
    secondHalfPace: number;
  }
  const splitRuns: SplitRun[] = [];
  for (const a of runRows) {
    if (!STEADY_CATEGORIES.has(categoryOf(a))) continue;
    const laps = lapsOf(a.id)
      .filter((l) => (l.distanceMeters ?? 0) > 0 && l.durationSeconds > 0)
      .sort((x, y) => x.lapIndex - y.lapIndex);
    if (laps.length < 2) continue;
    const totalDistance = laps.reduce((s, l) => s + (l.distanceMeters ?? 0), 0);
    // A lap belongs to the half its MIDPOINT falls in — the same rule
    // decoupling.ts uses (see `decouplingPct`). Testing the cumulative
    // distance *before* the lap instead put every lap but the first into the
    // second half whenever the first lap was already past halfway: a 2-lap run
    // of 6km + 4km left the second half empty, `paceOf([])` returned 0, and
    // the `> 0` guard below dropped the run from the metric entirely. Two
    // unequal laps are exactly one lap per half under the midpoint rule.
    const halves: [ActivityLap[], ActivityLap[]] = [[], []];
    let covered = 0;
    for (const lap of laps) {
      const midpoint = covered + (lap.distanceMeters ?? 0) / 2;
      halves[midpoint < totalDistance / 2 ? 0 : 1].push(lap);
      covered += lap.distanceMeters ?? 0;
    }
    const paceOf = (ls: ActivityLap[]): number => {
      const distance = ls.reduce((s, l) => s + (l.distanceMeters ?? 0), 0);
      const time = ls.reduce((s, l) => s + l.durationSeconds, 0);
      return distance > 0 ? time / (distance / 1000) : 0;
    };
    const firstHalfPace = paceOf(halves[0]);
    const secondHalfPace = paceOf(halves[1]);
    if (firstHalfPace > 0 && secondHalfPace > 0) {
      splitRuns.push({
        activityId: a.id,
        date: localDate(a),
        title: activityDisplayTitle(a.title, a.sport),
        firstHalfPace,
        secondHalfPace,
      });
    }
  }
  const pacing = computePacing(splitRuns);

  // ── Plan-shaped reports ──
  // Scoped to the discipline like everything else on the page. Unscoped, this
  // card and the strip's adherence headline showed identical plan-wide numbers
  // under all three chips while the grid beside them was per-discipline — one
  // dashboard quietly reporting at two different scopes.
  const disciplineWorkouts = workouts.filter(
    (w) => disciplineOf(w.category, w.sport) === discipline,
  );
  const consistency = computeConsistency(disciplineWorkouts, range, today);

  const categoryRecord: Record<string, WorkoutCategory> = {};
  for (const [matchId, category] of categoryByMatchId) categoryRecord[matchId] = category;
  // Only runs that actually produced zone time. `perActivity` carries a
  // {0, 0} entry for every heart-rate-less run, and weeklyTraining treats the
  // presence of an entry as "zone time known" — so passing those through made
  // HR-less runs contribute their duration to the week's total but nothing to
  // either stack segment, and they silently vanished from the bars.
  const intensityByActivity: Record<string, { lowSeconds: number; highSeconds: number }> = {};
  if (windowIntensity.status === "ok") {
    for (const [activityId, split] of Object.entries(windowIntensity.value.perActivity)) {
      if (split.lowSeconds + split.highSeconds > 0) intensityByActivity[activityId] = split;
    }
  }
  const weekly = computeWeeklyTraining(runs, categoryRecord, { today, intensityByActivity });

  // Prebuilt maps, not `find` inside a loop over every workout.
  const actById = new Map(actRows.map((a) => [a.id, a]));
  const matchByWorkoutId = new Map(matchRows.map((m) => [m.workoutId, m]));
  const timeOfDayPairs: TimeOfDayPair[] = workouts.map((workout) => {
    const match = matchByWorkoutId.get(workout.id);
    const activityRow = match ? actById.get(match.activityId) : undefined;
    return activityRow ? { workout, activity: rowToNormalized(activityRow) } : { workout };
  });

  // ── Records: never regress. The window is 12 weeks, but an achievement
  // doesn't stop having happened when the run that earned it rolls out of it,
  // so the freshly computed set is merged into the persisted one. ──
  const fresh = computeRecords({
    runs: runSamples,
    // `planned` rides along (audit#2 #17): the consistency record must be
    // able to tell a week the plan asked nothing from a week the runner did
    // nothing — both score adherence 0, only one of them is the runner's.
    weeklyAdherence: consistency.weeklyBreakdown.map((wk) => ({
      weekStart: wk.weekStart,
      adherence: wk.adherence,
      planned: wk.planned,
    })),
    completedRunDates: runRows.map(localDate),
    discipline,
  });
  // Prefer this discipline's own row. Only when it does not exist yet does the
  // legacy pre-discipline row seed it, and only for running — those records
  // were all runs. Their ids are bare; namespacing them here keeps one id
  // space, and evidence.ts's findRecord resolves either form.
  const ownRow = storedRows.find((r) => r.metricKey === recordsMetricKey(discipline));
  const legacyRow = isRun ? storedRows.find((r) => r.metricKey === LEGACY_RECORDS_KEY) : undefined;
  const storedRecords = ownRow
    ? parseStoredRecords(ownRow.value)
    : parseStoredRecords(legacyRow?.value).map((r) => ({
        ...r,
        id: r.id.includes(":") ? r.id : `run:${r.id}`,
      }));
  const records = mergeRecords(fresh, storedRecords);
  // While a restore is replacing the account this read serves what it
  // computed but stores nothing (ruling B9): a records row upserted from a
  // half-restored account would take the file's row's key.
  if (JSON.stringify(records) !== JSON.stringify(storedRecords) && !(await restoreInProgress(db, userId))) {
    const persisted = {
      computedAt: nowInstant(),
      inputFingerprint: stableHash(JSON.stringify(fresh)),
      status: "ok",
      sampleSize: records.length,
      value: { records },
    };
    await db
      .insert(computedMetrics)
      .values({
        id: `${recordsMetricKey(discipline)}:${userId}`,
        userId,
        metricKey: recordsMetricKey(discipline),
        ...persisted,
      })
      .onConflictDoUpdate({
        target: [computedMetrics.userId, computedMetrics.metricKey],
        set: persisted,
      });
  }

  const dismissedIds = new Set(dismissed.map((d) => d.cardId));
  const evidence = pickEvidenceCard({ workouts, range, timeOfDayPairs, records }, dismissedIds);

  // ── Interpreted metrics (educational + gentle guidance) ──
  // Disclosures appended to a card's sample note, joined with the metric's own.
  const joinNotes = (...parts: string[]): string => parts.filter(Boolean).join(" ");
  const noHrNote =
    recentIntensity.status === "ok" && recentIntensity.value.noHrSeconds > 0
      ? `${Math.round(recentIntensity.value.noHrSeconds / 60)} min of running had no heart rate and was excluded.`
      : "";

  // Strain & answer (0020): (training day, following night) pairs for the
  // hrv drilldown. Emitted only when at least one day actually carries load —
  // an all-null lane is a chart with nothing to say.
  const healthByDate = new Map(healthRows.map((h) => [h.date, h]));
  const pairWindow = Array.from({ length: 14 }, (_, i) => addDays(today, i - 14));
  const rawPairs = pairWindow.map((d) => ({
    date: d,
    load: healthByDate.get(d)?.dayLoad ?? null,
    value: healthByDate.get(addDays(d, 1))?.hrv ?? null,
  }));
  const strainPairs = rawPairs.some((p) => p.load != null && p.load > 0) ? rawPairs : undefined;

  // Emitted ONLY with data (spec): production has no sleep records until the
  // phase-2 COROS connection, and a permanent "Need 3; have 0" tile would be
  // a dead promise the athlete can't act on (verify round 1, finding 4).
  const sleepMetricResult = computeSleepNights(
    sleepRows.map((r) => ({
      date: r.date,
      durationSeconds: r.durationSeconds,
      deepSeconds: r.deepSeconds,
      remSeconds: r.remSeconds,
      lightSeconds: r.lightSeconds,
    })),
    today,
  );

  const interpreted: InterpretedMetric[] = [
    withNote(
      interpret("loadRatio", "Load vs your norm", computeLoadRatio(loadsByDay, today), (v) => ({
        value: `${signed(v.pctVsNorm)}% vs your norm`,
        band: v.ratio > 1.5 ? "high" : v.ratio >= 1.3 ? "watch" : v.ratio < 0.8 ? "low" : "healthy",
        range: "sweet spot 0.8–1.3",
        gauge: { min: 0.5, max: 2, healthyLo: 0.8, healthyHi: 1.3, value: v.ratio },
        series: v.series.map((p) => ({ date: p.date, value: p.ratio })),
        // The baseline IS 1: the ratio is this week against the month behind
        // it, so 1.0 means "this week looks like your norm" by construction —
        // not an estimate that could have come out anywhere else. Emitting it
        // (in the series' own unit, like restingHr's bpm and hrv's ms) is what
        // makes the tile drillable: `hasDrilldown` opens the baseline-band
        // chart for series+baseline, and 56 daily ratios against the 0.8–1.3
        // sweet spot is a real chart — where the number has been all block,
        // not just where it is today.
        baseline: { value: 1, lo: 0.8, hi: 1.3, unit: "× norm" },
        meaning:
          "Your last week of training compared with the month behind it, smoothed so one big day neither " +
          "spikes the number nor abruptly falls out of it. Around 1.0 means this week looks like your norm.",
        suggestion:
          v.ratio > 1.5
            ? "That's a large jump on your recent norm — the range where injuries tend to cluster. A few easier days brings it back."
            : v.ratio >= 1.3
              ? "You're training meaningfully above your norm. Fine as a planned build; worth noticing if it wasn't deliberate."
              : v.ratio < 0.8
                ? "You're below your recent norm — which is exactly right for a down week or a taper."
                : undefined,
      })),
      loadBasisNote,
    ),
    interpret("ramp", "7-day ramp", computeRamp(secondsByDay, today), (v) => ({
      value: `${signed(Math.round(v.deltaSeconds / 60))} min (${signed(v.pct)}%)`,
      band: v.pct > 30 ? "high" : v.pct > 15 ? "watch" : "healthy",
      range: "under ~15%",
      gauge: { min: -50, max: 60, healthyLo: -50, healthyHi: 15, value: v.pct },
      meaning:
        `How much ${discipline === "run" ? "running" : sessionNoun(discipline)} time you did in the last 7 days ` +
        "versus your average week across the 3 weeks before it.",
      suggestion:
        v.pct > 30
          ? "A jump this size is where tissue tends to complain — hold the next week flat and let it catch up."
          : v.pct > 15
            ? "A little above the usual guidance of ~15% a week. Sustainable for a week; less so as a habit."
            : undefined,
    })),
    withNote(
      interpret("monotony", "Load variety", computeMonotony(loadsByDay, today), (v) => ({
        value: v.monotony.toFixed(2),
        band: v.monotony > 2 ? "high" : v.monotony >= 1.5 ? "watch" : "healthy",
        range: "under 1.5",
        gauge: { min: 0.5, max: 3, healthyLo: 0.5, healthyHi: 1.5, value: v.monotony },
        meaning:
          `How alike your last 7 days looked. It's higher when every day carries the same load and there are no ` +
          `genuinely easy days between the hard ones. This week totalled ${v.weeklyLoad}, for a strain of ` +
          `${v.strain} (weekly load × monotony).`,
        suggestion:
          v.monotony > 2
            ? "Every day is landing at much the same effort. A real rest day — or one clearly easy one — does more than trimming every day equally."
            : v.monotony >= 1.5
              ? "Your days are looking quite alike. Making the easy ones easier is usually better than making the hard ones harder."
              : undefined,
      })),
      loadBasisNote,
    ),
    interpret(
      "restingHr",
      "Resting heart rate",
      computeRestingHr(
        healthRows.map((h) => ({ date: h.date, restingHeartRate: h.restingHeartRate })),
        today,
      ),
      (v) => {
        const stale = v.staleDays > RECOVERY_STALE_DAYS;
        return {
          value: `${v.current} bpm`,
          band: stale ? undefined : v.deltaBpm >= 5 ? "watch" : "healthy",
          range: `your baseline ${v.baseline} bpm`,
          gauge: stale
            ? undefined
            : {
                min: v.baseline - 10,
                max: v.baseline + 10,
                healthyLo: v.baseline - 10,
                healthyHi: v.baseline + 5,
                value: v.current,
              },
          series: v.series,
          // Band edges in the SERIES' unit (bpm), which the gauge above can't
          // supply: its `min` is a drawn floor (baseline − 10), not a claim
          // that a reading 10 bpm low means anything. ±5 bpm IS the metric's
          // own threshold — `deltaBpm >= 5` is what turns the band to "watch".
          baseline: { value: v.baseline, lo: v.baseline - 5, hi: v.baseline + 5, unit: "bpm" },
          staleNote: stale ? `last reading ${days(v.staleDays)} ago` : undefined,
          meaning:
            "The median of your three most recent resting heart-rate readings — all from the last five days — " +
            "against your 30-day median. " +
            "You often see a sustained rise here before you feel it — fatigue, a cold coming on, a poor stretch of sleep.",
          suggestion:
            !stale && v.deltaBpm >= 5
              ? `${v.deltaBpm} bpm above your baseline. One day means little; if it holds for a few, take the easier option.`
              : undefined,
        };
      },
    ),
    interpret(
      "hrv",
      "Sleep HRV",
      computeHrvTrend(
        healthRows.map((h) => ({
          date: h.date,
          hrv: h.hrv,
          sleepHrvBase: h.sleepHrvBase,
          sleepHrvSd: h.sleepHrvSd,
        })),
        today,
      ),
      (v) => {
        const stale = v.staleDays > RECOVERY_STALE_DAYS;
        const below = v.pctVsBaseline <= -v.thresholdPct;
        const bandLo = Math.round(v.baseline * (1 - v.thresholdPct / 100));
        const bandHi = Math.round(v.baseline * (1 + v.thresholdPct / 100));
        return {
          value: `${signed(v.pctVsBaseline)}% vs baseline`,
          band: stale ? undefined : below ? "watch" : "healthy",
          range:
            v.bandSource === "coros"
              ? `your band ${bandLo}–${bandHi} ms, from your own watch`
              : `within ${v.thresholdPct}% of your ${v.baseline} ms baseline`,
          gauge: stale
            ? undefined
            : { min: -25, max: 25, healthyLo: -v.thresholdPct, healthyHi: 25, value: v.pctVsBaseline },
          series: v.series,
          // In milliseconds, like `series` — the gauge above is drawn in
          // percent-vs-baseline, so its healthy edges are in the wrong unit
          // for a chart of the raw readings. Rounded to whole ms because the
          // readings themselves are integers.
          baseline: {
            value: v.baseline,
            lo: Math.round(v.baseline * (1 - v.thresholdPct / 100)),
            hi: Math.round(v.baseline * (1 + v.thresholdPct / 100)),
            unit: "ms",
          },
          staleNote: stale ? `last reading ${days(v.staleDays)} ago` : undefined,
          meaning:
            "Heart-rate variability, measured by your watch overnight while you sleep. " +
            (v.bandSource === "coros"
              ? "The band is the one COROS itself computed for you — nights inside it are your normal. "
              : "The baseline is built from earlier, separate readings. ") +
            `Day-to-day it wanders, so the line that means anything for you is ±${v.thresholdPct}% — ` +
            "derived from your own nights, not a number from a magazine.",
          suggestion:
            !stale && below
              ? "A drop past your own noise threshold usually means accumulated stress — training, sleep, life. Easy days work here."
              : undefined,
          // Strain & answer (0020): each of the last 14 training days paired
          // with the night that followed it. daily_health is wake-date keyed,
          // so day D's load answers in the row dated D+1.
          pairs: strainPairs,
        };
      },
    ),
    ...(sleepMetricResult.status === "ok"
      ? [
    interpret("sleep", "Sleep", sleepMetricResult, (v) => {
        const stale = v.staleDays > RECOVERY_STALE_DAYS;
        const h = (sec: number) => (sec / 3600).toFixed(1);
        return {
          value: `${h(v.latestSeconds)} h`,
          band: stale ? undefined : v.latestSeconds < 6 * 3600 ? "watch" : "healthy",
          range: `averaging ${h(v.meanSeconds)} h`,
          series: v.series,
          nights: v.nights,
          staleNote: stale ? `last record ${days(v.staleDays)} ago` : undefined,
          meaning:
            "Each night your watch recorded, with its depth when known. Duration is the part that answers " +
            "training — deep and REM mostly take care of themselves once the hours are there.",
          suggestion:
            !stale && v.latestSeconds < 6 * 3600
              ? "Under six hours before a training day borrows from tomorrow. Protecting tonight beats a harder session on the deficit."
              : undefined,
        };
      },
    ),
        ]
      : []),
    withNote(
      interpret("hardStack", "Hard-day stacking", computeHardDayStacking(hardDates, today), (v) => ({
        value: days(v.consecutive),
        band: v.consecutive >= 2 ? "watch" : "healthy",
        range: "one hard day at a time",
        // No gauge: the dashboard draws this one as a strip (7 daily boxes),
        // not a bullet gauge — see signal-tiles.tsx's gauge>sparkline>strip
        // priority, which would otherwise hide the strip behind a gauge.
        strip: v.strip.map((d) => ({ date: d.date, on: d.hard })),
        meaning:
          "Consecutive hard days ending today — or yesterday, if today hasn't happened yet. A day counts as hard " +
          `when it was a matched quality or race session, a ${sessionNoun(discipline)} of ` +
          `${LONG_RUN_HARD_SECONDS / 60} minutes or more, or a ${sessionNoun(discipline)} with no planned session ` +
          "behind it whose heart rate sat above your easy ceiling.",
        suggestion:
          v.consecutive >= 2
            ? "Back-to-back hard days leave less room to absorb the work — the easy day between them is what makes the hard ones count."
            : undefined,
      })),
      // One of hardStack's three "hard day" tests is `avgHeartRate` above the
      // easy ceiling, so when that ceiling rests on a default or on two
      // readings, this card's number does too — same disclosure
      // easyDiscipline and lowIntensityShare already carry.
      ceilingNote,
    ),
    withNote(
      interpret("lowIntensityShare", "Easy-running share", recentIntensity, (v) => {
        // Honest suppression (audit#2 (a4)): when the band flips inside the
        // ceiling's ±5 bpm error bar, the number is shown but the verdict —
        // band, its gauge, and the band-derived advice — is withheld. An
        // unconfident estimate must never headline the status strip.
        const band = recentIntensityConfident ? intensityBand(v.lowPct) : undefined;
        return {
          value: `${v.lowPct}%`,
          band,
          // Severity says "high"; the honest pill for a share that is LOW
          // says so (System 2 round 2 — a HIGH flag on a number the reader
          // sees as low misled on the deployed page).
          bandLabel: band === "high" ? "Low" : undefined,
          range: "aim ≈75%",
          gauge: recentIntensityConfident
            ? { min: 40, max: 100, healthyLo: 75, healthyHi: 100, value: v.lowPct }
            : undefined,
          bandNote: recentIntensityConfident
            ? undefined
            : `This number crosses a status boundary within ±${CEILING_PROBE_BPM} bpm of your easy ceiling, so no status is claimed.`,
          meaning:
            "Share of your running time over the last 4 weeks spent in zones 1–2 — from your watch's own " +
            `time-in-zone record where a run carries one, otherwise lap by lap against your easy ceiling of ${ceiling} bpm ` +
            "(so a hard surge inside an otherwise-easy run still counts as hard). Easy running " +
            "isn't the lesser kind — it's the engine the hard sessions run on.",
          suggestion:
            band === "high"
              ? "Most of the well-tested approaches keep three quarters or more of running time easy. More easy time, not less, is usually the fix."
              : band === "watch"
                ? "A little intensity-heavy. Slowing the easy runs down costs nothing and pays into everything else."
                : undefined,
        };
      }),
      joinNotes(noHrNote, ceilingNote),
    ),
    withNote(
      interpret("easyDiscipline", "Easy-run discipline", easyDiscipline, (v) => ({
        value: `${v.inEasyPct}%`,
        band: v.inEasyPct < 80 ? "watch" : "healthy",
        range: "≥80%",
        // No gauge: this one draws as a strip (one box per run) on the
        // dashboard — see the hardStack comment above for why.
        strip: v.ticks.map((t) => ({ date: t.date, on: t.easy })),
        meaning:
          `Share of your planned easy and recovery runs whose average heart rate actually stayed at or under ` +
          `your easy ceiling of ${ceiling} bpm.`,
        suggestion:
          v.inEasyPct < 80
            ? "Running your easy runs too hard is the most common way a plan quietly stops working. The fix is slower, not shorter."
            : undefined,
      })),
      ceilingNote,
    ),
    interpret("pacing", "Pacing", pacing, (v) => {
      const delta = Math.round(v.medianDeltaSecPerKm);
      return {
        value: delta === 0 ? "even" : delta > 0 ? `+${delta} s/km late` : `${delta} s/km late`,
        meaning:
          "How your second half typically compares with your first on steady runs — positive means you faded, " +
          `negative means you finished faster. You finished faster than you started on ${v.negativePct}% of those runs. ` +
          "Descriptive, not a target: a fade on a hilly or hot run says more about the day than about you.",
      };
    }),
  ]
    // Pace-based cards are omitted outright for strength and yoga. Rendering
    // "Easy-run discipline" over a lifting history would not just be empty —
    // it would be wrong.
    .filter((m) => supportsMetric(discipline, m.id));

  // ── Per-run evidence (drilldowns) ──
  // Easy-run discipline: every contributing run with its per-lap HR against the
  // easy ceiling, so "78%" is inspectable down to the exact lap that broke it.
  // `over` uses the same at-or-under-the-ceiling predicate the metric itself
  // used — a drill-down that disagrees with its own headline is worse than none.
  const easyDetailRuns: MetricRunDetail[] = easyRunRows.map((a) => {
    // `over` is decided on the RAW average, exactly as computeEasyDiscipline
    // decided the tick; rounding is for display only. Deciding it on the
    // rounded value made a run at 144.4 bpm against a 144 ceiling show a red
    // tick above a row reading "Stayed easy" — the metric disagreeing with its
    // own evidence is the failure this whole drill-down exists to prevent.
    const rawAvgHr = a.avgHeartRate ?? 0;
    const avgHr = Math.round(rawAvgHr);
    const over = rawAvgHr > ceiling;
    const laps = lapsOf(a.id)
      .filter((l) => l.durationSeconds > 0)
      .sort((x, y) => x.lapIndex - y.lapIndex)
      .map((l) => ({
        lapIndex: l.lapIndex,
        avgHr: l.avgHeartRate,
        durationSeconds: l.durationSeconds,
        distanceMeters: l.distanceMeters,
        over: l.avgHeartRate != null ? l.avgHeartRate > ceiling : false,
      }));
    return {
      activityId: a.id,
      date: localDate(a),
      title: activityDisplayTitle(a.title, a.sport),
      value: `avg ${avgHr} bpm`,
      over,
      note: over
        ? `Averaged ${avgHr} bpm — above your easy ceiling of ${ceiling}.`
        : `Stayed easy — averaged ${avgHr} bpm, under your ${ceiling} bpm ceiling.`,
      laps: laps.length >= 2 ? laps : undefined,
    };
  });

  const pacingDetailRuns: MetricRunDetail[] = splitRuns.map((s) => {
    const raw = s.secondHalfPace - s.firstHalfPace; // positive = faded
    // EVERY published field branches on the rounded delta, never the raw one.
    // A raw 0.03 s/km rounds to a published `delta` of 0, and a row that calls
    // that a fade — `over: true`, "faded 0 s/km", "went out a touch hot" —
    // contradicts the 0 sitting next to it, breaks the sign agreement
    // MetricRunDetail.delta promises, and paints itself red for a difference
    // it just told you was nothing.
    const scaled = Math.round(raw * 10);
    // `|| 0` normalizes the -0 a small negative delta produces: it compares
    // equal to 0 with ===, but not with Object.is, which is what serializers
    // and test matchers reach for.
    const delta = (scaled || 0) / 10;
    const abs = Math.abs(delta);
    // Sub-1 s/km keeps its decimal, so a real (if tiny) difference is never
    // rendered as "0 s/km" — the bug this branch exists to avoid, one
    // magnitude up.
    const magnitude = `${abs < 1 ? abs : Math.round(abs)} s/km`;
    return {
      activityId: s.activityId,
      date: s.date,
      title: s.title,
      value:
        delta === 0 ? "even split" : delta < 0 ? `finished ${magnitude} faster` : `faded ${magnitude}`,
      delta,
      over: delta > 0,
      note:
        delta === 0
          ? "First and second half effectively even."
          : delta < 0
            ? "Second half faster — a negative split."
            : "Second half slower — went out a touch hot.",
    };
  });

  const detailByMetric: Record<string, MetricDetail> = {
    easyDiscipline: {
      explain:
        `Measured against your easy ceiling of ${ceiling} bpm — ` +
        (watchCeiling != null
          ? "the top of zone 2 exactly as your watch draws it, read from your most recent run's time-in-zone record. "
          : `the top of zone 2, estimated from a max heart rate of ${hrMax}. `) +
        "A run counts as disciplined when its average heart rate stays at or under " +
        "that line. Red laps are where you went over it.",
      threshold: { label: "easy ceiling", value: ceiling, unit: "bpm" },
      runs: easyDetailRuns,
    },
    pacing: {
      explain:
        "Each steady run's first-half pace against its second half, from your recorded laps. Interval and " +
        "race sessions are left out — their halves differ by design, which says nothing about pacing.",
      runs: pacingDetailRuns,
    },
  };
  for (const m of interpreted) {
    const detail = detailByMetric[m.id];
    if (detail && m.status === "ok" && detail.runs.length > 0) m.detail = detail;
  }

  // Pace-based cards are ABSENT for strength and yoga, never present-but-empty:
  // an empty card says "your data is missing", when the truth is that the
  // question does not apply to a lift.
  return c.json({
    discipline,
    availableDisciplines,
    consistency,
    weekly,
    ...(isRun ? { efficiency, decoupling } : {}),
    records,
    evidence,
    reviews,
    interpreted,
    terrain:
      discipline === "run"
        ? await buildTerrainReport(db, userId, prefs, todayInZone(prefs.timezone))
        : undefined,
    progress: await progressRead,
  });
});

insightRoutes.post("/dismiss", async (c) => {
  const { cardId } = await c.req.json<{ cardId: string }>();
  await c
    .get("db")
    .insert(dismissedInsights)
    .values({ id: newId(), userId: c.get("userId"), cardId, dismissedAt: nowInstant() })
    .onConflictDoNothing();
  return c.json({ ok: true });
});

// ── Settings & diagnostics ───────────────────────────────────────────────────

export const settingsRoutes = new Hono<AppContext>();
settingsRoutes.use("*", requireUser);

const KNOWN_GEAR: ReadonlySet<string> = new Set(EQUIPMENT_IDS);

settingsRoutes.get("/", async (c) => {
  const prefs = await loadPreferences(c.get("db"), c.get("userId"));
  const budget = await llmBudgetStatus(c.get("db"), c.get("userId"));
  const outOfCredits = await loadOutOfCredits(c.get("db"), c.get("userId"));
  return c.json({
    prefs,
    llm: {
      spentDollars: budget.spentMicros / 1_000_000,
      warnDollars: LLM_BUDGET.warnMicros / 1_000_000,
      cutoffDollars: LLM_BUDGET.cutoffMicros / 1_000_000,
      maxDollars: LLM_BUDGET.absoluteMaxMicros / 1_000_000,
      warn: budget.warn,
      cutoff: budget.cutoff,
      // The AI gateway answered 402 (out of credits) and nothing has worked
      // since — when that started, or null (ai-credits.ts).
      outOfCreditsSince: outOfCredits?.since ?? null,
      // The automatic activity reads stop at their reserve (coach-reads.ts):
      // said, never silent (audit C1).
      autoReadsPaused: autoReadsPaused(budget),
    },
  });
});

settingsRoutes.put("/", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const body = await c.req.json();
  // Settings → Coach rides in the preferences, and a stored value that doesn't read is read as none (the schema's
  // `.catch`): so a `coach` sent here is judged on its own first — one that doesn't read is refused, never saved as none
  // over what the athlete set (fix wave 3B, A-M5).
  if (body && typeof body === "object" && "coach" in body && (body as { coach?: unknown }).coach !== undefined) {
    const coach = coachPreferencesSchema.safeParse((body as { coach: unknown }).coach);
    if (!coach.success) return c.json({ error: "invalid_preferences", details: coach.error.issues.map((i) => ({ ...i, path: ["coach", ...i.path] })) }, 400);
  }
  // The music dock's shortcuts ride the same way (`music`, read with a `.catch` too): judged on their own first.
  if (body && typeof body === "object" && "music" in body && (body as { music?: unknown }).music !== undefined) {
    const music = musicPreferencesSchema.safeParse((body as { music: unknown }).music);
    if (!music.success) return c.json({ error: "invalid_preferences", details: music.error.issues.map((i) => ({ ...i, path: ["music", ...i.path] })) }, 400);
  }
  const current = await loadPreferences(db, userId);
  // A condition's cue events are the cue service's to record (routes/conditions.ts): a body's `conditionCues` is not taken.
  const parsed = userPreferencesSchema.safeParse({ ...current, ...body, conditionCues: current.conditionCues });
  if (!parsed.success) return c.json({ error: "invalid_preferences", details: parsed.error.issues }, 400);
  // The wishlist holds gear the library knows, once each (Phase 2c): anything else is dropped, never stored.
  parsed.data.equipmentWishlist = [...new Set(parsed.data.equipmentWishlist)].filter((id) => KNOWN_GEAR.has(id));
  await savePreferences(db, userId, parsed.data);
  // Flipping COROS writes on must heal any moves that queued while writes
  // were off (or no device was paired) — emitPendingWork's only other call
  // site is the bridge-sync route, so without this the toggle silently did
  // nothing until the next bridge sync happened to run.
  if (!current.corosWritesEnabled && parsed.data.corosWritesEnabled) {
    await emitPendingWork(db, userId, { corosWritesEnabled: true });
  }
  // Buffer/time changes flow into the calendar mirror.
  await syncCalendar(db, c.env, userId).catch(() => undefined);
  return c.json({ ok: true, prefs: parsed.data });
});

/**
 * Has the garden lost credit it was owed? (cron reliability, part 3; services/garden-holes.ts). Read-only, the
 * signed-in account only, counts and dates only. `?fold=1` also folds the stored inputs from genesis (one simulated
 * day per day — the only check that sees a replay killed as it persisted); `?from=YYYY-MM-DD` narrows the per-day
 * checks. `replayFrom` is the day a replay must start from to heal what it found.
 */
settingsRoutes.get("/diagnostics/garden", async (c) => {
  const from = c.req.query("from");
  if (from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from)) return c.json({ error: "bad_from" }, 400);
  const report = await findGardenHoles(c.get("db"), c.get("userId"), {
    fold: c.req.query("fold") === "1",
    ...(from !== undefined ? { from } : {}),
  });
  return c.json(report);
});

/**
 * Do the stored workout documents still agree with the old formats? (Task 12; services/workout-doc-parity.ts.)
 * Read-only, the signed-in account only, counts and ids only. `?after=<id>&limit=100` pages through the rows.
 */
settingsRoutes.get("/diagnostics/workout-docs", async (c) => {
  const limit = Number(c.req.query("limit"));
  const after = c.req.query("after");
  return c.json(
    await checkWorkoutDocParity(c.get("db"), c.get("userId"), {
      ...(after ? { after } : {}),
      ...(Number.isFinite(limit) ? { limit } : {}),
    }),
  );
});

settingsRoutes.get("/diagnostics", async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const connections = await db
    .select()
    .from(providerConnections)
    .where(eq(providerConnections.userId, userId));
  const jobs = await db
    .select()
    .from(corosWriteJobs)
    .where(eq(corosWriteJobs.userId, userId))
    .orderBy(desc(corosWriteJobs.requestedAt))
    .limit(10);
  const errors = await db
    .select()
    .from(syncErrors)
    .where(eq(syncErrors.userId, userId))
    .orderBy(desc(syncErrors.createdAt))
    .limit(15);
  const runs = await db
    .select()
    .from(syncRuns)
    .where(eq(syncRuns.userId, userId))
    .orderBy(desc(syncRuns.startedAt))
    .limit(10);
  const garden = (await db.select().from(gardenState).where(eq(gardenState.userId, userId)).limit(1))[0];
  const budget = await llmBudgetStatus(db, userId);
  // The connection's own stamp, stamped by every successful pull. sync_runs
  // 'coros_read' (written again by the half-hourly cron since cron
  // reliability part 3) says the sweep RAN, not that a pull succeeded — and
  // the limit-10 runs window would miss it anyway.
  const lastCorosRead = connections.find((p) => p.provider === "coros")?.lastSyncAt ?? null;

  return c.json({
    appVersion: "0.1.0",
    fixtureMode: c.env.FIXTURE_MODE === "1",
    providers: connections.map((p) => ({
      provider: p.provider,
      status: p.status,
      lastSyncAt: p.lastSyncAt,
      lastErrorCategory: p.lastErrorCategory,
    })),
    coros: {
      lastRead: lastCorosRead,
      pendingWriteJobs: jobs.filter((j) => ["queued", "claimed", "in_progress", "verifying"].includes(j.status)).length,
      recentJobs: jobs.map((j) => ({
        id: j.id,
        status: j.status,
        pathUsed: j.pathUsed,
        degraded: j.degraded,
        attemptCount: j.attemptCount,
        requestedAt: j.requestedAt,
        lastErrorCategory: j.lastErrorCategory,
      })),
    },
    versions: {
      simulation: SIMULATION_VERSION,
      normalizer: NORMALIZER_VERSION,
      estimator: ESTIMATOR_VERSION,
      gardenLastSimulated: garden?.lastSimulatedDate ?? null,
    },
    llmCost7dDollars: budget.spentMicros / 1_000_000,
    recentErrors: errors,
    recentSyncRuns: runs,
  });
});

/**
 * The account export (Phase 0 Task 9): a manifest, then every table page by
 * page — the client assembles the file. The old one-shot `/export` covered 11
 * tables; its path now answers with the manifest so an old link still works.
 */
const manifestRoute = async (c: Context<AppContext>) =>
  c.json(await exportManifest(c.get("db"), c.get("userId"), { appUrl: c.env.APP_URL }));
settingsRoutes.get("/export", manifestRoute);
settingsRoutes.get("/export/manifest", manifestRoute);

/** `?after=<cursor>` pages by primary key. A numeric `cursor` is the old
 * offset paging (finding 4): only its first page (0) is still served, so a
 * stale cached client fails loudly instead of exporting a file with holes. */
settingsRoutes.get("/export/table/:name", async (c) => {
  const legacy = c.req.query("cursor");
  if (legacy !== undefined && legacy !== "0") return c.json({ error: "bad_cursor" }, 400);
  const after = c.req.query("after") ?? null;
  const limit = Number(c.req.query("limit") ?? String(EXPORT_PAGE_SIZE));
  if (!Number.isInteger(limit) || limit < 1) return c.json({ error: "bad_cursor" }, 400);
  try {
    return c.json(await exportTablePage(c.get("db"), c.get("userId"), c.req.param("name"), after, limit));
  } catch (e) {
    if (e instanceof NotExportable) return c.json({ error: "unknown_table" }, 404);
    if (e instanceof BadCursor) return c.json({ error: "bad_cursor" }, 400);
    throw e;
  }
});

/** Restore (Phase 0 Task 9, reworked for audit 1): tables → check every page
 * → begin → rows per page → finish. See services/account-restore.ts for what
 * each step refuses and why. */
settingsRoutes.get("/restore/tables", (c) =>
  c.json({
    schemaVersion: SCHEMA_VERSION,
    tables: restorableTables().map((t) => t.name),
    skip: restoreSkips(),
  }),
);

/** The restore marker, for the "A restore didn't finish" notice. */
settingsRoutes.get("/restore/status", async (c) => {
  const state = await loadAccountState(c.get("db"), c.get("userId"));
  return c.json({ restore: restoreStatusOf(state) });
});

/** Open a check session (B10) — the file's manifest, signed. No side
 * effects. 200 either way: the check ran. */
settingsRoutes.post("/restore/check/start", async (c) => {
  const body = await c.req
    .json<{ schemaVersion?: unknown; manifest?: unknown; sourceUserId?: unknown; exportedAt?: unknown; exportedFrom?: unknown }>()
    .catch(() => null);
  if (!body) return c.json({ error: "bad_request" }, 400);
  const res = await openCheckSession(
    {
      schemaVersion: body.schemaVersion,
      manifest: body.manifest,
      sourceUserId: body.sourceUserId,
      exportedAt: body.exportedAt,
      exportedFrom: body.exportedFrom,
    },
    { userId: c.get("userId"), secret: c.env.SESSION_SECRET },
  );
  return c.json(res);
});

/** Validate one page — no side effects. 200 either way: the check ran. */
settingsRoutes.post("/restore/check", async (c) => {
  const body = await c.req
    .json<{ session?: unknown; table?: unknown; rows?: unknown; offset?: unknown }>()
    .catch(() => null);
  if (!body) return c.json({ error: "bad_request" }, 400);
  const res = await checkRestorePage(
    { session: body.session, table: body.table, rows: body.rows, offset: body.offset },
    { userId: c.get("userId"), secret: c.env.SESSION_SECRET },
  );
  return c.json(res);
});

settingsRoutes.post("/restore/begin", async (c) => {
  const body = await c.req.json<{ session?: unknown; replace?: unknown; tokens?: unknown }>().catch(() => null);
  if (!body) return c.json({ error: "bad_request" }, 400);
  const res = await beginRestore(
    c.get("db"),
    c.get("userId"),
    { session: body.session, replace: body.replace, tokens: body.tokens },
    { secret: c.env.SESSION_SECRET },
  );
  if (!res.ok) return c.json({ error: res.error }, res.status);
  return c.json({ restoreId: res.restoreId, tables: res.tables });
});

settingsRoutes.post("/restore/rows", async (c) => {
  const body = await c.req
    .json<{ restoreId?: unknown; table?: unknown; rows?: unknown; token?: unknown }>()
    .catch(() => null);
  if (!body) return c.json({ error: "bad_request" }, 400);
  const res = await restoreRows(
    c.get("db"),
    c.get("userId"),
    { restoreId: body.restoreId, table: body.table, rows: body.rows, token: body.token },
    { secret: c.env.SESSION_SECRET },
  );
  if (!res.ok) {
    if (res.error === "insert_failed") {
      return c.json({ error: res.error, table: res.table, row: res.row, detail: res.detail }, 422);
    }
    return c.json({ error: res.error }, res.status);
  }
  return c.json({ received: res.received, skipped: res.skipped, lost: res.lost });
});

settingsRoutes.post("/restore/finish", async (c) => {
  const body = await c.req.json<{ restoreId?: unknown }>().catch(() => ({ restoreId: undefined }));
  const res = await finishRestore(c.get("db"), c.get("userId"), { restoreId: body.restoreId });
  if (!res.ok) return c.json({ error: res.error }, res.status);
  return c.json({ counts: res.counts, expected: res.expected, short: res.short });
});

/** "Start fresh" after a restore that didn't finish. Refused (409
 * restore_running) while it is still running, unless the caller names it. */
settingsRoutes.post("/restore/start-fresh", async (c) => {
  const body = await c.req.json<{ restoreId?: unknown }>().catch(() => ({ restoreId: undefined }));
  const res = await startFresh(c.get("db"), c.get("userId"), { restoreId: body?.restoreId });
  if (!res.ok) return c.json({ error: res.error }, res.status);
  return c.json({ ok: true });
});

/**
 * Delete every row belonging to this account. Exported rather than inlined in
 * the route so the table list is directly testable — a table forgotten here
 * leaves the user's data behind after they asked for it to be gone, and a
 * route-shaped test cannot see that.
 *
 * The table list is the registry's (services/account-tables.ts): every `user`
 * and `child` table, children scoped through this account's parent ids —
 * never a WHERE-less delete that would reach another account's rows. Then
 * what the registry deliberately leaves to delete-all: the sessions, the
 * paired phones and their pairing code, the OAuth handshakes (no owner
 * column — single-user, cleared entirely, as before) and the user row itself.
 */
/**
 * Everything of the account, gone. With `env` (the route passes it), every condition's cue is taken off the athlete's
 * calendar first, best effort (condition-cues.ts `takeEveryCueOff`): after the wipe nothing would know they are there.
 */
export async function deleteAllUserData(db: Db, userId: string, env?: Env): Promise<void> {
  if (env) await takeEveryCueOff(db, env, userId);
  await wipeAccountData(db, userId, { keep: [] });
  // Child rows whose parent is already gone (repairTimestamps' duplicate
  // merge leaves stream summaries behind) belong to no account, so the
  // scoped wipe cannot reach them — and "delete everything" must (finding 10).
  await deleteOrphanedChildren(db);
  await db.delete(accountState).where(eq(accountState.userId, userId));
  // The account's sign-ins: its sessions, and its paired phones, their switch A, the pairing code and mint counter (native
  // device sign-in, migrations 0038–0040), excluded from the registry like the sessions, so deleted here by name — one
  // round trip. The redeem counters are no account's (global, and per hashed client address); they expire.
  await runAtomically(db, [
    db.delete(sessions).where(eq(sessions.userId, userId)),
    db.delete(nativeDeviceSharing).where(eq(nativeDeviceSharing.userId, userId)),
    db.delete(nativeDevices).where(eq(nativeDevices.userId, userId)),
    db.delete(nativePairings).where(eq(nativePairings.userId, userId)),
    db.delete(nativePairLimits).where(eq(nativePairLimits.key, `mint:${userId}`)),
  ]);
  await db.delete(oauthStates);
  await db.delete(users).where(eq(users.id, userId));
}

/** Full deletion of all cloud data (single-user: every row belongs to them). */
settingsRoutes.post("/delete-all", async (c) => {
  const confirm = (await c.req.json<{ confirm?: string }>()).confirm;
  if (confirm !== "delete everything") return c.json({ error: "confirmation_required" }, 400);
  await deleteAllUserData(c.get("db"), c.get("userId"), c.env);
  return c.json({ ok: true });
});
