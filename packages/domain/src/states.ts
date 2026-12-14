/**
 * User-visible state machines. Keep these small and understandable; raw
 * provider terminology never leaks into primary UI.
 */

/** Alignment between Run Garden's intended schedule and the COROS calendar. */
export type CorosSyncState =
  | "synced" // COROS agrees with Run Garden; verified by read or write
  | "syncing" // a provider operation is actively being attempted
  | "waiting_for_device" // queued; no COROS connection to run it
  | "calendar_only" // a local date change exists that COROS doesn't have (writing unavailable or disabled)
  | "needs_attention" // legacy — no longer produced; healed by migration
  | "sync_issue"; // terminal write failure; user can retry

export const COROS_SYNC_LABELS: Record<CorosSyncState, string> = {
  synced: "Synced",
  syncing: "Syncing",
  waiting_for_device: "Waiting for COROS",
  calendar_only: "Not synced to COROS",
  needs_attention: "Needs attention",
  sync_issue: "Sync issue",
};

/**
 * The per-workout view the API DERIVES (`sync-status.ts` `deriveWorkoutSync`),
 * as opposed to the `coros_sync_state` column above.
 *
 * A superset by exactly one member, and the member is the reason the type had
 * to fork. `CorosSyncState` is a claim about a session's DATE — every one of
 * its six values compares "where Run Garden has it" with "where COROS has it"
 * — so the derivation could return `synced` for a session whose date matched
 * while the coach had rewritten its content underneath. There is no COROS job
 * kind that writes content, so nothing was pending, nothing was failed, and
 * the athlete was told their calf-sparing 30 minutes was on their watch when
 * the watch held 5×3min at threshold.
 *
 * `content_stale` is that case, and it is a different sentence from
 * `calendar_only`: "on your watch, but the version there is older" versus
 * "not sent yet". Keeping it out of `CorosSyncState` keeps it out of the
 * stored column, which no writer should ever put it in — it is not a fact
 * about the calendar, and it is recomputed from the open content intent on
 * every read.
 */
export type WorkoutSyncView = CorosSyncState | "content_stale" | "taking_watch_copy";

/*
 * `taking_watch_copy`: the athlete chose the watch's version of a session ("Keep the watch's version", the owner's
 * 2026-10-19 report) and Run Garden takes it at the next COROS read, which rewrites the row from the wire. Until then
 * the two still differ, so it is neither `synced` nor `content_stale` (the athlete has already answered it).
 */

/** Relationship between a planned workout and its managed Calendar event. */
export type CalendarSyncState =
  | "not_created" // no managed event yet (e.g. Calendar not connected)
  | "synced" // event exists and matches intended schedule
  | "pending" // local change not yet pushed to Calendar
  | "user_deleted" // user deleted the managed event; do not recreate
  | "app_only" // started at once in the Studio (Start now): never planned, never booked; a move books it
  | "app_only_offline" // started at once and played offline, recorded on reconnect (R11): never planned, never booked
  | "error"; // last Calendar operation failed

/** How far an app session's content has got (`planned_workouts.content_state`); a row with none holds null. */
export type ContentState = "outline" | "built" | "started" | "done";

/** Completion lifecycle of a planned workout. */
export type CompletionState =
  | "scheduled" // in the future, or within the post-window sync grace period
  | "unresolved" // window passed, no match found, user not yet asked/answered
  | "completed" // matched and merged
  | "skipped" // user explicitly skipped
  | "missed"; // user confirmed it did not happen, or unresolved for too long

/** How a COROS write was ultimately performed (diagnostics only). */
export type CorosWritePath = "official_api" | "direct_update" | "remove_and_add";

/** Watch sync truthfulness: we can verify the COROS calendar, not the watch. */
export type WatchSyncState = "calendar_verified_watch_unverified" | "unknown";

/**
 * Why a planned workout left the plan (`planned_workouts.archive_reason`). Evidence, never an instruction by
 * itself: import's presence-healing decides from it which archived rows may come back (only
 * `absence_confirmed` may — the opposite fact is what healing reverses).
 */
export const ARCHIVE_REASONS = [
  /** COROS stopped serving it, confirmed over two reads. */
  "absence_confirmed",
  /** A person took it off the plan (the athlete, or the coach on their approval). */
  "user_removed",
  /** A second copy of a live session (the mirror dedupe). */
  "duplicate_mirror",
  /** An adaptive program's edit no longer wants this future, unmoved, unbuilt slot (re-placement). */
  "program_replaced",
  /**
   * The daily reconcile's sweep of a workout started at once (Start now) and left with nothing logged — the app's
   * bookkeeping, not a person's decision: a save that arrives for it later brings it back (session-save.ts).
   */
  "abandoned_start_now",
  /**
   * Taken back by the owner (R1, the LifeOS migration's DESIGN-3 §3.4.3): a workout a place or an approved coach op added,
   * archived — never deleted — by a receipt-bound take-back while it still read as that write left it.
   */
  "taken_back",
] as const;
export type ArchiveReason = (typeof ARCHIVE_REASONS)[number];
