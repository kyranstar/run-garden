/**
 * A day still under way (review 2026-12-14, card 2). The worker's same-day preview used to fold today in as a finished
 * day, so at 7 am the garden could already show tonight's drying before there was any chance to run. `dayInProgress`
 * holds the end-of-day costs and nothing else: what the day has earned shows at once, what it would cost waits.
 */
import { describe, expect, it } from "vitest";
import { addDays } from "@rg/domain";
import { initialSnapshot, simulateDay, type GardenDayInput, type GardenSnapshot } from "../src/index.js";

const START = "2026-03-02";

function emptyDay(date: string): GardenDayInput {
  return { date, completedRuns: [], restObserved: false, missedRuns: [], restModeActive: false, planGap: false };
}

function fold(days: GardenDayInput[], from: GardenSnapshot = initialSnapshot(START)): GardenSnapshot {
  let s = from;
  for (const d of days) s = simulateDay(s, d).snapshot;
  return s;
}

describe("dayInProgress", () => {
  const ran = fold([{ ...emptyDay(START), completedRuns: [{ workoutId: "w1", category: "easy" }] }]);
  const quiet = (n: number) => Array.from({ length: n }, (_, i) => emptyDay(addDays(START, i + 1)));

  it("holds the run clock, the discipline clocks and bloom fade on an unrun day", () => {
    const before = fold(quiet(2), ran);
    const today = addDays(START, 3);
    const held = simulateDay(before, { ...emptyDay(today), dayInProgress: true }).snapshot;
    const closed = simulateDay(before, emptyDay(today)).snapshot;
    expect(held.state.daysSinceCompletedRun).toBe(before.state.daysSinceCompletedRun);
    expect(closed.state.daysSinceCompletedRun).toBe(before.state.daysSinceCompletedRun + 1);
    expect(held.state.daysSinceStrength).toBe(before.state.daysSinceStrength);
    expect(held.state.daysSinceYoga).toBe(before.state.daysSinceYoga);
    expect(held.state.moisture).toBeGreaterThanOrEqual(closed.state.moisture);
    expect(held.state.lastSimulatedDate).toBe(today);
  });

  it("still shows what the day has earned: a run today rains at once", () => {
    const before = fold(quiet(2), ran);
    const today = addDays(START, 3);
    const run = { ...emptyDay(today), completedRuns: [{ workoutId: "w2", category: "easy" as const }] };
    const held = simulateDay(before, { ...run, dayInProgress: true }).snapshot;
    const closed = simulateDay(before, run).snapshot;
    expect(held.state.daysSinceCompletedRun).toBe(0);
    expect(held.state.moisture).toBe(closed.state.moisture);
  });

  it("changes nothing when absent: stored inputs replay as before", () => {
    const days = quiet(5);
    expect(fold(days, ran)).toEqual(fold(days.map((d) => ({ ...d, dayInProgress: undefined })), ran));
  });
});
