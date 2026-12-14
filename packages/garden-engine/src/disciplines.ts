import type { PlantCategory } from "@rg/domain";
import { DEFAULT_GARDEN_CONFIG } from "./types.js";

/**
 * THE THREE DISCIPLINES, WRITTEN ONCE (review 2026-12-14, card 3; SIMULATION_VERSION 8). The engine, the balance
 * bars and the forecast read these rules from here, so they can no longer drift apart (the soil bug was exactly that:
 * the UI said "lifting doesn't count yet" while the engine thinned a never-lifter's soil).
 *
 * Each discipline feeds its own layer, so what you see tells you what you did:
 * - run: the rain. Moisture, hydration, weather, the dry spell.
 * - strength: structure. A lift grows the least-grown tree or shrub that day, and plants what lifting unlocked.
 * - yoga: colour and variety. A session opens a bloom, and plants what yoga unlocked.
 *
 * Only a missed RUN costs water. A lift or yoga clock starts at its first session: a garden never fades for
 * something its owner has not taken up (the README's promise of no guilt trips).
 */
export interface DisciplineRule {
  /** Days the clock may run before the balance bar starts to fade. */
  graceDays: number;
  /** The day the garden starts visibly paying (dryness for runs; soil or colour fading for the others). */
  damageStartDay: number;
  /** Where the clock starts: the garden's first day, or the first session of this discipline. */
  clockStarts: "genesis" | "first_session";
  /** A missed planned session of this discipline costs the garden water. */
  missCostsWater: boolean;
  /** Every Nth session plants one species of those this discipline unlocked (0: never). */
  plantEvery: number;
  /** The categories this discipline's plantings come from. */
  plantCategories: PlantCategory[];
}

export const DISCIPLINES = {
  run: { graceDays: 2, damageStartDay: DEFAULT_GARDEN_CONFIG.drynessStartDays, clockStarts: "genesis", missCostsWater: true, plantEvery: 0, plantCategories: [] },
  strength: {
    graceDays: 3,
    damageStartDay: 7,
    clockStarts: "first_session",
    missCostsWater: false,
    plantEvery: 3,
    plantCategories: ["groundcover", "tree", "fern", "shrub"],
  },
  yoga: {
    graceDays: 3,
    damageStartDay: 7,
    clockStarts: "first_session",
    missCostsWater: false,
    plantEvery: 3,
    plantCategories: ["flower", "fungus"],
  },
} as const satisfies Record<"run" | "strength" | "yoga", DisciplineRule>;

/** Soil (strength) and life (yoga) fade per neglected day past `damageStartDay`, and never below their floor. */
export const NEGLECT = {
  strength: { perDay: 0.02, floor: 0.2 },
  yoga: { perDay: 0.015 },
} as const;

/** A session's window from its local start hour: evening from 17:00, morning before. One rule for every reader. */
export function hourWindow(hour: number): "morning" | "evening" {
  return hour >= 17 ? "evening" : "morning";
}
