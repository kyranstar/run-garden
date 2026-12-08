import { Hono, type Handler, type MiddlewareHandler } from "hono";
import { and, eq, gte, inArray, isNull, lte, ne } from "drizzle-orm";
import {
  activities,
  gardenEvents,
  plannedWorkouts,
  providerConnections,
  syncRuns,
  users,
  workoutCompletionMatches,
} from "@rg/database";
import { addDays, nowInstant, startOfIsoWeek, todayInZone } from "@rg/domain";
import { computeWeeklyFacts, WEEKLY_REVIEW_SPORTS } from "@rg/analytics";
import type { Env } from "./env.js";
import { coachDesignerEnabled, fixtureModeEnabled, stagingEnabled, threadCoachEnabled } from "./env.js";
import { installStagingGuard } from "./services/staging.js";
import { withDb, requireUser, type AppContext } from "./auth/middleware.js";
import { authRoutes } from "./routes/auth.js";
import { planRoutes } from "./routes/plan.js";
import { gardenRoutes } from "./routes/garden.js";
import { activityRoutes, calendarRoutes, insightRoutes, settingsRoutes } from "./routes/misc.js";
import { studioRoutes } from "./routes/studio.js";
import { coachRoutes, sweepUserProposals } from "./routes/coach.js";
import { coachRunRoutes } from "./routes/coach-runs.js";
import { coachConversationRoutes } from "./routes/coach-conversation.js";
import { coachNudgesRoutes } from "./routes/coach-nudges.js";
import { coachPreferenceRoutes } from "./routes/coach-preferences.js";
import { coachReplayRoutes } from "./routes/coach-replay.js";
import { corosRoutes } from "./routes/coros.js";
import { syncRoutes } from "./routes/sync.js";
import { adminRoutes } from "./routes/admin.js";
import { programRoutes } from "./routes/programs.js";
import { planRoutes as plansRoutes } from "./routes/plans.js";
import { conditionRoutes, sessionRoutes } from "./routes/sessions.js";
import { libraryRoutes } from "./routes/library.js";
import { conditionSettingsRoutes } from "./routes/conditions.js";
import { placeRoutes } from "./routes/places.js";
import { objectiveRoutes, profileRoutes } from "./routes/profile.js";
import { objectiveBoardRoutes } from "./routes/objectives-board.js";
import { importRoutes } from "./routes/imports.js";
import { lifeosRoutes } from "./routes/lifeos.js";
import { savesRoutes } from "./routes/saves.js";
import { mySavesRoutes } from "./routes/my-saves.js";
import { workoutRoutes } from "./routes/workouts.js";
import { templateRoutes } from "./routes/templates.js";
import { musicRoutes } from "./routes/music.js";
import { todayBodyRoutes } from "./routes/today-body.js";
import { growthRoutes } from "./routes/growth.js";
import { wrappedRoutes } from "./routes/wrapped.js";
import { nativeRoutes } from "./routes/native.js";
import { nativeLibraryRoutes } from "./routes/native-library.js";
import { nativeTakeBackRoutes } from "./routes/native-take-back.js";
import { lifeosResearchRoutes } from "./routes/lifeos-research.js";
import { qaRoutes } from "./routes/qa.js";
import { notQaAccount } from "./auth/qa-identity.js";
import { makeDb, chunkIds, type Db } from "./services/db.js";
import { fixtureThreshold, fixtureWatchJob } from "./services/designed-runs.js";
import { loadPreferences, syncCalendar } from "./services/calendar-sync.js";
import { advanceGarden } from "./services/garden-sync.js";
import { COACH_RUN_SWEEP_MAX, CRON_DOC_BACKFILL_MAX, CRON_GARDEN_MAX_DAYS, SWEEP_REPLAY_MAX_DAYS } from "./services/cron-limits.js";
import { backfillLiveDocs } from "./services/workout-doc-backfill.js";
import { defaultRunDeps, sweepCoachRuns } from "./services/coach-runs.js";
import { runBackfillChunkCloud, sweepStaleBackfills } from "./services/backfill.js";
import { closeStrandedSyncRuns, sweepStaleSuppressions, reconcileCompletionStates, startSyncRun, finishSyncRun } from "./services/reconcile-daily.js";
import { generateWeeklyReview } from "./services/llm.js";
import { healLegacySyncState } from "./services/heal-legacy-sync.js";
import { evaluateTriggers } from "./services/coach-triggers.js";
import { processCoachReads } from "./services/coach-reads.js";
import { corosSweepAccount } from "./services/coros-read.js";
import { corosMcpSleepSweep } from "./services/coros-mcp.js";
import { executeCloudJobs } from "./services/coros-write-cloud.js";
import { mirrorTakesTurn } from "./services/mirror.js";
import { healOutdatedPaceEncoding } from "./services/content-converge.js";
import { purgeExpiredSessions, createSession, sessionCookie } from "./auth/sessions.js";
import { purgeExpiredNativeRows } from "./auth/native-devices.js";
import { purgeExpiredStates } from "./auth/google.js";
import { ensureFixtureUser, fixtureAccountEmail, seedFixtures } from "./services/fixtures.js";
import { seedWatchSession } from "./services/fixture-watch-session.js";
import { parseCoachNoticesSeed, seedCoachNotices } from "./services/fixture-coach-notices.js";
import { seedTrainingLine } from "./services/fixture-training-line.js";
import { seedWatchVersions } from "./services/fixture-watch-version.js";
import { accountsRestoring, restoreInProgress } from "./services/account-state.js";
import { backfillPlanRegistry } from "./services/plan-registry.js";
import { placeSlotsForAllPrograms } from "./services/program-slots.js";
import { finishCoursesPartWay } from "./services/course-plans.js";
import { writeCourseSessionsDue } from "./services/course-sessions.js";
import { draftEndingPlans, planDraftsOn } from "./services/plan-drafts.js";
import { sweepResearchRuns } from "./services/lifeos-research.js";

