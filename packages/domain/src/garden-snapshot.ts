/**
 * The garden engine's wire shapes: the snapshot the simulation folds and the worker sends, the species codex entry and
 * the discipline balance. Declared here, below the engine, so the garden's DTOs (`garden-dto.ts`) can carry them; the
 * engine (`@rg/garden-engine`) re-exports every one under its old name, so its own readers are unchanged.
 */
import type { GardenPlant, GardenSeason, GardenWeatherState, PlantCategory, WildlifeKind } from "./garden.js";
import type { LocalDate } from "./time.js";

/** What kind of ground an expansion carved — chosen by the training that led the block. */
export type GroundKind = "meadow" | "stream" | "terrace" | "glade";

export interface EarnedGround {
  /** 0-based region index into layout.ts REGION_BANDS. */
  region: number;
  kind: GroundKind;
  earnedDate: LocalDate;
}

/** Engine-internal state: the domain GardenState plus long-term counters. */
export interface EngineGardenState {
  moisture: number;
  soilHealth: number;
  biodiversity: number;
  canopy: number;
  floweringDensity: number;
  droughtDays: number;
  /** Water axis clock: days since the last completed run. */
  daysSinceCompletedRun: number;
  /** Earth axis clock: days since the last strength session. */
  daysSinceStrength: number;
  /** Life axis clock: days since the last yoga session. */
  daysSinceYoga: number;
  /** Whether a strength/yoga session has EVER been recorded. Optional so
   * persisted pre-tri-discipline snapshots stay valid; absent means false.
   * Without these, a migrated garden's clock starts at zero and the UI
   * fabricates "lifted 1 d ago" for someone who never lifted. */
  hasStrength?: boolean;
  hasYoga?: boolean;
  weatherState: GardenWeatherState;
  season: GardenSeason;
  lastSimulatedDate: LocalDate;
  restMode: boolean;
  unlockedRegions: number;
  /** Grounds earned by expansion (region 0, the first meadow, is implicit).
   * Optional so persisted pre-v3 snapshots stay readable. */
  grounds?: EarnedGround[];
  /** Counter watermarks at the last expansion — the "since then" baseline
   * that decides what kind of ground the next expansion carves. */
  countersAtExpansion?: { long: number; strength: number; yoga: number; balanced: number };

  // Long-term counters driving unlocks. The category counters are the plan's (planned runs only).
  qualityRunCount: number;
  easyRunCount: number;
  longRunCount: number;
  recoveryRunCount: number;
  /** Runs started at 17:00 local or later (any run, planned or not, from v7). */
  eveningRunCount: number;
  /** Runs started before 07:00 local (any run, planned or not). */
  earlyRunCount: number;
  /** Longest single run ever, in meters (any run, planned or not). */
  longestRunMeters: number;
  /** Runs completed, lifetime (any run, planned or not, from v7). */
  totalCompletedRuns: number;
  /** Planned races finished (a race also counts as a quality run). */
  raceCount: number;
  /** Coached plans seen through at ≥85% adherence (fairness spec §4). */
  coachedBlockCount: number;
  consecutiveConsistentWeeks: number;
  /** Longest consistency chain ever reached (canon §1.3's "longest"). */
  bestConsistentWeeks: number;
  /** Consecutive completed-run days since the last drought ended. */
  comebackStreak: number;
  /** Best comeback streak ever reached (survives the streak's own reset). */
  bestComebackStreak: number;
  /** True while recovering from a drought (affects visuals + fungi unlock). */
  inComeback: boolean;
  lastPlantDeathDate: LocalDate | null;

  /** Strength sessions ever completed (planned or not). */
  strengthSessionCount: number;
  /** Yoga sessions ever completed (planned or not). */
  yogaSessionCount: number;
  /** Mon–Sun weeks that held at least one run, one lift and one yoga session. */
  balancedWeekCount: number;
  /** Mornings that opened with dew — a settled night on a TENDED garden
   * (training within DEW_TENDED_DAYS). Counts start the day the feature
   * shipped; history is never rewritten (sleep/recovery 0020). */
  dewyMorningCount: number;
  /** Settled nights inside the in-progress Mon–Sun week, tended or not. */
  weekSettledNights: number;
  /** Consecutive closed weeks that were steady: ≥ STEADY_WEEK_NIGHTS settled
   * nights AND a consistent training week. Slept-only weeks don't count —
   * the unlock can't be earned from the couch (option C). */
  steadySleepWeeks: number;
  bestSteadySleepWeeks: number;
  /** The last date that opened with dew — surfaces derive "dew today". */
  lastDewDate?: LocalDate | null;
  /** Discipline flags for the in-progress Mon–Sun week. */
  weekDisciplines: {
    weekStart: LocalDate;
    run: boolean;
    strength: boolean;
    yoga: boolean;
    adventure?: boolean;
  };
  /**
   * Yoga's standing contribution to the life axis. `biodiversity` and
   * `floweringDensity` are recomputed from the living plants every day, so the
   * yoga-earned part is held separately and re-applied on top of that baseline
   * (see `recomputeDerived`); neglect fades it back to zero, never below the
   * variety the garden actually has. Bounded by static reservoirs (0.5 / 0.35)
   * so credit already earned is never clawed back as the garden grows.
   */
  lifeBonusBiodiversity: number;
  lifeBonusFlowering: number;

  /** Most recent qualifying adventure day — anchors the grace window. */
  lastAdventureDate?: LocalDate | null;
  /** Banked heuristic grace days (used only for dates without recovery data). */
  adventureGraceDays?: number;

  /** Garden birth date (never resets). */
  createdDate: LocalDate;
}

export interface GardenSnapshot {
  version: number;
  state: EngineGardenState;
  plants: GardenPlant[];
  unlockedSpeciesIds: string[];
  wildlife: Record<WildlifeKind, boolean>;
}

/** How rare a species is: the codex orders and the arrival glow ranks by it. */
export type SpeciesRarity = "common" | "uncommon" | "rare";

export interface SpeciesUnlockStatus {
  speciesId: string;
  name: string;
  category: PlantCategory;
  rarity: SpeciesRarity;
  unlocked: boolean;
  hint: string;
  /** Progress toward the gate, when it's countable. */
  progress: { current: number; target: number } | null;
}

export interface DisciplineBalance {
  run: { days: number; health: number };
  /** `days: null` means no session of this discipline has ever been recorded
   * — the UI must say "not yet", never a fabricated recency. */
  strength: { days: number | null; health: number };
  yoga: { days: number | null; health: number };
  /** How balanced the garden is overall: the weakest discipline sets the pace. */
  overall: number;
}
