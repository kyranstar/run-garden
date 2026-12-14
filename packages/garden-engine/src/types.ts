import type {
  GardenEvent,
  GardenPlant,
  GardenSeason,
  GardenWeatherState,
  LocalDate,
  WildlifeKind,
  WorkoutCategory,
} from "@rg/domain";

/** 7: every real run brings the rain and resets the run clock, on the plan or not (2026-11-17). */
export const SIMULATION_VERSION = 8;

/** The three disciplines the garden listens to; each drives its own axis. */
export type Discipline = "run" | "strength" | "yoga";

/** What kind of ground an expansion carved — chosen by the training that led the block. */
export type GroundKind = "meadow" | "stream" | "terrace" | "glade";

export interface EarnedGround {
  /** 0-based region index into layout.ts REGION_BANDS. */
  region: number;
  kind: GroundKind;
  earnedDate: LocalDate;
}

/** Tunable pacing constants. Defaults implement the product's decay curve. */
export interface GardenConfig {
  /** Days without a completed run before visible dryness. */
  drynessStartDays: number;
  /** Days without a completed run before mild drought (wilting, growth pause). */
  droughtStartDays: number;
  /** Days before dormancy, leaf fall, wildlife decline. */
  dormancyStartDays: number;
  /** Days before the weakest non-tree plants may start dying. */
  deathStartDays: number;
  /** Days before trees may die (mature trees die last). */
  treeDeathStartDays: number;
  /** Minimum days between individual plant deaths. */
  deathIntervalDays: number;
  /** Max scene regions the garden can expand into. */
  maxRegions: number;
  /** Living plants per region before expansion. */
  regionCapacity: number;
}

export const DEFAULT_GARDEN_CONFIG: GardenConfig = {
  drynessStartDays: 4,
  droughtStartDays: 14,
  dormancyStartDays: 30,
  deathStartDays: 60,
  treeDeathStartDays: 120,
  deathIntervalDays: 4,
  maxRegions: 6,
  regionCapacity: 14,
};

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

export interface CompletedRunInput {
  workoutId: string;
  activityId?: string;
  category: WorkoutCategory;
  /**
   * Which discipline this session belongs to. Absent falls back to the
   * category, so stored inputs from before the tri-discipline engine replay
   * unchanged for runs and correctly for strength/yoga workouts.
   */
  discipline?: Discipline;
  window?: "morning" | "evening";
  /** True when this session was not part of the plan: a run still brings the rain, resets the run clock and counts
   * as a run (v7), but earns none of the plan's own rewards (its category's plantings and counters). */
  unplanned?: boolean;
  /** Distance in meters, when known — drives distance-milestone unlocks. */
  distanceMeters?: number;
  /** Local start hour 0–23, when known — drives the early-bird unlock. */
  startHourLocal?: number;
}

/** Everything that happened on one resolved calendar day. */
export interface GardenDayInput {
  date: LocalDate;
  completedRuns: CompletedRunInput[];
  /** A planned rest day that was correctly observed. */
  restObserved: boolean;
  /** Runs explicitly skipped or aged out, resolved on this date. */
  missedRuns: Array<{
    workoutId: string;
    /** The missed session's discipline (v8). Only a missed run costs water; absent reads as a run, as before v8. */
    discipline?: "run" | "strength" | "yoga";
  }>;
  restModeActive: boolean;
  /** True when no plan covers this day (plan gap → no penalties). */
  planGap: boolean;
  /** On week-boundary days: previous week's plan adherence 0..1. */
  weekAdherence?: number;
  /** Non-discipline sports completed this day (raw; the engine applies the
   * effort threshold). Absent on days without adventures — stored inputs
   * from before the adventures engine replay unchanged. */
  adventures?: Array<{ sport: string; trainingLoad?: number; durationMin?: number }>;
  /** Coros recovery 0-100 for this date (higher = more recovered), when known. */
  recoveryScore?: number;
  /** The night into this morning settled the body (sleep HRV inside the
   * athlete's own band, or recovery ≥ 60), when known. Absent = no reading —
   * never a bad night (sleep/recovery 0020). */
  settledNight?: boolean;
  /** A dewy morning: settled night AND a run within DEW_TENDED_DAYS —
   * computed by the worker from durable data (activities + daily_health), so
   * a genesis replay and the incremental sim derive the SAME answer. The
   * engine never re-derives tended-ness: a state-based test read clocks that
   * dew itself freezes, and a snapshot-backfill test diverged between replay
   * paths (verify round 1, findings 1–2). Implies settledNight. */
  dew?: boolean;
  /** True on the day after a coached plan completed at ≥85% adherence. */
  coachedBlockCompleted?: boolean;
  /** The day is still under way: hold its end-of-day costs (decay, discipline clocks, neglect, bloom fade). Set only
   * by the worker's same-day preview, never stored, so durable replays are unchanged. */
  dayInProgress?: boolean;
}

export interface DayResult {
  snapshot: GardenSnapshot;
  events: GardenEvent[];
  /**
   * This day's adventure shield, as the engine itself computed it — undefined
   * only on the idempotent no-op paths (date already simulated, or before
   * genesis) where no day was actually processed. Lets a caller folding
   * several days forward (e.g. the worker's same-day preview) read the
   * shield of the exact day it rendered, instead of re-deriving it from
   * state captured before the fold ran (C11: that re-derivation can
   * disagree with what a multi-day fold actually did — a banked grace day
   * the fold consumed on an intermediate day, or an adventure the fold
   * logged that the pre-fold state didn't know about yet).
   */
  shield?: { adventureFrozen: boolean; graceDay: boolean; dewToday?: boolean };
}

/** Dew forms only on a tended garden: a RUN within this many days (option C
 * — sleep multiplies running, it can never substitute for it; verify round 1
 * finding 2 showed any-discipline tending let sleep + two yoga sessions a
 * week pin the run clock forever). Consumed by the worker's buildDayInput —
 * the engine itself never derives tended-ness. */
export const DEW_TENDED_DAYS = 3;
/** Settled nights a Mon–Sun week needs to count as steady. Nights without a
 * reading count for nothing, in either direction. */
export const STEADY_WEEK_NIGHTS = 5;
