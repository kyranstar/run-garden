import { describe, expect, it } from "vitest";
import { wrappedWindowFor, wrappedWindowOn } from "@rg/domain";
import { computeWrapped, longestDayStreak, longestWeekStreak, type WrappedActivityRow, type WrappedInput } from "../src/wrapped.js";

const act = (date: string, over: Partial<WrappedActivityRow> = {}): WrappedActivityRow => ({
  date,
  minute: 7 * 60,
  sport: "run",
  category: null,
  seconds: 1800,
  meters: 5000,
  elevationMeters: null,
  avgHr: null,
  cadenceSpm: null,
  bestKmSecPerKm: null,
  tempC: null,
  windKph: null,
  feel: null,
  title: null,
  ...over,
});

const input = (activities: WrappedActivityRow[], over: Partial<WrappedInput> = {}): WrappedInput => ({
  window: wrappedWindowFor(2026, "2026-12-08")!,
  activities,
  health: [],
  sleep: [],
  strength: { sessions: 0, moves: [] },
  moveSessions: [],
  garden: { unlocked: [], planted: 0, plantsAtStart: 0, plantsNow: 0, wildlife: [], visitors: [] },
  coach: null,
  saves: null,
  races: [],
  ...over,
});

describe("the Wrapped season", () => {
  it("December wraps its own year so far, January the year just ended, other months none", () => {
    expect(wrappedWindowOn("2026-12-08")).toEqual({ year: 2026, from: "2026-01-01", to: "2026-12-08", partial: true });
    expect(wrappedWindowOn("2027-01-15")).toEqual({ year: 2026, from: "2026-01-01", to: "2026-12-31", partial: false });
    expect(wrappedWindowOn("2026-11-30")).toBeNull();
    expect(wrappedWindowOn("2027-02-01")).toBeNull();
  });

  it("a year asked for by number reads to today while it runs, and a year not begun has none", () => {
    expect(wrappedWindowFor(2025, "2026-06-01")).toEqual({ year: 2025, from: "2025-01-01", to: "2025-12-31", partial: false });
    expect(wrappedWindowFor(2026, "2026-06-01")?.to).toBe("2026-06-01");
    expect(wrappedWindowFor(2027, "2026-06-01")).toBeNull();
  });
});

