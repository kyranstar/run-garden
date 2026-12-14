/**
 * THE GARDEN'S DAYS, BUILT A RANGE AT A TIME (perf/range-built-garden).
 *
 * `buildDayInput` read about eleven statements a day (more on a day with completed slots: two a slot), so every walk —
 * the hourly's, a request's, a version rebuild's — cost its days times eleven, and the caps on how far one invocation
 * may walk were set by it. `loadDayInputs` reads each source table once for a whole range and builds every day of it in
 * memory. It must build exactly what the per-day build built: these prove it against that build as it stood
 * (garden-day-input-reference.ts), on a realistic account and on a history built to trip every ordering and window the
 * per-day reads had; the suites with their own seeded histories prove it on theirs (garden-app-sessions, garden-sanction,
 * garden-unseen-match, garden-day-input, session-guard). And they pin what a range costs.
 */
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@rg/database";
import { addDays, todayInZone, type LocalDate } from "@rg/domain";
import type { Db } from "../src/services/db.js";
import { loadDayInputs, MISS_ONCE_FROM } from "../src/services/garden-sync.js";
import { referenceDayInput } from "./garden-day-input-reference.js";
import { proveRangeBuild } from "./garden-range-proof.js";
import { cloneTestDb, makeTestDb, makeTestUser } from "./helpers.js";
import { seedRealisticAccount } from "./realistic-account.js";

vi.setConfig({ testTimeout: 120_000 });

const { activities, dailyHealth, gardenDayInputs, plannedWorkouts, trainingPlans, workoutCompletionMatches } = schema;
const STAMP = "2026-01-01T00:00:00.000Z";

describe("on a realistic account", () => {
  it("every day of its garden, as a read and as the walk builds it, is the per-day build's, byte for byte", async () => {
    const db = makeTestDb({ boundVariableCap: 100 });
    const acct = await seedRealisticAccount(db, { newActivities: false });
    const [first] = await db
      .select({ date: gardenDayInputs.date })
      .from(gardenDayInputs)
      .where(eq(gardenDayInputs.userId, acct.userId))
      .orderBy(gardenDayInputs.date)
      .limit(1);
    const today = todayInZone(acct.prefs.timezone);
    const proof = await proveRangeBuild(db, acct.userId, acct.prefs, first!.date, addDays(today, -1), { readFrom: first!.date });
    // Not a vacuous history: it crosses the miss-once gate and has every kind of day.
    expect(first!.date < MISS_ONCE_FROM && today > MISS_ONCE_FROM).toBe(true);
    const count = (f: (d: (typeof proof.reference)[number]) => boolean) => proof.reference.filter(f).length;
    expect(proof.builtDays).toBeGreaterThan(100);
    expect(count((d) => d.completedRuns.some((r) => !r.unplanned))).toBeGreaterThan(20);
    expect(count((d) => d.completedRuns.some((r) => r.unplanned))).toBeGreaterThan(20);
    expect(count((d) => d.weekAdherence !== undefined)).toBeGreaterThan(5);
    expect(count((d) => d.settledNight !== undefined)).toBeGreaterThan(20);
    expect(count((d) => d.dew === true)).toBeGreaterThan(5);
  });

  it("what a range costs: about eight statements whatever its length, where the per-day build cost seven to nine a day", async () => {
    const db = makeTestDb({ boundVariableCap: 100 });
    const acct = await seedRealisticAccount(db, { newActivities: false });
    const today = todayInZone(acct.prefs.timezone);
    const costs: Array<{ days: number; perDay: number; range: number }> = [];
    for (const n of [1, 3, 7, 14, 45]) {
      const from = addDays(today, -n);
      const to = addDays(today, -1);
      let perDay = 0;
      const a = cloneTestDb(db, { onStatement: () => void (perDay += 1) });
      for (let d = from; d <= to; d = addDays(d, 1)) await referenceDayInput(a, acct.userId, d, acct.prefs);
      let range = 0;
      const b = cloneTestDb(db, { onStatement: () => void (range += 1) });
      await loadDayInputs(b, acct.userId, from, to, acct.prefs);
      costs.push({ days: n, perDay, range });
    }
    console.log(`[range build] statements, per-day build vs one range: ${costs.map((c) => `${c.days}d ${c.perDay}→${c.range}`).join(", ")}`);
    for (const c of costs) {
      expect(c.range).toBeLessThanOrEqual(12);
      expect(c.perDay).toBeGreaterThanOrEqual(7 * c.days);
    }
  });
});

// ── A history built to trip every ordering and window the per-day reads had ────────────────────────────────────────

const TZ = "America/Los_Angeles";
const PLAN = "plan-null";

