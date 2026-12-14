/**
 * `GET /api/wrapped?year=YYYY` (Run Garden Wrapped): the year's rows read once and folded by `computeWrapped`.
 *
 *  - no year reads the one in season: December this year so far, January last year; out of season the last whole year;
 *  - a year not begun, or not a year, is refused;
 *  - a session's planned category decides its kind, and a race is a race by its plan;
 *  - one physical session's sets count once (the athlete's record over the watch's copy), summed per move;
 *  - the garden, the coach and the saves come through for the window only;
 *  - the athlete's own rows only, within WRAPPED_STATEMENTS statements.
 *
 * Synthetic data only. The clock is pinned to 8 December 2026, midday in the athlete's zone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema } from "@rg/database";
import { newId, type GardenEventKind, type WrappedDto } from "@rg/domain";
import type { Db } from "../src/services/db.js";
import type { Env } from "../src/env.js";
import { createSession, SESSION_COOKIE } from "../src/auth/sessions.js";
import { wrappedRoutes } from "../src/routes/wrapped.js";
import { WRAPPED_STATEMENTS } from "../src/services/wrapped.js";
import { makeTestDb, makeTestUser, mountRoutes } from "./helpers.js";

const T0 = "2026-01-01T12:00:00.000Z";
const ENV = { DB: {} as Env["DB"], ASSETS: {} as Env["ASSETS"], APP_URL: "https://app.test", SESSION_SECRET: "s", AI_DEFAULT_ENABLED: "0" } as Env;

let db: Db;
let statements = 0;
let userId: string;
let otherId: string;
let cookie: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-12-08T20:00:00Z");
  statements = 0;
  db = makeTestDb({ boundVariableCap: 100, onStatement: () => (statements += 1) });
  const user = await makeTestUser(db, { timezone: "America/Los_Angeles" });
  userId = user.userId;
  otherId = (await makeTestUser(db)).userId;
  cookie = `${SESSION_COOKIE}=${await createSession(db, userId, "test")}`;
});

afterEach(() => {
  vi.useRealTimers();
});

async function get(query = "", as: string | null = cookie) {
  const app = mountRoutes(db, "/api/wrapped", wrappedRoutes);
  statements = 0;
  const res = await app.request(`/api/wrapped${query}`, { headers: as ? { Cookie: as } : {} }, ENV);
  return { status: res.status, body: (await res.json().catch(() => null)) as WrappedDto & { error?: string }, cost: statements };
}

async function activity(
  localStart: string,
  o: Partial<typeof schema.activities.$inferInsert> & { telemetry?: Record<string, number> } = {},
): Promise<string> {
  const id = newId();
  await db.insert(schema.activities).values({
    id,
    userId,
    corosActivityId: id,
    startTime: `${localStart}:00.000Z`,
    startTimeLocal: `${localStart}:00`,
    sport: "run",
    durationSeconds: 1800,
    distanceMeters: 5000,
    createdAt: T0,
    updatedAt: T0,
    ...o,
  });
  return id;
}

async function planned(activityId: string, date: string, category: string, title: string) {
  const id = newId();
  await db.insert(schema.plannedWorkouts).values({
    id,
    userId,
    planId: "p",
    sourceWorkoutId: `x:${id}`,
    title,
    category,
    sport: "run",
    originalPlanDate: date,
    lastVerifiedCorosDate: date,
    effectiveDate: date,
    effectiveTime: "07:00",
    completionState: "completed",
    sourceContentFingerprint: "fp",
    calendarBlockDurationSeconds: 3600,
    createdAt: T0,
    updatedAt: T0,
  });
  await db.insert(schema.workoutCompletionMatches).values({ id: newId(), workoutId: id, activityId, confidence: 1, method: "manual", matchedAt: T0 });
}

async function performed(date: string, sets: Array<{ ex: string; reps: number; kg?: number }>, o: { source?: string; activityId?: string; moves?: string[] } = {}) {
  const id = newId();
  await db.insert(schema.performedSessions).values({
    id,
    userId,
    source: o.source ?? "app",
    sourceRef: o.source === "watch" ? `w-${id}` : null,
    activityId: o.activityId ?? null,
    localDate: date,
    seconds: 1800,
    movesDone: (o.moves ?? []).map((exerciseId) => ({ exerciseId, seconds: 60 })),
    payloadHash: "h",
    createdAt: o.source === "watch" ? "2026-01-01T00:00:00.000Z" : T0,
    updatedAt: T0,
  });
  let i = 0;
  for (const s of sets) {
    await db.insert(schema.performedSets).values({
      id: newId(),
      performedSessionId: id,
      entryIndex: i++,
      exerciseId: s.ex,
      setIndex: 0,
      reps: s.reps,
      loadKg: s.kg ?? null,
      loadValue: s.kg ?? null,
      loadUnit: s.kg ? "kg" : null,
      done: true,
    });
  }
}

describe("GET /api/wrapped", () => {
  it("is signed in only", async () => {
    expect((await get("", null)).status).toBe(401);
  });

  it("reads the year in season with no year, and refuses a year not begun or not a year", async () => {
    await activity("2026-03-01T07:00");
    const now = await get();
    expect(now.status).toBe(200);
    expect(now.body).toMatchObject({ year: 2026, from: "2026-01-01", to: "2026-12-08", partial: true, empty: false });
    expect((await get("?year=2025")).body).toMatchObject({ year: 2025, to: "2025-12-31", partial: false, empty: true });
    expect((await get("?year=2027")).status).toBe(400);
    expect((await get("?year=twenty")).body.error).toBe("bad_year");
  });

  it("out of season, no year reads the last whole year", async () => {
    vi.setSystemTime("2026-06-15T20:00:00Z");
    expect((await get()).body).toMatchObject({ year: 2025, partial: false });
  });

  it("folds the year's sessions: kinds by their plan, races, telemetry, the window's edges", async () => {
    await activity("2025-12-31T23:30"); // last year, by its local date
    const long = await activity("2026-04-12T08:00", { distanceMeters: 21097, durationSeconds: 6900, avgHeartRate: 150, telemetry: { avgCadenceSpm: 172, bestKmSecPerKm: 255, weatherTempC: 9.5, feelRating: 4 } });
    await planned(long, "2026-04-12", "race", "Spring half");
    const yoga = await activity("2026-04-13T19:00", { distanceMeters: null, durationSeconds: 1200 });
    await planned(yoga, "2026-04-13", "yoga", "Evening flow");
    await activity("2026-07-04T06:15", { sport: "hike", durationSeconds: 10800, distanceMeters: 14000, elevationGainMeters: 900, telemetry: { weatherTempC: 28, windKph: 22 } });
    await activity("2026-12-09T07:00"); // after today

    const { body } = await get();
    expect(body.totals.sessions).toBe(3);
    expect(body.totals.byKind.run.sessions).toBe(1);
    expect(body.totals.byKind.yoga.sessions).toBe(1);
    expect(body.totals.byKind.adventure.sessions).toBe(1);
    expect(body.races).toEqual([{ date: "2026-04-12", title: "Spring half", meters: 21097, seconds: 6900 }]);
    expect(body.records.longestRun).toEqual({ date: "2026-04-12", meters: 21097, seconds: 6900 });
    expect(body.records.fastestKm).toEqual({ date: "2026-04-12", secPerKm: 255 });
    expect(body.records.biggestClimb).toEqual({ date: "2026-07-04", meters: 900, label: "Hike" });
    expect(body.weather?.coldest).toEqual({ date: "2026-04-12", tempC: 9.5, label: "Run" });
    expect(body.weather?.windiest).toEqual({ date: "2026-07-04", kph: 22, label: "Hike" });
    expect(body.body.heartbeats).toBe(150 * 115);
    expect(body.body.steps).toBe(172 * 115);
    expect(body.body.feel).toEqual({ avg: 4, count: 1 });
    expect(body.starts).toEqual([
      { minute: 480, kind: "run" },
      { minute: 1140, kind: "yoga" },
      { minute: 375, kind: "adventure" },
    ]);
    expect(body.firstSession).toEqual({ date: "2026-04-12", sport: "run", label: "Run", minute: 480 });
  });

  it("counts one physical session's sets once, summed per move, by the moves' names", async () => {
    const lift = await activity("2026-05-05T18:00", { sport: "strength", distanceMeters: null });
    // The app's record and the watch's copy of the same lift: the app's wins.
    await performed("2026-05-05", [{ ex: "gobletSquat", reps: 10, kg: 20 }, { ex: "gobletSquat", reps: 8, kg: 24 }], { activityId: lift, moves: ["deadBug"] });
    await performed("2026-05-05", [{ ex: "gobletSquat", reps: 50, kg: 100 }], { activityId: lift, source: "watch" });
    // A session the app played with no activity counts too.
    await performed("2026-05-07", [{ ex: "pushup", reps: 12 }], { moves: ["deadBug"] });
    // Last year's does not.
    await performed("2025-05-07", [{ ex: "pushup", reps: 100 }]);

    const { body } = await get();
    expect(body.strength).toMatchObject({ sessions: 2, sets: 3, reps: 30, kg: 10 * 20 + 8 * 24 });
    expect(body.strength?.topMoves[0]).toEqual({ name: "Goblet squat", sets: 2, reps: 18, kg: 392 });
    expect(body.moves?.distinct).toBe(3);
    expect(body.moves?.top[0]).toEqual({ name: "Dead bug", sessions: 2 });
  });

  it("brings the garden, the coach and the saves for the window only", async () => {
    await activity("2026-02-01T07:00");
    const ev = (kind: GardenEventKind, date: string, seq: number, o: Partial<typeof schema.gardenEvents.$inferInsert> = {}) =>
      db.insert(schema.gardenEvents).values({ id: newId(), userId, kind, date, seq, simulationVersion: 1, createdAt: T0, ...o });
    // The event log is no ledger of plants: a stray `plant_added` changes no count.
    await ev("plant_added", "2026-03-01", 1);
    await seedGarden();
    await ev("wildlife_arrived", "2026-03-03", 2, { wildlifeId: "bees" });
    await ev("wildlife_arrived", "2026-05-03", 2, { wildlifeId: "bees" });
    await ev("wildlife_arrived", "2025-05-03", 2, { wildlifeId: "frogs" });
    await db.insert(schema.gardenUnlocks).values([
      { id: newId(), userId, speciesId: "poppy", unlockedOn: "2025-06-01" },
      { id: newId(), userId, speciesId: "maple", unlockedOn: "2026-06-01" },
    ]);
    await db.insert(schema.gardenVisitors).values([
      { id: `${userId}:heron`, userId, kind: "heron", count: 2, firstSeen: "2026-04-01", lastSeen: "2026-05-01" },
      { id: `${userId}:deer`, userId, kind: "deer", count: 5, firstSeen: "2025-04-01", lastSeen: "2026-02-01" },
      { id: `${userId}:owl`, userId, kind: "owl", count: 1, firstSeen: "2025-04-01", lastSeen: "2025-05-01" },
    ]);
    const msg = (role: string, at: string) => db.insert(schema.coachMessages).values({ id: newId(), userId, role, body: "…", refs: {}, at });
    await msg("user", "2026-03-01T10:00:00.000Z");
    await msg("user", "2026-03-01T11:00:00.000Z");
    await msg("user", "2026-04-01T11:00:00.000Z");
    await msg("coach", "2026-03-01T10:01:00.000Z");
    await msg("receipt", "2026-03-01T10:02:00.000Z");
    await msg("user", "2025-03-01T10:00:00.000Z");
    await db.insert(schema.personalMoves).values([
      { id: newId(), userId, status: "active", record: {}, createdAt: "2026-10-27T10:00:00.000Z", updatedAt: T0 },
      { id: newId(), userId, status: "pending", record: {}, createdAt: "2026-10-27T10:00:00.000Z", updatedAt: T0 },
    ]);
    // Someone else's garden is not this one.
    await db.insert(schema.gardenUnlocks).values({ id: newId(), userId: otherId, speciesId: "birch", unlockedOn: "2026-06-01" });

    const { body } = await get();
    expect(body.garden.unlocked.map((u) => u.speciesId)).toEqual(SPECIES_UNLOCKED_2026);
    // Living at the start: the last checkpoint before 1 January (one living, one dead). Now: the live projection.
    expect(body.garden).toMatchObject({ planted: 2, plantsAtStart: 1, plantsNow: 3 });
    expect(body.garden.wildlife).toEqual([{ kind: "bees", date: "2026-03-03" }]);
    expect(body.garden.visitors).toEqual([
      { kind: "deer", first: false },
      { kind: "heron", first: true },
    ]);
    expect(body.coach).toEqual({ yours: 3, coach: 1, busiest: { date: "2026-03-01", count: 2 } });
    expect(body.saves).toEqual({ moves: 1 });
  });

  it("counts a finished year's plants from its last checkpoint, not from the garden as it is now", async () => {
    await activity("2025-06-01T07:00");
    await seedGarden();
    const { status, body } = await get("?year=2025");
    expect(status).toBe(200);
    // 2025 began before the garden did; it ended with the 29 December checkpoint (one living, one dead), both planted in 2025.
    expect(body.garden).toMatchObject({ plantsAtStart: 0, plantsNow: 1, planted: 2 });
  });

  it("a year with nothing in it is empty, and says nothing it cannot back", async () => {
    const { body } = await get();
    expect(body.empty).toBe(true);
    expect(body.coach).toBeNull();
    expect(body.saves).toBeNull();
    expect(body.strength).toBeNull();
    expect(body.heart).toBeNull();
  });

  it("stays within its statements however busy the year", async () => {
    for (let d = 1; d <= 28; d++) {
      const date = `2026-02-${String(d).padStart(2, "0")}`;
      const id = await activity(`${date}T07:00`, { sport: d % 2 ? "run" : "strength" });
      await performed(date, [{ ex: "gobletSquat", reps: 10, kg: 20 }, { ex: "pushup", reps: 10 }], { activityId: id, moves: ["deadBug"] });
    }
    const { status, cost } = await get();
    expect(status).toBe(200);
    // The session's own statement, then the reads.
    expect(cost).toBeLessThanOrEqual(WRAPPED_STATEMENTS + 1);
  });
});

/** Only 2026's unlock, only this athlete's. */
const SPECIES_UNLOCKED_2026 = ["maple"];

