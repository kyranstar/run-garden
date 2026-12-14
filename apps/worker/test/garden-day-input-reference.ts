/**
 * THE PER-DAY DERIVATION AS IT STOOD BEFORE THE RANGE LOADER (perf/range-built-garden), kept verbatim as the reference
 * the range loader is proved against (garden-range-inputs.ts). Not imported by the Worker: `buildDayInput` there is now
 * `loadDayInputs` over one day. Only the imports, the names (`referenceDayInput`, `referenceNotDebitedBefore`) and the
 * export of the reference itself differ from the code at 9b4ec35; every query and every line of derivation is as it was.
 */
import { and, asc, eq, gte, inArray, isNull, lt, lte, max, min, ne, not, or, sql } from "drizzle-orm";
import {
  activities,
  dailyHealth,
  gardenDayInputs,
  plannedWorkouts,
  trainingPlans,
  workoutCompletionMatches,
} from "@rg/database";
import { addDays, isAdventureSport, isoWeekday, nightState, type LocalDate, type UserPreferences, type WorkoutCategory } from "@rg/domain";
import { DEW_TENDED_DAYS, hourWindow, recoveryScoreFrom, type Discipline, type GardenDayInput } from "@rg/garden-engine";
import { disciplineOf } from "@rg/analytics";
import { chunkIds, type Db } from "../src/services/db.js";
import { plannedRowColumns } from "../src/services/planned-columns.js";
import { coachBlockAdherence, COACHED_BLOCK_ADHERENCE, plansEndedOn } from "../src/services/coach-plans.js";
import { AUTO_MISS_DAYS } from "../src/services/reconcile-daily.js";
import { DEW_EPOCH, gardenSees, gardenSeesSql, MISS_ONCE_FROM, unseenCompletions } from "../src/services/garden-sync.js";

async function referenceNotDebitedBefore<M extends { workoutId: string }>(db: Db, userId: string, date: string, due: M[]): Promise<M[]> {
  // The gate itself: a day before it is built as it always was (stored history replays as it did).
  if (due.length === 0 || date < MISS_ONCE_FROM) return due;
  const debited = new Set<string>();
  for (const ids of chunkIds([...new Set(due.map((m) => m.workoutId))], 80)) {
    const rows = await db.all<{ w: string }>(
      sql`select distinct json_extract(m.value, '$.workoutId') as w from ${gardenDayInputs}, json_each(${gardenDayInputs.input}, '$.missedRuns') m where ${gardenDayInputs.userId} = ${userId} and ${gardenDayInputs.date} < ${date} and json_extract(m.value, '$.workoutId') in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`,
    );
    for (const r of rows) debited.add(r.w);
  }
  return due.filter((m) => !debited.has(m.workoutId));
}

