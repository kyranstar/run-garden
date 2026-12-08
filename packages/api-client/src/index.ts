import type {
  AdaptiveConfig,
  CorosSyncState,
  CalendarSyncState,
  CompletionState,
  GardenConditionWord,
  GardenEvent,
  GardenWeatherState,
  GrowthBodyDto,
  WrappedDto,
  GrowthPeriod,
  LineBlock,
  ObjectiveBoardDto,
  ObjectiveCreate,
  ObjectiveDto,
  ObjectiveProgressDto,
  ObjectiveUpdate,
  PerformedEntry,
  PerformedSessionWire,
  PerformedSet,
  ProfileDto,
  ProfileUpdate,
  ReadinessVerdict,
  SessionLead,
  SessionMode,
  SyncAction,
  TrainingLine,
  UserPreferences,
  WatchCoverageView,
  Weight,
  WorkoutDoc,
  WorkoutSyncView,
} from "@rg/domain";
import type {
  AerobicEfficiencyValue,
  ConditionTrendValue,
  ConsistencyReport,
  DecouplingValue,
  Discipline,
  EvidenceCard,
  InterpretedMetric,
  LiftTopSetsValue,
  MetricResult,
  StoredRecord,
  WeeklyTrainingReport,
  WeeklyVolumeValue,
} from "@rg/analytics";
import type {
  Alternative,
  Block,
  BlockId,
  ExerciseRecord,
  FormatId,
  HistorySession,
  RecordsState,
  Step,
  Swaps,
  Target,
} from "@rg/session-engine";

/**
 * Typed client for the Run Garden worker API. Same-origin; cookie sessions.
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
  ) {
    super(`api_${status}`);
  }
}

/** Default request deadline. A hung connection (mobile switching networks)
 * otherwise left spinners spinning forever — React Query only retries once a
 * request actually REJECTS. Long-running AI calls pass their own budget. */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * No deadline at all — for a request the UI FIRES rather than waits on.
 *
 * The coach's wake thinks for minutes inside its own request (a detached
 * `waitUntil` is cancelled seconds after the response — measured in prod,
 * 2026-08-17), and an abort is the one thing that could cut that thinking
 * short: the worker demonstrably keeps working after the client goes away,
 * but not after the connection is torn down. So these are sent with no
 * signal, and nothing in the UI depends on them settling — the reply arrives
 * through `coachState`'s `coachThinking` poll instead.
 */
export const NO_DEADLINE = null;

async function request<T>(
  path: string,
  init?: RequestInit,
  timeoutMs: number | null = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    signal: timeoutMs === null ? undefined : AbortSignal.timeout(timeoutMs),
    ...init,
  });
  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, body);
  }
  return (await res.json()) as T;
}

export const get = <T>(path: string) => request<T>(path);
export const post = <T>(path: string, body?: unknown, timeoutMs?: number | null) =>
  request<T>(
    path,
    { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) },
    timeoutMs,
  );

/** AI generation legitimately runs for minutes — never cut it off client-side. */
const AI_TIMEOUT_MS = 15 * 60_000;

/** A caller's signal that also aborts after `ms` (the request's own deadline), where the browser can combine them. */
function withDeadline(signal: AbortSignal, ms: number): AbortSignal {
  const any = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  return typeof any === "function" ? any([signal, AbortSignal.timeout(ms)]) : signal;
}

/**
 * The coach designer's model call has this long, at most (the worker's llm-messages.ts `TIMEOUT_MS`, the two pinned
 * equal by a test): a step still at work past it is taking longer than usual, and the run view says so.
 */
export const DESIGN_MODEL_DEADLINE_MS = 10 * 60_000;

export const put = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "PUT", body: JSON.stringify(body) });

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface WorkoutDto {
  id: string;
  /** Kept off the watch by the athlete: the mirror makes no copy until cleared. Absent from an older server. */
  watchOff?: boolean;
  /**
   * Where the row came from: program | on_demand | studio | template for the app's own sessions (studio and template
   * rows are document workouts, played from their document); null for rows not yet labelled.
   */
  origin?: string | null;
  /** How far an app session's content has got; null for rows that have none. */
  contentState?: "outline" | "built" | "started" | "done" | null;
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

export interface TodayResponse {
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
    recentEvents: GardenEvent[];
    wateredYesterday: boolean;
  } | null;
}

/** A paired phone (native device sign-in), as Settings → Devices lists it (`GET /api/native/devices`). */
export interface NativeDeviceDto {
  /** The SHA-256 of the device's token: what Confirm and Revoke name. Never the token itself. */
  id: string;
  label: string;
  state: "pending" | "active";
  /** The 4 digits the phone shows too, while pending. */
  check: string | null;
  createdAt: string;
  confirmedAt: string | null;
  lastUsedAt: string | null;
  expiresAt: string;
  /** Active and expiring within 7 days: re-pair soon. */
  expiresSoon: boolean;
  /** What it may reach, as the worker stores it: `training-slice-v1`, `training-v2`, `training-v3`, `training-v4`, `training-v5` (or one a newer worker knows). */
  scope: string;
  /** The scope Settings can grant it now (its next, while active), else null. */
  nextScope: string | null;
  /** The scope Settings can step it back to now (the one below, while active), else null. */
  previousScope: string | null;
}

export interface NativeDevicesResponse {
  /** The kill switch: off, Pair answers 404 (listing and revoking still answer). */
  enabled: boolean;
  devices: NativeDeviceDto[];
}

/** `GET /api/native/me`: the phone's account read (the cookie's too, with `device: null`). */
export interface NativeMeResponse {
  userId: string;
  /** R1.1: the account's IANA time zone ("America/New_York"), the clock every date and time the phone sends is judged on. */
  timezone: string;
  device: { label: string; expiresAt: string; scope: string } | null;
}

// ── A `training-v5` phone's library, take-back, switch A and coach answers (R1, DESIGN-3 §3.5): the wire's shapes ──────────

/** `GET /api/native/templates`: the account's saved workouts, without documents. */
export interface NativeTemplatesResponse {
  templates: Array<{ id: string; name: string; minutes: number | null; discipline: string | null; pinned: boolean; uses: number; lastUsedAt: string | null; updatedAt: string }>;
}

/** One move of *What's in it*, exactly these keys: a document session's ahead (`NativeAheadResponse`) and a saved workout's. */
export interface NativeMove {
  /** The library's id for a move of the library's (the account's own included); null for a free move or a run segment. */
  exerciseId: string | null;
  name: string;
  /** In words, as the session sheet says a dose ("2 rounds · 2 × 12", "30 s each side", "10 min"). */
  dose: string;
}

/** `GET /api/native/templates/:id`: one saved workout, its document and what it derives to. */
export interface NativeTemplateResponse {
  id: string;
  name: string;
  /** Null when the stored document no longer reads; then `derived`, `minutes`, `discipline` and `moves` are null too. */
  doc: WorkoutDoc | null;
  derived: ({ estimatedMinutes: number; discipline: string; category: string; mode: string; watchStepCount: number } & Record<string, unknown>) | null;
  minutes: number | null;
  discipline: string | null;
  /** R1.1: *What's in it*, from the renderer `/sessions/:id/ahead` uses, so the phone reads both with one decoder. */
  moves: NativeMove[] | null;
}

/** One verdict for the switched-on profiles together; never a profile's name. */
export type NativeVerdict = "ok" | "caution" | "never";

/** `GET /api/native/library`'s row, exactly these keys. */
export interface NativeLibraryRow {
  id: string;
  name: string;
  family: string;
  regions: string[];
  equipment: { all: string[]; oneOf: string[] };
  difficulty: number;
  summary: string;
  lastDoneOn: string | null;
  pinned: boolean;
  excluded: boolean;
  verdict: NativeVerdict;
}

export interface NativeLibraryResponse {
  items: NativeLibraryRow[];
  matched: number;
  /** The next page's cursor, or null at the end. */
  next: string | null;
}

/** `POST /api/native/templates/:id/place`'s answer: the row written and its take-back receipt (`repeated` for a resend). */
export interface NativePlaceResponse {
  workoutId: string;
  receiptId: string;
  date: string;
  time: string;
  repeated?: true;
}

export type NativeCompensation = { provider: "watch" | "calendar"; state: "pending" | "done" | "failed" };
export type NativeTakeBackRefusal =
  | "expired"
  | "past"
  | "executed"
  | "ineligible"
  | "cant_restore"
  | "has_dependents"
  | "group_incomplete"
  | "changed_since"
  | "group_refused"
  | "not_attempted";
/** How a session stands now, in the phone's words (a `changed_since` refusal's `now`). */
export interface NativeSessionNow {
  date: string | null;
  time: string | null;
  state: string | null;
  archived: boolean;
  title: string | null;
  minutes: number | null;
}
export type NativeTakeBackOutcome =
  | { receiptId: string; outcome: "taken_back"; op: "create" | "revise" | "move" | "skip"; workoutId: string; at: string; compensation: NativeCompensation[] }
  | { receiptId: string; outcome: "already_taken_back"; op: "create" | "revise" | "move" | "skip"; workoutId: string; at: string | null; compensation: NativeCompensation[] }
  | { receiptId: string; outcome: "not_found" }
  | { receiptId: string; outcome: "refused"; error: NativeTakeBackRefusal; why: string; receiptIds?: string[]; now?: NativeSessionNow | null };

/** `POST /api/native/take-back`'s answer: each receipt's outcome in the order named, and those left for the next request. */
export interface NativeTakeBackResponse {
  requestId: string;
  outcomes: NativeTakeBackOutcome[];
  remaining: string[];
}

/** `GET /api/native/receipts/:id`. */
export interface NativeReceiptResponse {
  id: string;
  source: "place" | "coach_approve";
  op: "create" | "revise" | "move" | "skip";
  workoutId: string;
  status: "open" | "taken_back" | "expired";
  createdAt: string;
  expiresAt: string;
  takenBackAt: string | null;
  compensation: NativeCompensation[];
}

/** `GET`/`PUT /api/native/sharing`: switch A on this phone. */
export interface NativeSharingState {
  toTraining: boolean;
  disclosureVersion: string | null;
  setAt: string | null;
}

/** A designed proposal's read, R1's fields: beside its manifest on the laptop; a phone's read is these alone, with `titles`. */
export interface DesignProposalVersionFields {
  version: string;
  complete: boolean;
  /** `status` "unfinished": its run ended without its finish (in words, at its cap) — never a phone's to approve. */
  missing?: { status: string; error: string | null; line: string | null };
  opsSummary: Array<{
    opId: string;
    op: "add" | "revise" | "move" | "skip" | "ease" | "other";
    workoutId?: string;
    day: string;
    start?: string;
    minutesBefore?: number;
    minutesAfter?: number;
    category?: string;
    outcome?: string;
    /** A move's day and time before it. */
    dayBefore?: string;
    startBefore?: string;
  }>;
  /** A phone's read: each designed workout's line by op, from its minutes and category ("30 min strength"). */
  titles?: Record<string, string>;
  receipts: Array<{ opId: string; receiptId: string }>;
  takeBackable: string[];
}

/** A chip as a phone reads it (`GET /api/coach/nudges`): its id, kind and subject, a day when the subject is one, and the
 * app's label for its kind — never its words. A tap sends `{chip: id}` with the run create; the server looks up its words. */
export interface CoachChipDevice {
  id: string;
  kind: string;
  subject?: string;
  date?: string;
  label: string;
  proposalId?: string;
}

/** `GET /api/coach/nudges` as a phone reads it. */
export interface CoachNudgesDevice {
  nudges: CoachChipDevice[];
  ready?: CoachChipDevice[];
  opening?: { id: string; source: "review" | "session" | "read"; line: string; chips: CoachChipDevice[]; workoutId?: string; weekStart?: string };
}

/** `POST /api/coach/memory` from a phone: one stated line, under the words the owner accepted (switch A's version). */
export interface CoachToldNoteBody {
  kind: "note" | "fact" | "rule";
  body: string;
  clientId: string;
  consent: string;
}

/** A memory item as a phone reads it (never the account's id or the ids in its provenance). */
export interface CoachMemoryItemDevice {
  id: string;
  kind: string;
  body: string;
  confidence: string;
  pinned: boolean;
  expiresAt: string | null;
  learnedAt: string | null;
  source: string | null;
}

// ── A `training-v4` phone's plan reads (stage 2c, DESIGN-2c §2): the shapes the worker answers, for the harness and tests ──

/** A planned session on one of the phone's days (`GET /api/native/days`). */
export interface NativeDaySessionDto {
  id: string;
  /** As stored: what LifeOS matches on. */
  title: string;
  /** The web's words for an opaque title; present only when they differ. */
  label?: string;
  sport: string;
  category: string;
  /** `HH:MM`, or null for an untimed row. */
  time: string | null;
  minutes: number | null;
  /** `completion_state` as stored: scheduled, unresolved, completed, skipped, missed, or a later word. */
  state: string;
  doneAt: string | null;
  doneBy: "app" | "coros" | "said_done" | null;
  movedFrom: string | null;
  kind: "course" | "programme" | "on_demand" | "studio" | "template" | "coach" | "watch_plan" | "other";
  planName: string | null;
  content: "document" | "engine" | "outline" | "stages" | "none";
  written: boolean;
  docRev: number | null;
  underWay: boolean;
  /** Advice only: what the plan routes would take now. */
  can: { move: boolean; skip: boolean; unskip: boolean };
}

/** A run, lift or yoga session that completed no planned session, on its own day (never on a day ahead). */
export interface NativeDayExtraDto {
  id: string;
  sport: "run" | "strength" | "yoga";
  title: string;
  /** The local start, `HH:MM`; null when the activity has none. */
  time: string | null;
  seconds: number;
  /** A run's distance; null for any other sport. */
  distanceMeters: number | null;
  source: string;
}

export interface NativeDayDto {
  date: string;
  tense: "past" | "today" | "ahead";
  rest: boolean;
  partial: "capped" | null;
  sessions: NativeDaySessionDto[];
  extras: NativeDayExtraDto[];
}

/** `GET /api/native/days?from&to`. */
export interface NativeDaysResponse {
  version: 1;
  /** The account's today: every tense and date rule follows it. */
  today: string;
  readAt: string;
  /** The COROS connection's last read, or null. */
  corosReadAt: string | null;
  days: NativeDayDto[];
}

/** One row of the phone's History (`GET /api/native/history`). */
export interface NativeHistoryRowDto {
  /** The activity's id, or `said:<workoutId>`. */
  id: string;
  date: string;
  time: string | null;
  /** app | coros | import, or said_done. */
  source: string;
  sport: string;
  title: string;
  seconds: number | null;
  distanceMeters: number | null;
  planned: { workoutId: string; title: string; label?: string; category: string; date: string } | null;
  extra: boolean;
  moves: { done: number; planned: number | null } | null;
  sets: Array<{
    exerciseId: string;
    name: string;
    sets: Array<{ reps: number | null; seconds: number | null; load: { v: number; u: "lb" | "kg" } | null; side: "left" | "right" | null }>;
  }> | null;
  note: string | null;
}

/** `GET /api/native/history?before&limit`. */
export interface NativeHistoryResponse {
  version: 1;
  today: string;
  readAt: string;
  corosReadAt: string | null;
  rows: NativeHistoryRowDto[];
  /** The next page's `before`, or null at the end of the year. */
  next: string | null;
  capped: boolean;
}

/** `GET /api/native/sessions/:id/ahead`: *What's in it*, built in memory. */
export interface NativeAheadResponse {
  workoutId: string;
  date: string;
  today: string;
  basis: "document" | "engine" | "course" | "stages" | "none";
  title: string;
  label?: string;
  minutes: number | null;
  place: { id: string; name: string } | null;
  moves: NativeMove[];
  summary: string | null;
  docRev: number | null;
  distanceMeters: number | null;
}

/** Settings → Developer → LifeOS QA (`GET /api/qa/status`; the owner's only — anyone else's is a 404). */
export interface QaStatusDto {
  qa: { userId: string; accountTag: string; createdAt: string | null } | null;
  today: string;
  /** Every row the QA account holds, in all. */
  rows: number;
  devices: Array<{ state: string; scope: string; label: string; lastUsedAt: string | null }>;
  plan: Array<{ title: string; date: string; time: string; state: string }>;
}

/** A QA pairing code, with the run's tokens (`POST /api/qa/pairings`, the owner's laptop only). */
export interface QaMintDto {
  code: string;
  expiresAt: string;
  scope: string;
  planToken: string;
  harnessToken: string;
  harnessExpiresAt: string;
  accountTag: string;
}

/**
 * One step of the checked purge (each within the worker's per-request budget): what it removed, per table; until `done`, the
 * tables still holding rows; once done, every table counted again (all zero) and their total.
 */
export interface QaPurgeDto {
  done: boolean;
  removed: Record<string, number>;
  remaining: Record<string, number>;
  total: number;
}

export interface MeResponse {
  userId: string;
  email: string;
  connections: Array<{
    provider: string;
    status: string;
    lastSyncAt: string | null;
    lastErrorCategory: string | null;
  }>;
  fixtureMode: boolean;
  /** Set while a restore has begun and not finished. */
  restore: RestoreStatus | null;
}

/** An unfinished restore: when it began, and the file it was restoring. */
export interface RestoreStatus {
  restoreId: string;
  startedAt: string | null;
  /** When its begin or last page arrived. */
  heartbeatAt: string | null;
  /** Still running (a page arrived under two minutes ago) — on this device
   * or another — rather than abandoned. */
  running: boolean;
  fileExportedAt: string | null;
  fileExportedFrom: string | null;
}

export interface CandidateResponse {
  candidates: Array<{
    date: string;
    time: string;
    window: "morning" | "evening";
    explanation: string;
    warnings: string[];
    daysMoved: number;
  }>;
  blockedReason?: string;
  skipOption: { explanation: string };
  /** False when Google free/busy couldn't be checked — "open" claims are
   * then unverified (audit#2 #16). */
  busyChecked?: boolean;
}

export interface PlanResponse {
  today: string;
  plan: { name: string; startDate: string | null; endDate: string | null } | null;
  corosWritesEnabled: boolean;
  workouts: WorkoutDto[];
}

export interface ActivityDto {
  id: string;
  startTime: string;
  startTimeLocal: string | null;
  date: string;
  title: string | null;
  sport: string;
  durationSeconds: number;
  distanceMeters: number | null;
  avgPaceSecPerKm: number | null;
  /** Total climb, when the watch recorded it — the terrain signal. */
  elevationGainMeters?: number | null;
  /** COROS training load, when reported — drives the effort chip. */
  trainingLoad: number | null;
  /** Average heart rate, when a watch recorded one — the watch's on a merged app + watch row; never an import's. */
  avgHeartRate?: number | null;
  /** Self-reported feel 1-5 from the watch, when present. */
  feel: number | null;
  /** Compact lap profile (seconds + pace per lap, in order) for the
   * pace-shape micro chart; null when fewer than two laps exist. */
  laps: Array<{ s: number; p: number | null }> | null;
  /**
   * What was logged in this session (app, watch review, import or the watch
   * itself), by exercise in the order done — names already in words, weights
   * as typed (the watch's own copy in the athlete's unit). Null when nothing was logged.
   */
  logged?: LoggedExerciseDto[] | null;
  /** The performed session behind the row (Phase 2d): where it came from and what it was. Null when there is none. */
  performed?: PerformedSummaryDto | null;
  /** The planned workout this run completed, or null if it was unplanned. */
  matched: { workoutId: string; title: string; category: string; date: string } | null;
  /** A run, lift or yoga session that completed no planned workout, which the garden counts as an extra one. */
  extra?: boolean;
}

/** What a performed session was, as the Activity feed shows it (worker: services/logged-sets.ts). */
export interface PerformedSummaryDto {
  /** The session's own id (coach everywhere: the coach is asked from it); absent from an older server. */
  id?: string;
  /** The app's own save, a watch review, an import, or the watch's derived copy. */
  source: "app" | "watch_review" | "import" | "watch";
  mode: "recovery" | "consistent" | "build" | null;
  /** The theme's name. */
  theme: string | null;
  /** Check values around the session, labelled by the profile itself (`check.label`). */
  checks: Array<{ profileId: string; label: string; pre: number | null; post: number | null }>;
  /** Moves played with no set logged: how many, and their time. */
  played: { moves: number; seconds: number } | null;
}

/** One logged set, as the activity feed shows it. */
export interface LoggedSetDto {
  reps: number | null;
  seconds: number | null;
  /** The athlete's own record (app, watch review, import) as typed; the watch's copy in the athlete's unit. Null for a bodyweight or timed set. */
  load: { v: number; u: "lb" | "kg" } | null;
  side: "left" | "right" | null;
}

/** One exercise of a logged session and its sets. */
export interface LoggedExerciseDto {
  exerciseId: string;
  name: string;
  sets: LoggedSetDto[];
}

export interface SettingsResponse {
  prefs: UserPreferences;
  llm: {
    spentDollars: number;
    warnDollars: number;
    cutoffDollars: number;
    maxDollars: number;
    warn: boolean;
    cutoff: boolean;
    /** When the AI gateway started answering 402 (out of credits), or null. */
    outOfCreditsSince?: string | null;
    /** The automatic activity reads are paused: the week's spend reached their reserve. */
    autoReadsPaused?: boolean;
  };
}

/** How balanced run/strength/yoga are right now — mirrors @rg/garden-engine's DisciplineBalance. */
export interface DisciplineBalance {
  run: { days: number; health: number };
  /** `days: null` = never recorded — render "not yet", not a recency. */
  strength: { days: number | null; health: number };
  yoga: { days: number | null; health: number };
  /** How balanced the garden is overall: the weakest discipline sets the pace. */
  overall: number;
}