async function slot(
  db: Db,
  userId: string,
  w: { id: string; date: string; category?: string; sport?: string; state?: string; resolution?: string | null; sanctioned?: boolean; archived?: boolean; time?: string; plan?: string },
): Promise<void> {
  const state = w.state ?? "scheduled";
  await db.insert(plannedWorkouts).values({
    id: w.id,
    userId,
    planId: w.plan ?? PLAN,
    sourceWorkoutId: `src-${w.id}`,
    title: "Session",
    category: w.category ?? "easy",
    sport: w.sport ?? "run",
    originalPlanDate: w.date,
    lastVerifiedCorosDate: w.date,
    effectiveDate: w.date,
    effectiveTime: w.time ?? "07:00",
    completionState: state,
    resolutionDate: w.resolution !== undefined ? w.resolution : state === "scheduled" ? null : w.date,
    sanctionedBy: w.sanctioned ? "coach" : null,
    sourceContentFingerprint: "fp",
    calendarBlockDurationSeconds: 3600,
    archivedAt: w.archived ? STAMP : null,
    createdAt: STAMP,
    updatedAt: STAMP,
  });
}

async function act(
  db: Db,
  userId: string,
  a: { id: string; startTime: string; startTimeLocal: string | null; sport?: string; source?: string; meters?: number; load?: number; seconds?: number },
): Promise<void> {
  await db.insert(activities).values({
    id: a.id,
    userId,
    source: a.source ?? "coros",
    corosActivityId: (a.source ?? "coros") === "coros" ? `c-${a.id}` : null,
    startTime: a.startTime,
    startTimeLocal: a.startTimeLocal,
    timezone: TZ,
    sport: a.sport ?? "run",
    durationSeconds: a.seconds ?? 2400,
    distanceMeters: a.meters ?? null,
    trainingLoad: a.load ?? null,
    sourceMergeConfidence: 1,
    createdAt: STAMP,
    updatedAt: STAMP,
  });
}

async function link(db: Db, matchId: string, workoutId: string, activityId: string, undone = false): Promise<void> {
  await db.insert(workoutCompletionMatches).values({
    id: matchId,
    workoutId,
    activityId,
    confidence: 1,
    method: "coros_plan_link",
    matchedAt: STAMP,
    undoneAt: undone ? STAMP : null,
  });
  if (!undone) await db.update(activities).set({ completionMatchId: matchId }).where(eq(activities.id, activityId));
}

async function night(db: Db, userId: string, date: string, hrv: number, recovery: number): Promise<void> {
  await db.insert(dailyHealth).values({
    id: `${userId}:${date}`,
    userId,
    date,
    hrv,
    sleepHrvBase: 60,
    sleepHrvSd: 6,
    recoveryScore: recovery,
    fatigueScore: 100 - recovery,
    contentFingerprint: "fp",
    updatedAt: STAMP,
  });
}

async function storedInput(db: Db, userId: string, date: LocalDate, missed: string[]): Promise<void> {
  await db.insert(gardenDayInputs).values({
    id: `${userId}:${date}`,
    userId,
    date,
    input: { date, completedRuns: [], restObserved: false, missedRuns: missed.map((workoutId) => ({ workoutId, discipline: "run" })), restModeActive: false, planGap: false },
    updatedAt: STAMP,
  });
}

const FROM = "2026-10-26"; // a Monday
const TO = "2026-11-24";