/** Build the resolved inputs for one calendar day from the database. */
export async function referenceDayInput(
  db: Db,
  userId: string,
  date: LocalDate,
  prefs: UserPreferences,
): Promise<GardenDayInput> {
  const dayWorkouts = await db
    .select(plannedRowColumns())
    .from(plannedWorkouts)
    .where(
      and(
        eq(plannedWorkouts.userId, userId),
        eq(plannedWorkouts.effectiveDate, date),
        isNull(plannedWorkouts.archivedAt),
      ),
    );

  const completedRuns: GardenDayInput["completedRuns"] = [];
  for (const w of dayWorkouts) {
    if (w.completionState === "completed") {
      const match = (
        await db
          .select()
          .from(workoutCompletionMatches)
          .where(and(eq(workoutCompletionMatches.workoutId, w.id), isNull(workoutCompletionMatches.undoneAt)))
          .limit(1)
      )[0];
      // The matched activity's real distance/start hour drive the achievement
      // unlocks (milestone distances, early-bird runs).
      const activity = match?.activityId
        ? (
            await db.select().from(activities).where(eq(activities.id, match.activityId)).limit(1)
          )[0]
        : undefined;
      // Rulings 2d-R1, 2d-R3: a completion the garden does not see (imported history; an app session dated before
      // APP_SESSION_EPOCH) credits nothing — the slot reads as if that session had not happened: still OPEN, so it
      // misses as an open slot does, AUTO_MISS_DAYS after its day (`lapsed` below; Audit 2d I-2). The match route
      // refuses such an activity, so only a write that bypasses it can make one.
      if (activity && !gardenSees(activity)) continue;
      const startHourLocal = activity
        ? Number((activity.startTimeLocal ?? activity.startTime).slice(11, 13))
        : undefined;
      completedRuns.push({
        workoutId: w.id,
        activityId: match?.activityId,
        category: w.category as WorkoutCategory,
        discipline: disciplineOf(w.category, w.sport),
        // audit#2 #11: the credited window is when the run actually happened
        // — the matched activity's local start hour (evening = 17:00 or
        // later), not the planned slot. Every plan slot is a morning slot,
        // so reading effectiveTime made eveningRunCount (Moonflower, the
        // fireflies) unreachable no matter how many real evening runs
        // landed. The planned slot answers only when no activity matched.
        window: hourWindow(startHourLocal ?? Number(w.effectiveTime.slice(0, 2))),
        distanceMeters: activity?.distanceMeters ?? undefined,
        startHourLocal,
      });
    }
  }

  // Unplanned extra sessions: run/strength/yoga activities on this date with no match.
  // audit#2 (c), settled in the transition (SIMULATION_VERSION 7; the owner, 2026-11-17: "COROS runs I do that aren't
  // on the plan don't count for the garden. They should."): an unplanned run brings the rain and resets the run clock
  // like a planned one, and counts as a run. `unplanned` stays set here — it is what keeps the plan's own rewards
  // (its category's plantings and counters) with the plan, and what the garden log's copy reads.
  // P3a: bound the unmatched-activity scan to the simulated day instead of
  // scanning the whole table once per simulated day. Date attribution below
  // reads the watch-local start (startTimeLocal ?? startTime) while startTime
  // is stored UTC, so the SQL window is deliberately over-inclusive — ±1 day
  // around the local date (the same pattern buildGardenView's
  // lastAdventureDate lookup uses) — and the exact in-memory local-date
  // filter below is unchanged, keeping the derived values identical to the
  // old unbounded scan. The ORDER BY pins what was previously query-plan
  // luck: the unbounded scan had no ORDER BY, so row order (and with it the
  // order of same-day unplanned entries in completedRuns) depended on
  // whether SQLite walked activities_user_time_idx or the table. Explicit
  // chronological order (id tiebreak) is what the index path always
  // returned, and makes the derivation deterministic across engines.
  // Rulings 2d-R1, 2d-R3: the unplanned sessions and the adventures below read only what the garden sees.
  const dayActivities = (
    await db
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.userId, userId),
          isNull(activities.completionMatchId),
          gte(activities.startTime, `${addDays(date, -1)}T00:00:00`),
          lte(activities.startTime, `${addDays(date, 2)}T00:00:00`),
        ),
      )
      .orderBy(asc(activities.startTime), asc(activities.id))
  ).filter(gardenSees);
  for (const a of dayActivities) {
    const d = (a.startTimeLocal ?? a.startTime).slice(0, 10);
    if (d !== date || (a.sport !== "run" && a.sport !== "strength" && a.sport !== "yoga")) continue;
    completedRuns.push({
      workoutId: `unplanned-${a.id}`,
      activityId: a.id,
      // Non-run unplanned sessions carry their own discipline as the category
      // too, so downstream copy (garden history) can tell a lift from a run
      // instead of reading every unplanned entry as an "easy run".
      category: a.sport === "strength" ? "strength" : a.sport === "yoga" ? "yoga" : "easy",
      discipline: a.sport as Discipline,
      window: hourWindow(Number((a.startTimeLocal ?? a.startTime).slice(11, 13))),
      unplanned: true,
      distanceMeters: a.distanceMeters ?? undefined,
      startHourLocal: Number((a.startTimeLocal ?? a.startTime).slice(11, 13)),
    });
  }

  // Adventures: every non-discipline sport on this date. Raw load/duration —
  // the engine applies the effort threshold so the stored inputs stay honest.
  const adventures = dayActivities
    .filter((a) => {
      const d = (a.startTimeLocal ?? a.startTime).slice(0, 10);
      return d === date && isAdventureSport(a.sport);
    })
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => ({
      sport: a.sport,
      trainingLoad: a.trainingLoad ?? undefined,
      durationMin: Math.round(a.durationSeconds / 60),
    }));

  // audit#2 #9: a skip/miss LANDS in the garden on max(effectiveDate,
  // resolutionDate) — the later of "when it was due" and "when the decision
  // landed". The old same-day intersection (dayWorkouts ∩ same
  // resolutionDate) was empty whenever the two differed, so late
  // resolutions never debited anywhere and advance sanctions (resolved
  // BEFORE their day) never earned their mercy. Landing late resolutions on
  // the resolution day also keeps them inside walkForward's grace window —
  // their own effective day may already be simulated by then.
  const resolutionLandedOn = sql<string>`max(${plannedWorkouts.effectiveDate}, coalesce(${plannedWorkouts.resolutionDate}, ${plannedWorkouts.effectiveDate}))`;
  const resolvedHere = await db
    .select(plannedRowColumns())
    .from(plannedWorkouts)
    .where(
      and(
        eq(plannedWorkouts.userId, userId),
        inArray(plannedWorkouts.completionState, ["skipped", "missed"]),
        isNull(plannedWorkouts.archivedAt),
        eq(resolutionLandedOn, date),
      ),
    );
  // Coach-sanctioned skips never cost the garden (fairness spec §1): they are
  // excluded from missedRuns entirely, and the FIRST one in any rolling 7
  // days upgrades the day to observed rest below. Deterministic from
  // resolution rows, so replay is exact.
  const sanctionedHere = resolvedHere.filter((w) => w.sanctionedBy === "coach");
  // Audit 2d I-2: a slot completed only by an activity the garden does not see is, to the garden, still open — so it
  // misses where an open slot does: the daily reconcile misses one AUTO_MISS_DAYS after its day, and that is the day
  // it lands (an auto-missed row lands there too, so matching one changes nothing). A miss resolved on another day
  // by hand loses that day to the match, which overwrites it; the debit itself is never lost. One read, the join
  // stopping at no row for every account without such a completion.
  const lapsed = await db
    .select({ id: plannedWorkouts.id, category: plannedWorkouts.category, sport: plannedWorkouts.sport })
    .from(plannedWorkouts)
    .innerJoin(
      workoutCompletionMatches,
      and(eq(workoutCompletionMatches.workoutId, plannedWorkouts.id), isNull(workoutCompletionMatches.undoneAt)),
    )
    .innerJoin(activities, eq(activities.id, workoutCompletionMatches.activityId))
    .where(
      and(
        eq(plannedWorkouts.userId, userId),
        eq(plannedWorkouts.completionState, "completed"),
        eq(plannedWorkouts.effectiveDate, addDays(date, -AUTO_MISS_DAYS)),
        isNull(plannedWorkouts.archivedAt),
        ne(plannedWorkouts.category, "rest"),
        or(isNull(plannedWorkouts.sanctionedBy), ne(plannedWorkouts.sanctionedBy, "coach")),
        not(gardenSeesSql()),
      ),
    );
  const due = [
    // Card 3 (SIMULATION_VERSION 8): each miss says whose it is, so the engine's discipline table decides what it costs
    // (only a missed run costs water; a missed lift or yoga session slows its own clock, nothing more).
    ...resolvedHere
      .filter((w) => w.sanctionedBy !== "coach")
      .map((w) => ({ workoutId: w.id, discipline: disciplineOf(w.category, w.sport) })),
    ...lapsed.map((w) => ({ workoutId: w.id, discipline: disciplineOf(w.category, w.sport) })),
  ];
  // A MISS DEBITS ONCE, WHATEVER ITS DATE (from MISS_ONCE_FROM on). A missed or skipped session moved after its debit landed
  // lands again on its new day by the rule above (max of its day and its resolution's), and was debited twice. One already
  // in an earlier day's recorded input (any day before this one) is not debited again: the walk writes each day's input in order,
  // and a replay deletes the inputs from its first day before it rebuilds them, so the days before this one are the record
  // this walk stands on. Forward only: a day before the gate is built as it always was, so stored history replays as it did.
  // One statement a chunk, only on a day with a debit.
  const missedRuns = await referenceNotDebitedBefore(db, userId, date, due);
  let mercyToday = false;
  if (sanctionedHere.length > 0) {
    // The rolling-week lookback counts prior sanctions by the same landing
    // date (audit#2 #9) — a sanction that never landed anywhere must not
    // poison the window for the next one.
    const prior = await db
      .select({ id: plannedWorkouts.id })
      .from(plannedWorkouts)
      .where(
        and(
          eq(plannedWorkouts.userId, userId),
          eq(plannedWorkouts.sanctionedBy, "coach"),
          inArray(plannedWorkouts.completionState, ["skipped", "missed"]),
          gte(resolutionLandedOn, addDays(date, -6)),
          lt(resolutionLandedOn, date),
        ),
      );
    mercyToday = prior.length === 0;
  }

  const hasRest = dayWorkouts.some((w) => w.category === "rest");
  const hasNonRest = dayWorkouts.some((w) => w.category !== "rest");
  // audit#2 (b): taper shelter. With a race ahead, a final-weeks day that
  // schedules no run is the taper doing its job, not neglect — mark it the
  // way a planned rest day is marked (restObserved), so the run-decay clock
  // holds instead of marching the garden into drought on race morning. The
  // window is the 21 days before prefs.raceDate through the race day itself
  // (the race is often not a plan row — see the Oct 23 race vs the plan's
  // Oct 3 "Race Day!"). A day inside the window that DOES schedule a run
  // gets no shelter: skipping real taper work still costs.
  const taperShelter =
    prefs.raceDate !== null &&
    date >= addDays(prefs.raceDate, -21) &&
    date <= prefs.raceDate &&
    !dayWorkouts.some((w) => w.category !== "rest" && disciplineOf(w.category, w.sport) === "run");
  const restObserved =
    (hasRest && !hasNonRest && completedRuns.length === 0 && missedRuns.length === 0) ||
    // Mercy day: agreed rest is keeping the plan, not breaking it.
    (mercyToday && completedRuns.length === 0) ||
    taperShelter;

  // Plan gap: no active plan covers this date. audit#2 (a): a NULL date is
  // not "forever" — COROS plans are stored with NULL start/end, and reading
  // NULL as an open bound made every date covered, so planGap could never
  // fire after the last scheduled day. A NULL bound is derived from the
  // min/max effective_date of the plan's own unarchived workouts; a plan
  // with no workouts (the stale empty containers) covers nothing.
  const plans = await db
    .select()
    .from(trainingPlans)
    .where(and(eq(trainingPlans.userId, userId), eq(trainingPlans.status, "active")));
  const nullDated = plans.filter((p) => !p.startDate || !p.endDate);
  const workoutBounds = new Map<string, { min: string | null; max: string | null }>();
  if (nullDated.length > 0) {
    const bounds = await db
      .select({
        planId: plannedWorkouts.planId,
        min: min(plannedWorkouts.effectiveDate),
        max: max(plannedWorkouts.effectiveDate),
      })
      .from(plannedWorkouts)
      .where(
        and(
          eq(plannedWorkouts.userId, userId),
          inArray(
            plannedWorkouts.planId,
            nullDated.map((p) => p.id),
          ),
          isNull(plannedWorkouts.archivedAt),
        ),
      )
      .groupBy(plannedWorkouts.planId);
    for (const b of bounds) workoutBounds.set(b.planId, { min: b.min, max: b.max });
  }
  const covered = plans.some((p) => {
    const start = p.startDate ?? workoutBounds.get(p.id)?.min ?? null;
    const end = p.endDate ?? workoutBounds.get(p.id)?.max ?? null;
    return start !== null && end !== null && start <= date && end >= date;
  });
  const planGap = !covered && dayWorkouts.length === 0;

  const restModeActive =
    prefs.gardenRestMode &&
    (!prefs.gardenRestModeUntil || prefs.gardenRestModeUntil >= date);

  const input: GardenDayInput = {
    date,
    completedRuns,
    restObserved,
    missedRuns,
    restModeActive,
    planGap,
  };

  if (adventures.length > 0) input.adventures = adventures;
  const healthRow = await db
    .select()
    .from(dailyHealth)
    .where(and(eq(dailyHealth.userId, userId), eq(dailyHealth.date, date)))
    .limit(1);
  const recovery = recoveryScoreFrom(healthRow[0]?.recoveryScore, healthRow[0]?.fatigueScore);
  if (recovery !== undefined) input.recoveryScore = recovery;
  // Dew (sleep/recovery 0020): did the night INTO this date settle the body?
  // daily_health rows are wake-date keyed, so the row of `date` describes the
  // night that ended that morning. "gap" stays undefined — no reading is
  // never a bad night, and the engine treats absent exactly like pre-feature
  // stored inputs.
  //
  // DEW_EPOCH: nights before the feature shipped derive NOTHING, in every
  // path — resims re-derive day inputs from these same tables (walkForward
  // overwrites stored rows), so without the gate any resimulateFrom would
  // retroactively mint dew across pre-feature history and disagree with the
  // state the athlete already watched accrue (verify round 1, finding 1).
  //
  // Tended-ness (option C) is decided HERE, from the durable activities
  // table — a RUN within DEW_TENDED_DAYS, running today included. Not engine
  // state (a clock dew itself freezes self-renews; a snapshot backfill
  // diverges between replay paths — findings 1–2), and not any-discipline
  // (sleep + two yoga sessions a week pinned the run clock forever —
  // finding 2). Runs bring the rain; dew is water.
  if (date >= DEW_EPOCH && healthRow[0]) {
    const night = nightState({
      hrv: healthRow[0].hrv,
      sleepHrvBase: healthRow[0].sleepHrvBase,
      sleepHrvSd: healthRow[0].sleepHrvSd,
      recoveryScore: healthRow[0].recoveryScore,
    });
    if (night !== "gap") {
      input.settledNight = night === "settled";
      if (input.settledNight) {
        const ranToday = completedRuns.some((r) => (r.discipline ?? "run") === "run");
        const recentRun = ranToday
          ? [{}]
          : await db
              .select({ id: activities.id })
              .from(activities)
              .where(
                and(
                  eq(activities.userId, userId),
                  eq(activities.sport, "run"),
                  gte(activities.startTimeLocal, addDays(date, -DEW_TENDED_DAYS)),
                  lt(activities.startTimeLocal, addDays(date, 1)),
                  gardenSeesSql(),
                ),
              )
              .limit(1);
        if (recentRun.length > 0) input.dew = true;
      }
    }
  }

  // Fairness spec §4: the day AFTER a coached plan's final day, at ≥85%
  // block adherence, counts a coached block (→ the Keystone pine).
  const endedYesterday = await plansEndedOn(db, userId, addDays(date, -1));
  for (const plan of endedYesterday) {
    const adh = await coachBlockAdherence(db, userId, plan.id, plan.startDate, plan.endDate, unseenCompletions);
    if (adh !== null && adh >= COACHED_BLOCK_ADHERENCE) {
      input.coachedBlockCompleted = true;
      break;
    }
  }

  // Week adherence on Mondays (for consistency unlocks).
  if (isoWeekday(date) === 1) {
    const weekStart = addDays(date, -7);
    const weekEnd = addDays(date, -1);
    const weekWorkouts = await db
      .select(plannedRowColumns())
      .from(plannedWorkouts)
      .where(
        and(
          eq(plannedWorkouts.userId, userId),
          gte(plannedWorkouts.effectiveDate, weekStart),
          lte(plannedWorkouts.effectiveDate, weekEnd),
          isNull(plannedWorkouts.archivedAt),
        ),
      );
    // audit#2 #10: coach-sanctioned skips leave the denominator entirely —
    // the fairness contract above (§1) promises sanctioned rest never costs
    // the garden, and a consistency chain zeroed by an agreed taper skip
    // would cost it weeks of ivy/clematis/wisteria progress. Same exclusion
    // coachBlockAdherence applies.
    const planned = weekWorkouts.filter(
      (w) =>
        w.category !== "rest" &&
        !(
          w.sanctionedBy === "coach" &&
          (w.completionState === "skipped" || w.completionState === "missed")
        ),
    );
    if (planned.length > 0) {
      const completed = planned.filter(
        (w) => w.completionState === "completed",
      );
      // Rulings 2d-R1, 2d-R3: a slot whose completion the garden does not see is not done here either — the same
      // reading as the day's own completed-slot path above.
      const unseen = await unseenCompletions(db, completed.map((w) => w.id));
      const done = completed.filter((w) => !unseen.has(w.id)).length;
      input.weekAdherence = done / planned.length;
    }
  }

  return input;
}