const app = new Hono<AppContext>();

app.use("*", withDb);

/**
 * Same-origin app; a light CSRF guard for mutating API calls from browsers.
 * A PRESENT Origin must equal APP_URL's origin exactly — the old
 * `APP_URL.startsWith(origin)` was direction-inverted (any prefix such as
 * "https://run" passed), and the x-device-id bypass was dead code from the
 * deleted desktop bridge. A missing Origin still passes: same-origin GETs
 * and non-browser clients omit the header.
 */
export const originGuard: MiddlewareHandler<AppContext> = async (c, next) => {
  // /api/saves/ is bearer-only: the browser extension posts from a chrome-extension:// origin, and those routes
  // never read the session cookie, so there is no ambient credential for a forged cross-site request to ride.
  if (c.req.path.startsWith("/api/saves/")) return next();
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.env.APP_URL).origin) {
      return c.json({ error: "bad_origin" }, 403);
    }
  }
  await next();
};

app.use("/api/*", originGuard);

app.route("/api/auth", authRoutes);
app.route("/api/plan", planRoutes);
app.route("/api/garden", gardenRoutes);
// The coach designer's runs: 404 unless COACH_DESIGNER or staging, then requireUser. Ahead of /api/coach, whose own
// sign-in would otherwise answer these paths first.
app.route("/api/coach/runs", coachRunRoutes);
// The coach, a conversation (the new shape §5): the same switch and sign-in as the runs, ahead of /api/coach.
app.route("/api/coach/conversation", coachConversationRoutes);
// The coach's "needs you" chips (§8 §6): ahead of /api/coach, like the conversation.
app.route("/api/coach/nudges", coachNudgesRoutes);
// Settings → Coach: the same switch and sign-in as the runs, ahead of /api/coach for the same reason.
app.route("/api/coach/preferences", coachPreferenceRoutes);
// The voice workshop's owner-gated replay: the same switch and sign-in, then the owner — ahead of /api/coach too.
app.route("/api/coach/replay", coachReplayRoutes);
app.route("/api/coach", coachRoutes);
app.route("/api/coros", corosRoutes);
app.route("/api/calendar", calendarRoutes);
app.route("/api/activities", activityRoutes);
app.route("/api/insights", insightRoutes);
app.route("/api/settings", settingsRoutes);
app.route("/api/studio", studioRoutes);
app.route("/api/sync", syncRoutes);
app.route("/api/programs", programRoutes);
app.route("/api/plans", plansRoutes);
app.route("/api/sessions", sessionRoutes);
app.route("/api/conditions", conditionRoutes);
app.route("/api/conditions", conditionSettingsRoutes);
app.route("/api/places", placeRoutes);
app.route("/api/profile", profileRoutes);
// The objectives board's one read: 404 unless COACH_DESIGNER or staging, then requireUser. Ahead of /api/objectives.
app.route("/api/objectives/board", objectiveBoardRoutes);
app.route("/api/objectives", objectiveRoutes);
// Growth's body map (the new shape §7).
app.route("/api/growth", growthRoutes);
app.route("/api/wrapped", wrappedRoutes);
app.route("/api/import", importRoutes);
app.route("/api/library", libraryRoutes);
app.route("/api/workouts", workoutRoutes);
app.route("/api/templates", templateRoutes);
// The Today card's body check (the new shape, 2026-10-17).
app.route("/api/today", todayBodyRoutes);
// The music dock (Spotify): 404 for every path while SPOTIFY_CLIENT_ID is empty, then requireUser (the callback is bound
// by its signed state instead).
app.route("/api/music", musicRoutes);
// LifeOS (the owner's habit app) reads the plan with a bearer token, never a cookie.
app.route("/api/lifeos", lifeosRoutes);
app.route("/api/saves", savesRoutes);
// The same import as the owner sees it in Settings -> Saves: the session cookie, 404 unless SAVES_IMPORT.
app.route("/api/my-saves", mySavesRoutes);
// Native device sign-in (SLICE-CONTRACT revision 2 §10): pairing and the laptop's devices, and the phone's own reads.
// Not under /api/devices: that is the deleted bridge's 410, below.
// R1 (training-v5): the phone's library and the receipt-bound take-back, beside the device's own routes.
app.route("/api/native", nativeLibraryRoutes);
app.route("/api/native", nativeTakeBackRoutes);
// LifeOS 2b-A (training-v6): research on this server — a 404 unless LIFEOS_RESEARCH, with the step alarm.
app.route("/api/native/research", lifeosResearchRoutes);
app.route("/api/native", nativeRoutes);
// The LifeOS QA account (the phone QA harness): the owner's cookie only (404 for anyone else), and the harness token's own
// door under /api/qa/run.
app.route("/api/qa", qaRoutes);
// The parity harness: 404 unless staging or PARITY_ENABLED, then requireUser.
// Its DTO hash calls this same app in-process, as the caller.
app.route("/api/admin", adminRoutes((req, env, ctx) => app.fetch(req, env, ctx)));

