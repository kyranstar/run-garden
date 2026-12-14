import type {
  EarnedGround,
  EngineGardenState,
  GardenEvent,
  GardenPlant,
  GardenSnapshot,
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

/** The snapshot's shapes live in `@rg/domain` (garden-snapshot.ts), so the garden's DTOs can carry them. */
export type { EarnedGround, EngineGardenState, GardenSnapshot, GroundKind } from "@rg/domain";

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
