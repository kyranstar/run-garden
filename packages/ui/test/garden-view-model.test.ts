/**
 * The garden page's view model (screens/garden-view-model.ts): today's read passes through typed and whole, and a
 * payload cached before a field existed gets that field's fallback — the ones the screen used to apply cast by cast.
 */
import { describe, expect, it } from "vitest";
import type { GardenDto, GardenFeedEvent } from "@rg/domain";
import { disciplineBalance, initialSnapshot } from "@rg/garden-engine";
import { gardenViewModel, type CachedGardenDto } from "../src/screens/garden-view-model.js";

const snapshot = initialSnapshot("2026-09-01");

const preview: GardenFeedEvent = {
  id: "u1:ge-1",
  kind: "plant_added",
  date: "2026-12-14",
  seq: 1,
  speciesId: "clover",
  simulationVersion: 8,
  preview: true,
};
const stored: GardenFeedEvent = {
  id: "ge-0",
  userId: "u1",
  kind: "run_completed",
  date: "2026-12-13",
  seq: 0,
  workoutId: "w1",
  activityId: null,
  workoutCategory: "easy",
  plantId: null,
  speciesId: null,
  wildlifeId: null,
  detail: null,
  simulationVersion: 8,
  createdAt: "2026-12-14T00:00:00Z",
};

/** Today's server's whole answer. */
function fullDto(): GardenDto {
  return {
    snapshot,
    condition: "growing",
    species: [{ speciesId: "clover", name: "Clover", category: "groundcover", rarity: "common", unlockedOn: "2026-09-01", livingCount: 3 }],
    previewEvents: [],
    seen: { lastSeenDate: "2026-12-13", lastSeenSeq: 0, celebratedSpeciesIds: [], updatedAt: "2026-12-13T08:00:00Z" },
    anniversary: null,
    codex: [
      {
        speciesId: "clover",
        name: "Clover",
        category: "groundcover",
        rarity: "common",
        unlocked: true,
        hint: "From the start",
        progress: null,
        unlockedOn: "2026-09-01",
        livingCount: 3,
      },
    ],
    nextUnlocks: [],
    wildlife: [{ kind: "bees", present: true, hint: "Flowers draw bees." }],
    visitor: { kind: "luna_moth", line: "A luna moth rested on a leaf at first light." },
    visitors: [{ kind: "deer", count: 1, lastSeen: "2026-11-02", hint: "Deer pass through." }],
    balance: disciplineBalance(snapshot.state),
    adventure: { frozenToday: false, graceDay: true, lastSport: "hike", lastDate: "2026-12-13" },
    dewToday: true,
    lastRunDate: "2026-12-13",
    runDecayPausedToday: false,
    todayHeld: true,
    events: [preview, stored],
    restMode: { active: false, until: null },
  };
}

describe("gardenViewModel", () => {
  it("passes today's read through as it is", () => {
    const dto = fullDto();
    const vm = gardenViewModel(dto);
    expect(vm.snapshot).toBe(dto.snapshot);
    expect(vm.condition).toBe("growing");
    expect(vm.events).toEqual([preview, stored]);
    expect(vm.species).toBe(dto.species);
    expect(vm.restMode).toEqual({ active: false, until: null });
    expect(vm.balance).toBe(dto.balance);
    expect(vm.adventure).toEqual(dto.adventure);
    expect(vm.lastRunDate).toBe("2026-12-13");
    expect(vm.codex).toBe(dto.codex);
    expect(vm.wildlife).toBe(dto.wildlife);
    expect(vm.visitor).toEqual(dto.visitor);
    expect(vm.visitors).toBe(dto.visitors);
    expect(vm.anniversary).toBeNull();
    expect(vm.seen).toEqual(dto.seen);
    expect(vm.runDecayPausedToday).toBe(false);
    expect(vm.dewToday).toBe(true);
    expect(vm.todayHeld).toBe(true);
  });

  it("keeps the feed's two kinds of event apart: a preview has no row, a stored row has every column", () => {
    const [p, s] = gardenViewModel(fullDto()).events;
    expect(p?.preview).toBe(true);
    expect(p?.createdAt).toBeUndefined();
    expect(s?.preview).toBeUndefined();
    expect(s?.createdAt).toBe("2026-12-14T00:00:00Z");
    expect(s?.speciesId).toBeNull();
  });

  it("fills in what a payload cached before a field existed lacks", () => {
    const { snapshot: snap, condition, restMode, nextUnlocks, previewEvents } = fullDto();
    const old: CachedGardenDto = { snapshot: snap, condition, restMode, nextUnlocks, previewEvents };
    const vm = gardenViewModel(old);
    expect(vm.events).toEqual([]);
    expect(vm.species).toEqual([]);
    expect(vm.codex).toEqual([]);
    expect(vm.wildlife).toEqual([]);
    expect(vm.visitor).toBeNull();
    expect(vm.visitors).toEqual([]);
    expect(vm.anniversary).toBeNull();
    expect(vm.seen).toBeNull();
    expect(vm.lastRunDate).toBeNull();
    // The bars and the shield stay away rather than invent a value…
    expect(vm.balance).toBeUndefined();
    expect(vm.adventure).toBeUndefined();
    // …and the run clock's pause is left to the screen's own proxy.
    expect(vm.runDecayPausedToday).toBeUndefined();
    expect(vm.dewToday).toBe(false);
    expect(vm.todayHeld).toBe(false);
  });

  it("reads a null visitor and a null anniversary as none", () => {
    const vm = gardenViewModel({ ...fullDto(), visitor: null, anniversary: "The garden turns 1 today — it remembers every run." });
    expect(vm.visitor).toBeNull();
    expect(vm.anniversary).toBe("The garden turns 1 today — it remembers every run.");
  });
});