/**
 * One day of `GET /api/garden/timeline` (worker route:
 * apps/worker/src/routes/garden.ts). `view` mirrors
 * `GardenTimelineDay["view"]` (garden-sync.ts) — loosely typed like
 * `api.garden()`'s payload above; the UI casts `snapshot` to `GardenSnapshot`
 * from `@rg/garden-engine` (not a dependency here) the same way it already
 * casts `api.garden()`'s snapshot. */
export interface GardenTimelineDayDto {
  date: string;
  view: {
    snapshot: Record<string, unknown>;
    condition: GardenConditionWord;
  };
}

export interface GardenTimelineResponse {
  days: GardenTimelineDayDto[];
}

// ── The coach (spec: docs/superpowers/specs/2026-08-06-coach-*-design.md) ──

export interface CoachMessageDto {
  id: string;
  role: "coach" | "user" | "receipt";
  body: string;
  refs: {
    proposalId?: string;
    memoryIds?: string[];
    questionId?: string;
    kind?: "analysis";
    activityId?: string;
    /** Marks an inert "couldn't think" / "resting" receipt (audit C4/C14) —
     * lets the thread collapse repeats of exactly these without also
     * merging unrelated receipts that happen to share body text. */
    wakeFailure?: boolean;
    /** The briefing's one action line (rework spec §3) — surfaced on the
     * plan page's weekly brief. */
    focus?: string;
  };
  at: string;
  /** Client-only: set on an optimistic echo whose send failed (audit C16).
   * Never sent by the server — undefined for every persisted message. */
  failed?: boolean;
}

/** One ambient read from the perception ledger (rework spec §2). A 202
 * `{status:"working"}` (someone else is generating) surfaces as
 * `read: undefined` — poll again shortly. */
export interface CoachAnalyzeResult {
  read?: { id: string; glance: string; body: string; flags: string[]; at: string };
  cached?: boolean;
  status?: "working";
}

export interface CoachProposalDto {
  id: string;
  title: string;
  evidence: string;
  rationale: string;
  flags: string[];
  ops: unknown[];
  /** `rejected` = the guardrails found something FATAL in it and the coach's
   * convergence retries could not fix it. Kept, inspectable, never
   * approvable — the draft is not lost, it just cannot be applied. `partially_approved`: a designed proposal (Stage 3)
   * some of whose workouts are in the plan, the rest still the athlete's to decide. */
  status: "pending" | "partially_approved" | "approved" | "declined" | "superseded" | "expired" | "rejected";
  createdAt: string;
  expiresAt: string;
  resolvedAt?: string | null;
  /** workoutId → the plan's state when this APPLIED (manifest 0019) —
   * settled cards read this, never the live plan. */
  appliedRefs?: Record<string, { date?: string; summary?: string; durationMinutes?: number }> | null;
  /** Rendered selector intents — "every strength session, 22 Sep – 1 Nov".
   * The ops below are already expanded, so this is the only thing that says
   * twelve lines were one request. */
  selectors?: string[] | null;
  /** What a structural proposal assumes to be true, shown above the approve
   * button so the assumption can be rejected without the plan. */
  premise?: string | null;
}

export interface CoachQuestionDto {
  id: string;
  body: string;
  chips: string[];
  askedAt: string;
}

export interface CoachMemoryItem {
  id: string;
  /** `observation`: what the coach noticed from outcomes, with its evidence (memory v2). */
  kind: "fact" | "rule" | "note" | "observation";
  body: string;
  /** Where it came from: the thread coach's cause (message, question, open, manual), a coach run's (athlete_words,
   * coach_inference, with its run), the old Studio's brief (studio_brief), or a post the athlete saved ("saved post",
   * with the post and its link). */
  provenance: { source: string; messageId?: string; runId?: string; planId?: string; postId?: string; url?: string | null; at: string };
  learnedAt: string;
  expiresAt: string | null;
  // Memory v2 (Stage 3 Task 10): the list's read has always carried these columns; typed now that it shows them.
  pinned?: boolean;
  confidence?: "stated" | "inferred" | "confirmed";
  /** The item that replaced this one (history), or null for a live item. */
  supersededBy?: string | null;
  updatedAt?: string | null;
}

/** `GET /api/coach/memory`: the live items, and the history a newer item superseded (memory v2). */
export interface CoachMemoryListDto {
  memory: CoachMemoryItem[];
  history?: CoachMemoryItem[];
}

/** `GET/PUT /api/coach/preferences` (Settings → Coach, Stage 3 Task 10; 404 unless the coach designer is on). */
export interface CoachPreferencesDto {
  /** What the athlete set (`{}` when nothing). */
  coach: import("@rg/domain").CoachPreferences;
  /** The settings in force: what they set, else the defaults. */
  settings: import("@rg/domain").CoachSettings;
  /** The model the coach designer runs on, and its name in plain words. */
  model: { id: string; name: string };
}

/** `GET /api/coach/spend`: the rolling week's AI spend — the figure the weekly cap is checked against. */
export interface CoachSpendDto {
  since: string;
  spentMicros: number;
  spentUsd: number;
  warnMicros: number;
  cutoffMicros: number;
  /** Rehearsals' and replays' spend, apart from the athlete's (never in `spentMicros`), against their own cap. */
  rehearsalAndReplay?: { spentMicros: number; spentUsd: number; capMicros: number };
}

export interface CoachPlanDto {
  id: string;
  /** `mobility` exists: the coach files a mobility one-off in its own bucket
   * rather than stretching the running plan's dates, and that row reaches this
   * DTO. It was typed `"run" | "lift"` while the wire carried a third value. */
  discipline: "run" | "lift" | "mobility";
  name: string;
  status: "draft" | "active" | "completed" | "retired";
  startDate: string;
  endDate: string;
  /** Race day as the plan's surfaces draw it: the plan's own, else Settings' race day. */
  raceDate: string | null;
  /** A coach plan's OWN race (null: it names none), the one its sheet changes (`coachPlanRace`). Absent for a watch
   * plan or the Studio's, and in older payloads. */
  planRaceDate?: string | null;
  /** Who authored it: the coach, the Studio (lifting plans written to
   * COROS), or COROS itself (imported plans — read-only cards). Absent in
   * older payloads — treat as "coach". */
  source?: "coach" | "studio" | "coros";
  /**
   * `block` — a training block: a planned duration, weeks, a week counter, a
   * progress bar. `loose` — a container for one-off sessions that landed
   * outside every block ("Coach one-offs"): it has CONTENTS, not a duration,
   * and none of that vocabulary applies to it. Absent in older payloads —
   * treat as "block". */
  kind?: "block" | "loose";
  /** What a `loose` container holds. The row's own dates only record where its
   * one-offs happen to fall, so this is what the UI renders instead. */
  holds?: {
    sessions: number;
    done: number;
    firstDate: string | null;
    lastDate: string | null;
  };
}

/** A training line as `GET /api/coach/plans` answers it: each phase also says how many sessions it still has to do
 * (dated today or later; not archived, completed or rest). */
export type TrainingLineDto = Omit<TrainingLine, "phases"> & {
  phases: Array<LineBlock & { futureSessions: number }>;
};

/** `GET /api/coach/plans`: every block, the Studio's and COROS's entries (no one-off buckets), and the training lines
 * worked out from the coach's blocks. `lines` is absent in an older payload. */
export interface CoachPlansResponse {
  plans: CoachPlanDto[];
  lines?: TrainingLineDto[];
}

/** `GET /api/workouts/:id/doc`: a row's document and what is derived from it, or why there is none. */
export type WorkoutDocResponse =
  | {
      doc: WorkoutDoc;
      derived: { estimatedMinutes: number; discipline: string; category: string; mode: string; watchStepCount: number } & Record<string, unknown>;
      rev: number | null;
      /**
       * The row's origin. One the app did not author (`appAuthoredRow` false: a coach or watch-plan session, NULL) has
       * no session the app can build until a revise adopts it — the Studio's Start sends its document first.
       */
      origin: string | null;
    }
  | { doc: null; reason: "missing" | "invalid" };

/** One issue `validateWorkoutDoc` raises on a workout document: an error blocks, a warning is a cost shown. */
export interface DocIssueDto {
  /** Where in the document: "intent.focus[2]", "parts[1].format", "parts[1].items[0].libraryId". */
  path: string;
  code: string;
  /** Plain words for the athlete. */
  message: string;
  /** A replacement for the value at `path` (a library id, a vocabulary id, a format, an effort, or a dose as JSON). */
  fix?: string;
  severity: "error" | "warning";
}

/** A document workout as `POST /api/workouts` and `PUT /api/workouts/:id/doc` answer it. */
export interface DocWorkoutDto {
  id: string;
  date: string;
  /** "HH:MM". */
  time: string;
  title: string;
  intentSummary: string;
  category: string;
  sport: string;
  origin: "studio" | "template";
  contentState: "outline" | "built" | "started" | "done";
  completionState: string;
  docRev: number | null;
  /** Derived from the document. */
  minutes: number;
}

// ── A designed workout's proposal (Stage 3 Task 8; the worker's routes/design-proposals.ts) ──

/** Where a designed workout goes: a new workout on a day, or the next revision of a planned one. */
export type DesignTargetDto = { kind: "new"; date: string; time?: string } | { kind: "revise"; workoutId: string; baseRev: number };

/** What an approve wrote: the workout's day, time, title and minutes as the plan holds them (the athlete's, after an edit). */
export interface DesignWrittenDto {
  date: string;
  /** "HH:MM". */
  time: string;
  title: string;
  minutes: number;
}

/**
 * Why a planned workout can't change (`not_editable`): the server's `revisability` reason (`resolved` — done, skipped or
 * missed; a day gone and a run have their own codes), `studio` — a change's ease, length or remove refused for a document
 * workout: it is revisable, changed by revising it — or `unknown`, the plan's own miss.
 */
export type DesignNotEditableCause = "programme" | "resolved" | "under_way" | "rest" | "race" | "studio" | "unknown";

/** How the athlete decided one designed workout; null while it is theirs to decide. */
export type DesignOutcomeDto =
  /** In the plan: as written; `edited` — the athlete's version of the draft; `moved` — on a day or time they chose. */
  | { status: "applied"; at: string; workoutId: string; rev: number | null; written: DesignWrittenDto; edited?: true; moved?: true }
  /** The server refused it at approval (still open): its code, plain words, for `not_editable` its cause, and what to do
   * instead (every `not_editable` carries one; a day gone and a run's refusal of a revision do too). */
  | { status: "refused"; at: string; error: string; why: string; cause?: DesignNotEditableCause; instead?: string; issues?: DocIssueDto[] }
  | { status: "declined"; at: string; reason?: string }
  /** A newer plan of the coach's covers its day. */
  | { status: "superseded"; at: string; reason: string; by: string };

/** One designed workout as the manifest says it (`GET /api/coach/proposals/:id`'s `lines`): the coach's proposal, and
 * once applied what was written. Dates are ISO, for the UI to format. */
export interface DesignLineDto {
  opId: string;
  kind: "new" | "revise";
  workoutId?: string;
  date: string;
  time: string | null;
  title: string;
  minutes: number;
  /** "Hips and back · 24 min". */
  summary: string;
  /** The effort's word: "Maintain". */
  effort: string;
  /** The place's name. */
  place: string;
  /** Each part as its header says it: "Main · Superset × 3". */
  parts: string[];
  /** Each move with its dose: "Glute bridge 2 × 12". */
  detail: string[];
  /** Each move's library id, parallel to `detail` (null where it has none); absent when no move has one. */
  detailIds?: Array<string | null>;
  reviewMean: number | null;
  /** The review of the version held, as the card's expanded line shows it (Task 9); null when there is none. */
  review: DesignLineReviewDto | null;
  /** The validator's warnings for the day — each its code and plain message; show the message (a code may be one the
   * shared validator doesn't list, such as the tool layer's `test_unmeasured`). */
  issues: Array<{ code: string; message: string }>;
  outcome: DesignOutcomeDto | null;
  /** Applied: what the plan holds — the athlete's version and day after an edit or a move. */
  written: (DesignWrittenDto & { summary: string; edited: boolean; moved: boolean }) | null;
  /**
   * The approve would refuse its time (`past_time`: today's, gone by since): `time` is no longer one that stands — the
   * card says so and offers Edit, never the old time as if valid (fix wave 3B, the re-review).
   */
  timePassed?: true;
  /**
   * What the workout is for, in one sentence (the document's intent summary, in the athlete's words; Task 13, D1); null
   * when it has none. Absent from a server before Task 13's fix wave.
   */
  intent?: string | null;
  /** Each move's why, parallel to `detail` (null where it has none). */
  whys?: Array<string | null>;
  /** The moves the coach weighed instead of each one, parallel to `detail` ([] where none). */
  alternates?: DesignAlternateDto[][];
  /**
   * A "now" design (Task 13, §2.6): placed at the moment of the approve, never a time gone by — the card reads it as
   * now. Absent where the server doesn't say.
   */
  atNow?: true;
  /** A designed run (§8 §3): its steps as the watch gets them, its totals, what the watch does on approve. */
  run?: DesignRunDto;
}

/** One step of a designed run as the card shows it — the wire's own numbers (metric: seconds, metres, s/km). */
export interface DesignRunStepDto {
  role: "warmup" | "work" | "recovery" | "cooldown";
  /** The document's effort id ("tempo", "by_feel"); null for a standing rest. */
  effort: string | null;
  /** Its seconds on the watch — a distance's at its pace's middle; null when a distance can't be timed. */
  seconds: number | null;
  /** The distance asked, when it was one. */
  meters: number | null;
  /** v2 (§8 phase 2): the distance goes to the watch as a distance — `seconds` is only its estimate. */
  asDistance?: boolean;
  pace: { fastSecPerKm: number; slowSecPerKm: number } | null;
  /** The pace is one the athlete asked for. */
  asked: boolean;
  why: string | null;
}

/**
 * A designed run's card body (§8 §3): each part's steps once with its rounds, the totals, and what the watch does when
 * it's approved — `goes` (with pace targets), `time_only` (no threshold known yet), `needs_threshold` (a distance can't
 * be timed: it stays off the watch), null (COROS writes off: nothing is sent).
 */
export interface DesignRunDto {
  segments: Array<{ rounds: number; restBetweenRoundsSec?: number; steps: DesignRunStepDto[] }>;
  totalSeconds: number | null;
  totalMeters: number | null;
  watch: "goes" | "time_only" | "needs_threshold" | "no_pace" | null;
}

/** A move the coach weighed instead of one in the workout, and why it was the other choice. */
export interface DesignAlternateDto {
  /** The move's id, when the library knows it (the card links its name to its Studio page). */
  id?: string;
  name: string;
  why: string | null;
}

/**
 * A set's suggestion (from a week or next-workouts request; Task 13, D7): one of the plan's other rows in the set's date
 * span — a run, a programme session, another workout — that isn't one of the suggestion's own.
 */
export interface DesignContextRowDto {
  date: string;
  /** "HH:MM". */
  time: string | null;
  /** What kind of session it is, as a word. */
  kind: string;
  title: string;
  minutes: number | null;
}

/** `GET /api/coach/proposals/:id`: a suggestion's status and, for a designed one, its manifest. */
export interface DesignProposalReadDto {
  id: string;
  status: CoachProposalDto["status"];
  resolvedAt: string | null;
  lines?: DesignLineDto[];
  changes?: DesignChangeLineDto[];
  /** Its whole plan changes (§8 §5); absent when it holds none, or from an older server. */
  plans?: DesignPlanLineDto[];
  /** Its programme changes (§8 §5); absent when it holds none, or from an older server. */
  programmes?: DesignProgrammeLineDto[];
  /** Its changes to a plan's purpose, brief, ending or pause (plans with a purpose); absent when it holds none, or from
   * an older server. */
  planChanges?: DesignPlanChangeLineDto[];
  /** Its changes to the moves in rotation (saved-posts import, Task 18); absent when it holds none, or from an older
   * server. */
  pins?: DesignPinsLineDto[];
  /** Its corrections to imported data (import trail phase 3): beside the pins card, or alone; absent when it holds none. */
  corrections?: DesignCorrectionLineDto[];
  /** Its changes to the athlete's objectives (audit fixes, E6): a card of their own; absent when it holds none. */
  objectives?: DesignObjectiveLineDto[];
  /** A set's: the plan's other rows in its date span; absent otherwise. */
  context?: DesignContextRowDto[];
}

/**
 * A whole plan change in a suggestion (§8 §5): its change (`createPlan`, `extendPlan`, …), the card's title and line, the
 * plan's lines (at most 8, then "and N more"), the coach's why and the plan checks' notes, and how it stands — `applying`
 * while approves add it a part at a time (`progress` says how far), `applied` with what was added.
 */
export interface DesignPlanLineDto {
  opId: string;
  kind: string;
  title: string;
  summary: string;
  lines: string[];
  why: string;
  issues: Array<{ code: string; message: string }>;
  outcome:
    | { status: "applied"; at: string; summary: string }
    | { status: "applying"; at: string; progress: { step: string; done: number } | null }
    | { status: "refused"; at: string; error: string; why: string }
    | { status: "declined"; at: string; reason?: string }
    | { status: "superseded"; at: string; reason: string; by: string }
    | null;
}

/**
 * A change to a programme's settings in a suggestion (§8 §5): its programme, the card's title and line, its lines (a
 * setting each, then where its next sessions go), the coach's why and its notes, and how it stands — `applying` while
 * approves place its sessions a request at a time (`progress`: its settings written, sessions placed and taken back so
 * far), `applied` with how many it placed and took back, `refused` with why (`stale`: its settings changed since).
 */
export interface DesignProgrammeLineDto {
  opId: string;
  programmeId: string;
  title: string;
  summary: string;
  lines: string[];
  why: string;
  issues: Array<{ code: string; message: string }>;
  outcome:
    | { status: "applied"; at: string; placed: number; archived: number }
    | { status: "applying"; at: string; progress: { written: boolean; placed: number; archived: number } }
    | { status: "refused"; at: string; error: string; why: string }
    | { status: "declined"; at: string; reason?: string }
    | { status: "superseded"; at: string; reason: string; by: string }
    | null;
}

/**
 * A change to a plan's purpose, brief, ending or pause in a suggestion (plans with a purpose; change_plan's): the plan, the
 * card's title (its name and what changes), one line — the plan's ending — a line a changed field ("When it ends: Ask me →
 * Continue"), the coach's why, and how it stands — `applied` with the fields written, `refused` with why (`stale`: the plan
 * changed since; `plan_refused`: the plan's own rule, such as a pause that has gone by).
 */
export interface DesignPlanChangeLineDto {
  opId: string;
  planId: string;
  title: string;
  summary: string;
  lines: string[];
  why: string;
  issues: Array<{ code: string; message: string }>;
  outcome:
    | { status: "applied"; at: string; changed: string[] }
    | { status: "refused"; at: string; error: string; why: string }
    | { status: "declined"; at: string; reason?: string }
    | { status: "superseded"; at: string; reason: string; by: string }
    | null;
}

/**
 * A line of a change to the moves in rotation (the saves flow redesigned, §3.5): the move it is about and that move's
 * name — the card sets it in bold, once — and the coach's text; or the text alone (a general line, or one stored before
 * the redesign).
 */
export interface DesignPinsCardLineDto {
  moveId?: string;
  name?: string;
  text: string;
  /** The coach's review (import trail phase 3, §3.3): what the card does with the move — in (pinned, in a workout of the
   * suggestion, or in rotation already) or out — where it goes, the dose it runs with (an in line's), its cites as chips,
   * and the move's first post (its name opens that post's trail at the move). Absent from a line stored before. */
  decision?: "in" | "out";
  where?: string;
  dose?: string;
  cites?: DesignCiteDto[];
  post?: { id: string; position: number };
}

/**
 * A cite of a review line or a correction, drawn as a chip (import trail phase 3, §3.3): a quote's — "said 1:12", "in
 * the caption", "heard 0:12" (what the reader heard in the video, never said), "on screen", "not in the post" — opens
 * the post's trail at the quote; the reader's guess opens the move; history and a goal are plain.
 */
export interface DesignCiteDto {
  id: string;
  /** `stated`: a field the reader says the post states, with no quote — the reader's report (weaker than a quote). */
  kind: "quote" | "history" | "goal" | "inferred" | "stated";
  label: string;
  postId?: string;
  position?: number;
  quote?: number;
  field?: string;
  goalId?: string;
}

/** A correction to imported data in a suggestion (import trail phase 3, §8.4): what it corrects, its line, the coach's
 * why and basis (the evidence, or the athlete's word), its cites, and how it stands. */
export interface DesignCorrectionLineDto {
  opId: string;
  target: "move" | "reading" | "insight" | "link";
  /** A move's id, or `<post>:<n>`. */
  targetId: string;
  field: string;
  name: string;
  line: string;
  why: string;
  basis: "evidence" | "owner";
  cites: DesignCiteDto[];
  outcome:
    | { status: "applied"; at: string; lines?: string[] }
    | { status: "applying"; at: string }
    | { status: "refused"; at: string; error: string; why: string }
    | { status: "declined"; at: string; reason?: string }
    | { status: "superseded"; at: string; reason: string; by: string }
    | null;
}

/** A change to the athlete's objectives in a suggestion (audit fixes, E6): what it changes, its line before → after, the
 * coach's why and basis (where they stand, or the athlete's word), and how it stands — applied only on Approve, refused
 * `stale` when the athlete changed it since. */
export interface DesignObjectiveLineDto {
  opId: string;
  change: "retarget" | "redate" | "add_key_result" | "retire" | "add_objective";
  /** The objective's title (the athlete's words, or the new one's). */
  title: string;
  line: string;
  why: string;
  basis: "stand" | "owner";
  outcome:
    | { status: "applied"; at: string }
    | { status: "applying"; at: string }
    | { status: "refused"; at: string; error: string; why: string }
    | { status: "declined"; at: string; reason?: string }
    | { status: "superseded"; at: string; reason: string; by: string }
    | null;
}

