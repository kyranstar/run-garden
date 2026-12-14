/**
 * Cloud read-now (cloud-direct spec §3): one COROS pull ingests activities
 * end-to-end; racing calls share one pull; the 90s freshness window makes
 * repeats free; errors surface honestly and never throw into callers.
 */
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { schema } from "@rg/database";
import { addDays, newId, nowInstant, todayInZone } from "@rg/domain";
import { localDateToCorosDay } from "@rg/providers";
import { connectCoros } from "../src/services/coros-connection.js";
import { corosReadNow, READ_FRESHNESS_MS } from "../src/services/coros-read.js";
import { applyMove } from "../src/services/jobs.js";
import { openIntentFor } from "../src/services/sync-intents.js";
import type { Env } from "../src/env.js";
import type { Db } from "../src/services/db.js";
import { makeTestDb, makeTestUser } from "./helpers.js";

const TEST_KEY = Buffer.alloc(32, 7).toString("base64");

function makeEnv(): Env {
  return {
    DB: {} as unknown as Env["DB"],
    ASSETS: {} as unknown as Env["ASSETS"],
    APP_URL: "https://app.test",
    FIXTURE_MODE: "0",
    AI_DEFAULT_ENABLED: "1",
    SESSION_SECRET: "s",
    TOKEN_ENCRYPTION_KEY: TEST_KEY,
    ALLOWED_GOOGLE_EMAIL: "runner@example.com",
    GOOGLE_CLIENT_ID: "c",
    GOOGLE_CLIENT_SECRET: "c",
  } as Env;
}

const PWD_MD5 = "5f4dcc3b5aa765d61d8327deb882cf99";

/** A COROS cloud in one function: login, schedule, activities, detail,
 * day metrics, dashboard, and the public locale bundle. Counts calls. */
function fakeCoros(today: string) {
  const counts: Record<string, number> = {};
  const bump = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);
  const activityDay = localDateToCorosDay(addDays(today, -1));
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("static.coros.com/locale")) {
      bump("locale");
      return new Response('window.en_US = {"T1004": "Push-ups"};', { status: 200 });
    }
    if (url.endsWith("/account/login")) {
      bump("login");
      return json({ result: "0000", data: { accessToken: "tok", userId: "u1" } });
    }
    if (url.includes("/training/schedule/query")) {
      bump("schedule");
      return json({ result: "0000", data: { plan: null, scheduleList: [] } });
    }
    if (url.includes("/activity/query")) {
      bump("activityList");
      return json({
        result: "0000",
        data: {
          totalPage: 1,
          dataList: [
            {
              labelId: "act-cloud-1",
              sportType: 100,
              name: "Evening Run",
              date: Number(activityDay),
              startTime: Math.floor(Date.parse(`${addDays(today, -1)}T17:30:00Z`) / 1000),
              endTime: Math.floor(Date.parse(`${addDays(today, -1)}T18:20:00Z`) / 1000),
              distance: 8500,
              totalTime: 3000,
              workoutTime: 2950,
              trainingLoad: 95,
              avgHr: 152,
            },
          ],
        },
      });
    }
    if (url.includes("/activity/detail/query") || url.includes("/activity/query/detail")) {
      bump("detail");
      // Detail-grade payload (centisecond units + a zone) so the stored row
      // doesn't look list-grade — otherwise the self-heal re-fetches detail
      // on every pull, which is exactly what the skip test must NOT see.
      return json({
        result: "0000",
        data: {
          summary: { workoutTime: 293_500, totalTime: 305_000, avgCadence: 172 },
          zoneList: [
            { zoneType: 3, zoneItemList: [{ leftScope: 120, rightScope: 150, second: 1800 }] },
          ],
          lapList: [],
        },
      });
    }
    if (url.includes("dayDetail") || url.includes("analyse")) {
      bump("dayDetail");
      return json({ result: "0000", data: { dayList: [{ happenDay: Number(activityDay), rhr: 48 }] } });
    }
    if (url.includes("/dashboard/query")) {
      bump("dashboard");
      return json({ result: "0000", data: { summaryInfo: { rhr: 48, recoveryPct: 77 } } });
    }
    bump(`other:${new URL(url).pathname}`);
    return json({ result: "0000", data: {} });
  }) as typeof fetch;
  return { fetchImpl, counts };
}

async function setup() {
  const db = makeTestDb();
  const { userId, prefs } = await makeTestUser(db);
  const today = todayInZone(prefs.timezone);
  const coros = fakeCoros(today);
  const res = await connectCoros(db, makeEnv(), userId, { email: "a@b.c", pwdMd5: PWD_MD5, region: "us" }, coros.fetchImpl);
  expect(res.status).toBe("connected");
  return { db, userId, prefs, today, coros };
}