app.get("/api/health", (c) => c.json({ ok: true, fixtureMode: fixtureModeEnabled(c.env), staging: stagingEnabled(c.env) }));

// ── Fixture mode (explicit, never silent) ────────────────────────────────────

/** `?account=<name>`: an account of its own (the fixture address plus the name); seed it with /api/dev/seed. */
app.post("/api/dev/fixture-login", async (c) => {
  if (!fixtureModeEnabled(c.env)) return c.json({ error: "not_in_fixture_mode" }, 403);
  const db = c.get("db");
  const email = fixtureAccountEmail(c.env.ALLOWED_GOOGLE_EMAIL || "fixture@example.com", c.req.query("account"));
  if (!email) return c.json({ error: "bad_account" }, 400);
  const userId = await ensureFixtureUser(db, email);
  const token = await createSession(db, userId, "fixture");
  c.header("Set-Cookie", sessionCookie(token, c.env.APP_URL.startsWith("https")));
  return c.json({ ok: true, userId });
});

app.post("/api/dev/seed", requireUser, async (c) => {
  if (!fixtureModeEnabled(c.env)) return c.json({ error: "not_in_fixture_mode" }, 403);
  const result = await seedFixtures(c.get("db"), c.env, c.get("userId"));
  return c.json(result);
});

/**
 * Fixture mode only (Phase 3 Task 11, the e2e journey): today's sent session done on the watch — a COROS strength
 * activity, its watch session from synthetic laps and the scorer's match — so Today offers "Log your session". 404
 * outside fixture mode (it does not exist there); 409 `no_sent_session` without a sent session today.
 */
app.post(
  "/api/dev/watch-session",
  async (c, next) => (fixtureModeEnabled(c.env) ? next() : c.json({ error: "not_found" }, 404)),
  requireUser,
  async (c) => {
    const db = c.get("db");
    const userId = c.get("userId");
    const result = await seedWatchSession(db, userId, await loadPreferences(db, userId));
    if (result.status !== "ok") return c.json({ error: result.status }, 409);
    return c.json(result);
  },
);

/**
 * Fixture mode only (§8 §3, the designed-run journey): the athlete's threshold pace today (`{ secPerKm }` — the COROS
 * read writes it in production), and a workout's queued watch create with the program the lane would write from it
 * (the bytes, never sent). 404 outside fixture mode.
 */
app.post(
  "/api/dev/threshold",
  async (c, next) => (fixtureModeEnabled(c.env) ? next() : c.json({ error: "not_found" }, 404)),
  requireUser,
  async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { secPerKm?: unknown };
    const secPerKm = typeof body.secPerKm === "number" && body.secPerKm >= 120 && body.secPerKm <= 720 ? body.secPerKm : null;
    if (secPerKm === null) return c.json({ error: "bad_threshold" }, 400);
    const db = c.get("db");
    const userId = c.get("userId");
    const prefs = await loadPreferences(db, userId);
    await fixtureThreshold(db, userId, todayInZone(prefs.timezone), secPerKm, new Date().toISOString());
    return c.json({ ok: true });
  },
);
/**
 * Fixture mode only (stream H, the coach-notices journey): last week's review (`{ review }`, its narrative) and a run
 * finished this morning (`{ run: { meters, seconds, zones? } }`), as the cron and a watch import would leave them —
 * what the coach's opening line notices. 404 outside fixture mode; 400 with nothing to seed.
 */