async function trippingHistory(db: Db) {
  const { userId, prefs } = await makeTestUser(db, { raceDate: "2026-11-22", gardenRestMode: true, gardenRestModeUntil: "2026-10-28" });
  // A NULL-dated plan: its span is its own unarchived workouts'.
  await db.insert(trainingPlans).values({ id: PLAN, userId, provider: "coros", sourcePlanId: "src", name: "Plan", status: "active", startDate: null, endDate: null, createdAt: STAMP, updatedAt: STAMP });

  // Three completed slots on one day, inserted against their ids' order, one with two active matches (the first by rowid
  // is the one that credits) and one with an undone match before its active one.
  const D = "2026-11-02";
  await act(db, userId, { id: "a-z", startTime: "2026-11-03T02:30:00Z", startTimeLocal: "2026-11-02T18:30:00", meters: 8000 });
  await act(db, userId, { id: "a-m2", startTime: "2026-11-02T14:00:00Z", startTimeLocal: "2026-11-02T06:00:00", meters: 5000 });
  await act(db, userId, { id: "a-m1", startTime: "2026-11-02T15:00:00Z", startTimeLocal: "2026-11-02T07:00:00", meters: 21100 });
  await act(db, userId, { id: "a-a", startTime: "2026-11-02T20:00:00Z", startTimeLocal: "2026-11-02T12:00:00", sport: "strength" });
  await act(db, userId, { id: "a-old", startTime: "2026-11-02T13:00:00Z", startTimeLocal: "2026-11-02T05:00:00" });
  await slot(db, userId, { id: "w-z", date: D, state: "completed" });
  await slot(db, userId, { id: "w-m", date: D, state: "completed", category: "long" });
  await slot(db, userId, { id: "w-a", date: D, state: "completed", category: "strength", sport: "strength" });
  await link(db, "m-z", "w-z", "a-z");
  await link(db, "m-old", "w-m", "a-old", true);
  await link(db, "m-9", "w-m", "a-m2");
  await link(db, "m-1", "w-m", "a-m1");
  await link(db, "m-a", "w-a", "a-a");

  // Skips and misses landing on one day, interleaved against their states and ids; sanctioned ones (one archived, which
  // still counts in the rolling week), one landing late, one resolved early.
  const S = "2026-11-05";
  await slot(db, userId, { id: "r-z", date: S, state: "skipped" });
  await slot(db, userId, { id: "r-a", date: S, state: "missed", category: "strength", sport: "strength" });
  await slot(db, userId, { id: "r-m", date: S, state: "skipped", category: "yoga" });
  await slot(db, userId, { id: "r-b", date: addDays(S, -3), state: "missed", resolution: S });
  await slot(db, userId, { id: "r-c", date: S, state: "skipped", sanctioned: true });
  await slot(db, userId, { id: "r-d", date: "2026-11-01", state: "skipped", sanctioned: true, archived: true });
  await slot(db, userId, { id: "r-e", date: "2026-11-09", state: "skipped", sanctioned: true, resolution: "2026-11-07" });
  await slot(db, userId, { id: "r-f", date: "2026-11-20", state: "skipped", sanctioned: true });
  await slot(db, userId, { id: "r-arch", date: S, state: "missed", archived: true });

  // Slots completed only by what the garden does not see: an import, an app session dated before the epoch. Each lapses
  // AUTO_MISS_DAYS after its day — one before the miss-once gate, one after.
  await act(db, userId, { id: "i-1", startTime: "2026-11-03T15:00:00Z", startTimeLocal: "2026-11-03T07:00:00", source: "import" });
  await act(db, userId, { id: "p-1", startTime: "2026-10-05T15:00:00Z", startTimeLocal: "2026-10-05T07:00:00", source: "app" });
  await slot(db, userId, { id: "u-1", date: "2026-11-03", state: "completed" });
  await slot(db, userId, { id: "u-2", date: "2026-11-06", state: "completed", category: "yoga" });
  await link(db, "m-u1", "u-1", "i-1");
  await link(db, "m-u2", "u-2", "p-1");
  // Two lapsing on one day, against their ids' order, one of them completed twice over by what the garden does not see.
  await act(db, userId, { id: "i-2", startTime: "2026-11-07T15:00:00Z", startTimeLocal: "2026-11-07T07:00:00", source: "import" });
  await act(db, userId, { id: "i-3", startTime: "2026-11-07T16:00:00Z", startTimeLocal: "2026-11-07T08:00:00", source: "import" });
  await act(db, userId, { id: "i-4", startTime: "2026-11-07T17:00:00Z", startTimeLocal: "2026-11-07T09:00:00", source: "import", sport: "strength" });
  await slot(db, userId, { id: "u-9", date: "2026-11-07", state: "completed" });
  await slot(db, userId, { id: "u-0", date: "2026-11-07", state: "completed", category: "strength", sport: "strength" });
  // Matched in another order than slotted: the per-day read gave them in slot order, then match order within a slot.
  await link(db, "m-u0", "u-0", "i-4");
  await link(db, "m-u9b", "u-9", "i-3");
  await link(db, "m-u9a", "u-9", "i-2");

  // Misses already recorded: before the range (W1, by a stored input before FROM) and inside it (W2, a stale stored
  // input a walk rebuilds and a read reads), each landing again on a day past the gate; one landing before the gate.
  await storedInput(db, userId, "2026-10-20", ["W1", "W3"]);
  await storedInput(db, userId, "2026-11-12", ["W2"]);
  await slot(db, userId, { id: "W1", date: "2026-11-15", state: "missed" });
  await slot(db, userId, { id: "W2", date: "2026-11-14", state: "missed", resolution: "2026-11-16" });
  await slot(db, userId, { id: "W3", date: "2026-11-09", state: "missed" });

  // Unplanned sessions: two at the same instant (the id breaks the tie), one past local midnight in UTC, one whose local
  // day is two UTC days off, adventures of every size, an import.
  await act(db, userId, { id: "x-b", startTime: "2026-11-10T03:00:00Z", startTimeLocal: "2026-11-09T19:00:00", sport: "yoga" });
  await act(db, userId, { id: "x-a", startTime: "2026-11-10T03:00:00Z", startTimeLocal: "2026-11-09T19:00:00", sport: "run", meters: 6000 });
  await act(db, userId, { id: "x-c", startTime: "2026-11-11T07:30:00Z", startTimeLocal: "2026-11-10T23:30:00", sport: "strength" });
  await act(db, userId, { id: "x-far", startTime: "2026-11-14T23:00:00Z", startTimeLocal: "2026-11-12T23:00:00", sport: "run" });
  await act(db, userId, { id: "x-null", startTime: "2026-11-13T16:00:00Z", startTimeLocal: null, sport: "run" });
  // A local start more than a day past its UTC one: outside every per-day window that could take it, so it credits nothing.
  await act(db, userId, { id: "x-ahead", startTime: "2026-11-17T20:00:00Z", startTimeLocal: "2026-11-19T08:00:00", sport: "yoga" });
  await act(db, userId, { id: "h-2", startTime: "2026-11-08T17:00:00Z", startTimeLocal: "2026-11-08T09:00:00", sport: "hike", seconds: 9000, load: 140 });
  await act(db, userId, { id: "h-1", startTime: "2026-11-08T18:00:00Z", startTimeLocal: "2026-11-08T10:00:00", sport: "bike", seconds: 1200, load: 12 });
  await act(db, userId, { id: "imp", startTime: "2026-11-08T19:00:00Z", startTimeLocal: "2026-11-08T11:00:00", source: "import", sport: "run" });

  // A rest day, a week of slots before a Monday (adherence with a sanctioned skip and an unseen completion), a slot
  // outside the plan's other span.
  await slot(db, userId, { id: "rest-1", date: "2026-11-17", category: "rest" });
  await slot(db, userId, { id: "wk-1", date: "2026-10-27", state: "completed" });
  await slot(db, userId, { id: "wk-2", date: "2026-10-29", state: "skipped", sanctioned: true });
  await slot(db, userId, { id: "wk-3", date: "2026-10-31", state: "missed" });
  await slot(db, userId, { id: "late", date: "2026-11-23", category: "long" });

  // Nights: settled and not, with and without a run in the days before.
  for (let d = "2026-10-20", i = 0; d <= TO; d = addDays(d, 1), i++) {
    if (i % 5 === 3) continue;
    await night(db, userId, d, i % 3 === 0 ? 50 : 66 + (i % 4), 40 + ((i * 7) % 55));
  }
  return { userId, prefs };
}