/**
 * A change to the moves in rotation in a suggestion (saved-posts import, Task 18): the coach's title, line and lines
 * (one a placement, one a saved move left out) and why, the moves it pins and unpins (both empty: a lines-only card that
 * closes its batch), no notes (`issues` empty), and how it stands — `applying` while an approve writes it, `applied` with
 * the moves written and a line for each left (archived or set aside since, not in rotation), `refused` with why (its
 * library unreadable, a batch not the athlete's).
 */
export interface DesignPinsLineDto {
  opId: string;
  title: string;
  /** The coach's headline (audit fixes, E4: what it recommends and why); a card stored before, the tool's count. */
  summary: string;
  /** With a batch and a headline (E4): the count beneath it, in the card's words — "5 in · 1 left out". */
  count?: string;
  lines: DesignPinsCardLineDto[];
  why: string;
  pin: string[];
  unpin: string[];
  issues: Array<{ code: string; message: string }>;
  outcome:
    | { status: "applied"; at: string; pinned: string[]; unpinned: string[]; lines: string[] }
    | { status: "applying"; at: string }
    | { status: "refused"; at: string; error: string; why: string }
    | { status: "declined"; at: string; reason?: string }
    | { status: "superseded"; at: string; reason: string; by: string }
    | null;
}

/** A designed workout's review, as the athlete reads it: each dimension by the rubric's label, in its order; what changed
 * between drafts; must-fix items and improvements; costs the athlete chose; a review that couldn't be read says so. */
export interface DesignLineReviewDto {
  dimensions: Array<{ id: string; label: string; score: number | null; note: string | null }>;
  mustFix: string[];
  improvements: string[];
  changes: string[];
  accepted: string[];
  rounds: number;
  note: string | null;
}

/** A session as it stood before a change of it was applied (Stage 3 Task 8b). */
export interface DesignChangeBeforeDto {
  date: string;
  time: string;
  title: string;
  minutes: number | null;
}

/**
 * How long an approve's claim on a change (`applying`) stands: past it, the approve that made it died, and the change
 * didn't finish — the athlete approves or declines it again. The worker's own `APPLYING_STALE_MS` (design-approve.ts),
 * the two pinned equal by a test.
 */
export const DESIGN_APPLYING_STALE_MS = 2 * 60_000;

/** How the athlete decided one change; applied, it keeps the session as it stood (`before`). */
export type DesignChangeOutcomeDto =
  | { status: "applied"; at: string; workoutId: string; before: DesignChangeBeforeDto }
  /** An approve is applying it (claimed, with the session as it stood): still open — asked again, the approve finishes it. */
  | { status: "applying"; at: string; before: DesignChangeBeforeDto }
  | Exclude<DesignOutcomeDto, { status: "applied" }>;

/** One change to a session already on the plan (`GET /api/coach/proposals/:id`'s `changes`; Task 8b): the thread coach's
 * own manifest line for its skip, move or length — and the coach's why. A change has no draft. */
export interface DesignChangeLineDto {
  opId: string;
  /** The thread coach's single-day ops too (the new shape §5: ease, swap, remove, restore), in its manifest's words. */
  kind: "skip" | "move" | "adjust" | "ease" | "swap" | "remove" | "restore";
  workoutId: string;
  /** The day the line is under: a move's destination, else the session's day. */
  date: string | null;
  /** A move's time asked for. */
  time: string | null;
  /** "Strength — skipped", "Easy run — 30 min", a moved session's name. */
  summary: string;
  /** What it replaced: a move's old day, a length's old minutes. */
  was: string | null;
  /** What `was` can't say: a skip's reason. */
  effect: string | null;
  why: string;
  /** Advisory notes (a skip past the rolling week's sanctioned rest): show each message. */
  issues: Array<{ code: string; message: string }>;
  outcome: DesignChangeOutcomeDto | null;
}

/** `GET /api/coach/proposals/:id/ops/:opId/draft`: the op's document, as the builder loads a workout's, and where it goes. */
export interface DesignDraftResponse {
  proposalId: string;
  opId: string;
  /** The proposal's status: `pending` or `partially_approved` while the athlete is deciding it. */
  status: string;
  doc: WorkoutDoc;
  derived: { estimatedMinutes: number; discipline: string; category: string; mode: string; watchStepCount: number } & Record<string, unknown>;
  rev: null;
  target: DesignTargetDto;
  date: string;
  time: string | null;
  outcome: DesignOutcomeDto | null;
}

/** `POST /api/coach/proposals/:id/approve` for a designed proposal: the ops named (none: its workouts and changes alone), or one op's edited draft. */
export interface DesignApproveRequest {
  opIds?: string[];
  /** Edit before approve: the athlete's version of one op's draft; a new workout's day and time may be theirs. */
  edit?: { opId: string; doc: WorkoutDoc; date?: string; time?: string | null };
}

/**
 * Its answer. `remaining`: the ops this request had no room for — call again with `{ opIds: remaining }` until it is
 * empty. With `edit`, a refusal is the Studio save's own error (422 `invalid_doc` with every issue, `past_date`; 409
 * `stale_revision` with `rev`, `not_editable`; 404). Other errors: 400 `unknown_op`; 409 `not_pending` with `status`,
 * `proposal_changed` (ask again), `not_yet` (the coach designer is off).
 */
export interface DesignApproveResponse {
  ok: true;
  status: "pending" | "partially_approved" | "approved" | "declined" | "superseded";
  applied: Array<{ opId: string; workout: DocWorkoutDto; warnings: DocIssueDto[]; edited?: true; moved?: true; watchHasOlder?: true }>;
  /** The changes to sessions already on the plan this request applied (Task 8b), each with how it stood before. */
  changed: Array<{ opId: string; change: DesignChangeLineDto["kind"]; workoutId: string; before: DesignChangeBeforeDto }>;
  refused: Array<{ opId: string; error: string; why: string; cause?: DesignNotEditableCause; instead?: string; issues?: DocIssueDto[] }>;
  /** Decided before: nothing done. */
  settled: Array<{ opId: string; outcome: "applied" | "declined" | "superseded"; workoutId?: string }>;
  remaining: string[];
  /** A watch job a change queued waits: the client drains it, as after the thread's approve. */
  coachDrain?: true;
  /** The whole plan changes this request finished (§8 §5), each with what was added. */
  planned?: Array<{ opId: string; summary: string }>;
  /** The changes to the moves in rotation this request applied (saved-posts import, Task 18), each in one line. */
  pinned?: Array<{ opId: string; summary: string }>;
  /** The corrections to imported data this request applied (import trail phase 3), each its line. */
  corrected?: Array<{ opId: string; summary: string }>;
  /** The changes to the athlete's objectives this request applied (audit fixes, E6), each its line. */
  objectives?: Array<{ opId: string; summary: string }>;
  /**
   * Changes another approve is applying (its claim inside the server's window, Task 8b): never applied twice, never a
   * failure — they are being changed. Only when nothing else was answered is it a 409 `in_flight` naming them (`opIds`).
   */
  inFlight?: string[];
  /** A request naming no ops: the ops still open that it left, because only their name approves them. */
  notNamed?: string[];
  /** R1.7 (m1): plan changes whose card's dates were worked out again and read otherwise now: nothing of them was applied,
   * and each still waits for the athlete, its card showing these lines. */
  refreshed?: Array<{ opId: string; lines: string[] }>;
}

/** `POST /api/workouts`: a document workout for a day (today or later). `time` left out: the athlete's window. */
export interface CreateDocWorkoutRequest {
  date: string;
  time?: string | null;
  doc: WorkoutDoc;
  /** The draft's key, made once on the device: a retry with it answers the workout it made (200), never a second. */
  clientId?: string;
  /** Made to start at once (the builder's Start now): never planned, so booked on no calendar. */
  startNow?: true;
  /**
   * Played offline and recorded now (R11; the outbox's only): a quick start's or a template's, with `startNow` and
   * `clientId`, dated today or up to a week back — the day's gate skipped. 422 `{error: "played_offline_refused", why}`.
   */
  playedOffline?: true;
}

/**
 * 201 of `POST /api/workouts`. Errors: 422 `{error: "invalid_doc", issues}` (every issue; an error blocks),
 * `{error: "past_date"}`, `{error: "run_unsupported", message}` (a run is not planned in the Studio yet),
 * `{error: "invalid_workout"}`. For today a move the day's reading keeps out that an alternate answers is a warning
 * (its `fix` the alternate), not an error: the day's build swaps it.
 */
export interface CreateDocWorkoutResponse {
  workout: DocWorkoutDto;
  warnings: DocIssueDto[];
}

/**
 * 200 of `PUT /api/workouts/:id/doc`. `watchHasOlder`: the watch holds (or is being sent) a copy built from another
 * revision — offer "Send the new version". Errors: 409 `{error: "stale_revision", rev}` (changed elsewhere — reload),
 * `{error: "not_editable"}` (a programme's session, or one resolved or under way); 422 `invalid_doc`; 404.
 */
export interface ReviseDocWorkoutResponse {
  workout: DocWorkoutDto;
  /** The row's revision now (the same as the base when the document did not change). */
  rev: number | null;
  watchHasOlder: boolean;
  warnings: DocIssueDto[];
  /**
   * Every other session of that day re-timed for the new length (never to a time before now): what to say moved. A time is
   * `HH:MM`, or null for a row with none.
   */
  moved?: Array<{ workoutId: string; title: string; from: { date: string; time: string | null }; to: { date: string; time: string | null } }>;
}

/** A move the day kept out of a document workout, and the alternate that stands in for it in today's build. */
export interface DocSwapDto {
  /** The item: "parts[0].items[2]". */
  path: string;
  from: string;
  to: string;
  /** Why the day kept `from` out. */
  reason: string;
}

/** What the player reads of one slot's item beside its steps (`DocBuildInfoDto.slots`). */
export interface DocSlotDto {
  /** The item's cue: shown under the move's name. */
  cue?: string;
  /** "To max" (`dose.max`): the slot's holds count up past their window until Done, and log the seconds held. */
  max?: true;
  /**
   * The item's planned alternates, each with the slot's steps with it in place: ⇄ offers them first — those the day
   * judges clean in the document's order, then those that cost something, the cost in their reasons.
   */
  alternates?: Alternative[];
  /** The library's usual offers for the slot, after the planned alternates: three at most, each clean on the day. */
  offers?: Alternative[];
}

/** What a document workout's build says of its document (`SessionBuildDto.fromDoc`). */
export interface DocBuildInfoDto {
  /** The revision the build was made from. */
  rev: number | null;
  swaps: DocSwapDto[];
  /** Errors still standing once the swaps are made: Start and Send refuse (409 `gated`). */
  blocked: DocIssueDto[];
  /**
   * Per slot key, what its item says that the steps do not: only slots that say something. Absent from a build made
   * before it (`doc-build-1`): nothing is said.
   */
  slots?: Record<string, DocSlotDto>;
  /** The document's effort: the sheet's and Today's word for it, never a mode's. Absent from a build stored before it. */
  effort?: WorkoutDoc["intent"]["effort"];
  /** The document's parts in play order, by purpose, each with its items' slot keys: the sheet and the player name them. */
  parts?: Array<{ purpose: WorkoutDoc["parts"][number]["purpose"]; keys: string[] }>;
  /** Per slot key, the item's dose in the builder's words ("4 × 5–8"). */
  doses?: Record<string, string>;
}

/** A saved template (`GET /api/templates`). */
export interface TemplateDto {
  id: string;
  name: string;
  /** Null when the stored document no longer reads. */
  doc: WorkoutDoc | null;
  pinned: boolean;
  uses: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Derived from the document; null without one. */
  minutes: number | null;
  discipline: string | null;
}

/** One row of `GET /api/workouts`. */
export interface WorkoutListItemDto {
  id: string;
  date: string;
  title: string;
  intentSummary: string | null;
  category: string;
  completionState: string;
  docRev: number | null;
  minutes: number;
}

/** `GET /api/settings/diagnostics/workout-docs`: counts and ids only. */
export interface WorkoutDocParityReport {
  checked: number;
  withDoc: number;
  missing: number;
  invalid: number;
  exempt: number;
  /** Rows with no source or fallback estimate: minutes not compared. */
  unestimated: number;
  /** Documents whose derived minutes are more than 50 % away from the length they state: counted, not a mismatch. */
  derivedFar: number;
  /** Rows whose latest build predates the current document: steps not compared. */
  stale: number;
  mismatched: Array<{ id: string; field: "minutes" | "discipline" | "title" | "steps" }>;
  sample: string[];
  next: string | null;
}

/** A session done on a day off the plan: a run, lift or yoga session that completed no planned workout (the garden's
 * extra session). Metric on the wire. */
export interface ExtraSessionDto {
  id: string;
  sport: "run" | "strength" | "yoga";
  /** The activity's name in words (an opaque watch code reads as its sport). */
  title: string;
  durationSeconds: number;
  distanceMeters: number | null;
}

/** One pickable week + the brief's facts (rework spec §4). */
export interface PlanWeekResponse {
  weekStart: string;
  /** `extras`: the day's sessions off the plan (absent from payloads before 2026-11-18). */
  days: Array<{ date: string; workouts: WorkoutDto[]; extras?: ExtraSessionDto[] }>;
  plannedSeconds: number;
  doneCount: number;
  sessionCount: number;
  weekIndex: number | null;
  weekTotal: number | null;
  adherence4w: { pct: number | null; trend: "up" | "flat" | "down" | null };
  loadRatio: number | null;
  /** Distinct adventure-sport days in the trailing 28 — the brief's context
   * line uses this to say "the plan paused", not "you failed". */
  adventureDays: number;
  /** An active race workout sits on a different day than prefs.raceDate. */
  raceMismatch?: { workoutId: string; plannedDate: string; raceDate: string; title: string } | null;
  headline: "on_track" | "behind" | "ahead" | "rebuilding" | "race_week" | "resting";
  focus: { text: string; at: string } | null;
}

/** GET /api/plan/race — everything the plan page's race strip renders.
 * Metric on the wire; the client converts via prefs.units. */
export interface RaceHubResponse {
  race: {
    raceDate: string;
    daysToRace: number;
    taperStartDate: string;
    phase: "build" | "taper" | "race_week" | "post";
    goal: {
      thresholdPaceSecPerKm: number;
      asOf: string;
      prediction: {
        distanceKm: number;
        fastSecPerKm: number;
        slowSecPerKm: number;
        fastSeconds: number;
        slowSeconds: number;
      } | null;
    } | null;
    stamina: Array<{ date: string; value: number }>;
    checklist: Array<{
      id: string;
      label: string;
      done: boolean;
      kind: "coach" | "user";
      note?: string;
    }>;
    raceLine: { text: string; at: string } | null;
    /** Whose words the line is: the coach's, or the app's own phase sentence (§8 §6), not signed "Coach". Absent from an
     * older server: the coach's. */
    raceLineSource?: "coach" | "app";
    /** Measured climb per km recently, against the described course. */
    terrain: {
      recent: {
        metresPerKm: number;
        runs: number;
        totalClimbMetres: number;
        sinceDate: string;
      } | null;
      raceMetresPerKm: number | null;
      comparison: {
        recentMetresPerKm: number;
        raceMetresPerKm: number;
        ratio: number | null;
        verdict: "under_prepared" | "matched" | "over_prepared";
      } | null;
    };
    debrief: {
      activityId: string;
      durationSeconds: number;
      distanceMeters: number | null;
      avgPaceSecPerKm: number | null;
    } | null;
  } | null;
}

export interface PlanProgressionPoint {
  week: number;
  value: number;
  done?: boolean;
  actual?: number;
}

export interface PlanProgression {
  key: string;
  label: string;
  unit: string;
  from: number;
  to: number;
  now: number | null;
  series: PlanProgressionPoint[];
}

export interface PlanDetailWeek {
  weekStart: string;
  index: number;
  state: "firm" | "shape";
  volumeTarget: string | null;
  keySessions: string[];
  summary: string;
  done: boolean;
  current: boolean;
}

export interface PlanDetailResponse {
  plan: CoachPlanDto;
  weeks: PlanDetailWeek[];
  progressions: PlanProgression[];
  sessions: { planned: number; done: number };
  adherencePct: number | null;
}


/** Cloud COROS connection (cloud-direct spec §1). */
export interface CorosStatusResponse {
  connected: boolean;
  status: string | null;
  lastSyncAt: string | null;
  lastErrorCategory: string | null;
  email: string | null;
  region: string | null;
}

export interface CorosConnectResponse {
  status: "connected" | "bad_credentials" | "login_failed";
  /** COROS envelope result code when COROS itself rejected the login. */
  code?: string;
}

export interface CoachStateResponse {
  messages: CoachMessageDto[];
  pendingProposals: CoachProposalDto[];
  /** Every proposal a receipt in `messages` refers to, whatever its status —
   * so a settled card (approved, declined, expired, replaced, rejected) keeps
   * its manifest across a reload instead of degrading to a title. */
  settledProposals?: CoachProposalDto[];
  openQuestion: CoachQuestionDto | null;
  memoryCount: number;
  lastCoachAt: string | null;
  wakeAdvised: boolean;
  /** A wake is running (or a reply is still owed) server-side — survives
   * page navigation where the client's own mutation state cannot. */
  coachThinking?: boolean;
  /** The AI gateway answered 402 — the account is out of credits — and no call
   * has worked since (worker services/ai-credits.ts). Null when it is fine. */
  outOfCredits?: { since: string; lastSeenAt: string } | null;
}

export interface CoachWakeResult {
  /** Arrives when the wake is FINISHED — minutes, possibly never (see
   * `NO_DEADLINE`). Useful when it lands; nothing waits for it.
   * `out_of_credits` arrives at once: the AI account needs credits. */
  status: "ok" | "skipped" | "busy" | "resting" | "error" | "out_of_credits";
  coachMessageId?: string;
  proposalIds?: string[];
}

// ── The coach designer's runs (worker: services/coach-runs.ts, routes/coach-runs.ts) ──

export type CoachRunStatus =
  | "active"
  | "stepping"
  | "waiting_athlete"
  /** A run whose draft is with its reviewer sub-run (a run's own row; the run view reads the tree's status). */
  | "waiting_review"
  /** A main run whose set's designers are at work (a run's own row; the run view reads the tree's status). */
  | "waiting_set"
  | "finished"
  | "failed"
  | "cancelled"
  | "expired"
  | "stopped_cap";
export type CoachRunRole = "main" | "designer" | "reviewer";
/**
 * What the athlete was looking at when they asked (coach everywhere, A1; the worker's design-focus.ts): a planned workout,
 * a day of the plan (`YYYY-MM-DD`), a session done, an activity, an objective, a library move, or one of the coach's own
 * suggestions (a follow-up: what it proposes replaces it). Checked as theirs on create: 404 `focus_not_found` when it
 * isn't; 400 `focus_out_of_range` / `focus_is_set` with `why`, in words.
 */
export interface CoachRunFocus {
  kind: "workout" | "day" | "session" | "activity" | "objective" | "move" | "proposal";
  id: string;
}
export interface CoachRunScope {
  /** `auto`: a run created with no scope (the new shape §5) — the coach's to size; never shown as a scope. */
  kind: "now" | "later_today" | "week" | "next_n" | "auto";
  /** `next_n` only. */
  n?: number;
}

export interface CoachRunDto {
  id: string;
  role: CoachRunRole;
  scope: CoachRunScope;
  /** The athlete's words. */
  request: string | null;
  /** What the run is doing now; `waiting_athlete` while any part of it waits on an answer. */
  status: CoachRunStatus;
  steps: number;
  costUsd: number;
  proposalId: string | null;
  /** Why it stopped, as a code (weekly_cap, run_ceiling, step_cap, state_cap, gateway_402, no_key, retries, refusal,
   * expired, …); the plain line is the run's last event. */
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** A set's estimated cost in dollars, once its plan made one (null before, and for now / later today). */
  estimateUsd: number | null;
  /** The run's own spending ceiling in dollars; null when the server can't read it. */
  ceilingUsd: number | null;
  /** What the athlete asked from (coach everywhere, A1); absent when they asked from nowhere in particular. */
  focus?: CoachRunFocus;
  /** Who asked (plans with a purpose §4.2): `plan_draft`, the app — its `request` is the app's words; absent, the athlete. */
  origin?: "plan_draft";
  /** R1: asked from the owner's phone ("From LifeOS"), and the day frame's lines when one came with it. */
  via?: "lifeos";
  frameLines?: string[];
}

/** The design proposal a run holds open: its id, its status and its flags (a stop's note among them). */
export interface CoachOpenProposalDto {
  id: string;
  status: string;
  flags: string[];
}

/**
 * Another designed suggestion still open (Task 13, R2): not a rehearsal's, with something open dated today or later —
 * newest first, at most 5, never the one the current run shows.
 */
export interface CoachAlsoOpenDto {
  proposalId: string;
  title: string;
  date: string;
  /** "HH:MM". */
  time: string | null;
  /** How many of its workouts and changes are still to decide. */
  items: number;
  /** A "now" design (its time null): placed at the moment of the approve. Absent where the server doesn't say. */
  atNow?: true;
}

/** `GET /api/coach/runs/current`: the run the Studio shows when it opens — the newest live main run, else the newest one
 * over whose proposal still has a workout to decide — with its last events and the proposal it holds open; and the
 * other suggestions still open (`alsoOpen`, Task 13; absent from an older server). */
export type CoachRunCurrentResponse =
  | { run: CoachRunDto; events: CoachRunEventDto[]; proposal: CoachOpenProposalDto | null; alsoOpen?: CoachAlsoOpenDto[] }
  | { run: null; alsoOpen?: CoachAlsoOpenDto[] };

/** `POST /api/coach/runs/:id/answer`: the athlete's words (one per question), a skip, or the id of the condition check
 * the server saved for an ask for today's check. */
export type CoachRunAnswerBody = { answers: string[]; dismissed?: boolean } | { answers?: []; conditionCheckId: string } | { answers?: []; dismissed: true };