app.post(
  "/api/dev/coach-notices",
  async (c, next) => (fixtureModeEnabled(c.env) ? next() : c.json({ error: "not_found" }, 404)),
  requireUser,
  async (c) => {
    const seed = parseCoachNoticesSeed(await c.req.json().catch(() => ({})));
    if (!seed) return c.json({ error: "nothing_to_seed" }, 400);
    const db = c.get("db");
    const userId = c.get("userId");
    const prefs = await loadPreferences(db, userId);
    const now = new Date();
    return c.json(await seedCoachNotices(db, userId, todayInZone(prefs.timezone, now), now, seed));
  },
);
/**
 * Fixture mode only (training lines, the end-to-end journey): a running plan in two abutting phases ("Base", "Build")
 * and a coach one-off outside both, as the coach's own appliers write them (`seedTrainingLine`). 404 outside fixture mode.
 */
app.post(
  "/api/dev/training-line",
  async (c, next) => (fixtureModeEnabled(c.env) ? next() : c.json({ error: "not_found" }, 404)),
  requireUser,
  async (c) => {
    const db = c.get("db");
    const userId = c.get("userId");
    return c.json(await seedTrainingLine(db, userId, await loadPreferences(db, userId), new Date()));
  },
);
/**
 * Fixture mode only (stream S, the watch-version journey): sessions whose watch holds an earlier version — one ahead a
 * rewrite can reach, one ahead none can, one weeks past and missed (`seedWatchVersions`). 404 outside fixture mode.
 */
app.post(
  "/api/dev/watch-version",
  async (c, next) => (fixtureModeEnabled(c.env) ? next() : c.json({ error: "not_found" }, 404)),
  requireUser,
  async (c) => {
    const db = c.get("db");
    const userId = c.get("userId");
    const prefs = await loadPreferences(db, userId);
    return c.json(await seedWatchVersions(db, userId, todayInZone(prefs.timezone), nowInstant()));
  },
);
app.get(
  "/api/dev/coach-job",
  async (c, next) => (fixtureModeEnabled(c.env) ? next() : c.json({ error: "not_found" }, 404)),
  requireUser,
  async (c) => {
    const job = await fixtureWatchJob(c.get("db"), c.get("userId"), c.req.query("workoutId") ?? "");
    return job ? c.json(job) : c.json({ error: "not_found" }, 404);
  },
);

/**
 * Static assets (the built web app), served by the assets binding. Requests under
 * /assets/ come through here (wrangler's run_worker_first) so that a build file
 * the assets don't hold answers 404, never the app's page: while a deploy rolls
 * out, a new service worker can ask a location still on the old build for a new
 * file, and the page cached under a script's address left the installed app blank
 * until the next deploy (2026-10-08). A 404 fails the worker's install instead,
 * so the old one keeps serving and the next update check tries again.
 */
export const serveAsset: Handler<AppContext> = async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  if (c.req.path.startsWith("/assets/") && (res.headers.get("content-type") ?? "").startsWith("text/html")) {
    return c.text("not found", 404, { "Cache-Control": "no-store" });
  }
  return res;
};

// The desktop bridge was deleted (844aa0ec); a stale poller still asks /api/devices/bridge/jobs/claim — 410 Gone, empty.
export const bridgeGone: Handler<AppContext> = (c) => c.body(null, 410);
app.all("/api/devices/*", bridgeGone);
app.all("*", serveAsset);

/**
 * Every (method, path) the app mounts, middleware included, in mount order — what `native-allowlist.test.ts` holds
 * against the device scope, every method, so a route added later fails that test until it is classified. A function,
 * because every named export of the entry module must be one (entry-exports.test.ts).
 */
export function mountedRoutes(): Array<{ method: string; path: string }> {
  return app.routes.map((r) => ({ method: r.method, path: r.path }));
}

// ── Cron ─────────────────────────────────────────────────────────────────────

/**
 * Every account a cron may work on: all of them except one a restore is
 * replacing (ruling B2) — the file is still arriving into a half-wiped
 * account, and anything written now would win over it. Each writer checks the
 * marker again itself; skipping here just keeps the loop from trying.
 *
 * Never the LifeOS QA account (auth/qa-identity.ts): no cron works on it — no calendar sync, COROS read, garden, coach,
 * reconcile or weekly review, and no run row — so its fixtures stay exactly as seeded until the purge.
 */
async function allUserIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users).where(notQaAccount(users.id));
  const restoring = await accountsRestoring(db);
  return rows.map((r) => r.id).filter((id) => !restoring.has(id));
}

