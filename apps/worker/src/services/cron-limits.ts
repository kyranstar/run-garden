/**
 * How many days the hourly cron's garden step may simulate in one invocation — the plain walk forward, a restore's
 * catch-up step and a version upgrade's rebuild alike (cron reliability, part 2). A garden 45 days behind once cost one
 * invocation 36 ms and 480 statements on a realistic account, several times what the free plan lets an invocation spend.
 * The daily case walks one day; anything longer finishes over the next runs, each persisting where it stopped (and each
 * garden read walks REQUEST_REPLAY_MAX_DAYS of it).
 *
 * WHAT A DAY COSTS (perf/range-built-garden, garden-range-inputs.test.ts): the days are built a range at a time — about
 * eight reads for the whole step, where each day used to read about eleven — so a step is ~17 statements of its own plus
 * ~2.3 a day (the day's input, its events, a Monday's checkpoint). The cap was 3: a walk of 3 days cost 49 statements and a
 * replay step 37, ~7.4 ms of node CPU (less SQLite's own) on a realistic account. At 7, a walk costs 35-40 and a replay
 * step 31, ~6 ms: more days for less than 3 cost.
 *
 * It lives here, not in index.ts: every value the Worker's entry module exports is taken as an entrypoint, and workerd
 * refuses to start on one that is not a function or handler (a number here stopped `wrangler dev` cold).
 */
export const CRON_GARDEN_MAX_DAYS = 7;

/**
 * How many days the garden's replay may walk in one invocation of the half-hourly COROS sweep — the read's replay
 * after it ingests new activities and the backfill chunk's — and in any read that also ran the six-hourly full
 * schedule import (cron reliability, part 3). The sweep that ingested a new activity replayed from the week's
 * checkpoint to the garden's day uncapped: ~9 days, 123 D1 statements and 9-22 ms of node CPU — the largest step of
 * the heaviest invocation in the cron system. The replay is on record before it purges anything (resimulateFrom), so
 * the rest is safe to leave: the hourly's garden step walks on (CRON_GARDEN_MAX_DAYS a run), and so do the next sweep
 * and any garden read; the rendered garden keeps what it showed until the walk passes it. Raised from 3 to 7 with the
 * range build, on the hourly's own measure (CRON_GARDEN_MAX_DAYS): 7 days now cost less than 3 did, in statements and CPU.
 */
export const SWEEP_REPLAY_MAX_DAYS = 7;

/**
 * How many days of garden one REQUEST may walk or replay (cron reliability, part 4): the garden page's walk
 * (buildGardenView), every route that replays after a change (plan.ts skip / unskip / match / unmatch / remove, the
 * coach's approve, the activities repair), the app's session save, and a request's COROS read or backfill chunk. These
 * ran uncapped: with a long replay on record — 69 days, measured — any of them ran all of it in one invocation (~64 ms
 * of node CPU, ~830 D1 statements; several times what the free plan lets one spend), was killed, and the next request
 * did the same; matching a run from three weeks back replayed 24 days (~27 ms). One step of 7 days costs ~5 ms on a
 * busy runner (~3 ms on the reference one) and ~70 statements: within the ~10 ms node budget part 2 kept the crons to,
 * with room for the request's own work. The rest stays on record (account_state.garden_changed_from); the next request
 * or cron walks on from it, and the rendered garden keeps what it showed until the walk passes it — never rewound.
 *
 * Raised from 7 to 14 with the range build (perf/range-built-garden; see CRON_GARDEN_MAX_DAYS for what a day costs now). On
 * the realistic account a step of 7 cost 100-103 statements walking and 76-77 replaying, ~14 ms of node CPU less SQLite's;
 * a step of 14 costs 53-59 walking and 43-55 replaying, ~10 ms. Still over the 45 a request holds to (principles §8), as 7
 * was: the garden page with a replay pending spends ~24 of its own besides.
 */
export const REQUEST_REPLAY_MAX_DAYS = 14;

/**
 * How many days of garden Mark done may replay in its own request: fewer than `REQUEST_REPLAY_MAX_DAYS`, whose step doesn't
 * fit a request that holds to 45 (mark-done.test.ts pins what this costs, at every distance back). The rest stays on
 * record, as it does for any request, and the next garden read or cron walks on from it. Raised from 2 to 5 with the range
 * build (perf/range-built-garden): 5 measures at most 43 of the 45, and 6 measures 46.
 */
export const MARK_DONE_REPLAY_MAX_DAYS = 5;

