/**
 * The plan's core reads, declared once: `GET /api/plan/today` (`TodayDto`, the Today screen) and
 * `GET /api/plan/workouts` (`PlanDto`, the plan's workouts in a window), with the `WorkoutDto` every plan read carries.
 * The worker (routes/plan.ts) checks its answers against these with `satisfies`, so drift is a compile error; the typed
 * client (`@rg/api-client`) re-exports them under its old names (`TodayResponse`, `PlanResponse`).
 */
import type { GardenConditionWord, GardenWeatherState } from "./garden.js";
import type { GardenStoredEvent } from "./garden-dto.js";
import type { ReadinessVerdict } from "./readiness.js";
import type { SessionLead } from "./session-dose.js";
import type { CalendarSyncState, CompletionState, ContentState, CorosSyncState, WorkoutSyncView } from "./states.js";
import type { SyncAction } from "./sync-action.js";
import type { WatchCoverageView } from "./watch-coverage.js";
import type { WorkoutDoc } from "./workout-doc.js";

export interface WorkoutDto {
  id: string;
  /**
   * Where the row came from: program | on_demand | studio | template for the app's own sessions (studio and template
   * rows are document workouts, played from their document); null for rows not yet labelled.
   */
  origin?: string | null;
  /** How far an app session's content has got; null for rows that have none. */
  contentState?: ContentState | null;
  /** The program an app session belongs to (a Studio or template row: the account's Studio programme); null otherwise. */
  programId?: string | null;
  /** The plan the row is in — a coach block, a watch plan, a programme — whatever made it. Absent from an older server. */
  planId?: string;
  /**
   * The app made this workout: one of its own sessions (a programme's slot, an on-demand session, a Studio or template
   * workout) or one the thread coach created. Absent for anything else — an import, and a COROS session the coach
   * eased. The yoga kind of an app-made workout is "Mobility" (the owner, 2026-10-16).
   */
  appMade?: boolean;
  /** Human display name — the server substitutes category words when COROS
   * sent an opaque code ("T1004"); the raw code rides in corosName. */
  title: string;
  corosName?: string;
  category: string;
  qualitySubtype?: string | null;
  sport: string;
  originalPlanDate: string;
  lastVerifiedCorosDate: string;
  effectiveDate: string;
  effectiveTime: string;
  workoutSeconds: number | null;
  estimateSource?: string;
  calendarSeconds: number;
  stageSummary?: string | null;
  calendarSyncState: CalendarSyncState;
  corosSyncState: CorosSyncState;
  /** The row carries a COROS watch address. Absent otherwise. */
  hasWatchAddress?: boolean;
  /** The APP put this session on the watch (verified create + address, writes
   * on), so removing it takes it back off the watch. Absent for imported,
   * never-pushed and already-unpushed sessions — whose watch copy a remove
   * leaves alone. */
  appPushed?: boolean;
  /** The athlete left the watch's earlier version of this session as it is: the row still says so (`corosSyncView`
   * `content_stale`), the account line no longer counts it. Never on an app-built session (the mirror replaces its
   * copy; Leave is gone for it — the watch mirrors the plan §3.6). */
  watchVersionLeft?: true;
  /** An adopted session (a coach or watch-plan one taken into the Studio) still to run whose old copy the watch holds:
   * its own Send replaces that copy (`corosSyncView` `content_stale` until then). Absent otherwise. */
  watchHoldsOldCopy?: true;
  /** Derived per-workout view (sync-transparency Task 10) — `corosSyncState`'s
   * vocabulary plus `content_stale`, the one value only a derivation can
   * produce (see `WorkoutSyncView`). Computed fresh from the open content
   * intent + in-flight/failed jobs rather than echoed from the stored column.
   * Optional: absent on any DTO a route hasn't opted into deriving. */
  corosSyncView?: WorkoutSyncView;
  /**
   * WHAT THE WATCH WILL SHOW — coverage plus enumerated reasons, computed by
   * the same rules that decide the push (`@rg/domain` watch-coverage.ts), so
   * the disclosure cannot drift from the wire.
   *
   * ABSENT is the common case and means "nothing to disclose": either the
   * whole session crosses, or its content came from COROS in the first place.
   * A normal synced run therefore carries this field never, and is exactly as
   * quiet as it was before the field existed.
   */
  watchCoverage?: WatchCoverageView;
  /**
   * WHAT TO DO ABOUT IT — the agent (`app` / `athlete` / `nobody`), the code the
   * copy keys off, and the control that genuinely performs it, if any
   * (`@rg/domain` sync-action.ts).
   *
   * The two fields above say THAT something is off; this one is the half the
   * athlete asked for. ABSENT means there is nothing to do, which is every
   * fully-synced session and every session whose day has passed — so this field
   * never makes a healthy card noisier.
   */
  syncAction?: SyncAction;
  completionState: CompletionState;
  archived: boolean;
  /** A Studio document is stored on the row. Absent from an older server. */
  hasDoc?: boolean;
  /**
   * A lift/mobility session's prescription, one line per movement, already
   * formatted (`formatExercise`) and already name-resolved server-side.
   * `onWatch: false` means the athlete's synced COROS library has no
   * matching movement — the session is real and stays in the app, it just
   * can never be written to the watch. Absent for runs and rest days, and
   * for any route that hasn't opted into loading it.
   */
  exercises?: Array<{
    name: string;
    line: string;
    onWatch: boolean;
    /** The library move the name resolves to, when it is one: the sheet explains the move. Absent from an older server. */
    moveId?: string;
  }>;
  /** Set when the exercise list is a CIRCUIT cycled this many times. */
  exerciseRounds?: number;
}