export async function halfHourly(db: Db, env: Env): Promise<void> {
  for (const userId of await allUserIds(db)) {
    const runId = await startSyncRun(db, "calendar_sync", userId);
    try {
      const stats = await syncCalendar(db, env, userId);
      await finishSyncRun(db, runId, "ok", stats as unknown as Record<string, unknown>);
    } catch (e) {
      // Record WHY — 187 consecutive bare errors made the dead Google token
      // undiagnosable from the runs table alone.
      await finishSyncRun(db, runId, "error", { message: String(e).slice(0, 200) });
    }
  }
  // The COROS half — the cloud read, the sleep pull, the backfill chunk — account by account, each account's under
  // its own run row (cron reliability, part 3).
  for (const userId of await allUserIds(db)) {
    await corosHalfHour(db, env, userId);
  }
  // A backfill with no progress for 12h stops saying "queued"/"running" and
  // says so. Before the purges so an earlier throw can't skip it; a broken
  // sweep must be visible, not swallowed.
  await sweepStaleBackfills(db, new Date()).catch((e: unknown) =>
    console.error(`backfill sweep failed: ${e instanceof Error ? e.message : "unknown"}`),
  );
  await purgeExpiredSessions(db);
  await purgeExpiredNativeRows(db);
  await purgeExpiredStates(db);
}

/**
 * One account's COROS half of the half-hourly cron, under its own `coros_read` run row (cron reliability, part 3):
 * the cloud read (spec §3, the forced pull that replaced bridge snapshots: the six-hourly full schedule import, the
 * ingest, the garden's replay, then the coach-read drain), the official-MCP sleep pull (sleep/recovery phase 2,
 * throttled inside — wake-date-keyed data needs at most one pull a night) and the cloud backfill's one 90-day chunk.
 * The calendar's run row used to be the only one, closed before any of this, so an invocation killed here left no
 * trace; this row is opened first and finished last, so a killed one stays `running` and the hourly's stranded-run
 * sweeper closes it like any other. An account with no COROS connection gets no row (each step finds nothing to do by
 * itself); a restore that began meanwhile takes the row away with it (m7), as the hourly's and the weekly's loops do.
 */
async function corosHalfHour(db: Db, env: Env, userId: string): Promise<void> {
  const connections = await db
    .select({ provider: providerConnections.provider, status: providerConnections.status })
    .from(providerConnections)
    .where(
      and(
        eq(providerConnections.userId, userId),
        inArray(providerConnections.provider, ["coros", "coros_mcp"]),
        ne(providerConnections.status, "disconnected"),
      ),
    );
  const runId = connections.length > 0 ? await startSyncRun(db, "coros_read", userId) : null;
  try {
    const prefs = await loadPreferences(db, userId);
    const read = connections.some((c) => c.provider === "coros" && c.status === "connected")
      ? await corosSweepAccount(db, env, userId, prefs)
      : null;
    const sleep = await corosMcpSleepSweep(db, env, async () => prefs.timezone, undefined, userId).catch((e: unknown) => {
      console.error(`coros mcp sleep sweep failed: ${e instanceof Error ? e.message : "unknown"}`);
      return { pulled: 0, outcomes: [] };
    });
    const backfill = await runBackfillChunkCloud(db, env, userId, prefs, undefined, {
      resimMaxDays: SWEEP_REPLAY_MAX_DAYS,
    }).catch(() => ({ ran: false }));
    if (runId === null) return;
    if (await restoreInProgress(db, userId)) await dropSyncRun(db, runId);
    // `sleep`: a pull began (the throttle had passed); `sleepStatus`: what it came to — a pull is not a sync.
    else
      await finishSyncRun(db, runId, "ok", {
        ...(read ?? { read: null }),
        sleep: sleep.pulled > 0,
        sleepStatus: sleep.outcomes[0] ?? null,
        backfill: backfill.ran,
      });
  } catch (e) {
    if (runId !== null) await finishSyncRun(db, runId, "error", { message: String(e).slice(0, 200) });
  }
}

/** The step an hourly run spent its budget on, in its run row's stats (`heavyStep`); null when none had work. */
export type HourlyHeavyStep = "garden" | "coach_read" | "mirror" | "coros_write" | "coach_run" | "doc_backfill";

/** Thrown between steps of a per-user cron loop when a restore began for
 * that account while the loop was working on it (ruling B9). */
class RestoreBegan extends Error {}

/** A run row written into an account a restore began replacing is not the
 * restored account's history (m7): the loop removes its own row. */
async function dropSyncRun(db: Db, runId: string): Promise<void> {
  await db.delete(syncRuns).where(eq(syncRuns.id, runId));
}