export interface CoachRunEventDto {
  seq: number;
  kind: "tool_call" | "tool_result" | "draft" | "review" | "revision" | "question" | "note" | "error";
  /** One plain line for the run view; empty for a quiet event (Task 13, §2.13), which the run view doesn't show. */
  summary: string;
  /**
   * Bounded detail; a sub-run's event carries `by: { runId, role }`. A set's designer's and reviewer's events also carry
   * `forDay` ("YYYY-MM-DD") and, once known, `forTitle`: the run view groups them under that day (the main run's own
   * lines carry neither). A call the plan refused is a `note` — "Adjusted the draft." for a draft's tool, "Adjusted the
   * plan." for a plan's (plan_set, adjust_plan, drop_workout), and no line at all (an empty summary) for a refused
   * finish, question, review or read — its refusal here (`ok: false`, `error`, and the server's `why` when it gave one):
   * never an error line.
   */
  payload: unknown;
  at: string;
}

/** `POST /api/coach/runs`'s 409 when what the week has spent and what the request would cost pass the week's cutoff
 * (Task 13, §2.11): nothing started. */
export interface CoachRunWeekBudgetError {
  error: "week_budget";
  spentUsd: number;
  cutoffUsd: number;
}

/** `POST /api/coach/runs`: a new run, or the athlete's live one — nothing about it changed — with what the screen can
 * offer, and the request it did not start (to offer again once the live run is cancelled). A 409 `week_budget`
 * (`CoachRunWeekBudgetError`): the week can't pay for it. */
export type CoachRunCreateResult = (
  | { run: CoachRunDto; existing: false }
  | {
      run: CoachRunDto;
      existing: true;
      offer: "answer_or_cancel" | "continue_or_cancel";
      ignoredRequest: { scope: CoachRunScope; request: string | null; focus?: CoachRunFocus };
    }
) & {
  /** The conversation the run is a turn of (the new shape); absent from an older server. */
  conversationId?: string;
};

/**
 * One suggestion a conversation's turn made (`GET /api/coach/conversation`; the new shape §5): a designed workout, changes
 * to the plan, or a set of workouts — its title, one line ("3 changes to your week", "Sun 12 PM · 10 min · Recover") and
 * the suggestion's status. Its own read (`coachProposal`) holds the rest.
 */
export interface CoachConversationCardDto {
  /** `plan` (§8 §5): a whole plan — a new block, its extension, a week, a wind-down — approved with one tap; `programme`,
   * a change to a programme's settings, one card a programme; `pins` (saved-posts import, Task 18), the moves the coach
   * would keep in rotation or take out, approved with one tap. */
  kind: "workout" | "plan_changes" | "set" | "plan" | "programme" | "plan_change" | "pins" | "corrections" | "objectives";
  proposalId: string;
  title: string;
  summary: string;
  /** The moves in rotation's count beneath the coach's headline (audit fixes, E4): "5 in · 1 left out". */
  count?: string;
  status: CoachProposalDto["status"] | (string & {});
  /** A plan's (§8 §5): what it holds, line by line — at most 8, then "and N more"; a programme change's, a setting each;
   * the moves in rotation's, the coach's own (at most 20), each one text ("Name: text"). */
  lines?: string[];
  /** The moves in rotation's lines as the card draws them (the saves flow redesigned, §3.5): a move's name in bold, once,
   * then the text — the name null for a general line or one stored before the redesign. Absent from an older server. */
  pinLines?: Array<{ moveId?: string; name: string | null; text: string } & Pick<DesignPinsCardLineDto, "decision" | "where" | "dose" | "cites" | "post">>;
  /** A programme change's op (§8 §5), or the moves in rotation's: what the card approves and declines. */
  opId?: string;
  /** A whole plan's card that also carries a change to a plan's purpose or ending (plans with a purpose): every op its one
   * Approve and Not now decide, the plan's first. Absent on a plan alone. */
  opIds?: string[];
  /** A designed run's (§8 §3): a workout card whose body is a run — its steps, paces and the watch line (its line's `run`). */
  sport?: "run";
}

/** One turn of the conversation: what the athlete wrote, and the run it started — its status, its line, its cards. */
export interface CoachConversationTurnDto {
  runId: string;
  at: string;
  /** The athlete's request, as they wrote it (untrusted text: rendered as text) — or the app's (`from`). */
  words: string | null;
  /** `app`: the words are the app's, not the athlete's (a plan's draft, plans with a purpose §4.2). Absent: the athlete's. */
  from?: "app";
  /** R1: asked from the owner's phone ("From LifeOS"), and the day frame's lines when one came with it. */
  via?: "lifeos";
  frameLines?: string[];
  status: CoachRunStatus;
  /** The coach's finish line or answer, plain words; null while the run works (or when it stopped with none). */
  line: string | null;
  cards: CoachConversationCardDto[];
  /**
   * The question the run waits on, if any: the first question's words and choices; every question of a two-question ask
   * (`questions`: one answer each); `check` when the coach asks for today's condition check (its choices empty).
   */
  question: {
    text: string;
    choices: string[];
    questions?: Array<{ text: string; choices: string[]; why?: string }>;
    check?: true;
  } | null;
}

/**
 * `GET /api/coach/conversation` (the current one; `?id=` for a given one): at most 20 turns, oldest first. With no
 * current conversation (none, or its last turn a quiet day ago), no id and no turns.
 */
export interface CoachConversationDto {
  id: string | null;
  startedAt: string | null;
  turns: CoachConversationTurnDto[];
}

/**
 * A "needs you" chip (§8 §6): the thread coach's free signals, read when the coach's opening screen asks. `label` is the
 * chip's words; a tap sends `request` as the athlete's. `id` is stable while its condition holds.
 */
export interface CoachNudgeDto {
  id: string;
  label: string;
  request: string;
}

/** A chip of the opening's own line: a nudge's shape (a tap sends its `request`). */
export type CoachOpeningChipDto = CoachNudgeDto;

/**
 * The coach's own line on its opening screen, when it noticed something (stream H): last week's review (`review`), a
 * session just finished in the app's own words (`session`) or the coach's read of it (`read`). `chips` come first among
 * the chips, each sent as the athlete's words; `workoutId` is the planned session the finished one completed (its quick
 * review, when the app offers one). `id` is stable while it holds: the screen keeps the ones it has shown.
 */
export interface CoachOpeningDto {
  id: string;
  line: string;
  source: "review" | "session" | "read";
  chips: CoachOpeningChipDto[];
  workoutId?: string;
  /** A review's whole text and its week: "Read it all" opens it from the opening (absent from an older server). */
  review?: { weekStart: string; narrative: string };
}

/** `GET /api/coach/nudges`: the chips, and the opening's own line when there is one (an older server sends none). */
/** A plan's next stretch, ready (plans with a purpose §4.2): a "needs you" chip whose tap opens its proposal and sends nothing. */
export interface CoachReadyDto {
  id: string;
  label: string;
  proposalId: string;
}

export interface CoachNudgesDto {
  nudges: CoachNudgeDto[];
  /** Drafts on only: a plan whose next stretch is ready. Absent when there is none. */
  ready?: CoachReadyDto[];
  opening?: CoachOpeningDto;
}

export interface CoachRunStepResult {
  status: CoachRunStatus;
  /** Step again at `at`; null: nothing to step (finished, stopped, or waiting on the athlete). */
  nextDue: { runId: string; role: CoachRunRole; at: string } | null;
  events: CoachRunEventDto[];
  /** The server steps the run itself (its step alarm): the request only armed it. Read the run until it waits or is
   * over — each read keeps the server stepping — and never wait on a step. Absent: the step ran in the request. */
  armed?: true;
}

/** Arrival watermark for the garden's celebration/beat surfaces — the newest
 * durable event the user has seen plus same-day (preview) unlocks already
 * celebrated. Mirrors `GardenView["seen"]` (garden-sync.ts) and the body of
 * `POST /api/garden/seen`. */
export interface GardenSeenState {
  lastSeenDate: string;
  lastSeenSeq: number;
  celebratedSpeciesIds: string[];
  /** When this watermark was last written (server-stamped) — present on the
   * GET /api/garden read, absent on the POST /api/garden/seen body (the
   * client never sets it; the server stamps its own on write). Lets arrival
   * admission tell a genuinely rebuilt event (resimulateFrom) apart from an
   * ordinary one that's simply behind the watermark (C13). */
  updatedAt?: string;
}

// ── Plan Studio (worker routes: apps/worker/src/routes/studio.ts) ──────────────
// The old generator's routes are unmounted (the safety audit, 2026-11-06, S6): only `studioPlanRetire` remains, below.

// ── Sync transparency (worker routes: apps/worker/src/routes/sync.ts) ──────────

/** Mirrors `sync-status.ts`'s `SyncStatusState` — the account-wide summary,
 * distinct from `WorkoutDto.corosSyncView`'s per-workout vocabulary. */
export type SyncStatusState = "in_sync" | "syncing" | "not_synced" | "sync_issue";

export interface SyncStatusDto {
  state: SyncStatusState;
  pendingCount: number;
  issueCount: number;
  /** Sessions still to run that Run Garden has rewritten since COROS was last
   * given them, with no write for them on its way (a past or finished one's
   * watch copy is a record). Deliberately NOT part of `issueCount` or of
   * `state`: what to do about each is its own sheet's (send the app's version,
   * or keep the watch's), not Retry's. Optional so an older worker's payload
   * still parses. */
  contentStaleCount?: number;
  /** Those sessions, soonest first: the line lists them, each opening its sheet. */
  contentStaleSessions?: Array<{ workoutId: string; date: string; title: string }>;
  /**
   * Sessions with a watch job on its way — a push of their copy, a delete of an old one (the watch mirrors the plan
   * §3.9): the line says "N sessions updating on your watch" while there are any. Absent from an older server.
   */
  watchUpdatingCount?: number;
  lastCorosReadAt: string | null;
  writesEnabled: boolean;
  registered: boolean;
  /** Cloud-direct COROS: present when a cloud connection exists (or errors).
   * The sync line prefers this over Mac presence. */
  cloud?: { connected: boolean; lastSyncAt: string | null; error: string | null } | null;
  /** COROS expired the sleep connection: no sleep comes in until it is reconnected (Settings). */
  sleepNeedsReconnect?: boolean;
  /**
   * …and why: COROS refused the grant (`credentials_rejected`) rather than let it expire — the line then says to check the
   * COROS phone app's sign-in before reconnecting. Absent from an older server.
   */
  sleepRefused?: boolean;
}

/**
 * What the athlete can do about a session's earlier version on the watch (`GET /api/plan/workouts/:id`'s
 * `watchVersion`, present only on a row whose view is `content_stale`): send the app's version when a rewrite can
 * reach it, else why not (`writes_off` and `not_connected` only once a rewrite could: then it is sendable from here).
 * Keeping the watch's version — the app takes it — is always possible but for an app-built session, whose copy the
 * mirror replaces.
 */
export interface WatchVersionDto {
  send: boolean;
  /** `mirrored`: a session the app built — the mirror replaces its copy (the watch mirrors the plan §3.6). */
  why?: "writes_off" | "not_connected" | "cant_rewrite" | "mirrored";
}

export type SyncNoteKind =
  | "kept_local_change"
  | "adopted_coros_change"
  | "adopted_coros_edit"
  | "adopted_coros_removal"
  | "race_move_rejected"
  /** A sent program session changed in COROS; the app kept its version. Dismiss only (undo answers 422). */
  | "watch_copy_changed"
  /** A sent program session's copy was deleted in COROS. Dismiss only (undo answers 422). */
  | "watch_copy_removed"
  /** A sent program session's copy was moved in COROS; the slot followed it. Dismiss only (undo answers 422). */
  | "watch_copy_moved"
  /** Today's course session couldn't be written, so it stays an outline. Dismiss only (undo answers 422). */
  | "course_session_refused";

export interface SyncNoteDto {
  id: string;
  kind: SyncNoteKind;
  workoutId: string | null;
  payload: Record<string, unknown> | null;
  createdAt: string;
  /** False when its Undo would move a session done since, or under way: no Undo is offered. Absent: as its kind says. */
  undoable?: false;
}

export interface ReadNowResponse {
  enqueued: boolean;
  lastCorosReadAt: string | null;
}

export interface RetrySyncResponse {
  ok: true;
  /** Failed workout moves that were superseded and re-applied. */
  movesRetried: number;
  /** Studio plans (holding one or more failed rows) that were re-pushed. */
  studioRetried: number;
  /** Failed coach watch writes queued again — only sessions still ahead (the set the banner counts). */
  coachRetried: number;
  /** The same count, under the name the client drains on. */
  rewritesRetried?: number;
}

/** Progress of the one-shot deep history backfill. */
export interface BackfillStatusResponse {
  /** "queued" until the Mac's bridge has actually landed a chunk — the UI
   * must never say "reading" while nothing is. */
  status: "idle" | "queued" | "running" | "done" | "error";
  earliestDateReached: string | null;
  chunksCompleted: number;
  activitiesIngested: number;
  /** COROS sportType codes the registry couldn't name (admitted as "other"). */
  skippedSportTypes: Record<string, number>;
  /** Why status is "error": never_started | stalled | api_error. */
  lastErrorCategory: string | null;
  /** A backfill job is still live (queued or claimed) — an errored walk with
   * a live job resumes on the next cloud tick, so keep polling. */
  jobQueued: boolean;
}

// ── Programs (worker route: apps/worker/src/routes/programs.ts) ──────────────

/** One core lift of a program's current block. */
export interface ProgramCoreLiftDto {
  /** A core family id: squat, hinge, row, press, carry. */
  family: string;
  /** Null = no lift for the family yet. */
  exerciseId: string | null;
  /** The lift's library name; null with no lift, or one the library no longer has. */
  name: string | null;
}

/** Exact shape of each program in `GET /api/programs`, and of `{program}` from POST and PATCH. */
export interface ProgramDto {
  id: string;
  kind: "adaptive";
  name: string;
  status: "active" | "retired";
  config: AdaptiveConfig;
  /** The latest block; null before the first build starts one. */
  block: { number: number; week: number; weeks: number; core: ProgramCoreLiftDto[] } | null;
  /** This ISO week, by where each slot sits now: live slots, the ones done, and the weekly goal. */
  week: { placed: number; done: number; goal: number };
}

/** Exact shape of `GET /api/programs`: the programs, and what their settings pick from. */
export interface ProgramsResponse {
  programs: ProgramDto[];
  /** The account's places, the default first (none until places are set up). */
  places: Array<{ id: string; name: string; isDefault: boolean }>;
  /** The switched-on condition profiles; a program can care for each one with care content. */
  profiles: ConditionViewDto[];
}

/** `PATCH /api/programs/:id`: only what is sent changes; `config` keys are merged over the stored config. */
export interface ProgramPatch {
  name?: string;
  config?: Partial<AdaptiveConfig>;
  status?: "active" | "retired";
}

/**
 * A program saved (`POST /api/programs`, `PATCH /api/programs/:id`). `placing`: the save landed, and its sessions are
 * still being placed a request's budget at a time — ask again (an empty patch) until it is gone; the hourly pass
 * finishes what nobody asks for.
 */
export interface ProgramSaveResponse {
  program: ProgramDto;
  placing?: boolean;
}

// ── Plans (worker route: apps/worker/src/routes/plans.ts) ────────────────────

/** One plan in `GET /api/plans`: a programme, a course, a coach plan or a COROS plan; never a phase. */
export interface PlanSummaryDto {
  id: string;
  kind: "adaptive" | "course" | "coach" | "coros_import" | "studio";
  name: string;
  purpose: string | null;
  brief: string | null;
  onEnd: "ask" | "continue" | "finish";
  pausedUntil: string | null;
  objectiveIds: string[];
  status: "active" | "retired";
  /** The key of the training line whose blocks belong to the plan; null with none. */
  lineKey: string | null;
  /** The id the existing list row carries (a Studio entry's `studio_plans` id), so that row finds this plan. */
  listedAs: string | null;
  /** A course's: where it has got to while it counts sessions, then its own words for what comes after; null otherwise. */
  course: { session: number; of: number } | { after: string } | null;
  /** A course's days, time and rhythm (R1.6); absent for any other kind, and from an older server. */
  schedule?: CourseScheduleDto;
  /**
   * What the plan asks today (the rule the "needs you" chip reads too): a line to show on its row. `whats_next`: a tap writes
   * its `request` in the coach's box. `draft_ready` (plans with a purpose §4.2: its next stretch waits for the athlete): a tap
   * opens the coach, where the proposal is, and writes nothing. `note`: what happened to the plan's draft, when it came to
   * nothing, shown under the line; absent otherwise. Null: nothing to ask.
   */
  prompt: { kind: "whats_next" | "draft_ready"; label: string; request: string; note?: string } | null;
}

/** A course's schedule (R1.6): its days (0 = Monday, in week order), its 24-hour time, its days every `everyWeeks` weeks and, every
 * 2 weeks or more, the Monday that rhythm counts from. */
export interface CourseScheduleDto {
  days: number[];
  time: string;
  everyWeeks: number;
  from: string | null;
}

export interface PlansResponse {
  plans: PlanSummaryDto[];
}

/** `PATCH /api/plans/:id`: only what is sent changes; `null` clears a text or a pause; `easeNext`, the days, the time and the
 * rhythm are a course's alone (`cadenceFrom`: a day in the rhythm's first week; null or left out with a new rhythm, the week of
 * its next day). */
export interface PlanPatch {
  purpose?: string | null;
  brief?: string | null;
  onEnd?: "ask" | "continue" | "finish";
  objectiveIds?: string[];
  pausedUntil?: string | null;
  easeNext?: boolean;
  weekdays?: number[];
  time?: string;
  everyWeeks?: number;
  cadenceFrom?: string | null;
}

export interface PlanSaveResponse {
  plan: PlanSummaryDto;
}

/**
 * `POST /api/plans/:id/stop`: `more`, something's left, so send it again until it's false. With `waiting: true` as well, all
 * that's left is mid-send, so a resend can't help: stop asking, and the hourly pass finishes it.
 */
export interface PlanStopResponse {
  more: boolean;
  waiting?: true;
}

// ── Sessions (worker routes: apps/worker/src/routes/sessions.ts; service: services/session-build.ts) ──────────

/**
 * A condition profile's answer before a session: 0–10 (null = no number) and "feeling off". `{pre: null,
 * feelingOff: false}` is no answer: sent to a build, it records nothing and clears the slot's own pre-check, so the
 * day's check (if any) stands.
 */
export interface SessionCheckAnswer {
  pre: number | null;
  feelingOff: boolean;
}

/** The day's overrides for a session. */
export interface SessionOverrides {
  mode?: SessionMode;
  /** A theme id. */
  theme?: string;
  /** 10–90. */
  minutes?: number;
  locationId?: string;
}

/**
 * `POST /api/sessions/:workoutId/build`. Checks are recorded as the slot's pre-checks. Overrides and swaps left
 * out keep the day's stored ones; new overrides drop the swaps. Each swap records the slot's original move as
 * `from` (keyed by slot key).
 */
export interface BuildSessionRequest {
  checks?: Record<string, SessionCheckAnswer>;
  overrides?: SessionOverrides;
  swaps?: Swaps;
}

/** One slot of a built plan. */
export interface SessionItemDto {
  slotKey: string;
  block: BlockId;
  exerciseId: string;
  format: FormatId;
  sets: number;
  group: string | null;
  coreFamily: string | null;
  isNew: boolean;
  why: string[];
  /** The session's one new or retried jump (the engine's swap state): ⇄ offers no second one elsewhere. */
  fresh?: true;
}

/** A library record as the sheet and player need it, offline. */
export type SessionExerciseDto = Omit<ExerciseRecord, "providers">;

/** Exact shape of a session's build (programme spec §7.3). */
export interface SessionBuildDto {
  /** What a performed session names as its build. */
  buildId: string;
  /** 0 = a preview of a day ahead (never lockable); 1, 2, … = the day's builds. */
  version: number;
  engineVersion: string;
  inputsHash: string;
  builtAt: string;
  date: string;
  mode: SessionMode;
  modeReasons: string[];
  theme: string | null;
  themeReasons: string[];
  minutes: number;
  locationId: string;
  blockRef: string | null;
  weekOfBlock: number | null;
  plannedSeconds: number;
  steps: Step[];
  items: SessionItemDto[];
  /** Every move in the plan and in its alternatives, with its how-to text. */
  exercises: Record<string, SessionExerciseDto>;
  /** Per slot key, the moves it can take now (never 👎-rated or "not for me" ones). Empty = hide ⇄. */
  alternatives: Record<string, Alternative[]>;
  targets: Record<string, Target>;
  newMove: string | null;
  /** The day's choices this build was made with. */
  params: { checks: Record<string, SessionCheckAnswer>; overrides: SessionOverrides; swaps: Swaps };
  /** A document workout's build (a Studio or template row): made from its document, not by the engine. */
  fromDoc?: DocBuildInfoDto;
}

export interface SessionViewDto {
  mode: SessionMode;
  proposedMode: SessionMode;
  modeReasons: string[];
  theme: { id: string; name: string } | null;
  proposedTheme: { id: string; name: string } | null;
  themeReasons: string[];
  minutes: number;
  /**
   * The place, with what the player needs of it offline: its equipment ids and its implement weights as parsed from
   * the typed list (ruling 2b-R2).
   */
  location: { id: string; name: string; equipment: string[]; implements: Record<string, Weight[]> };
  block: { number: number; week: number; weeks: number; core: { family: string; name: string | null }[]; events: string[] } | null;
  /** The exercise id introduced today. */
  newMove: string | null;
}

