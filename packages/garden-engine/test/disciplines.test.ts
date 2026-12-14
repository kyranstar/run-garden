/**
 * THE DISCIPLINE TABLE (review 2026-12-14, card 3; SIMULATION_VERSION 8). Each discipline feeds its own layer, so what
 * you see tells you what you did; only a missed run costs water; a lift or yoga clock starts at its first session.
 */
import { describe, expect, it } from "vitest";
import { addDays } from "@rg/domain";
import { initialSnapshot, simulateDay, DISCIPLINES, hourWindow, type GardenDayInput, type GardenSnapshot } from "../src/index.js";

const START = "2026-03-02";
const empty = (date: string): GardenDayInput => ({ date, completedRuns: [], restObserved: false, missedRuns: [], restModeActive: false, planGap: false });
const session = (date: string, discipline: "run" | "strength" | "yoga", id = `${discipline}-${date}`): GardenDayInput => ({
  ...empty(date),
  completedRuns: [{ workoutId: id, category: discipline === "run" ? "long" : discipline, discipline, unplanned: discipline !== "run" }],
});
const fold = (days: GardenDayInput[], from: GardenSnapshot = initialSnapshot(START)) => {
  let s = from;
  for (const d of days) s = simulateDay(s, d).snapshot;
  return s;
};

describe("the discipline table", () => {
  it("a runner who never lifted keeps their soil: no clock runs for a discipline not taken up", () => {
    const g = initialSnapshot(START);
    const later = fold(Array.from({ length: 30 }, (_, i) => empty(addDays(START, i))), g);
    expect(later.state.soilHealth).toBeCloseTo(g.state.soilHealth, 6);
    expect(later.state.daysSinceStrength).toBe(0);
    expect(later.state.daysSinceYoga).toBe(0);
  });

  it("only a missed run costs water", () => {
    const base = fold([session(START, "run")]);
    const d = addDays(START, 1);
    const missedLift = simulateDay(base, { ...empty(d), missedRuns: [{ workoutId: "l", discipline: "strength" }] }).snapshot;
    const missedYoga = simulateDay(base, { ...empty(d), missedRuns: [{ workoutId: "y", discipline: "yoga" }] }).snapshot;
    const nothing = simulateDay(base, empty(d)).snapshot;
    const missedRun = simulateDay(base, { ...empty(d), missedRuns: [{ workoutId: "r", discipline: "run" }] }).snapshot;
    const legacy = simulateDay(base, { ...empty(d), missedRuns: [{ workoutId: "r" }] }).snapshot;
    expect(missedLift.state.moisture).toBe(nothing.state.moisture);
    expect(missedYoga.state.moisture).toBe(nothing.state.moisture);
    expect(missedRun.state.moisture).toBeLessThan(nothing.state.moisture);
    expect(legacy.state.moisture).toBe(missedRun.state.moisture);
  });

  it("a lift visibly grows the least-grown tree or shrub that day", () => {
    // A long run plants a tree; then a lift the next day.
    const withTree = fold([session(START, "run")]);
    const tree = withTree.plants.filter((p) => p.category === "tree" || p.category === "shrub").sort((a, b) => a.maturity - b.maturity)[0];
    expect(tree).toBeDefined();
    const r = simulateDay(withTree, session(addDays(START, 1), "strength"));
    const after = r.snapshot.plants.find((p) => p.id === tree!.id)!;
    expect(after.maturity).toBeGreaterThan(tree!.maturity);
    expect(r.events.some((e) => e.kind === "plant_state_changed" && e.detail === "grew" && e.plantId === tree!.id)).toBe(true);
  });

  it("lifting plants what lifting unlocked, without waiting for a run", () => {
    // Stonecrop unlocks at 5 lifts; every 3rd lift plants, so the 6th plants it.
    const lifts = fold(Array.from({ length: 6 }, (_, i) => session(addDays(START, i), "strength")));
    expect(lifts.plants.some((p) => p.speciesId === "stonecrop")).toBe(true);
  });

  it("yoga plants what yoga unlocked, without waiting for a run", () => {
    const yoga = fold(Array.from({ length: 6 }, (_, i) => session(addDays(START, i), "yoga")));
    expect(yoga.plants.some((p) => p.speciesId === "moon_lotus")).toBe(true);
  });

  it("evening means 17:00 or later, for every reader", () => {
    expect(hourWindow(16)).toBe("morning");
    expect(hourWindow(17)).toBe("evening");
    expect(hourWindow(13)).toBe("morning");
  });

  it("the table is the one source: neglect starts after its damage day", () => {
    expect(DISCIPLINES.strength.clockStarts).toBe("first_session");
    expect(DISCIPLINES.run.missCostsWater).toBe(true);
    expect(DISCIPLINES.strength.missCostsWater).toBe(false);
  });
});