export async function hourly(db: Db, env: Env): Promise<void> {
  // FIRST (LifeOS 2b-A review, MINOR 6): research's retention — a run past its window expired, its content deleted a day after
  // pickup or a week after it ended. Two statements for every account, whatever the switch, before anything heavy: an
  // invocation that dies later (a CPU or subrequest ceiling) has still kept retention, and what one never reaches, the next
  // hour's takes (its rules are times, never a window).
  await sweepResearchRuns(db, new Date()).catch((e: unknown) => console.error(`research sweep failed: ${e instanceof Error ? e.name : "unknown"}`));
  await closeStrandedSyncRuns(db).catch(() => undefined);
  await sweepStaleSuppressions(db).catch(() => undefined);
  // Every plan gets its row in the registry (plans with a purpose): a few statements an account, what doesn't fit
  // waits for the next hour, and a failure stops nothing.
  for (const userId of await allUserIds(db)) {
    try {
      const { timezone } = await loadPreferences(db, userId);
      await backfillPlanRegistry(db, userId, todayInZone(timezone), timezone);
    } catch (e) {
      console.error(`plan registry backfill failed: ${e instanceof Error ? e.name : "unknown"}`);
    }
  }
  // A course's start or stop that nobody came back to finish goes on a step (course-plans.ts): before placement, so the hour
  // that clears a start's marker fills its weeks. One read when none is part way, and at most COURSE_FINISHES_PER_PASS steps.
  await finishCoursesPartWay(db).catch((e: unknown) => console.error(`course finishes failed: ${e instanceof Error ? e.name : "unknown"}`));
  // Adaptive programs and courses keep their weeks filled as the days roll on (Phase 2a). FIRST of the per-user work, and
  // cheap: an invocation that dies later on a CPU or subrequest ceiling (the garden, the coach, the COROS
  // writes) has still placed the week (audit 2a-model M8). Its own pass over every program; it skips a
  // restoring account itself, its failure is caught here so every step after it still runs, and the
  // half-hourly calendar sync books what it places.
  await placeSlotsForAllPrograms(db).catch((e: unknown) =>
    console.error(`slot placement failed: ${e instanceof Error ? e.message : "unknown"}`),
  );
  // A course's session due today is written, after placement so a pause has already taken what it takes. Its own pass, a
  // read and at most COURSE_WRITES_PER_PASS writes whatever the accounts: the rest waits for the next run or an open.
  await writeCourseSessionsDue(db).catch((e: unknown) => console.error(`course session writes failed: ${e instanceof Error ? e.name : "unknown"}`));
  // A coach plan that continues drafts its next stretch for a tap (plans with a purpose §4.2; plan-drafts.ts): off unless
  // PLAN_DRAFTS (with the step alarm). Once an ending, one run an account at most; starting it is one step, and its alarm
  // does the rest — the pass never calls the model. Its failure stops nothing after it.
  await draftEndingPlans(db, env).catch((e: unknown) => console.error(`plan drafts failed: ${e instanceof Error ? e.name : "unknown"}`));
  // Coach designer run steps taken in this invocation, across every account (COACH_RUN_SWEEP_MAX).
  let coachRunSteps = 0;
  for (const userId of await allUserIds(db)) {
    // The loop was handed this account before any step ran, and a step (the
    // garden's, a coach read) can take seconds: a restore that began since
    // must stop every step still to come, not only the ones that check the
    // marker themselves — and leave no run row in the account it restores.
    if (await restoreInProgress(db, userId)) continue;
    const runId = await startSyncRun(db, "reconcile", userId);
    const stillOurs = async (): Promise<void> => {
      if (await restoreInProgress(db, userId)) throw new RestoreBegan();
    };
    try {
      const prefs = await loadPreferences(db, userId);
      await stillOurs();
      const rec = await reconcileCompletionStates(db, userId, prefs);
      await stillOurs();
      const garden = await advanceGarden(db, userId, prefs, new Date(), {
        maxWalkDays: CRON_GARDEN_MAX_DAYS,
        maxResimDays: CRON_GARDEN_MAX_DAYS,
      });
      await stillOurs();
      await healLegacySyncState(db, userId);
      await stillOurs();
      // Coach trigger marks are cheap SQL — a fired row waits for the next
      // wake; nothing here thinks (spec §1). Only while the thread coach runs (THREAD_COACH, §8 §6): stepped back, no
      // wake will ever read a mark — its signals are the coach's "needs you" chips, computed when they are read.
      if (threadCoachEnabled(env)) {
        await evaluateTriggers(db, userId, prefs, todayInZone(prefs.timezone), { drafts: planDraftsOn(env) }).catch(() => []);
        await stillOurs();
      }
      await sweepUserProposals(db, userId, prefs.timezone).catch(() => undefined);
      await stillOurs();
      // ONE HEAVY STEP PER ACCOUNT PER INVOCATION (cron reliability, part 2): the garden's walk of more than a
      // day, a coach read, the mirror's record, a COROS write. Right after new activities all three used to land in
      // one invocation — three to seven times a steady one's CPU, on the free plan's 10 ms — and a killed run did none
      // of them, so the next did all three again. Now the rest waits for the next run: nothing is dropped, only deferred.
      let heavyStep: HourlyHeavyStep | null = garden.simulatedDays > 1 ? "garden" : null;
      // Why the drain read nothing, when something held it back — on the run row, never silent (audit C1).
      let coachReadsSkipped: string | null = null;
      // A mirror sweep that threw, on the run row (never silent): its message's first 120 characters.
      let mirrorError: string | null = null;
      if (heavyStep === null) {
        // Perception catch-up: drains reads a dropped waitUntil missed — one a run. The half-hourly sweep drains
        // the backlog after each ingest.
        const reads = await processCoachReads(db, env, userId, prefs, { cap: 1 }).catch(() => null);
        if (reads && reads.attempted > 0) heavyStep = "coach_read";
        coachReadsSkipped = reads?.skipped ?? null;
      }
      await stillOurs();
      if (heavyStep === null) {
        // The coach runs on the watch with the old pace encoding (owner-approved 2026-10-10): one rewrite QUEUED a
        // run, soonest first, until none are left — one read when none are. The write step below executes one job,
        // and that write is this run's heavy step.
        await healOutdatedPaceEncoding(db, userId, prefs).catch((e: unknown) =>
          console.error(`pace heal failed: ${e instanceof Error ? e.message : "unknown"}`),
        );
        await stillOurs();
        // THE WATCH MIRRORS THE PLAN (§3.7, A5): the sweep OR one COROS write, never both — a push measures ≈31–34 of
        // the invocation's 45, the sweep's record ≤15. The sweep's turn when a session is owed or a window session's
        // copy is not current (one read): it makes ONE record and queues its push, which a later run (or the app's
        // drain) executes. A sweep that finds nothing to make spends no turn, so a session it leaves (a push backing off,
        // one too long for the watch) never holds the writes up. A sweep that throws is recorded on the run row and
        // spends no turn either: the write still runs (the cron's invocation has no 45 ceiling to protect), so a sweep
        // failing every hour can never hold the watch's writes up.
        const today = todayInZone(prefs.timezone);
        const mirrored = await mirrorTakesTurn(db, env, userId, prefs, { today, now: nowInstant(), prefs }).catch((e: unknown) => {
          mirrorError = (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 120);
          console.error(`mirror sweep failed: ${mirrorError}`);
          return false;
        });
        if (mirrored) heavyStep = "mirror";
        else {
          await stillOurs();
          // Cloud-direct writes (spec §4): queued watch updates execute here when a cloud connection exists — the
          // Mac is no longer in the loop. One a run; each route that queues one drains it in its own request.
          const jobs = await executeCloudJobs(db, env, userId, prefs, { cap: 1 }).catch(() => null);
          if (jobs && jobs.executed > 0) heavyStep = "coros_write";
        }
      }
      if (coachDesignerEnabled(env)) {
        await stillOurs();
        // The coach designer's runs (Stage 3), never with a model call: a dead step's claim given back and a run past
        // its window expired, every run (cheap SQL); and one step of queued tool calls for a run its client left, only
        // in the slot no other heavy step took and at most COACH_RUN_SWEEP_MAX in the whole invocation.
        const maxSteps = heavyStep === null ? Math.max(0, COACH_RUN_SWEEP_MAX - coachRunSteps) : 0;
        const swept = await sweepCoachRuns(db, env, userId, new Date(), defaultRunDeps(), { maxSteps }).catch((e: unknown) => {
          console.error(`coach run sweep failed: ${e instanceof Error ? e.message : "unknown"}`);
          return null;
        });
        if (swept && swept.stepped > 0) {
          heavyStep = "coach_run";
          coachRunSteps += swept.stepped;
        }
      }
      if (heavyStep === null) {
        await stillOurs();
        // Workout documents a reopened or repaired row lost since the last manual backfill: a few a run
        // (CRON_DOC_BACKFILL_MAX), through the backfill's own converters, in the slot no other heavy step took.
        const docs = await backfillLiveDocs(db, userId, { limit: CRON_DOC_BACKFILL_MAX }).catch((e: unknown) => {
          console.error(`document backfill failed: ${e instanceof Error ? e.name : "unknown"}`);
          return null;
        });
        if (docs && docs.scanned > 0) heavyStep = "doc_backfill";
      }
      await finishSyncRun(db, runId, "ok", {
        ...rec,
        ...garden,
        heavyStep,
        ...(coachReadsSkipped ? { coachReadsSkipped } : {}),
        ...(mirrorError ? { mirrorError } : {}),
      });
    } catch (e) {
      if (e instanceof RestoreBegan) await dropSyncRun(db, runId);
      else await finishSyncRun(db, runId, "error");
    }
  }
}