/**
 * Exact shape of `GET /api/sessions/:workoutId` and of a build or start. Errors: 404 `not_found`; 409
 * `{error: "not_today", date, today}`, `{error: "locked", session}`, `{error: "not_built"}`, and for a start
 * `{error: "stale", session}` (the fresh build to show); 422 `invalid_build`, `invalid_start` or `unknown_profile`.
 * A document workout's start (or send) also: 409 `{error: "gated", issues: DocIssueDto[]}` — the day's reading keeps a
 * move out that no alternate stands in for — `{error: "no_document"}`, and (a build, a preview, or a start's fresh build)
 * `{error: "too_large", issues: DocIssueDto[]}` for a stored document too large to build.
 */
export interface SessionDto {
  workoutId: string;
  date: string;
  contentState: "outline" | "built" | "started" | "done";
  /** Whether it's been resolved, as of this read. Absent from an older server, or a session read before it. */
  completionState?: CompletionState;
  /** Any build locked, or the slot started or done: what Start and the player read. */
  locked: boolean;
  /**
   * Who holds the lock (the watch mirrors the plan §3.3): `started` — started or done, what it plays never changes;
   * `watch` — a build locked only for the watch (sent, not started), which the day's next change builds past, so the
   * sheet keeps it changeable (re-check, choices, ⇄); null — nothing locked. Absent from an older server: `locked` alone.
   */
  lockedBy?: "started" | "watch" | null;
  /**
   * The planned workout's own title, and its kind (`origin`): what the player names the session by on a device that
   * keeps nothing of it. Absent from a session read before them (a cached answer).
   */
  title?: string;
  origin?: string | null;
  /** The slot's day's checks per profile: its own pre-checks, else today's daily check. */
  checks: Record<string, SessionCheckAnswer>;
  build: SessionBuildDto | null;
  view: SessionViewDto | null;
  /** The switched-on condition profiles, as the sheet labels them (the pre-check, the reading, the care block). */
  profiles: ConditionViewDto[];
  /**
   * What the sheet's chips can pick: the program's modes, the themes (each with the modes it suits), the places. A
   * document workout (a Studio or template row) offers none: its document decides them.
   */
  choices: {
    modes: SessionMode[];
    themes: Array<{ id: string; name: string; modes: SessionMode[] }>;
    locations: Array<{ id: string; name: string }>;
  };
  /**
   * The session on the watch (Phase 3). The worker always sends it: null while the switch is off, and then nothing
   * about the watch renders. Optional here only because a session cached on the device before Phase 3 lacks it.
   */
  watch?: WatchStateDto | null;
  /** A document workout's own music (its document's `music`); absent when it names none, or from an older server. */
  music?: import("@rg/domain").WorkoutMusic;
  /** The videos to watch instead of playing it here (a fixed practice's); absent when it has none, or from an older server. */
  videos?: Array<{ label: string; url: string }>;
  /**
   * A course's own session; absent on anything else, or from an older server. `markDone`: what the sheet offers, Mark done
   * (`offer`) or its undo (`marked`). `held`: what holds today's outline by its plan, so there's nothing to build.
   */
  course?: { markDone: "offer" | "marked" | null; held: "paused" | "starting" | "stopped" | null };
}

/** Why Send to watch is not offered (`watch.reason`), and the 409 `error` of a refused send. */
export type WatchUnavailableReason =
  | "not_today"
  | "not_built"
  | "done"
  | "precheck"
  | "writes_off"
  | "not_connected"
  | "too_long"
  | "empty"
  | "taking_off"
  /** Send's 409 only: this build's copy is on the watch already (its removal failed or was neutralised) — Take off. */
  | "already_sent"
  /**
   * A document workout whose build holds a move the day's reading keeps out: never sent (first Send, Retry, or after
   * Start). Taken off or discarded, the day's build swaps in an alternate where one passes.
   */
  | "gated";

/**
 * THE SHEET'S WATCH LINE — a status, never a Send (the watch mirrors the plan §3.9): `on_watch` → "On your watch";
 * `updating` → "Updating your watch…" (a delete or a replacement on its way, or a copy owed); `sending` → "Sending to
 * your watch…" (a first copy going on); `failed` → "Couldn't reach COROS — retrying" (or, `retrying: false`, "Couldn't
 * reach COROS") with Retry; `kept_off` → "Kept off
 * your watch" with Put on my watch; `closed_by_check` → today's check closed it; `unavailable` → "Not on your watch:
 * <reason>"; `off_watch` → removed in the COROS app; `ready` → nothing on the watch, nothing owed.
 */
export interface WatchStateDto {
  state:
    | "unavailable"
    | "ready"
    | "sending"
    | "on_watch"
    | "failed"
    | "off_watch"
    | "updating"
    | "kept_off"
    | "closed_by_check";
  reason?: WatchUnavailableReason;
  /**
   * `failed` only: the app will queue the push again by itself ("Couldn't reach COROS — retrying"), or nothing will
   * ("Couldn't reach COROS"); Retry either way. Absent from an older server: retrying.
   */
  retrying?: boolean;
}

/** One step as the watch will show it, read off the wire program (the preview IS the wire). */
export interface WatchPreviewStepDto {
  /** The English name of a catalog step; the free text of a move the catalog does not hold. */
  name: string;
  freeText: boolean;
  target: { kind: "reps"; reps: number } | { kind: "hold"; seconds: number } | { kind: "open" };
  /** kg × 1000 as the watch holds it; null = bodyweight. */
  grams: number | null;
  /** The same weight in the athlete's unit, beside the kg ("11.3 kg · 25 lb"). */
  load: Weight | null;
  overview: string;
  restSeconds: number;
}

/** `GET /api/sessions/:workoutId/watch-preview`. */
export interface WatchPreviewDto {
  buildId: string;
  /** The program name the watch shows: `<program> — <date>`, " (2)" for a second session that day. */
  stamp: string;
  steps: WatchPreviewStepDto[];
  freeText: number;
  /**
   * Set: no Send. `too_long` ("Too long for the watch" at the preview's foot) still lists every step; `empty` lists
   * none.
   */
  refusal: "empty" | "too_long" | null;
  /** The digest of the payload this preview rendered: Send carries it back, so what is sent is what was shown. */
  digest: string;
}

/** One move of the quick review, prefilled: what the watch logged, else the build's targets (not done). */
export interface WatchReviewEntryDto {
  exerciseId: string;
  perSide: boolean;
  format: PerformedEntry["format"];
  implement: string | null;
  sets: Array<PerformedSet & { from: "watch" | "target" }>;
}