/**
 * The coach designer's runs (Stage 3 spec §2) are stepped by the client while its screen is open — one model call a
 * request — and the hourly cron looks after the ones nobody is stepping, without ever calling the model for them: it
 * gives back dead claims, runs a left run's queued tool calls, and expires runs past their window. A step of queued
 * calls runs up to a step's worth of tool statements, so it is a heavy step in the hourly's sense: at most this many
 * runs are stepped per invocation, in the per-account slot no other heavy step took (index.ts).
 */
export const COACH_RUN_SWEEP_MAX = 1;

/**
 * How long a run for a set (this week, the next N workouts) stays open, from when it began: a day. A run for now or
 * later today stays open until the end of the athlete's local day it began on — its context (the date, the time,
 * today's readings) is frozen at its first step, so a design answered tomorrow would be for yesterday. Past its
 * window a run expires with a plain event, waiting on a question or not: when a step, an answer or the sweep finds it.
 */
export const COACH_RUN_SET_WINDOW_HOURS = 24;

/**
 * A step claims its run by setting it `stepping`; a step that died (a killed invocation, a phone sent to the
 * background mid-call) leaves it there. Past this, the next step takes the claim back, and so does the sweep.
 * Longer than a live step can last: the model call alone may take up to ten minutes (llm-messages.ts' overall
 * deadline), and a live claim must never be taken from under it.
 */
export const COACH_RUN_STEP_STALE_MINUTES = 15;

/**
 * An active run nobody has stepped for this long has been left by its client: the client steps again the moment a
 * step answers, so a gap this long means the app closed. The sweep runs such a run's queued tool calls (no model);
 * the rest waits for the athlete to come back.
 */
export const COACH_RUN_LEFT_MINUTES = 2;

/**
 * How many planned rows the hourly cron gives their workout document again in one account's run (Stage 2 batch end):
 * a row reopened from completed, skipped or missed, or repaired, loses its document (`reopenedDocColumns`, the fidelity
 * repair) until something derives it again. The hourly's small backfill (`backfillLiveDocs`) does, through the admin
 * backfill's own converters, a few rows a run, as a heavy step: each row is converted and schema-checked (the CPU),
 * and the run costs at most this many writes plus a handful of reads in one batch. The most recently changed rows go
 * first; anything older the manual backfill still reaches.
 */
export const CRON_DOC_BACKFILL_MAX = 5;

/**
 * How many rows the hourly's backfill keeps set aside: a row whose conversion failed, as it stood (its id and its
 * `updated_at`), is passed over until it changes, so rows that keep failing never take every run's page from the rows
 * behind them. The newest this many are kept, in one value of `provider_cursor_state` (one read a run, one write when a
 * row failed); a row pushed off the end is tried again once, and set aside again if it still fails.
 */
export const CRON_DOC_BACKFILL_SKIP_MAX = 50;

/**
 * How many course sessions the hourly cron tries to write in one invocation, whatever the accounts and plans
 * (course-sessions.ts). The pass reads what it needs in one statement, so it spends 1 + this × `COURSE_WRITE_COST`, and one
 * for each session a collision pass re-times. A session is due for a whole day, so at 24 runs a day this covers far more than
 * the accounts there are, and what doesn't fit waits for the next hour or for the session being opened, which writes it anyway.
 */
export const COURSE_WRITES_PER_PASS = 2;

/**
 * How many courses part way through a start or a stop the hourly cron carries on with in one invocation, whatever the accounts
 * and plans (course-plans.ts `finishCoursesPartWay`), picked at random so one that can't move yet holds no other up. The pass
 * reads what it needs in one statement, so it spends 1 + this × (a look for a restore + `COURSE_FINISH_BUDGET`). None part way
 * is the one read.
 */
export const COURSE_FINISHES_PER_PASS = 2;

/** What one of them may spend: a start's request's room (`COURSE_START_FIXED`'s 10 of 45), so the same step does the same work. */
export const COURSE_FINISH_BUDGET = 35;

/**
 * What one course session's write costs at its dearest in the hourly pass, which holds its plan already (a request reads it
 * first), before its re-times: the sessions done, the restore's look, the profiles, the library and the day's checks (5), the
 * batch (the flip, the easing, the note, the mark, the revision: 5), and, for a session longer or shorter than its outline
 * booked, the day's collision pass (its 2 reads). THAT PASS ALSO RE-TIMES, one statement a session it moves, and how many
 * that is is the athlete's day: not a bound, so added on top, as every writer that runs that pass adds it. Pinned as an
 * equality in course-sessions.test.ts. An ordinary write, booked as its outline was, with no easing and no condition switched
 * on, is 8.
 */
export const COURSE_WRITE_COST = 12;