export async function weekly(db: Db, env: Env): Promise<void> {
  for (const userId of await allUserIds(db)) {
    if (await restoreInProgress(db, userId)) continue;
    const runId = await startSyncRun(db, "weekly_review", userId);
    try {
      const prefs = await loadPreferences(db, userId);
      const today = todayInZone(prefs.timezone);
      const weekStart = addDays(startOfIsoWeek(today), -7);
      const weekEnd = addDays(weekStart, 6);

      const workouts = await db
        .select()
        .from(plannedWorkouts)
        .where(
          and(
            eq(plannedWorkouts.userId, userId),
            gte(plannedWorkouts.effectiveDate, weekStart),
            lte(plannedWorkouts.effectiveDate, weekEnd),
            isNull(plannedWorkouts.archivedAt),
          ),
        );
      // Scoped by this week's workout ids (chunked: an `inArray` binds one
      // variable per id and D1 caps a statement at ~100) rather than a full
      // unscoped scan of every match ever made for every user — the same
      // pattern the insights route uses. computeWeeklyFacts's adherence,
      // completed, and moved counts all flow from `workouts` itself, so this
      // is surfaced only in the sync-run stats below, not fed into facts.
      const matchChunks = await Promise.all(
        chunkIds(workouts.map((w) => w.id)).map((ids) =>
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
      );
      const matches = matchChunks.flat();
      // Every run in the week counts toward the review — not just the ones
      // the matcher happened to link to a planned workout. Filtering to
      // matched-only activities silently dropped unplanned/bonus runs from
      // the weekly totals, which is exactly the kind of undercount a runner
      // would notice and stop trusting.
      const localDate = (a: { startTimeLocal: string | null; startTime: string }): string =>
        (a.startTimeLocal ?? a.startTime).slice(0, 10);
      // All three disciplines, not runs only: a week with two lifts and a
      // yoga session and no runs is a real training week, and a review that
      // called it empty would be wrong. And hikes (the owner, 2026-10-23): a
      // 3.6 h hike was left out of the week's totals.
      const acts = (
        await db.select().from(activities).where(eq(activities.userId, userId))
      ).filter(
        (a) =>
          WEEKLY_REVIEW_SPORTS.includes(a.sport) &&
          localDate(a) >= weekStart &&
          localDate(a) <= weekEnd,
      );
      const events = await db
        .select()
        .from(gardenEvents)
        .where(
          and(
            eq(gardenEvents.userId, userId),
            gte(gardenEvents.date, weekStart),
            lte(gardenEvents.date, weekEnd),
          ),
        );

      const facts = computeWeeklyFacts({
        range: { start: weekStart, end: weekEnd },
        workouts: workouts.map((w) => ({ ...w, sourceProvider: "coros", stages: [] })) as never,
        activities: acts as never,
        garden: {
          plantsAdded: events.filter((e) => e.kind === "plant_added").length,
          wildlife: events.filter((e) => e.kind === "wildlife_arrived").length,
        },
      });

      // A restore that began while this week's facts were gathered wins
      // (B9); generateWeeklyReview checks again before it writes.
      if (await restoreInProgress(db, userId)) {
        await dropSyncRun(db, runId);
        continue;
      }
      const result = await generateWeeklyReview(
        db,
        env,
        userId,
        { weekStart, facts: facts as unknown as Record<string, unknown>, units: prefs.units },
        prefs.aiEnabled && env.AI_DEFAULT_ENABLED !== "0",
      );
      await finishSyncRun(db, runId, "ok", {
        narrative: !!result.narrative,
        reason: result.reason,
        activityCount: acts.length,
        matchedActivityCount: matches.length,
      });
    } catch {
      await finishSyncRun(db, runId, "error");
    }
  }
}

/** The coach's run stepper (a Durable Object class: a function, so it may be an entry export — wrangler.toml binds it as
 * COACH_RUN_STEPPER). Its alarm runs a coach designer's steps while `COACH_STEP_ALARM` is on. */
export { CoachRunStepper } from "./services/coach-run-stepper.js";

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    if (stagingEnabled(env)) installStagingGuard();
    return app.fetch(req, env, ctx);
  },
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (stagingEnabled(env)) return;
    const db = makeDb(env.DB);
    switch (event.cron) {
      case "*/30 * * * *":
        ctx.waitUntil(halfHourly(db, env));
        break;
      case "15 * * * *":
        ctx.waitUntil(hourly(db, env));
        break;
      case "0 20 * * MON":
        ctx.waitUntil(weekly(db, env));
        break;
      default:
        ctx.waitUntil(hourly(db, env));
    }
  },
};