describe("computeWrapped", () => {
  it("counts only the window, and says empty when nothing was done", () => {
    const out = computeWrapped(input([act("2025-12-31"), act("2026-12-09")]));
    expect(out.empty).toBe(true);
    expect(out.totals.sessions).toBe(0);
    expect(out.streaks.days).toBeNull();
  });

  it("sorts each session into its kind — a planned yoga session the watch called a run is yoga", () => {
    const out = computeWrapped(
      input([
        act("2026-03-02"),
        act("2026-03-03", { sport: "strength", meters: null, seconds: 2400 }),
        act("2026-03-04", { sport: "run", category: "yoga", meters: null, seconds: 1200 }),
        act("2026-03-05", { sport: "hike", seconds: 3600, meters: 8000, elevationMeters: 420 }),
        act("2026-03-06", { sport: "hike", seconds: 3600 }),
        act("2026-03-07", { sport: "bike", seconds: 3600 }),
      ]),
    );
    expect(out.totals.byKind.run).toEqual({ sessions: 1, seconds: 1800 });
    expect(out.totals.byKind.strength).toEqual({ sessions: 1, seconds: 2400 });
    expect(out.totals.byKind.yoga).toEqual({ sessions: 1, seconds: 1200 });
    expect(out.totals.byKind.adventure.sessions).toBe(3);
    expect(out.totals.adventures).toEqual([
      { sport: "hike", label: "Hike", sessions: 2 },
      { sport: "bike", label: "Ride", sessions: 1 },
    ]);
    // Only running distance counts as running distance.
    expect(out.totals.runMeters).toBe(5000);
    expect(out.totals.elevationMeters).toBe(420);
    expect(out.records.biggestClimb).toEqual({ date: "2026-03-05", meters: 420, label: "Hike" });
    // Balance leaves adventures aside.
    expect(out.balance.run + out.balance.strength + out.balance.yoga).toBeCloseTo(1, 2);
    expect(out.balance.strength).toBeCloseTo(2400 / 5400, 2);
  });

  it("folds days, months, weekdays and starts", () => {
    const out = computeWrapped(
      input([
        act("2026-01-05", { minute: 6 * 60 + 30 }), // a Monday
        act("2026-01-05", { sport: "strength", seconds: 3600, minute: 18 * 60, meters: null }),
        act("2026-02-08", { minute: null }), // a Sunday
      ]),
    );
    expect(out.days).toEqual([
      { date: "2026-01-05", seconds: 5400, kind: "strength" },
      { date: "2026-02-08", seconds: 1800, kind: "run" },
    ]);
    expect(out.months[0]).toEqual({ run: 1800, strength: 3600, yoga: 0, adventure: 0 });
    expect(out.months[1]!.run).toBe(1800);
    expect(out.weekdays).toEqual([2, 0, 0, 0, 0, 0, 1]);
    expect(out.starts).toEqual([
      { minute: 390, kind: "run" },
      { minute: 1080, kind: "strength" },
    ]);
    expect(out.totals.activeDays).toBe(2);
    expect(out.totals.days).toBe(342);
    expect(out.firstSession).toEqual({ date: "2026-01-05", sport: "run", label: "Run", minute: 390 });
  });

  it("holds records to what a real run can be", () => {
    const out = computeWrapped(
      input([
        act("2026-04-01", { meters: 21100, seconds: 6600, bestKmSecPerKm: 240 }),
        act("2026-04-02", { meters: 800, seconds: 9000 }), // too short to be the longest run, but the longest session
        act("2026-04-03", { meters: 5000, bestKmSecPerKm: 90 }), // a GPS jump
      ]),
    );
    expect(out.records.longestRun).toEqual({ date: "2026-04-01", meters: 21100, seconds: 6600 });
    expect(out.records.fastestKm).toEqual({ date: "2026-04-01", secPerKm: 240 });
    expect(out.records.longestSession).toEqual({ date: "2026-04-02", seconds: 9000, label: "Run" });
  });

  it("counts heartbeats and steps only where they were measured", () => {
    const out = computeWrapped(
      input([
        act("2026-05-01", { avgHr: 150, seconds: 600, cadenceSpm: 170 }),
        act("2026-05-02", { sport: "strength", avgHr: 110, seconds: 600, cadenceSpm: 40, meters: null }),
        act("2026-05-03", { sport: "walk", cadenceSpm: 110, seconds: 1200 }),
      ]),
    );
    expect(out.body.heartbeats).toBe(150 * 10 + 110 * 10);
    // A lift's "cadence" is no step.
    expect(out.body.steps).toBe(170 * 10 + 110 * 20);
    expect(computeWrapped(input([act("2026-05-01")])).body).toEqual({ heartbeats: null, steps: null, feel: null });
  });

  it("finds the weather's extremes", () => {
    const out = computeWrapped(
      input([
        act("2026-01-10", { tempC: -4.26, windKph: 30 }),
        act("2026-07-10", { tempC: 31.04 }),
        act("2026-04-10", { tempC: 12 }),
      ]),
    );
    expect(out.weather).toEqual({
      temps: [-4.3, 12, 31],
      coldest: { date: "2026-01-10", tempC: -4.3, label: "Run" },
      hottest: { date: "2026-07-10", tempC: 31, label: "Run" },
      windiest: { date: "2026-01-10", kph: 30, label: "Run" },
    });
    expect(computeWrapped(input([act("2026-01-10")])).weather).toBeNull();
  });

  it("averages resting heart rate by month and needs two months to tell a story", () => {
    const health = [
      { date: "2026-01-02", rhr: 56, vo2: 48 },
      { date: "2026-01-03", rhr: 54, vo2: null },
      { date: "2026-06-01", rhr: 50, vo2: 51 },
    ];
    const out = computeWrapped(input([act("2026-01-02")], { health }));
    expect(out.heart).toEqual({
      rhrByMonth: [55, null, null, null, null, 50, null, null, null, null, null, null],
      rhrFirst: 55,
      rhrLast: 50,
      vo2First: 48,
      vo2Last: 51,
    });
    expect(computeWrapped(input([act("2026-01-02")], { health: health.slice(0, 2) })).heart).toBeNull();
  });

  it("totals strength volume across sessions and ranks moves by sets", () => {
    const out = computeWrapped(
      input([act("2026-02-02")], {
        strength: {
          sessions: 2,
          moves: [
            { name: "Goblet squat", sets: 1, reps: 10, kg: 200 },
            { name: "Plank", sets: 1, reps: 0, kg: 0 },
            { name: "Goblet squat", sets: 1, reps: 10, kg: 200 },
            { name: "Push-up", sets: 1, reps: 15, kg: 0 },
          ],
        },
      }),
    );
    expect(out.strength).toEqual({
      sessions: 2,
      sets: 4,
      reps: 35,
      kg: 400,
      topMoves: [
        { name: "Goblet squat", sets: 2, reps: 20, kg: 400 },
        { name: "Plank", sets: 1, reps: 0, kg: 0 },
        { name: "Push-up", sets: 1, reps: 15, kg: 0 },
      ],
    });
  });

  it("counts a move once per session it was practised in", () => {
    const out = computeWrapped(input([act("2026-02-02")], { moveSessions: [["Dead bug", "Dead bug", "Bird dog"], ["Dead bug"]] }));
    expect(out.moves).toEqual({ distinct: 2, top: [{ name: "Dead bug", sessions: 2 }, { name: "Bird dog", sessions: 1 }] });
  });

  it("reads a week of nights before saying anything about sleep, and puts late bedtimes after midnight", () => {
    const nights = Array.from({ length: 7 }, (_, i) => ({ date: `2026-03-0${i + 1}`, seconds: 7 * 3600 + i * 600, bedMinute: i === 0 ? 30 : 23 * 60 }));
    const out = computeWrapped(input([act("2026-03-01")], { sleep: nights }));
    expect(out.sleep?.nights).toBe(7);
    expect(out.sleep?.longest).toEqual({ date: "2026-03-07", seconds: 7 * 3600 + 3600 });
    expect(out.sleep?.bedtimes[0]).toBe(1470);
    expect(computeWrapped(input([act("2026-03-01")], { sleep: nights.slice(0, 6) })).sleep).toBeNull();
  });

  it("keeps each night counted, in date order, whether or not the feed gave a bedtime", () => {
    // COROS's sleep feed gives lengths only: no bedtime, every night still a night.
    const nights = [5, 1, 3, 2, 4, 6, 7].map((d) => ({ date: `2026-03-0${d}`, seconds: (6 + d / 2) * 3600, bedMinute: null }));
    const short = { date: "2026-03-08", seconds: 3600, bedMinute: null }; // under two hours: not a night
    const out = computeWrapped(input([act("2026-03-01")], { sleep: [...nights, short] }));
    expect(out.sleep?.bedtimes).toEqual([]);
    expect(out.sleep?.byNight.map((n) => n.date)).toEqual(["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07"]);
    expect(out.sleep?.byNight[0]).toEqual({ date: "2026-03-01", seconds: 6.5 * 3600 });
  });
});

describe("streaks", () => {
  it("finds the longest run of days, earliest on a tie", () => {
    expect(longestDayStreak(["2026-01-01", "2026-01-02", "2026-01-04", "2026-01-05"])).toEqual({ length: 2, from: "2026-01-01", to: "2026-01-02" });
    expect(longestDayStreak(["2026-01-30", "2026-01-31", "2026-02-01"])).toEqual({ length: 3, from: "2026-01-30", to: "2026-02-01" });
    expect(longestDayStreak([])).toBeNull();
  });

  it("finds the longest run of weeks", () => {
    // Mon 5 Jan, Sun 18 Jan (week of 12 Jan), Tue 20 Jan (week of 19 Jan), then a gap.
    expect(longestWeekStreak(["2026-01-05", "2026-01-18", "2026-01-20", "2026-02-10"])).toEqual({ length: 3, from: "2026-01-05", to: "2026-01-19" });
  });
});