/** `GET /api/sessions/:workoutId/watch-review`. */
export interface WatchReviewBasisDto {
  workoutId: string;
  buildId: string;
  activityId: string;
  /** The COROS activity id: the save's `sourceRef`. */
  sourceRef: string;
  /** The session's day: the save's `localDate`. */
  localDate: string;
  startedAt: string;
  endedAt: string | null;
  seconds: number;
  newMove: string | null;
  entries: Array<WatchReviewEntryDto & { name: string }>;
  /** The post-check's grid. */
  profiles: ConditionViewDto[];
  /** The session's pre-check, per profile, as it was built with ("Before 1"). */
  before: Record<string, { pre: number | null; feelingOff: boolean }>;
  /** The athlete's weight unit, for a weight typed where the watch logged none. */
  unit: "lb" | "kg";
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

/** A day's condition check (`POST /api/conditions/checks`); null while a restore is replacing the account. */
export interface ConditionCheckDto {
  /** The saved check's id: it answers a coach's ask for today's check (`conditionCheckId`). The server always gives it;
   * a check the app kept offline for a session (never sent on its own) has none. */
  id?: string;
  profileId: string;
  date: string;
  value: number | null;
  feelingOff: boolean;
}

/** A check the server saved (`POST /api/conditions/checks`): always with its id — what answers a coach's ask. */
export type SavedConditionCheckDto = ConditionCheckDto & { id: string };

// ── Settings: conditions and places (worker routes: routes/conditions.ts, routes/places.ts) ────────────────────

/** A condition profile the library knows, as Settings shows it — labelled by the profile itself. */
export interface ConditionSettingDto {
  profileId: string;
  label: string;
  active: boolean;
  /** The day it was first switched on (kept across off and on); null when it never was. */
  since: string | null;
}

/** A place and its gear; weights per weighted gear id exactly as typed ("10, 15, 20 lb, 12kg"). */
export interface PlaceDto {
  id: string;
  name: string;
  equipment: string[];
  implements: Record<string, string>;
  isDefault: boolean;
}

/** Exact shape of `GET /api/places`: the places (default first) and the gear vocabulary, labelled. */
export interface PlacesResponse {
  places: PlaceDto[];
  equipment: Array<{ id: string; label: string; weighted: boolean }>;
}

/** `POST /api/places`; `PATCH` takes any part of it (`implements` replaced whole). 422 `invalid_place`. */
export interface PlaceInput {
  name: string;
  equipment: string[];
  implements?: Record<string, string>;
  isDefault?: true;
}

// ── Import (worker route: routes/imports.ts; service: services/standalone-import.ts) ───────────────────────────

/**
 * Exact shape of `POST /api/import/provenance` (services/provenance-import.ts; with or without `?dryRun=1`): counts
 * only — a saved post's link or creator never comes back.
 */
export interface ProvenanceImportSummaryDto {
  dryRun: boolean;
  /** Links in the file (one per source). */
  items: number;
  /** Library moves those links name. */
  moves: number;
  added: number;
  updated: number;
  unchanged: number;
  /** Links whose move this library doesn't have — left out. */
  unknownMoves: number;
}

/** Exact shape of `POST /api/import/standalone` (with or without `?dryRun=1`: the same summary). */
export interface StandaloneImportSummaryDto {
  dryRun: boolean;
  /** This import brings the tool's settings (program, block, places, preferences, condition, units, wishlist). */
  firstImport: boolean;
  sessions: {
    total: number;
    added: number;
    alreadyImported: number;
    /** The file's readable sessions, first and last day. */
    firstDate: string | null;
    lastDate: string | null;
    /** The sessions this import adds, first and last day (null when it adds none). */
    addedFirstDate: string | null;
    addedLastDate: string | null;
    invalid: Array<{ index: number; id: string | null; reason: string }>;
  };
  unknownMoves: number;
  /**
   * What the import does to the adaptive program (ruling 2d-R5): `created` the tool's program (`name`), `adopted` the
   * file's block into the athlete's program (`name`, its own settings kept), `kept` nothing (`name` when the account
   * has exactly one active program). A later import always keeps.
   */
  program: { outcome: "created" | "adopted" | "kept"; name: string | null };
  /** The weight unit before and after the import (ruling 2d-R6). */
  weightUnit: { before: "lb" | "kg"; after: "lb" | "kg" };
  /** The file's places the import writes, by name. */
  places: string[];
  /** Move ratings the import writes. */
  ratings: number;
  block: { number: number; week: number; weeks: number } | null;
  dropped: string[];
  written: {
    sessions: number;
    sets: number;
    checks: number;
    activities: number;
    program: number;
    block: number;
    places: number;
    prefs: number;
    condition: number;
    preferences: number;
  };
  /** The standalone tool's own numbers over the file, as its Progress tab shows them, to hold side by side with it. */
  oracle: {
    /** The unit the tool's Progress tab shows weights in (the tool's own setting). */
    unit: "lb" | "kg";
    sessionCount: number;
    /** The last eight weeks, oldest first, by their Mondays. */
    sessionsPerWeek: Array<{ week: string; sessions: number }>;
    /** Whole kilos as the tool keeps them, and the whole number in `unit` its Progress tab shows. */
    weeklyVolume: Array<{ week: string; kg: number; inUnit: number }>;
    /** `latest` is the number on the tool's lift tile: the last session's top set, weight as typed. */
    bestByCoreLift: Array<{
      family: string;
      exerciseId: string;
      name: string;
      best: { w: Weight | null; reps: number | null; secs: number | null } | null;
      latest: { date: string; w: Weight | null; reps: number | null; secs: number | null } | null;
    }>;
    /** Records as the Progress tab lists them: new bests and milestones, never a first time. */
    records: number;
    prePostPairs: number;
    block: { number: number; week: number } | null;
  };
}

// ── Library (worker routes: apps/worker/src/routes/library.ts; service: services/library-view.ts) ──────────────

/**
 * A move's standing with one switched-on profile: `safe` even on a flare day, `care` allowed with limits (a mode, a
 * calm check), `never` not allowed.
 */
export type LibrarySafety = "safe" | "care" | "never";

/** `GET /api/library` filters. Every one is optional; values outside the vocabularies are 422 `invalid_query`. */
export interface LibraryQuery {
  q?: string;
  pattern?: string;
  region?: string;
  role?: string;
  equipment?: string;
  /** A place id of the account's, or one of the library's presets (home, gym, mat). */
  location?: string;
  /** Only moves safe on a flare day for every switched-on profile. */
  safe?: boolean;
  purpose?: string;
  tag?: string;
  theme?: string;
  /** A muscle the move works, primary or secondary. */
  muscle?: string;
  contraction?: string;
  position?: string;
  laterality?: string;
  maxDifficulty?: number;
  /** Default 50, at most 500. */
  limit?: number;
}

/** One move as the library list shows it (no how-to text). */
export interface LibraryRowDto {
  id: string;
  name: string;
  family: string;
  patterns: string[];
  regions: string[];
  roles: string[];
  equipment: { all: string[]; oneOf: string[] };
  difficulty: number;
  /** The card line. */
  summary: string;
  purposes: string[];
  contraction: string[];
  tags: string[];
  primaryMuscles: string[];
  /** The latest day this athlete did it, or null. */
  lastDoneOn: string | null;
  /** Sessions with it in the last 30 days. */
  timesDone30d: number;
  /**
   * Done CLEANLY — the library's one rule for what unlocks the next rung (`isDoneCleanly`): done, and logged at least
   * once without a switched-on profile's set flag. The builder judges a jump's frontier with it (`DayContext.done`).
   */
  doneCleanly: boolean;
  /** Per switched-on profile id. */
  safety: Record<string, LibrarySafety>;
  rating: 1 | -1 | null;
  excluded: boolean;
  pinned: boolean;
  /** From the account's saves. */
  saved: boolean;
  /** The gear the default place lacks for it (any one of `oneOf`); null when it can be done there now. */
  unlocksWith: { all: string[]; oneOf: string[] } | null;
}

/** Exact shape of `GET /api/library`. */
export interface LibraryListDto {
  /** Moves in the library before filters. */
  total: number;
  /** Moves that matched the filters, before the limit. */
  matched: number;
  items: LibraryRowDto[];
  /** The place `unlocksWith` and the wishlist are judged at. */
  place: { id: string; name: string };
  profiles: Array<{ profileId: string; label: string }>;
  wishlist: Array<{ equipmentId: string; label: string; unlocks: number }>;
}

/** The athlete's say on one move (`exercise_prefs`). */
export interface ExercisePrefsDto {
  exerciseId: string;
  rating: 1 | -1 | null;
  excluded: boolean;
  pinned: boolean;
  introducedOn: string | null;
}

/** One of the owner's own moves (saved-posts import), as `GET /api/library/personal` lists it. */
export interface PersonalMoveDto {
  record: ExerciseRecord;
  /** Active: offered and pinnable; archived: kept for old workouts and history, never offered. */
  status: "active" | "archived";
  /**
   * The saved posts it came from (and those of any move merged into it), oldest first. `note`: what the post says the
   * move is for, or when to do it (a model's reading: drawn as text); null with none, absent from an answer kept from
   * before it was added.
   */
  links: Array<{ url: string | null; creator: string | null; note?: string | null; postId?: string | null; position?: number | null }>;
}

/**
 * Exact shape of `GET /api/library/personal`: never a pending or merged move in `moves`; each merged move in `merged`,
 * with the move that answers for it now (an active or archived move of the account's, or a public move).
 */
export interface PersonalMovesDto {
  moves: PersonalMoveDto[];
  /** Absent from an answer kept from before it was added (the service worker keeps this read a week). */
  merged?: Array<{ id: string; into: string }>;
}

/** `PUT /api/library/:id/prefs`: only what is sent changes. */
export interface ExercisePrefsPatch {
  rating?: 1 | -1 | null;
  excluded?: boolean;
  pinned?: boolean;
}

/** Exact shape of `GET /api/library/:id`. */
export interface LibraryItemDto {
  id: string;
  name: string;
  family: string;
  patterns: string[];
  regions: string[];
  roles: string[];
  equipment: { all: string[]; oneOf: string[] };
  position: string;
  laterality: string;
  load: string;
  dose: ExerciseRecord["dose"];
  difficulty: number;
  tags: string[];
  text: Omit<ExerciseRecord["text"], "conditions">;
  /** The move's note for each switched-on profile, labelled by the profile. */
  conditionNotes: Array<{ profileId: string; label: string; note: string }>;
  safety: Record<string, LibrarySafety>;
  easier: Array<{ id: string; name: string }>;
  harder: Array<{ id: string; name: string }>;
  prefs: ExercisePrefsDto;
  saved: boolean;
  /**
   * Where a saved move came from — the account's own links; each with its note (null for a curated link), and for a link
   * Save wrote, its post's id and the move's place in it: the post's trail opens there (audit 2026-11-06, I10).
   */
  provenance: Array<{ sourceType: string; url: string | null; creator: string | null; note?: string | null; postId?: string | null; position?: number | null }>;
  /** A personal move's corrections, newest first, in words (absent from an older worker; always empty for a public move). */
  corrections?: Array<{ field: string; line: string; why: string; by: "coach" | "owner"; basis: "evidence" | "owner"; at: string }>;
  history: {
    /** The last five entries, newest first, weights as typed. */
    last: Array<{
      date: string;
      sessionId: string;
      implement: string | null;
      perSide: boolean;
      format: string | null;
      sets: Array<{ w: Weight | null; reps: number | null; secs: number | null; side: string | null; flags: string[] }>;
    }>;
    best: { w: Weight | null; reps: number | null; secs: number | null } | null;
  };
  /** The upcoming scheduled workouts whose document already holds this move (absent from an older worker). */
  scheduled?: Array<{ id: string; date: string; time: string; title: string }>;
}

function libraryQueryString(q: LibraryQuery): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === "" || v === false) continue;
    params.set(k, v === true ? "1" : String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

// ── Insights (worker route: apps/worker/src/routes/misc.ts insightRoutes) ──────

/** A weekly narrative row as persisted by `weeklyReviews` — echoed verbatim. */
export interface WeeklyReviewDto {
  id: string;
  userId: string;
  weekStart: string;
  facts: Record<string, unknown>;
  narrative: string | null;
  llmModel: string | null;
  llmCostMicros: number | null;
  createdAt: string;
}

/** Exact shape of `GET /api/insights`'s `c.json({...})` payload. */
export interface InsightsResponse {
  discipline: Discipline;
  /** Only disciplines with sessions in the window — never offer an empty view. */
  availableDisciplines: Discipline[];
  consistency: ConsistencyReport;
  weekly: WeeklyTrainingReport;
  /**
   * Pace-based, so ABSENT (not empty) for strength and yoga: an empty card
   * reads as "your data is missing", when the question simply does not apply.
   */
  efficiency?: MetricResult<AerobicEfficiencyValue>;
  decoupling?: MetricResult<DecouplingValue>;
  records: StoredRecord[];
  evidence: EvidenceCard | null;
  reviews: WeeklyReviewDto[];
  interpreted: InterpretedMetric[];
  /** Climb per km recently vs the race course — running only. */
  terrain?: {
    recent: { metresPerKm: number; runs: number; totalClimbMetres: number; sinceDate: string } | null;
    raceMetresPerKm: number | null;
    comparison: {
      recentMetresPerKm: number;
      raceMetresPerKm: number;
      ratio: number | null;
      verdict: "under_prepared" | "matched" | "over_prepared";
    } | null;
  };
  /**
   * The Progress tiles (Phase 2d; worker: services/progress.ts), the same under every discipline: the last eight
   * weeks of logged sessions. Optional only for a payload cached before it existed.
   */
  progress?: ProgressDto;
}

/** The Progress tiles' numbers: every one a MetricResult that says honestly when there is too little. */
export interface ProgressDto {
  /** The athlete's weight unit: what the volume tile speaks. */
  weightUnit: "lb" | "kg";
  /** One per switched-on profile, labelled by the profile itself (`check.label`). */
  conditions: Array<{ profileId: string; label: string; trend: MetricResult<ConditionTrendValue> }>;
  /** Kilograms, weight × reps, both sides of a one-sided move. */
  volume: MetricResult<WeeklyVolumeValue>;
  /** The current block's core lifts, in family order: kilograms inside, labelled in the unit last used. */
  lifts: Array<{ exerciseId: string; name: string; trend: MetricResult<LiftTopSetsValue> }>;
}

// ── Endpoints ────────────────────────────────────────────────────────────────

/** `POST /api/sessions/watch/drain`: whether a watch job ran (a push, a delete, or the mirror's one record), and how
 * many of the account's watch jobs are still queued. */
export interface WatchDrainDto {
  ran: boolean;
  pending: number;
  /**
   * The job that ran was re-queued after a transient COROS failure (one of its three tries spent): asking again at once
   * would only spend the rest, so the chain stops — the hourly or the next open resumes. Absent otherwise (an older
   * server never says it).
   */
  retried?: boolean;
}

/** Most drain requests one chain sends (`drainWatchUntilIdle`); the hourly lane runs whatever is left. */
export const WATCH_DRAIN_MAX = 6;

/** The chain running now, if any: a second waits for it (never two drains of this tab in flight at once). */
let watchDrainTail: Promise<unknown> = Promise.resolve();

/**
 * RUN THE WATCH'S QUEUED JOBS, ONE A REQUEST (ruling 3-R11; the watch mirrors the plan §3.7, A5): each drain request is
 * its own invocation and does one watch job — a push, a delete, or the mirror's one record — and answers what is left.
 * Asks again while something is (`pending > 0`), at most `max` requests; stops at the first that ran nothing (another
 * invocation has the work, or none can run now), failed (offline, the switch off: 404), or re-queued its job after a
 * COROS blip (`retried`: a chain seconds apart would spend the job's three tries in one outage). Never rejects: it resolves
 * with how many ran and what was left at the last answer. A chain started while another runs waits for it, so the two
 * never contend for the account's write lock. The hourly lane runs whatever a chain leaves.
 */
export function drainWatchUntilIdle(max = WATCH_DRAIN_MAX): Promise<{ ran: number; pending: number }> {
  const chain = async (): Promise<{ ran: number; pending: number }> => {
    let ran = 0;
    let pending = 0;
    for (let i = 0; i < max; i++) {
      let answer: Partial<WatchDrainDto>;
      try {
        answer = await post<Partial<WatchDrainDto>>("/api/sessions/watch/drain", {});
      } catch {
        break;
      }
      pending = typeof answer.pending === "number" ? answer.pending : 0;
      if (!answer.ran) break;
      ran += 1;
      if (pending === 0 || answer.retried === true) break;
    }
    return { ran, pending };
  };
  const run = watchDrainTail.then(chain, chain);
  watchDrainTail = run.catch(() => undefined);
  return run;
}

/**
 * A move or remove of an app-built session queues its watch work (the old copy's take-off; for a document workout its
 * new copy, made by the next drain) and leaves running it to requests of their own (ruling 3-R11: the free plan's
 * per-request budget) — `watchDrain` in the answer. Fire the chain and move on (one request when one job is all there
 * is); the hourly lane runs it anyway if this one never lands.
 */
function drainedWatch<T extends { watchDrain?: boolean }>(res: T): T {
  if (res.watchDrain) void drainWatchUntilIdle();
  return res;
}

/** Most coach drain requests one approve or Retry fires; the hourly lane runs whatever is left. */
export const COACH_DRAIN_MAX = 8;

/** Most requests one thread approve that shapes a plan, or one Retire, asks (each answers `remaining` until done,
 * §8 §4): a 40-session plan takes four or five. */
export const STRUCTURAL_ROUNDS_MAX = 20;

/**
 * Run the coach's queued watch writes — one a request (ruling 3-R11, 2026-10-10): an approve answers `coachDrain`,
 * the banner's Retry `rewritesRetried`, and neither runs the writes itself any more (an approve that did measured 65
 * against the free plan's 50 per invocation). Drains until a request runs nothing, at most COACH_DRAIN_MAX. Fired,
 * never waited on.
 */
async function drainCoach(): Promise<void> {
  for (let i = 0; i < COACH_DRAIN_MAX; i++) {
    const { executed } = await post<{ executed: number }>("/api/coach/drain", {});
    if (!executed) return;
  }
}

/** Most drain requests a studio Retire fires; the hourly lane runs whatever is left. */
export const STUDIO_DRAIN_MAX = 8;

/**
 * Run queued COROS writes a request at a time (`POST /api/sync/drain-writes` with a cap of one, each within one
 * invocation's budget) until one runs nothing, at most STUDIO_DRAIN_MAX: a studio Retire queues its removals and runs
 * none itself. Fired, never waited on.
 */
async function drainWrites(): Promise<void> {
  for (let i = 0; i < STUDIO_DRAIN_MAX; i++) {
    const { executed } = await post<{ ok: boolean; executed: number }>("/api/sync/drain-writes", { cap: 1 });
    if (!executed) return;
  }
}

/**
 * A path with its query, when it has one. Reads the query's text, not `URLSearchParams.size`, which Safari before 17
 * lacks (there it is undefined, so every query would be dropped).
 */
export function withQuery(path: string, qs: URLSearchParams): string {
  const query = qs.toString();
  return query ? `${path}?${query}` : path;
}

/** The React Query key of Settings -> Saves' status read. */
export const SAVES_STATUS_QUERY = ["saves-status"] as const;
/** "From your saves": the batches (`GET /api/my-saves/batches`), and one batch's rows under its id. */
export const SAVES_BATCHES_QUERY = ["saves", "batches"] as const;
export const savesBatchQuery = (id: string) => ["saves", "batch", id] as const;
/** The open batch the Today card, the coach's chip and its saves card are about (`GET /api/my-saves/open`). */
export const OPEN_SAVES_QUERY = ["saves", "open"] as const;
/** The import's health row (`GET /api/my-saves/health`): Settings -> Saves and the coach's saves card. */
export const SAVES_HEALTH_QUERY = ["saves", "health"] as const;
/** The recent pasted links (`GET /api/my-saves/links`): Settings -> Saves. */
export const SAVES_LINKS_QUERY = ["saves", "links"] as const;
/** One saved post's trail (`GET /api/my-saves/posts/:id/trail`), and one of its blobs (`GET /api/my-saves/blobs/:id`). */
export const saveTrailQuery = (postId: string) => ["saves", "trail", postId] as const;
export const saveBlobQuery = (blobId: string) => ["saves", "blob", blobId] as const;

export const api = {
  me: () => get<MeResponse>("/api/auth/me"),
  logout: () => post("/api/auth/logout"),
  today: () => get<TodayResponse>("/api/plan/today"),
  workouts: (start?: string, end?: string) =>
    get<PlanResponse>(
      `/api/plan/workouts${start ? `?start=${start}${end ? `&end=${end}` : ""}` : ""}`,
    ),
  workout: (id: string) => get<Record<string, unknown> & { workout: WorkoutDto; watchVersion?: WatchVersionDto }>(`/api/plan/workouts/${id}`),
  /** Send the app's version of a session to the watch (its content rewrite, queued); the coach's drain runs it. */
  sendWatchVersion: async (id: string) => {
    const res = await post<{ ok: true; coachDrain?: boolean }>(`/api/plan/workouts/${id}/watch-version/send`);
    if (res.coachDrain) void drainCoach().catch(() => undefined);
    return res;
  },
  /** Keep the watch's version: the app takes it at the next COROS read; nothing is written to the watch. */
  keepWatchVersion: (id: string) => post<{ ok: true }>(`/api/plan/workouts/${id}/watch-version/keep`),
  /** An app-built session: leave the watch's earlier copy as it is (the account line stops counting it). */
  leaveWatchVersion: (id: string) => post<{ ok: true }>(`/api/plan/workouts/${id}/watch-version/leave`),
  candidates: (id: string) => get<CandidateResponse>(`/api/plan/workouts/${id}/candidates`),
  move: async (id: string, toDate: string, toTime: string) =>
    drainedWatch(
      await post<{ workoutId: string; corosSyncState: CorosSyncState; watchDrain?: boolean }>(`/api/plan/workouts/${id}/move`, {
        toDate,
        toTime,
      }),
    ),
  skip: (id: string) => post(`/api/plan/workouts/${id}/skip`),
  unskipWorkout: (id: string) => post(`/api/plan/workouts/${id}/unskip`),
  /** A course's session: the athlete says it happened, or takes that back. 409 `{error, why}` says why it can't, in words. */
  markDone: (id: string, done: boolean) => post<{ ok: true }>(`/api/plan/workouts/${encodeURIComponent(id)}/mark-done`, { done }),
  match: (id: string, activityId: string) => post(`/api/plan/workouts/${id}/match`, { activityId }),
  unmatch: (id: string) => post(`/api/plan/workouts/${id}/unmatch`),
  restoreCalendar: (id: string) => post(`/api/plan/workouts/${id}/restore-calendar`),
  retryCoros: (id: string) => post(`/api/plan/workouts/${id}/retry-coros`),
  removeWorkout: async (id: string) => drainedWatch(await post<{ ok: true; watchDrain?: boolean }>(`/api/plan/workouts/${id}/remove`)),
  garden: () =>
    get<Record<string, unknown> & { balance: DisciplineBalance; seen: GardenSeenState | null }>(
      "/api/garden",
    ),
  gardenSeen: (body: GardenSeenState) => post<{ ok: boolean }>("/api/garden/seen", body),

  // ── The coach (worker routes: apps/worker/src/routes/coach.ts) ───────────
  coachState: (before?: string) =>
    get<CoachStateResponse>(`/api/coach/state${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  // A wake runs INSIDE its request and takes minutes, so these carry no
  // deadline (2026-08-17): the old 320s budget was the athlete's patience
  // acting as the ceiling on the coaching, and its abort was the only thing
  // that could actually cut a live wake short. Fire, then watch
  // `coachState().coachThinking`.
  coachWake: (force = false) => post<CoachWakeResult>("/api/coach/wake", { force }, NO_DEADLINE),
  coachMessage: (body: string) => post<CoachWakeResult>("/api/coach/message", { body }, NO_DEADLINE),
  coachAnalyze: (activityId: string, force = false) =>
    post<CoachAnalyzeResult>(`/api/coach/analyze/${activityId}`, { force }, 320_000),
  /** A cached read or null — never generates, never spends (System 2). */
  coachReadPeek: (activityId: string) =>
    get<{ read: CoachAnalyzeResult["read"] | null }>(`/api/coach/analyze/${activityId}`),
  /** Approve a thread proposal. One that shapes a plan is applied a chunk a request (§8 §4): asked again while the
   * answer says `remaining`, at most STRUCTURAL_ROUNDS_MAX; its watch writes drained once it is done. */
  coachApprove: async (proposalId: string) => {
    for (let i = 0; i < STRUCTURAL_ROUNDS_MAX; i++) {
      const res = await post<{ ok: boolean; coachDrain?: boolean; remaining?: boolean }>(`/api/coach/proposals/${proposalId}/approve`);
      if (res.remaining) continue;
      if (res.coachDrain) void drainCoach().catch(() => undefined);
      return res;
    }
    throw new Error("approve_unfinished");
  },
  /** One proposal's status: what a tap whose answer never came back reads before it says anything — and for a designed
   * proposal (with the coach designer on), its manifest: the workouts' `lines` and the changes' (`changes`), each with
   * how it ended. */
  coachProposal: (proposalId: string) => get<DesignProposalReadDto>(`/api/coach/proposals/${proposalId}`),
  coachDecline: (proposalId: string) =>
    post<{ ok: boolean }>(`/api/coach/proposals/${proposalId}/decline`),
  /** A designed workout's draft, for Edit before approve (404 unless the coach designer is on). */
  coachDesignDraft: (proposalId: string, opId: string) =>
    get<DesignDraftResponse>(`/api/coach/proposals/${encodeURIComponent(proposalId)}/ops/${encodeURIComponent(opId)}/draft`),
  /** Approve a designed proposal's workouts and changes (see `DesignApproveResponse` for `remaining`), or one op's edited
   * draft. A watch job a change queued is drained as after the thread's approve. */
  coachDesignApprove: async (proposalId: string, body: DesignApproveRequest) => {
    const res = await post<DesignApproveResponse>(`/api/coach/proposals/${encodeURIComponent(proposalId)}/approve`, body);
    if (res.coachDrain) void drainCoach().catch(() => undefined);
    return res;
  },
  /** Decline a designed proposal, or some of its workouts; the reason is the athlete's own words. */
  coachDesignDecline: (proposalId: string, body: { opIds?: string[]; reason?: string }) =>
    // `inFlight`: changes an approve is applying — never declined; the others are, as usual.
    post<{ ok: true; status: DesignApproveResponse["status"]; declined: string[]; settled: DesignApproveResponse["settled"]; inFlight?: string[] }>(
      `/api/coach/proposals/${encodeURIComponent(proposalId)}/decline`,
      body,
    ),
  coachAnswerQuestion: (questionId: string, answer: string) =>
    post<{ ok: boolean; wake?: CoachWakeResult }>(`/api/coach/questions/${questionId}/answer`, { answer }, NO_DEADLINE),
  coachDismissQuestion: (questionId: string) =>
    post<{ ok: boolean }>(`/api/coach/questions/${questionId}/dismiss`),
  coachMemoryList: () => get<CoachMemoryListDto>("/api/coach/memory"),
  coachMemoryUpdate: (id: string, body: string) =>
    request<{ ok: boolean }>(`/api/coach/memory/${id}`, { method: "PATCH", body: JSON.stringify({ body }) }),
  /** Edit, pin or unpin, or confirm the coach's inference (memory v2). 409 `pin_cap` past the pinned items' cap. */
  coachMemoryPatch: (id: string, patch: { body?: string; pinned?: boolean; confirm?: true }) =>
    request<{ ok: boolean; item: CoachMemoryItem }>(`/api/coach/memory/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  /** Settings → Coach (404 unless the coach designer is on). */
  coachPreferences: () => get<CoachPreferencesDto>("/api/coach/preferences"),
  /** The settings, whole: what is left out is its default again. 400 for a limit raised past its default. */
  coachPreferencesUpdate: (coach: import("@rg/domain").CoachPreferences) =>
    request<CoachPreferencesDto>("/api/coach/preferences", { method: "PUT", body: JSON.stringify(coach) }),
  /** Settings -> Saves: what the saved-posts import did (404 while the feature is off). */
  savesStatus: () => get<import("@rg/saves").SavesStatusDto>("/api/my-saves/status"),
  /** The import's health row: one light per stage and source (import trail). */
  savesHealth: () => get<import("@rg/saves").ImportHealthDto>("/api/my-saves/health"),
  /** The recent pasted links and where each stands (pasted links, 2026-11-06). */
  savesLinks: () => get<{ links: import("@rg/saves").LinkDto[] }>("/api/my-saves/links"),
  /** A link pasted in the app: it waits for the computer's extension; one already in answers when (400 for anything else). */
  savesAddLink: (url: string) =>
    post<{ state: "added"; link: import("@rg/saves").LinkDto } | { state: "known"; postId: string; firstSeenAt: string }>("/api/my-saves/links", { url }),
  /** Watch it too: read a long video again, with the video watched (409 when it can't be). */
  savesWatch: (postId: string) => post<{ ok: boolean }>(`/api/my-saves/posts/${encodeURIComponent(postId)}/watch`),
  /** Read it again (design 2026-11-05 §6.6): an old post read under the current prompt by the computer's extension. */
  savesReadAgain: (postId: string) => post<{ ok: boolean }>(`/api/my-saves/posts/${encodeURIComponent(postId)}/read-again`),
  /** One saved post's trail: its account, then every step oldest first (import trail; 404 another account's). */
  saveTrail: (postId: string) => get<import("@rg/saves").ImportTrailDto>(`/api/my-saves/posts/${encodeURIComponent(postId)}/trail`),
  /** One blob of a trail: a raw reply, the prompt as sent, a transcript. */
  saveBlob: (blobId: string) => get<import("@rg/saves").ImportBlobDto>(`/api/my-saves/blobs/${encodeURIComponent(blobId)}`),
  /** The owner's word on one saved post: process anyway (also Retry), skip, or keep as a reference. */
  savesOverride: (id: string, action: "process" | "skip" | "reference") =>
    post<{ ok: boolean }>(`/api/my-saves/posts/${encodeURIComponent(id)}/override`, { action }),
  // "From your saves", the review (worker routes: apps/worker/src/routes/my-saves.ts; 404 while the feature is off).
  /** Released and saved batches, newest first (held ones too with `held`). */
  savesBatches: (opts: { held?: boolean } = {}) =>
    get<import("@rg/saves").SaveBatchesDto>(`/api/my-saves/batches${opts.held ? "?held=1" : ""}`),
  /** One batch and its rows. 404 for a batch that isn't the account's. */
  savesBatch: (id: string) => get<import("@rg/saves").SaveBatchDetailDto>(`/api/my-saves/batches/${encodeURIComponent(id)}`),
  /** "Save these": the kept rows' moves become the account's, their posts its links. */
  savesSaveBatch: (id: string) => post<{ moves: number; links: number }>(`/api/my-saves/batches/${encodeURIComponent(id)}/save`),
  /** Edit a pending or active personal move. 422 `invalid_record` with `issues` when the edit leaves it invalid. */
  savesEditMove: (id: string, patch: import("@rg/saves").PersonalMovePatch) =>
    put<{ record: ExerciseRecord }>(`/api/my-saves/moves/${encodeURIComponent(id)}`, patch),
  /** "Same as…" (`to`: a library move or one of the account's active moves) or "Not this move" (`to`: null). */
  savesRematch: (postMoveId: string, to: string | null) =>
    post<{ ok: boolean; move: { id: string; kind: "library" | "personal" } }>(`/api/my-saves/post-moves/${encodeURIComponent(postMoveId)}/rematch`, { to }),
  /** "Remove": the row is left out of the save. */
  savesRemove: (postMoveId: string) => post<{ ok: boolean }>(`/api/my-saves/post-moves/${encodeURIComponent(postMoveId)}/remove`),
  /** The bootstrap: a held batch of these posts' unbatched moves. 409 when none has one. */
  savesCreateBatch: (theme: string | null, postIds: string[]) =>
    post<{ batch: import("@rg/saves").SaveBatchDto }>("/api/my-saves/batches", { theme, postIds }),
  /** Release a held batch, with its notice. */
  savesReleaseBatch: (id: string) =>
    post<{ batch: import("@rg/saves").SaveBatchDto }>(`/api/my-saves/batches/${encodeURIComponent(id)}/release`),
  // The one path (the saves flow redesigned, 2026-10-26: the Today card, the coach's chip and saves card, the batch page).
  /** The open batch, `{ open: null }` when none (with none open and new moves waiting, the server cuts the next first). */
  savesOpen: () => get<import("@rg/saves").OpenSavesDto>("/api/my-saves/open"),
  /** "Fit them in" / "Fit these in": the batch saved with the choices (a new move left out is the coach's call) and its
   * fit started → the request to send the coach with `savesBatchId`. `choices` undefined (the one-tap fit) sends no
   * choices key, so what the owner chose on the page stands; the page sends its whole set. 409 `fitting` | `batch_open`
   * | `already_fitted` | `not_released` | `empty` (every row removed). */
  savesFit: (id: string, choices?: Record<string, import("@rg/saves").FitChoice>) =>
    post<import("@rg/saves").FitAnswerDto>(`/api/my-saves/batches/${encodeURIComponent(id)}/fit`, choices === undefined ? {} : { choices }),
  /** "not now": put aside, nothing saved. 409 `not_open` unless it is open and not fitting. */
  savesDismiss: (id: string) => post<{ ok: boolean }>(`/api/my-saves/batches/${encodeURIComponent(id)}/dismiss`),
  /** A fit whose run could not start: the fit cleared at once ("Fit them in" back). Only after the app's own fit. */
  savesFitCancel: (id: string) => post<{ ok: boolean }>(`/api/my-saves/batches/${encodeURIComponent(id)}/fit/cancel`),
  /** The rolling week's AI spend against the cap. */
  coachSpend: () => get<CoachSpendDto>("/api/coach/spend"),
  coachMemoryDelete: (id: string) =>
    request<{ ok: boolean }>(`/api/coach/memory/${id}`, { method: "DELETE" }),
  // The coach designer's runs (Stage 3; 404 unless the server turned them on). One live run per athlete: a second
  // create answers the live one (`existing`). A step is one model call — minutes at most — so it is never cut off
  // client-side; a 409 means another step holds the run (poll `coachRun` and step again).
  // No scope: an auto run (the new shape §5) — the coach decides whether to answer, design one workout, change the plan
  // or plan several. `conversationId`: null starts a new conversation; absent continues the current one (if its last
  // turn is under 18 h old, else a new one).
  coachRunCreate: (body: {
    scope?: CoachRunScope;
    request?: string | null;
    rehearsal?: boolean;
    focus?: CoachRunFocus;
    conversationId?: string | null;
    /** The saved batch a fit-in run fits ("Fit them in", after its `/fit`): 404 `saves_batch_not_found` unless it is a
     * saved batch of the athlete's. */
    savesBatchId?: string;
    /** A "needs you" drift chip's id (`drift:…`): the run diagnoses with the athlete first. 400 `bad_nudge` otherwise. */
    nudge?: string;
  }) => post<CoachRunCreateResult>("/api/coach/runs", body),
  /**
   * The coach's opening read: its "needs you" chips (at most two) and, when the coach noticed something, its own line —
   * computed on read, nothing written (404 unless the coach designer is on). `seen`: the openings this device has
   * already shown, which give way to the next (anything but a list — a query's context — is none).
   */
  coachNudges: (seen?: readonly string[] | unknown) =>
    get<CoachNudgesDto>(`/api/coach/nudges${Array.isArray(seen) && seen.length > 0 ? `?seen=${encodeURIComponent(seen.join(","))}` : ""}`),
  /** The coach's conversation: the current one, or the one `id` names (404 unless the coach designer is on). */
  coachConversation: (id?: string) =>
    get<CoachConversationDto>(`/api/coach/conversation${id ? `?id=${encodeURIComponent(id)}` : ""}`),
  // `signal`: the step loop gives up on a request whose answer is lost (the run reads as not stepping for a while), so a
  // dropped connection never holds the loop for the whole deadline. `afterSeq`: the last event held — an armed answer
  // (the server's step alarm) carries the events after it.
  coachRunStep: (id: string, signal?: AbortSignal, afterSeq?: number) => {
    const path = `/api/coach/runs/${encodeURIComponent(id)}/step${afterSeq === undefined ? "" : `?afterSeq=${afterSeq}`}`;
    return signal
      ? request<CoachRunStepResult>(path, { method: "POST", body: "{}", signal: withDeadline(signal, AI_TIMEOUT_MS) }, null)
      : post<CoachRunStepResult>(path, {}, AI_TIMEOUT_MS);
  },
  coachRun: (id: string, afterSeq = 0) =>
    get<{ run: CoachRunDto; events: CoachRunEventDto[] }>(`/api/coach/runs/${encodeURIComponent(id)}?afterSeq=${afterSeq}`),
  coachRunAnswer: (id: string, body: CoachRunAnswerBody) =>
    post<{ run: CoachRunDto }>(`/api/coach/runs/${encodeURIComponent(id)}/answer`, body),
  coachRunCancel: (id: string) => post<{ run: CoachRunDto }>(`/api/coach/runs/${encodeURIComponent(id)}/cancel`, {}),
  /** The run the Studio opens on (Task 9); 404 when the server's coach designer is off. */
  coachRunCurrent: () => get<CoachRunCurrentResponse>("/api/coach/runs/current"),
  /** Take back what an answer kept (the handle is the "You answered" line's receipt's). */
  coachRunUndoAnswer: (id: string, handle: string) =>
    post<{ undone: number }>(`/api/coach/runs/${encodeURIComponent(id)}/undo-answer`, { handle }),
  corosStatus: () => get<CorosStatusResponse>("/api/coros/status"),
  corosReadNow: () =>
    post<{ status: string; ingested?: number }>("/api/coros/read-now", undefined, 60_000),
  corosConnect: (body: { email: string; pwdMd5: string; region: "us" | "eu" | "cn" }) =>
    post<CorosConnectResponse>("/api/coros/connect", body, 60_000),
  corosDisconnect: () =>
    request<{ ok: boolean }>("/api/coros/connect", { method: "DELETE" }),
  /** The official-MCP sleep connection (sleep/recovery phase 2); connect is a
   * full-page redirect to /api/auth/coros-mcp/start, never an XHR. */
  corosMcpDisconnect: () => post<{ ok: boolean }>("/api/auth/coros-mcp/disconnect", {}),
  coachPlans: () => get<CoachPlansResponse>("/api/coach/plans"),
  planWeek: (start?: string) =>
    get<PlanWeekResponse>(`/api/plan/week${start ? `?start=${encodeURIComponent(start)}` : ""}`),
  planDetail: (id: string) =>
    get<PlanDetailResponse>(`/api/coach/plans/${encodeURIComponent(id)}/detail`),
  coachPlanRename: (id: string, name: string) =>
    post<{ ok: boolean }>(`/api/coach/plans/${id}/rename`, { name }),
  /**
   * A coach plan's race day: a day, or null for no race (stream G). Its race session still to come on the old day stops
   * being the race (`demoted`); Settings' race day is never touched. 400 `{ error: "bad_date", why }` says why in words.
   */
  coachPlanRace: (id: string, raceDate: string | null) =>
    post<{ ok: boolean; raceDate: string | null; demoted: number }>(`/api/coach/plans/${encodeURIComponent(id)}/race`, { raceDate }),
  /**
   * Retire a coach plan: its sessions ahead are taken off a slice a request (§8 §4), asked again while `remaining`.
   * `stop`: a training line's "Stop this plan" retiring its phases — "more" while phases follow (no receipt), "last" for
   * its last (the Stop's one receipt).
   */
  coachPlanRetire: async (id: string, stop?: "more" | "last") => {
    const path = `/api/coach/plans/${id}/retire${stop ? `?stop=${stop}` : ""}`;
    for (let i = 0; i < STRUCTURAL_ROUNDS_MAX; i++) {
      const res = await post<{ ok: boolean; remaining?: boolean }>(path);
      if (!res.remaining) return { ok: res.ok };
    }
    throw new Error("retire_unfinished");
  },
  gardenRestMode: (active: boolean, until?: string | null) =>
    post("/api/garden/rest-mode", { active, until }),
  gardenTimeline: () => get<GardenTimelineResponse>("/api/garden/timeline"),
  insights: (discipline?: Discipline) =>
    get<InsightsResponse>(
      `/api/insights${discipline ? `?discipline=${discipline}` : ""}`,
    ),
  dismissInsight: (cardId: string) => post("/api/insights/dismiss", { cardId }),
  activities: (limit = 40) => get<{ activities: ActivityDto[] }>(`/api/activities?limit=${limit}`),
  unmatchedActivities: () => get<{ activities: Array<Record<string, unknown>> }>("/api/activities/unmatched"),
  /** Queue the one-shot deep walk of COROS history (all three disciplines). */
  backfillHistory: () =>
    post<{ ok: boolean; enqueued: boolean; reason?: string; matched: number }>(
      "/api/activities/backfill",
    ),
  backfillStatus: () => get<BackfillStatusResponse>("/api/sync/backfill-status"),
  settings: () => get<SettingsResponse>("/api/settings"),
  updateSettings: (partial: Partial<UserPreferences>) => put<{ ok: true; prefs: UserPreferences }>("/api/settings", partial),
  diagnostics: () => get<Record<string, unknown>>("/api/settings/diagnostics"),
  workoutDocParity: (opts: { after?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.after) qs.set("after", opts.after);
    if (opts.limit) qs.set("limit", String(opts.limit));
    return get<WorkoutDocParityReport>(withQuery("/api/settings/diagnostics/workout-docs", qs));
  },
  workoutDoc: (id: string) => get<WorkoutDocResponse>(`/api/workouts/${encodeURIComponent(id)}/doc`),
  searchWorkouts: (opts: { from?: string; to?: string; q?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.from) qs.set("from", opts.from);
    if (opts.to) qs.set("to", opts.to);
    if (opts.q) qs.set("q", opts.q);
    if (opts.limit) qs.set("limit", String(opts.limit));
    return get<WorkoutListItemDto[]>(withQuery("/api/workouts", qs));
  },
  /** Schedule a document workout (the Studio's Schedule and Start now). */
  createWorkout: (body: CreateDocWorkoutRequest) => post<CreateDocWorkoutResponse>("/api/workouts", body),
  /**
   * A Studio or template workout never started, removed — its calendar event and unsent watch work with it. 409
   * `{error: "not_removable", reason: "not_studio" | "started" | "done" | "sending"}`; 404 when it is not there.
   */
  deleteWorkout: (id: string) => request<{ ok: true }>(`/api/workouts/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Save a new revision of a document workout's document; `baseRev` is the revision the edit started from. */
  reviseWorkoutDoc: (id: string, doc: WorkoutDoc, baseRev: number) =>
    put<ReviseDocWorkoutResponse>(`/api/workouts/${encodeURIComponent(id)}/doc`, { doc, baseRev }),
  templates: () => get<{ templates: TemplateDto[] }>("/api/templates"),
  /** `clientId`: the draft's key, as a workout's — a retry with it answers the template it saved (200), never a second. */
  createTemplate: (body: { name: string; doc: WorkoutDoc; pinned?: boolean; clientId?: string }) =>
    post<{ template: TemplateDto; warnings: DocIssueDto[] }>("/api/templates", body),
  /**
   * `baseUpdatedAt`: the `updatedAt` of the copy a whole-document write was built on — the template moved past it since
   * is 409 `stale_revision` (with its `updatedAt`), nothing written. A rename or a pin needs none.
   */
  updateTemplate: (id: string, patch: { name?: string; doc?: WorkoutDoc; pinned?: boolean; baseUpdatedAt?: string }) =>
    put<{ template: TemplateDto; warnings: DocIssueDto[] }>(`/api/templates/${encodeURIComponent(id)}`, patch),
  deleteTemplate: (id: string) => request<{ ok: true }>(`/api/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Bumps the template's uses; its document comes back stamped `basedOn: template`, to open or schedule. */
  useTemplate: (id: string) => post<{ template: TemplateDto; doc: WorkoutDoc | null }>(`/api/templates/${encodeURIComponent(id)}/use`, {}),
  deleteAll: () => post("/api/settings/delete-all", { confirm: "delete everything" }),
  /** Settings → Devices (native device sign-in): the phones paired to this account, pending and active. */
  nativeDevices: () => get<NativeDevicesResponse>("/api/native/devices"),
  /**
   * Pair: the account's one pairing code (a new one burns the old, and lifts the redeem throttles), shown once; it lives 5
   * minutes. `scope`: what a phone paired with it will be able to do (absent from an older worker). 429 `too_many_codes`
   * with `retryAfter` seconds past a few codes in a window.
   */
  nativePair: () => post<{ code: string; expiresAt: string; scope?: string }>("/api/native/pairings", {}),
  /**
   * Confirm a pending phone whose check number matches the one it shows. 409 `check_mismatch` / `confirm_expired`; after
   * a few wrong numbers the phone is revoked: 409 `check_mismatch` with `revoked: true`.
   */
  nativeConfirm: (id: string, check: string) => post<{ ok: true; expiresAt: string }>(`/api/native/devices/${encodeURIComponent(id)}/confirm`, { check }),
  nativeRevoke: (id: string) => post<{ ok: true; revoked: boolean }>(`/api/native/devices/${encodeURIComponent(id)}/revoke`, {}),
  /**
   * Grant an active phone its next scope, in place (its token, expiry and saves kept), naming the scope granted: a resend
   * is `granted: false`. 409 `not_next_scope` {scope, next} when it isn't the phone's next one; 409 `device_revoked`,
   * `device_expired`, `device_pending`.
   */
  nativeGrant: (id: string, scope: string) =>
    post<{ ok: true; scope: string; granted: boolean }>(`/api/native/devices/${encodeURIComponent(id)}/grant`, { scope }),
  /**
   * Step an active phone one scope down, in place (its token, expiry and saves kept), naming the scope it goes to: a resend
   * is `reduced: false`. 409 `not_previous_scope` {scope, previous}; 409 `device_revoked`, `device_expired`, `device_pending`.
   * Answers with device sign-in off too.
   */
  nativeReduce: (id: string, scope: string) =>
    post<{ ok: true; scope: string; reduced: boolean }>(`/api/native/devices/${encodeURIComponent(id)}/reduce`, { scope }),
  /**
   * Renew an active phone: its expiry set to 30 days from the server's acceptance, in place (its scope, token and saves
   * kept). A repeat within a few minutes is `renewed: false`, with the expiry as it stands (never moved back). 409
   * `device_revoked`, `device_expired`, `device_pending`; 404 while device sign-in is off or for a phone that isn't paired.
   */
  nativeRenew: (id: string) => post<{ ok: true; expiresAt: string; renewed: boolean }>(`/api/native/devices/${encodeURIComponent(id)}/renew`, {}),
  nativeRevokeAll: () => post<{ ok: true; revoked: number }>("/api/native/devices/revoke-all", {}),
  /** Settings → Developer → LifeOS QA: the QA account as it stands (404 for anyone but the owner). */
  qaStatus: () => get<QaStatusDto>("/api/qa/status"),
  /** Makes the QA account (409 `qa_exists` when there is one). */
  qaCreate: () => post<{ qa: { userId: string; accountTag: string } }>("/api/qa/user", {}),
  /** Seeds its fixtures for today and tomorrow (409 `already_seeded` unless it has none). */
  qaSeed: () => post<{ today: string; tomorrow: string; fixtures: Array<{ id: string; title: string; date: string; time: string; kind: string }> }>("/api/qa/seed", {}),
  /** A fresh pairing code for the QA account (5 minutes), with the run's tokens. */
  qaPair: () => post<QaMintDto>("/api/qa/pairings", {}),
  /** Revokes every paired phone of the QA account (its fixtures stay): how many. */
  qaRevoke: () => post<{ revoked: number }>("/api/qa/revoke", {}),
  /** One step of the purge: everything the QA account owns, gone, and every table checked zero — ask again until `done`. */
  qaPurge: () => post<QaPurgeDto>("/api/qa/purge", { confirm: "purge qa" }),
  calendars: () => get<{ calendars: Array<{ id: string; summary: string; primary?: boolean }> }>("/api/calendar/calendars"),
  chooseCalendar: (opts: { calendarId?: string; createNew?: boolean }) => post<{ ok: true; calendarId: string }>("/api/calendar/choose", opts),
  calendarSync: () => post<Record<string, unknown>>("/api/calendar/sync"),
  calendarPreview: () => get<{ days: Array<Record<string, unknown>>; eventCount: number }>("/api/calendar/preview"),
  fixtureLogin: () => post<{ ok: true }>("/api/dev/fixture-login"),
  fixtureSeed: () => post<Record<string, unknown>>("/api/dev/seed"),
  /**
   * Retire the old generator's current plan (its screens are retired; the plan modal's Retire…): what is ahead leaves
   * the watch, what is behind stays. 409 `not_current` / `already_retired` / `plan_completed`, 412 `writes_disabled`.
   */
  studioPlanRetire: async (id: string) => {
    const res = await post<{ ok: true; summary?: { deletes?: number } }>(`/api/studio/plans/${encodeURIComponent(id)}/retire`);
    // Its removals are queued, not run: drained a request at a time, so they reach the watch soon.
    if ((res.summary?.deletes ?? 0) > 0) void drainWrites().catch(() => undefined);
    return res;
  },
  syncStatus: () => get<SyncStatusDto>("/api/sync/status"),
  syncNotes: () => get<{ notes: SyncNoteDto[] }>("/api/sync/notes"),
  raceHub: () => get<RaceHubResponse>("/api/plan/race"),
  saveRaceChecklist: (items: Array<{ id: string; label: string; done: boolean }>) =>
    post<{ ok: true }>("/api/plan/race/checklist", { items }),
  resolveRaceConflict: (keep: "settings" | "plan") =>
    post<{ ok: true; resolved: boolean }>("/api/plan/race-conflict/resolve", { keep }),
  dismissSyncNote: (id: string) => post<{ ok: true }>(`/api/sync/notes/${id}/dismiss`),
  undoSyncNote: (id: string) => post<{ ok: true }>(`/api/sync/notes/${id}/undo`),
  readNow: () => post<ReadNowResponse>("/api/sync/read-now"),
  retrySync: async () => {
    const res = await post<RetrySyncResponse>("/api/sync/retry");
    // A failed rewrite the Retry queued again runs in the coach drain's own requests (ruling 3-R11).
    if ((res.rewritesRetried ?? 0) > 0) void drainCoach().catch(() => undefined);
    return res;
  },

  // ── Programs (worker routes: apps/worker/src/routes/programs.ts) ─────────
  listPrograms: () => get<ProgramsResponse>("/api/programs"),
  /** Missing config keys take their defaults. 422 `{error, issues}` for an invalid body. */
  createProgram: (body: { name: string; config: Partial<AdaptiveConfig> }) =>
    post<ProgramSaveResponse>("/api/programs", body),
  updateProgram: (id: string, patch: ProgramPatch) =>
    request<ProgramSaveResponse>(`/api/programs/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  // ── Plans (worker route: apps/worker/src/routes/plans.ts) ────────────────
  plans: () => get<PlansResponse>("/api/plans"),
  /** Only what is sent changes. 422 `{error, issues}` for a broken rule, 404 for a plan that isn't the account's. */
  updatePlan: (id: string, patch: PlanPatch) =>
    request<PlanSaveResponse>(`/api/plans/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  /** One send of a stop (`PlanStopResponse`). 404 for a plan that isn't the account's, 423 during a restore. */
  stopPlan: (id: string) => post<PlanStopResponse>(`/api/plans/${encodeURIComponent(id)}/stop`),

  // ── Sessions (worker routes: apps/worker/src/routes/sessions.ts) ─────────
  getSession: (workoutId: string) => get<SessionDto>(`/api/sessions/${encodeURIComponent(workoutId)}`),
  /** The slot's state alone — no build or view (Today's Continue check, re-review 2b-B2 M-3). 404 `not_found`. */
  getSessionState: (workoutId: string) =>
    get<Pick<SessionDto, "workoutId" | "contentState">>(`/api/sessions/${encodeURIComponent(workoutId)}/state`),
  buildSession:(workoutId: string, body: BuildSessionRequest = {}) =>
    post<SessionDto>(`/api/sessions/${encodeURIComponent(workoutId)}/build`, body),
  /**
   * Lock the build the athlete was shown. 409 `{error: "stale", session}` when it is no longer the one the day's inputs
   * make (a check, a save or an edit since): show `session` and Start again with its build id.
   */
  startSession: (workoutId: string, buildId: string) =>
    post<SessionDto>(`/api/sessions/${encodeURIComponent(workoutId)}/start`, { buildId }),
  /**
   * The player's Discard: the started slot back to built, its build unlocked (Today offers Start again). Idempotent;
   * 409 `{error: "performed"}` once a performed session exists for the slot; 423 while a restore runs.
   */
  /** `removed: true`: a workout started at once (Start now) with nothing logged was never planned, and is gone. */
  unstartSession: (workoutId: string) => post<SessionDto & { removed?: true }>(`/api/sessions/${encodeURIComponent(workoutId)}/unstart`, {}),
  /** The steps as the watch will hold them (Phase 3). 404 while the switch is off; 409 `{error: reason}`. */
  watchPreview: (workoutId: string) => get<WatchPreviewDto>(`/api/sessions/${encodeURIComponent(workoutId)}/watch-preview`),
  /**
   * The quick review after a watch session (Phase 3): the watch's logged sets paired with the locked build, the
   * activity's times and the post-check's profiles. 404 while the switch is off, and whenever it is not offered. The
   * save is `savePerformed` with `source: "watch_review"`, through the outbox.
   */
  watchReview: (workoutId: string) => get<WatchReviewBasisDto>(`/api/sessions/${encodeURIComponent(workoutId)}/watch-review`),
  /**
   * Send the previewed build to the watch: the build locks (the slot stays built) and its push is queued. `digest` is
   * the shown preview's (`WatchPreviewDto.digest`). 409 `{error: reason}` (`WatchUnavailableReason`), `{error: "stale",
   * session}` (show `session`, preview again) or `{error: "stale_preview", preview}` (the payload is not the one shown:
   * nothing was sent — swap `preview` in, and Send again with its digest).
   */
  sendToWatch: (workoutId: string, buildId: string, digest: string) =>
    post<SessionDto>(`/api/sessions/${encodeURIComponent(workoutId)}/send-to-watch`, { buildId, digest }),
  /**
   * Take the sent session off the watch (or stop it reaching it); idempotent. The server answers it as Keep off for one
   * release (the copy off AND kept off) — call `keepOffWatch`.
   */
  takeOffWatch: (workoutId: string) => post<SessionDto>(`/api/sessions/${encodeURIComponent(workoutId)}/take-off-watch`, {}),
  /**
   * Keep off my watch (the watch mirrors the plan §3.6): the copy comes off and the session stays off until Put on;
   * idempotent. 409 `{error: "done"}` for a session done or otherwise resolved (its copy stays). Follow with the drain.
   */
  keepOffWatch: (workoutId: string) => post<SessionDto>(`/api/sessions/${encodeURIComponent(workoutId)}/keep-off-watch`, {}),
  /** Put on my watch: the session is the mirror's again, which puts its copy on the watch; idempotent. */
  putOnWatch: (workoutId: string) => post<SessionDto>(`/api/sessions/${encodeURIComponent(workoutId)}/put-on-watch`, {}),
  /**
   * Retry (the watch mirrors the plan §3.9, M6): the session's failed push queued again now — a provisional copy's as it
   * was, a day build's as Send's Retry. No digest. 409 `{error: reason}` as Send's; nothing failed → the session as it
   * stands. Follow with the drain.
   */
  retryWatch: (workoutId: string) => post<SessionDto>(`/api/sessions/${encodeURIComponent(workoutId)}/retry-watch`, {}),
  /**
   * Run ONE queued watch job now, in a request of its own — a push, a delete, or the mirror's one record: Send, Keep off
   * and the plan's changes only queue (ruling 3-R11, the Workers Free budget). `{ran, pending}`; 404 while the switch
   * is off. After a change, `drainWatchUntilIdle` asks until nothing is left.
   */
  drainWatch: () => post<WatchDrainDto>("/api/sessions/watch/drain", {}),
  /** The chain (`drainWatchUntilIdle`): one watch job a request while any is left, at most six; never rejects. */
  drainWatchUntilIdle: (max?: number) => drainWatchUntilIdle(max),
  recordCheck: (body: { profileId: string; value: number | null; feelingOff?: boolean }) =>
    post<{ check: SavedConditionCheckDto | null }>("/api/conditions/checks", body),
  /** Whether the build the slot shows is still the day's (Start would lock it as it is); never builds. */
  sessionCurrent: (workoutId: string) => get<SessionCurrencyDto>(`/api/sessions/${encodeURIComponent(workoutId)}/current`),
  /**
   * The outbox's delivery of a performed session: saved exactly once by its id. 409 `{error:"conflict"}` when the
   * same session was saved with other edits; 409 `{error:"slot_done"}` when another session of its slot was saved
   * first, on another device (ruling 2b-R18); 503 `{error:"busy"}` and 423 are worth retrying; 404 / 422 are not.
   */
  savePerformed: (performedId: string, payload: PerformedSessionWire) =>
    put<SavePerformedDto>(`/api/sessions/performed/${encodeURIComponent(performedId)}`, payload),
  /** What the review reads of the history, fetched at Start and kept on the device (a read; 404, 409 `not_built`). */
  reviewBasis: (workoutId: string) => get<ReviewBasisDto>(`/api/sessions/${encodeURIComponent(workoutId)}/review-basis`),

  // ── Settings: conditions and places ─────────────────────────────────────
  listConditions: () => get<{ profiles: ConditionSettingDto[] }>("/api/conditions"),
  /** Switch a profile on or off; answers with the whole list. */
  setCondition: (profileId: string, active: boolean) =>
    put<{ profiles: ConditionSettingDto[] }>("/api/conditions", { profileId, active }),
  listPlaces: () => get<PlacesResponse>("/api/places"),
  createPlace: (body: PlaceInput) => post<{ place: PlaceDto }>("/api/places", body),
  updatePlace: (id: string, patch: Partial<PlaceInput>) =>
    request<{ place: PlaceDto }>(`/api/places/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  /** 409 `{error: "place_in_use", program: {id, name}}` while an active program builds there. */
  deletePlace: (id: string) => request<{ ok: true }>(`/api/places/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // ── Import (worker route: apps/worker/src/routes/imports.ts) ─────────────
  /**
   * The standalone tool's backup (the parsed file) → the summary; `dryRun` writes nothing. 422 `invalid_backup`,
   * 423 while restoring, 503 `busy` while another import of the account is writing.
   */
  importStandalone: (backup: unknown, opts: { dryRun?: boolean } = {}) =>
    post<StandaloneImportSummaryDto>(`/api/import/standalone${opts.dryRun ? "?dryRun=1" : ""}`, backup, 120_000),
  /**
   * A saved-post links file (built locally by apps/worker/scripts/build-provenance.mjs; the parsed file) → counts;
   * `dryRun` writes nothing. 422 `invalid_provenance`, 413 `too_large`, 423 while restoring.
   */
  importProvenance: (file: unknown, opts: { dryRun?: boolean } = {}) =>
    post<ProvenanceImportSummaryDto>(`/api/import/provenance${opts.dryRun ? "?dryRun=1" : ""}`, file),

  // ── Library (worker routes: apps/worker/src/routes/library.ts) ───────────
  listLibrary: (query: LibraryQuery = {}) => get<LibraryListDto>(`/api/library${libraryQueryString(query)}`),
  /** 404 `not_found` for a move the library does not have. */
  getLibraryItem: (id: string) => get<LibraryItemDto>(`/api/library/${encodeURIComponent(id)}`),
  /** The owner's own moves from their saves: active and archived, with their links. */
  listPersonalMoves: () => get<PersonalMovesDto>("/api/library/personal"),
  /** Rate, set aside ("not for me") or pin one move; only what is sent changes. */
  setExercisePrefs: (id: string, patch: ExercisePrefsPatch) =>
    put<{ prefs: ExercisePrefsDto }>(`/api/library/${encodeURIComponent(id)}/prefs`, patch),

  // ── Profile and objectives (worker routes: apps/worker/src/routes/profile.ts) ───────────────────────────────────
  /** Goals, focus areas, events, preferences; units, timezone, race, places and conditions read-only. */
  getProfile: () => get<ProfileDto>("/api/profile"),
  /** Each part sent is replaced whole; nothing else is accepted. 422 `invalid_profile` with the issues; 423 while restoring. */
  updateProfile: (body: ProfileUpdate) => put<ProfileDto>("/api/profile", body),
  /** Board order: `sort`, then oldest first. */
  listObjectives: () => get<{ objectives: ObjectiveDto[] }>("/api/objectives"),
  /** 422 `invalid_objective` with the issues; 423 while restoring. */
  createObjective: (body: ObjectiveCreate) => post<{ objective: ObjectiveDto }>("/api/objectives", body),
  /** What is sent changes; `keyResults` is the whole list (one left out is deleted). 404 for another account's. */
  updateObjective: (id: string, patch: ObjectiveUpdate) =>
    put<{ objective: ObjectiveDto }>(`/api/objectives/${encodeURIComponent(id)}`, patch),
  /** Every key result measured from logged data, in its own unit too. 404 for another account's. */
  objectiveProgress: (id: string) => get<ObjectiveProgressDto>(`/api/objectives/${encodeURIComponent(id)}/progress`),
  /**
   * The objectives board (Stage 3 Task 11): every objective but a dropped one, each key result measured with its best
   * ever, the workouts that served it, its streak of weeks and the coach's latest line — one read. 404 with the coach off.
   */
  objectiveBoard: () => get<ObjectiveBoardDto>("/api/objectives/board"),
  /** Growth's body map (the new shape §7): each area's work over the last 30 or 90 days, what carried it, what was quiet, the holds. */
  growthBody: (period: GrowthPeriod) => get<GrowthBodyDto>(`/api/growth/body?period=${period}`),
  /** Run Garden Wrapped: the year looked back on. No year reads the one in season (December: this year; January: last). */
  wrapped: (year?: number) => get<WrappedDto>(year ? `/api/wrapped?year=${year}` : "/api/wrapped"),
};

/** Exact shape of `GET /api/sessions/:workoutId/review-basis` (services/session-review-basis.ts). */
export interface ReviewBasisDto {
  workoutId: string;
  buildId: string;
  /** `Records.baseline` of the history for this build's day and moves. */
  records: RecordsState;
  graduation: { block: Block | null; sessions: HistorySession[]; unit: "lb" | "kg" };
  prefs: { ratings: Record<string, number>; excluded: string[] };
  /** Harder moves the block's lifts may graduate to, beyond the build's own slice. */
  exercises: Record<string, SessionExerciseDto>;
}

/** Exact shape of `GET /api/sessions/:workoutId/current`. */
export interface SessionCurrencyDto {
  workoutId: string;
  buildId: string | null;
  current: boolean;
  locked: boolean;
  /** Who holds the lock (`SessionDto.lockedBy`). */
  lockedBy?: "started" | "watch" | null;
}

/** What a save says beside the session (worker: services/session-save.ts `SaveNote`). */
export type SaveNote =
  | "slot_already_matched"
  | "activity_matched_elsewhere"
  | "slot_gone"
  | "graduation_skipped"
  | "superseded_auto_match";

/** Exact shape of a 200 from `PUT /api/sessions/performed/:id`. */
export type SavePerformedDto =
  | {
      status: "saved";
      performedId: string;
      /** The session's activity: its own id, or the watch's copy it joined. */
      activityId: string;
      matched: boolean;
      /**
       * `superseded_auto_match`: the matcher's own guess (another activity on this slot, or the watch's copy filed on
       * another slot) gave way to this session — that activity is extra training, that slot is open again (2b-R5).
       * `slot_already_matched` / `activity_matched_elsewhere`: a match someone made stands; the session is saved
       * unmatched.
       */
      notes: SaveNote[];
    }
  | { status: "same_payload" };

// ── Account export / restore (worker: services/account-export.ts, account-restore.ts)

export const EXPORT_FORMAT = "run-garden-export";

export interface ExportManifest {
  format: typeof EXPORT_FORMAT;
  schemaVersion: string;
  /** The app the export is taken from (its origin). */
  exportedFrom?: string | null;
  tables: Array<{ name: string; rows: number }>;
}

export interface ExportTablePage {
  rows: Array<Record<string, unknown>>;
  /** Opaque keyset cursor for the next page; null on the last one. */
  nextCursor: string | null;
}

/** The downloaded file: every account table, keyed by SQL table name. */
export interface AccountExportFile {
  format: typeof EXPORT_FORMAT;
  schemaVersion: string;
  exportedAt: string;
  /** The app the file came from (its origin). Older exports lack it. */
  exportedFrom?: string;
  tables: Record<string, Array<Record<string, unknown>>>;
}

export interface RestoreProgress {
  done: number;
  total: number;
  table: string | null;
}

/** Rows per restore request — a page the worker inserts well inside its
 * per-request query budget, even for the widest table. */
const RESTORE_PAGE_ROWS = 200;

/** Bytes of rows (JSON) per restore request: a page of session builds
 * (107–142 KB each) is one or two of them, inside the worker's CPU limit and
 * below its `RESTORE_MAX_PAGE_BYTES` (Ruling 2a-R9). A row larger than this
 * still goes, alone. */
const RESTORE_PAGE_BYTES = 192 * 1024;

/** Where each page of a table starts and ends: at most RESTORE_PAGE_ROWS
 * rows and RESTORE_PAGE_BYTES bytes, one row at the least. */
function restorePageBounds(rows: ReadonlyArray<Record<string, unknown>>): Array<[number, number]> {
  const bounds: Array<[number, number]> = [];
  let start = 0;
  let bytes = 2;
  for (let i = 0; i < rows.length; i += 1) {
    const size = JSON.stringify(rows[i]).length + 1;
    if (i > start && (i - start >= RESTORE_PAGE_ROWS || bytes + size > RESTORE_PAGE_BYTES)) {
      bounds.push([start, i]);
      start = i;
      bytes = 2;
    }
    bytes += size;
  }
  if (rows.length > start) bounds.push([start, rows.length]);
  return bounds;
}

/** One table, every page, following the worker's keyset cursor. */
async function exportTableRows(name: string): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  let after: string | null = null;
  do {
    const query: string = after === null ? "" : `?after=${encodeURIComponent(after)}`;
    const page: ExportTablePage = await get<ExportTablePage>(
      `/api/settings/export/table/${encodeURIComponent(name)}${query}`,
    );
    rows.push(...page.rows);
    after = page.nextCursor;
  } while (after !== null);
  return rows;
}

/**
 * Every table of the signed-in account, page by page, as one object. Each
 * table's row count is checked against the manifest; a table that came back
 * short is read once more (rows removed mid-export legitimately shrink it —
 * the second read settles which it was). Garden tables come last, in the
 * manifest's order.
 */
export async function exportAccountData(): Promise<AccountExportFile> {
  const manifest = await get<ExportManifest>("/api/settings/export/manifest");
  const tables: AccountExportFile["tables"] = {};
  for (const { name, rows: expected } of manifest.tables) {
    let rows = await exportTableRows(name);
    if (rows.length < expected) rows = await exportTableRows(name);
    tables[name] = rows;
  }
  return {
    format: EXPORT_FORMAT,
    schemaVersion: manifest.schemaVersion,
    exportedAt: new Date().toISOString(),
    ...(manifest.exportedFrom ? { exportedFrom: manifest.exportedFrom } : {}),
    tables,
  };
}

/** The whole account as a JSON file body. */
export async function exportAccount(): Promise<Blob> {
  const data = await exportAccountData();
  return new Blob([JSON.stringify(data)], { type: "application/json" });
}

/** `run-garden-export-YYYY-MM-DD.json`, dated in the device's own zone. */
export function exportFileName(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `run-garden-export-${y}-${m}-${d}.json`;
}

/** Thrown by `readExportFile` for a file that is not a Run Garden export. */
export class NotAnExportError extends Error {
  constructor() {
    super("not_an_export");
  }
}

/** Parse and shape-check an export file, locally — no request is made. */
export async function readExportFile(file: Blob): Promise<AccountExportFile> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new NotAnExportError();
  }
  const f = parsed as Partial<AccountExportFile> | null;
  if (
    !f ||
    typeof f !== "object" ||
    f.format !== EXPORT_FORMAT ||
    typeof f.schemaVersion !== "string" ||
    typeof f.exportedAt !== "string" ||
    !f.tables ||
    typeof f.tables !== "object" ||
    Object.values(f.tables).some((rows) => !Array.isArray(rows))
  ) {
    throw new NotAnExportError();
  }
  return f as AccountExportFile;
}

/** What the worker restores, in order, and what an export carries that a
 * restore deliberately leaves out. */
export interface RestoreTablesResponse {
  schemaVersion: string;
  tables: string[];
  skip: string[];
}

/** One problem the check found in the file. `row` is the row's index within
 * its table (-1 for the table as a whole); `message` is plain text. */
export interface RestoreRowError {
  table: string;
  row: number;
  column?: string;
  code: string;
  message: string;
}

type CheckPageResult =
  | { ok: true; token: string; rows: number }
  | { ok: false; errors: Array<Omit<RestoreRowError, "table">> };

/** A file every page of which the worker checked clean — what begin needs. */
export interface CheckedRestore {
  schemaVersion: string;
  /** The signed check session (the file's manifest) begin needs. */
  session: string;
  /** The restore this check clears — begin's id, and Start fresh's. */
  restoreId: string;
  /** Tables in the worker's restore order, each with its checked pages. */
  pages: Array<{ table: string; rows: Array<Record<string, unknown>>; token: string }>;
  /** Rows the file holds per table the worker restores. */
  fileCounts: Record<string, number>;
  total: number;
}

export type RestoreCheck = { ok: true; checked: CheckedRestore } | { ok: false; errors: RestoreRowError[] };

/** Errors worth showing: the first few say what is wrong. */
const CHECK_ERROR_LIMIT = 5;

/**
 * Check every page of a parsed export with the worker — no side effects, the
 * account is untouched — and collect the page tokens begin will need. The
 * check runs in a session that signs the file's manifest (rows per table the
 * worker restores, every one named) and the account it came from, so begin
 * can insist on exactly this file, whole. Stops early once it has a handful
 * of errors to show.
 */
export async function checkRestore(
  data: AccountExportFile,
  onProgress?: (p: RestoreProgress) => void,
): Promise<RestoreCheck> {
  const plan = await get<RestoreTablesResponse>("/api/settings/restore/tables");
  const skip = new Set(plan.skip);
  const order = [
    ...plan.tables.filter((t) => t in data.tables),
    ...Object.keys(data.tables).filter((t) => !plan.tables.includes(t) && !skip.has(t)),
  ];
  const total = order.reduce((n, t) => n + (data.tables[t]?.length ?? 0), 0);
  const pages: CheckedRestore["pages"] = [];
  const fileCounts: Record<string, number> = {};
  const errors: RestoreRowError[] = [];
  const sourceUserId = data.tables.users?.[0]?.id;
  const started = await post<{ ok: true; session: string; restoreId: string } | { ok: false; errors: Array<Omit<RestoreRowError, "table">> }>(
    "/api/settings/restore/check/start",
    {
      schemaVersion: data.schemaVersion,
      manifest: Object.fromEntries(plan.tables.map((t) => [t, data.tables[t]?.length ?? 0])),
      sourceUserId: typeof sourceUserId === "string" ? sourceUserId : null,
      exportedAt: data.exportedAt,
      exportedFrom: data.exportedFrom ?? null,
    },
  );
  if (!started.ok) return { ok: false, errors: started.errors.map((e) => ({ ...e, table: "" })) };
  let done = 0;
  onProgress?.({ done, total, table: null });
  for (const table of order) {
    const rows = data.tables[table] ?? [];
    const known = plan.tables.includes(table);
    if (known) fileCounts[table] = rows.length;
    const bounds = restorePageBounds(rows);
    // A table the worker does not restore is sent even when it is empty, so
    // the check can say what it is.
    if (bounds.length === 0 && !known) bounds.push([0, 0]);
    for (const [offset, end] of bounds) {
      const page = rows.slice(offset, end);
      const res = await post<CheckPageResult>(
        "/api/settings/restore/check",
        { session: started.session, table, rows: page, offset },
        120_000,
      );
      if (res.ok) pages.push({ table, rows: page, token: res.token });
      else {
        errors.push(...res.errors.map((e) => ({ ...e, table })));
        if (errors.length >= CHECK_ERROR_LIMIT) return { ok: false, errors: errors.slice(0, CHECK_ERROR_LIMIT) };
      }
      done += page.length;
      onProgress?.({ done, total, table });
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    checked: { schemaVersion: data.schemaVersion, session: started.session, restoreId: started.restoreId, pages, fileCounts, total },
  };
}

/** A table that came back with fewer rows than the file holds. */
export interface ShortTable {
  table: string;
  expected: number;
  restored: number;
}

export interface RestoreSummary {
  counts: Record<string, number>;
  /** Tables whose restored count is below the file's — named to the athlete. */
  short: ShortTable[];
  /** Rows the worker reported lost to a conflict. */
  lost: number;
}

/**
 * Replace the signed-in account with a checked file: begin (which wipes the
 * account and disconnects COROS and Google Calendar), every checked page in
 * the worker's order, then finish. The finish counts are compared with the
 * file here too, so a table that came back short is named rather than
 * reported as "Restored". Rejects with `ApiError` on any refusal — a 422
 * `insert_failed` names the table and row.
 */
export async function runRestore(
  data: AccountExportFile,
  checked: CheckedRestore,
  onProgress?: (p: RestoreProgress) => void,
): Promise<RestoreSummary> {
  const begun = await post<{ restoreId: string; tables: string[] }>("/api/settings/restore/begin", {
    session: checked.session,
    replace: true,
    tokens: checked.pages.map((p) => p.token),
  });
  let done = 0;
  let lost = 0;
  onProgress?.({ done, total: checked.total, table: null });
  for (const table of begun.tables) {
    for (const page of checked.pages.filter((p) => p.table === table)) {
      const res = await post<{ received: number; skipped: number; lost: number }>(
        "/api/settings/restore/rows",
        { restoreId: begun.restoreId, table, rows: page.rows, token: page.token },
        120_000,
      );
      lost += res.lost ?? 0;
      done += page.rows.length;
      onProgress?.({ done, total: checked.total, table });
    }
  }
  const finished = await post<{ counts: Record<string, number>; short: ShortTable[] }>(
    "/api/settings/restore/finish",
    { restoreId: begun.restoreId },
    120_000,
  );
  const short = new Map<string, ShortTable>((finished.short ?? []).map((s) => [s.table, s]));
  for (const table of begun.tables) {
    const expected = checked.fileCounts[table] ?? 0;
    const restored = finished.counts[table] ?? 0;
    if (restored < expected && !short.has(table)) short.set(table, { table, expected, restored });
  }
  return { counts: finished.counts, short: [...short.values()], lost };
}

/** Abandon a restore that didn't finish: wipe the account, clear the notice.
 * Refused (409 `restore_running`) while it is still running elsewhere; the
 * device that ran it names its restore id to start fresh at once. */
export const restoreStartFresh = (restoreId?: string) =>
  post<{ ok: true }>("/api/settings/restore/start-fresh", restoreId ? { restoreId } : {});

// ── The music dock (2026-10-17) ─────────────────────────────────────────────

/** `GET /api/music`: the Spotify connection and the dock's shortcuts. A 404 means the dock is off (no Client ID). */
export interface MusicDto {
  connected: boolean;
  reason?: "reconnect";
  music: import("@rg/domain").MusicPreferences;
  /** The athlete's music per planned workout (absent from an older server: none). */
  choices?: import("@rg/domain").MusicChoices;
}

/** `POST /api/music/playlists/tags`: what each playlist suits, and how that was decided. */
export interface MusicTagsDto {
  tags: Record<string, import("@rg/domain").MusicGoodFor[]>;
  by: "model" | "keywords";
}

/** `GET /api/music/spotify/token`: a short-lived access token for the page (never cached), or why there is none.
 * `apiBase` only in fixture mode: the stand-in Spotify on this origin. */
export type SpotifyTokenDto =
  | { connected: true; accessToken: string; expiresAt: string; apiBase?: string }
  | { connected: false; reason: "not_connected" | "reconnect" };

/** Where the dock sends the athlete to connect Spotify (a navigation: the Worker redirects to Spotify). */
export const SPOTIFY_LOGIN_PATH = "/api/music/spotify/login";

export const musicApi = {
  read: () => get<MusicDto>("/api/music"),
  /** The playlists, whole. */
  save: (music: import("@rg/domain").MusicPreferences) => put<{ music: import("@rg/domain").MusicPreferences }>("/api/music", music),
  /** What each playlist suits, from its name and description. */
  tags: (playlists: Array<{ key: string; name: string; description: string }>) => post<MusicTagsDto>("/api/music/playlists/tags", { playlists }),
  /** The athlete's music for one planned workout. */
  choose: (workoutId: string, choice: import("@rg/domain").MusicChoice) =>
    put<{ choices: import("@rg/domain").MusicChoices }>(`/api/music/choices/${encodeURIComponent(workoutId)}`, choice),
  /** `fresh`: Spotify refused the last token — refresh whatever the time left. */
  token: (fresh: boolean) => request<SpotifyTokenDto>(`/api/music/spotify/token${fresh ? "?fresh=1" : ""}`, { cache: "no-store" }),
  disconnect: () => request<{ ok: true }>("/api/music/spotify", { method: "DELETE" }),
};

// ── The body check (the new shape, 2026-10-17) ──────────────────────────────

/** "How's your body?" — the Today card's three answers. */
export type BodyFeel = "fresh" | "heavy" | "sore";

/** An area the picker offers: a body region's id, or a switched-on condition profile's, with its words. */
export interface BodyAreaDto {
  id: string;
  label: string;
}

/**
 * What the answer did to the session (the card says it in words):
 *  - `eased`: an engine session rebuilt one mode down (`to.mode`), or a watch-plan run eased (`to.meters` or
 *    `to.minutes`) — with Undo;
 *  - `kept`: nothing changed — `undone` (the athlete's Undo), `quiet` (the sore area isn't worked today), `gentlest`
 *    (no gentler session to go to), `race` (race day is never eased);
 *  - `ask`: a workout the coach or the Studio designed is never changed by itself — the card offers the coach instead.
 */
export type BodyChangeDto =
  /** `legs: false`: eased for A bit heavy, of a session that works no leg ("for a heavy body", not "heavy legs"). */
  | { kind: "eased"; to: { mode: "recovery" | "consistent" | "build" } | { meters: number } | { minutes: number }; legs?: false }
  | { kind: "kept"; why: "undone" | "quiet" | "gentlest" | "race" }
  | { kind: "ask" };

/** `GET /api/today/body?workout=`: the body check of one of today's sessions. */
export interface BodyCheckDto {
  workoutId: string;
  /** Today's answer for this session, or null. `areas` only with Sore. */
  answer: { feel: BodyFeel; areas: string[] } | null;
  change: BodyChangeDto | null;
  /** The chips can still change: the session hasn't started, and its day is today. */
  open: boolean;
  /** What the area picker offers. */
  areas: BodyAreaDto[];
  /**
   * An ease is recorded and not yet applied — it had to build the day's session first, and two builds don't fit one
   * request: the client asks again with the same answer, at once, and that request applies it.
   */
  pending?: true;
  /** A watch write is queued: the client drains it, as after an approve. */
  coachDrain?: true;
}

/** The answer or Undo, its watch write drained as after an approve. */
function bodyDrained(view: BodyCheckDto): BodyCheckDto {
  if (view.coachDrain) void drainCoach().catch(() => undefined);
  return view;
}

export const bodyCheckApi = {
  read: (workoutId: string) => get<BodyCheckDto>(withQuery("/api/today/body", new URLSearchParams({ workout: workoutId }))),
  /** Keep the answer; an ease left pending is finished by one more request with the same answer. */
  answer: async (workoutId: string, feel: BodyFeel, areas?: readonly string[]) => {
    const body = { workoutId, feel, ...(feel === "sore" ? { areas } : {}) };
    const view = await post<BodyCheckDto>("/api/today/body", body);
    return bodyDrained(view.pending ? await post<BodyCheckDto>("/api/today/body", body) : view);
  },
  undo: async (workoutId: string) => bodyDrained(await post<BodyCheckDto>("/api/today/body/undo", { workoutId })),
};