async function markSynced(db: Db, userId: string, agoMs: number) {
  await db
    .update(schema.providerConnections)
    .set({ lastSyncAt: new Date(Date.now() - agoMs).toISOString() })
    .where(and(eq(schema.providerConnections.userId, userId), eq(schema.providerConnections.provider, "coros")));
}

describe("corosReadNow", () => {

  // Review 2026-12-14, card 1: a move the read left without a write (an import's app_wins, or a move made while writes
  // were off or the sign-in had lapsed) gets its job from the read itself. Nothing else calls emitPendingWork now that
  // the desktop bridge's sync route is gone, so before this the move never reached COROS.
  async function openMoveWithNoJob(db: Db, userId: string, today: string, offset = 2) {
    const workoutId = newId();
    const date = addDays(today, offset);
    await db.insert(schema.plannedWorkouts).values({
      id: workoutId,
      userId,
      planId: "p",
      sourceWorkoutId: `4738:${workoutId.slice(0, 4)}`,
      title: "Threshold 5x5",
      category: "quality",
      sport: "run",
      originalPlanDate: date,
      lastVerifiedCorosDate: date,
      effectiveDate: date,
      effectiveTime: "07:00",
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 3600,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    const outcome = await applyMove(db, { userId, workoutId, toDate: addDays(today, offset + 1), toTime: "07:00", source: "app", corosWritesEnabled: false });
    expect(outcome.jobId).toBeUndefined();
    expect(await openIntentFor(db, userId, workoutId, "move")).not.toBeNull();
    return workoutId;
  }

  it("SYNC GAP: a read with writes on gives an open move with no job its write", async () => {
    const { db, userId, prefs, today, coros } = await setup();
    const workoutId = await openMoveWithNoJob(db, userId, today);
    const res = await corosReadNow(db, makeEnv(), userId, { ...prefs, corosWritesEnabled: true }, { fetchImpl: coros.fetchImpl });
    expect(res.status).toBe("ok");
    const jobs = await db.select().from(schema.corosWriteJobs).where(eq(schema.corosWriteJobs.workoutId, workoutId));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.status).toBe("queued");
    expect(jobs[0]!.destinationDate).toBe(addDays(today, 3));
  });

  it("SYNC GAP: a move to a day already past is closed, never sent to the watch", async () => {
    const { db, userId, prefs, today, coros } = await setup();
    const workoutId = await openMoveWithNoJob(db, userId, today, -4);
    await corosReadNow(db, makeEnv(), userId, { ...prefs, corosWritesEnabled: true }, { fetchImpl: coros.fetchImpl });
    const jobs = await db.select().from(schema.corosWriteJobs).where(eq(schema.corosWriteJobs.workoutId, workoutId));
    expect(jobs).toHaveLength(0);
    expect(await openIntentFor(db, userId, workoutId, "move")).toBeNull();
  });

  it("SYNC GAP: a read with writes off queues nothing", async () => {
    const { db, userId, prefs, today, coros } = await setup();
    const workoutId = await openMoveWithNoJob(db, userId, today);
    await corosReadNow(db, makeEnv(), userId, { ...prefs, corosWritesEnabled: false }, { fetchImpl: coros.fetchImpl });
    const jobs = await db.select().from(schema.corosWriteJobs).where(eq(schema.corosWriteJobs.workoutId, workoutId));
    expect(jobs).toHaveLength(0);
  });
  it("pulls, ingests the new activity, and stamps the sync", async () => {
    const { db, userId, prefs, coros } = await setup();
    const res = await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    expect(res.status).toBe("ok");
    expect(res.ingested).toBe(1);
    const acts = await db.select().from(schema.activities).where(eq(schema.activities.userId, userId));
    expect(acts).toHaveLength(1);
    expect(acts[0]!.sport).toBe("run");
    const reads = await db.select().from(schema.coachReads).where(eq(schema.coachReads.userId, userId));
    expect(reads).toHaveLength(1); // ambient read enqueued for the fresh activity
    const [conn] = await db
      .select()
      .from(schema.providerConnections)
      .where(eq(schema.providerConnections.userId, userId));
    expect(conn!.lastSyncAt).not.toBeNull();
  });

  it("stamps dashboard recovery onto the latest health day despite future rangeEnds (audit T1)", async () => {
    // read-now ranges always end in the future (schedule-ahead / full-schedule
    // reads); the latest COROS health day here lags to yesterday. Both were
    // true in prod, where the old rangeEnd-equality guard left recovery_score
    // NULL on all 73 daily_health rows.
    const { db, userId, prefs, today, coros } = await setup();
    const res = await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    expect(res.status).toBe("ok");
    const rows = await db.select().from(schema.dailyHealth).where(eq(schema.dailyHealth.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.date).toBe(addDays(today, -1));
    expect(rows[0]!.recoveryScore).toBe(77); // the fakeCoros dashboard value
  });

  it("is fresh within the 90s window and pulls again after it", async () => {
    const { db, userId, prefs, coros } = await setup();
    await markSynced(db, userId, 5_000);
    const fresh = await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    expect(fresh.status).toBe("fresh");
    expect(coros.counts.activityList ?? 0).toBe(0);

    await markSynced(db, userId, READ_FRESHNESS_MS + 1_000);
    const again = await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    expect(again.status).toBe("ok");
    expect(coros.counts.activityList).toBe(1);
  });

  it("EXACTLY-ONCE: concurrent read-nows share one pull", async () => {
    const { db, userId, prefs, coros } = await setup();
    const [a, b] = await Promise.all([
      corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl }),
      corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl }),
    ]);
    expect([a.status, b.status].sort()).toEqual(["busy", "ok"]);
    expect(coros.counts.activityList).toBe(1);
  });

  it("skips detail calls for already-ingested activities", async () => {
    const { db, userId, prefs, coros } = await setup();
    await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    const detailsAfterFirst = coros.counts.detail ?? 0;
    await markSynced(db, userId, READ_FRESHNESS_MS + 1_000);
    await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    expect(coros.counts.detail ?? 0).toBe(detailsAfterFirst); // no re-detail for the same labelId
  });

  it("SELF-HEAL: a seen row with list-grade telemetry gets its detail re-fetched once", async () => {
    const { db, userId, prefs, coros } = await setup();
    await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    const detailsAfterFirst = coros.counts.detail ?? 0;
    // Wound the row the way the 2026-08-12 incident did: telemetry reduced
    // to the one list-derived key.
    await db.update(schema.activities).set({ telemetry: { deviceTempC: 21 } as never });
    await markSynced(db, userId, READ_FRESHNESS_MS + 1_000);
    await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    expect(coros.counts.detail ?? 0).toBeGreaterThan(detailsAfterFirst);
    const healed = (await db.select().from(schema.activities))[0]!;
    expect((healed.telemetry as Record<string, unknown>).hrZones).toBeTruthy();
    // Third pull: healed row is detail-grade again — no more re-fetching.
    const detailsAfterHeal = coros.counts.detail ?? 0;
    await markSynced(db, userId, READ_FRESHNESS_MS + 1_000);
    await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    expect(coros.counts.detail ?? 0).toBe(detailsAfterHeal);
  });

  // Audit C3: at 10-18 12:30Z "D1_ERROR: Network connection lost" was stamped `api_error` on the COROS connection and
  // the read recorded `coros_unreachable` — our storage failing, reported as COROS's outage.
  it("a storage failure after the wire calls is our own: storage_error, and the COROS connection stays healthy", async () => {
    let armed = false;
    const db = makeTestDb({
      onStatement: (sql) => {
        if (armed && /^insert into "activities"/.test(sql)) throw new Error("D1_ERROR: Network connection lost.");
      },
    });
    const { userId, prefs } = await makeTestUser(db);
    const coros = fakeCoros(todayInZone(prefs.timezone));
    expect((await connectCoros(db, makeEnv(), userId, { email: "a@b.c", pwdMd5: PWD_MD5, region: "us" }, coros.fetchImpl)).status).toBe("connected");
    await markSynced(db, userId, READ_FRESHNESS_MS + 1_000);
    armed = true;
    const res = await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl });
    armed = false;
    expect(res.status).toBe("storage_error");
    const [conn] = await db
      .select()
      .from(schema.providerConnections)
      .where(and(eq(schema.providerConnections.userId, userId), eq(schema.providerConnections.provider, "coros")));
    expect(conn).toMatchObject({ status: "connected", lastErrorCategory: null });
    // …and the next read goes ahead as usual.
    expect((await corosReadNow(db, makeEnv(), userId, prefs, { fetchImpl: coros.fetchImpl, force: true })).status).toBe("ok");
  });

  it("not connected → not_connected; network failure → coros_unreachable", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    expect((await corosReadNow(db, makeEnv(), userId, prefs)).status).toBe("not_connected");

    const { db: db2, userId: u2, prefs: p2 } = await setup();
    const dead = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    await markSynced(db2, u2, READ_FRESHNESS_MS + 1_000);
    const res = await corosReadNow(db2, makeEnv(), u2, p2, { fetchImpl: dead });
    expect(res.status).toBe("coros_unreachable");
  });
});