/**
 * A garden begun in November 2025: weekly checkpoints (the last of 2025 holds one living plant and one dead), and the saved
 * garden now holding three living plants (two planted in 2026) and the dead one. Someone else's garden beside it.
 */
async function seedGarden() {
  const plant = (id: string, plantedAt: string, state = "thriving") => ({ id, speciesId: "birch", category: "tree", plantedAt, state });
  const snap = (date: string, plants: ReturnType<typeof plant>[], who = userId) =>
    db.insert(schema.gardenSnapshots).values({ id: `${who}:${date}`, userId: who, date, snapshot: { plants }, simulationVersion: 1, createdAt: T0 });
  await snap("2025-11-03", [plant("a", "2025-11-01"), plant("b", "2025-11-02"), plant("x", "2025-11-02")]);
  await snap("2025-12-29", [plant("a", "2025-11-01"), plant("b", "2025-11-02", "dead")]);
  await snap("2026-12-07", [plant("a", "2025-11-01"), plant("b", "2025-11-02", "dead"), plant("c", "2026-03-01")]);
  await snap("2025-12-29", [plant("z", "2025-01-01"), plant("y", "2025-01-01")], otherId);
  // The garden as it is now: its saved snapshot (what the year running counts; `garden_plants` is no longer written).
  const now = (plants: ReturnType<typeof plant>[], who = userId) =>
    db.insert(schema.gardenState).values({ userId: who, snapshot: { plants }, simulationVersion: 1, lastSimulatedDate: "2026-12-13", updatedAt: T0 });
  await now([plant("a", "2025-11-01"), plant("b", "2025-11-02", "dead"), plant("c", "2026-03-01", "thirsty"), plant("d", "2026-03-02")]);
  await now([plant("z", "2026-01-05")], otherId);
}