describe("on a history built to trip the per-day reads' order and windows", () => {
  it("every day, as a read and as the walk builds it, is the per-day build's, byte for byte", async () => {
    const db = makeTestDb({ boundVariableCap: 100 });
    const { userId, prefs } = await trippingHistory(db);
    const proof = await proveRangeBuild(db, userId, prefs, FROM, TO, { readFrom: "2026-10-19" });
    const on = (d: string) => proof.reference.find((i) => i.date === d)!;
    // The history trips what it says it trips.
    expect(on("2026-11-02").completedRuns.map((r) => r.workoutId).slice(0, 3)).toEqual(["w-z", "w-m", "w-a"]);
    expect(on("2026-11-02").completedRuns[1]!.activityId).toBe("a-m2");
    expect(on("2026-11-05").missedRuns.map((m) => m.workoutId)).toEqual(["r-a", "r-b", "r-z", "r-m"]);
    expect(on("2026-11-10").missedRuns.map((m) => m.workoutId)).toEqual(["u-1"]);
    expect(on("2026-11-13").missedRuns.map((m) => m.workoutId)).toEqual(["u-2"]);
    expect(on("2026-11-14").missedRuns.map((m) => m.workoutId)).toEqual(["u-9", "u-9", "u-0"]);
    expect(proof.reference.flatMap((i) => i.completedRuns).some((r) => r.workoutId === "unplanned-x-ahead")).toBe(false);
    expect(on("2026-11-09").completedRuns.map((r) => r.workoutId)).toEqual(["unplanned-x-a", "unplanned-x-b"]);
    expect(on("2026-11-15").missedRuns).toEqual([]); // W1: recorded before the range
    expect(on("2026-11-16").missedRuns.map((m) => m.workoutId)).toEqual(["W2"]); // the stale in-range record is rebuilt
    expect(on("2026-11-09").missedRuns.map((m) => m.workoutId)).toEqual(["W3"]); // before the gate: as it always was
    expect(on("2026-11-08").adventures?.map((a) => a.sport)).toEqual(["bike", "hike"]); // by id: h-1, h-2
    expect(on("2026-11-02").weekAdherence).toBeDefined();
    expect(proof.reference.some((i) => i.dew === true)).toBe(true);
    expect(proof.reference.some((i) => i.restObserved && i.completedRuns.length === 0 && i.date >= "2026-11-01")).toBe(true);

    // Read as it stands, the stale in-range record still debits W2 (what the preview's per-day build read).
    const read = await loadDayInputs(db, userId, "2026-11-16", "2026-11-16", prefs, "stored");
    expect(read[0]!.missedRuns).toEqual([]);
  });
});