/** A switched-on condition profile as the UI labels it: its check's label and scale, and its care label. */
export interface ConditionViewDto {
  profileId: string;
  /**
   * `anchors`: a few reference points on the scale, in the profile's words (ascending; none = nothing shown). Optional
   * so an answer cached before they existed still reads.
   */
  check: { label: string; min: number; max: number; anchors?: Array<{ value: number; words: string }> };
  /** The care block's label; null = the profile has no care content. */
  care: string | null;
}


export interface TodayDto {
  today: string;
  nextWorkout: WorkoutDto | null;
  upcoming: WorkoutDto[];
  /** Every live row dated today, by time. `build` is the app session's current build, when it has one. */
  todaySessions: Array<{
    workout: WorkoutDto;
    /** `place` = the build's place name; `lead` = its moves in one line (`sessionLead`). Either is absent only for a
     * stored build that lacks what it reads. */
    build: {
      mode: "recovery" | "consistent" | "build";
      theme: string | null;
      minutes: number;
      place?: string;
      lead?: SessionLead;
      /** A document workout's effort: said in place of the mode. */
      effort?: WorkoutDoc["intent"]["effort"];
    } | null;
    /**
     * The session's sent build is on the watch (Phase 3): its push verified and the row holding the copy's address.
     * Today marks it "On your watch". False while the switch is off; absent from a payload cached before Phase 3.
     */
    onWatch?: boolean;
  }>;
  /**
   * "Log your session" (Phase 3): today's and yesterday's sessions done on the watch whose quick review is offered —
   * the program's name, the session's day, how long the watch session ran. Empty while the switch is off; absent from a
   * payload cached before Phase 3.
   */
  watchReviews?: Array<{ workoutId: string; title: string; date: string; seconds: number; category: string }>;
  /** The condition chips: switched-on profiles with today's reading; empty without an active program. */
  conditions: Array<ConditionViewDto & { today: { value: number | null; feelingOff: boolean } | null }>;
  unresolved: WorkoutDto[];
  needsAttention: WorkoutDto[];
  sync: {
    pendingCorosJobs: number;
    corosConnected: boolean;
    corosWritesEnabled: boolean;
    calendarConnected: boolean;
  };
  readiness: {
    latest: {
      date: string;
      restingHeartRate: number | null;
      hrv: number | null;
      recoveryScore: number | null;
      trainingLoad7d: number | null;
      /** COROS's "hours until fully recovered", stamped on the current day
       * only (sleep/recovery 0020). */
      fullRecoveryHours?: number | null;
    } | null;
    baseline: { restingHeartRate: number | null; hrv: number | null } | null;
    sampleDays: number;
    /** The server's one judgement on those numbers — null when the evidence
     * is too thin to have one, in which case surfaces show nothing at all. */
    verdict: ReadinessVerdict | null;
    /** The athlete's own sleep-HRV band (COROS base ± sd), when known —
     * what "usually" means, said precisely. */
    band?: { lo: number; hi: number } | null;
    /** Last 7 nights ending today, oldest first; "gap" = no reading. */
    nights?: Array<{ date: string; state: "settled" | "low" | "gap" }>;
    /** Last night's sleep, when a record exists (prod: only after the sleep
     * connection ships; fixtures carry it today). */
    sleep?: { durationSeconds: number; deepSeconds: number | null; remSeconds: number | null } | null;
  };
  /** The coach's own weekly action line, already gated by the 72h staleness
   * rule server-side (absent/stale → null). It was written about the WEEK,
   * never about today's readiness — surfaces must label and date it. */
  focus: { text: string; at: string } | null;
  /** The streak band (System 1): exactly 12 ISO weeks oldest-first (last is
   * always the current week), a 12-week adherence percentage (null until
   * anything has resolved), and the garden's own consistency streak. */
  consistency: {
    weeks: Array<{ weekStart: string; band: "full" | "partial" | "quiet" | "current" }>;
    adherencePct: number | null;
    streakWeeks: number;
  };
  garden: {
    condition: GardenConditionWord;
    weather: GardenWeatherState;
    plants: number;
    /** The latest durable rows (`recentGardenEvents`), every column: an empty one is `null`. */
    recentEvents: GardenStoredEvent[];
    wateredYesterday: boolean;
  } | null;
}


export interface PlanDto {
  today: string;
  plan: { name: string; startDate: string | null; endDate: string | null } | null;
  corosWritesEnabled: boolean;
  workouts: WorkoutDto[];
}
