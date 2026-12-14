/**
 * Run Garden Wrapped (domain `wrapped.ts`): the year's rows, read once and folded by `computeWrapped`.
 *
 * What it reads, all the athlete's own and inside the year's window:
 *  - every activity, with five telemetry readings pulled by SQLite (the rest of the JSON never crosses), and the
 *    category and title of the planned workout it completed (a yoga session planned on COROS arrives as sport "run";
 *    a race is a race by its plan);
 *  - resting heart rate and VO2max by day, and the nights of sleep;
 *  - the app's performed sessions, one physical session once (`sessionPerActivity`), and their done sets summed per
 *    move by SQLite;
 *  - the garden: species unlocked; living plants when the year began and when it ended (or now), counted inside the
 *    garden's own snapshots by SQLite, since the event log is no ledger of plants; wildlife arrived; rare visitors seen;
 *  - how many messages went each way with the coach, and the saved posts that became moves.
 *
 * WRAPPED_STATEMENTS statements, whatever the year held (the session's own statement aside).
 */
import { and, between, eq, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import {
  activities,
  coachMessages,
  dailyHealth,
  gardenEvents,
  gardenState,
  gardenSnapshots,
  gardenUnlocks,
  gardenVisitors,
  performedSessions,
  performedSets,
  personalMoves,
  plannedWorkouts,
  sleepRecords,
  workoutCompletionMatches,
} from "@rg/database";
import { computeWrapped, type WrappedActivityRow, type WrappedMoveSets } from "@rg/analytics";
import { addDays, type LocalDate, type WrappedDto, type WrappedWindow } from "@rg/domain";
import { SPECIES_BY_ID } from "@rg/garden-engine";
import { chunkIds, type Db } from "./db.js";
import { libraryFor } from "./account-library.js";
import { asLibrary } from "./body-exposure.js";
import { exerciseDisplayName, sessionPerActivity } from "./logged-sets.js";
import { PENDING_HASH } from "./watch-sets.js";

/**
 * The route's statements for a year of up to IN_ARRAY_CHUNK app sessions: the preferences, eleven reads, one of sets
 * and the account library's. Each further 90 sessions adds one set statement (a busy year of 300 is 17, well inside
 * the house budget of 45).
 */
export const WRAPPED_STATEMENTS = 14;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** "07:40" → 460; null for anything else. */
function minuteOf(hhmm: string | null): number | null {
  if (!hhmm) return null;
  const m = /^(\d{2}):(\d{2})/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Formatters by timezone, made once (building one is the costly part). */
const PARTS = new Map<string, Intl.DateTimeFormat>();
function localParts(tz: string, iso: string): { date: LocalDate; minute: number } | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  let f = PARTS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    PARTS.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

export async function readWrapped(db: Db, userId: string, tz: string, w: WrappedWindow): Promise<WrappedDto> {
  // Instants are read a day either side of the window, then kept by their local date.
  const fromInstant = `${addDays(w.from, -1)}T00:00:00`;
  const toInstant = `${addDays(w.to, 2)}T00:00:00`;

  const [acts, health, nights, sessions, unlocks, plantCounts, wildlife, visitors, coach, coachBusiest, saves] = await Promise.all([
    db
      .select({
        startTime: activities.startTime,
        startTimeLocal: activities.startTimeLocal,
        sport: activities.sport,
        seconds: activities.durationSeconds,
        meters: activities.distanceMeters,
        elevation: activities.elevationGainMeters,
        avgHr: activities.avgHeartRate,
        title: activities.title,
        cadence: sql<number | null>`json_extract(${activities.telemetry}, '$.avgCadenceSpm')`,
        bestKm: sql<number | null>`json_extract(${activities.telemetry}, '$.bestKmSecPerKm')`,
        tempC: sql<number | null>`json_extract(${activities.telemetry}, '$.weatherTempC')`,
        windKph: sql<number | null>`json_extract(${activities.telemetry}, '$.windKph')`,
        feel: sql<number | null>`json_extract(${activities.telemetry}, '$.feelRating')`,
        category: plannedWorkouts.category,
        planTitle: plannedWorkouts.title,
      })
      .from(activities)
      .leftJoin(workoutCompletionMatches, and(eq(workoutCompletionMatches.activityId, activities.id), isNull(workoutCompletionMatches.undoneAt)))
      .leftJoin(plannedWorkouts, eq(plannedWorkouts.id, workoutCompletionMatches.workoutId))
      .where(and(eq(activities.userId, userId), gte(activities.startTime, fromInstant), lte(activities.startTime, toInstant))),
    db
      .select({ date: dailyHealth.date, rhr: dailyHealth.restingHeartRate, vo2: dailyHealth.vo2max })
      .from(dailyHealth)
      .where(and(eq(dailyHealth.userId, userId), between(dailyHealth.date, w.from, w.to))),
    db
      .select({ date: sleepRecords.date, seconds: sleepRecords.durationSeconds, start: sleepRecords.startTime })
      .from(sleepRecords)
      .where(and(eq(sleepRecords.userId, userId), between(sleepRecords.date, w.from, w.to))),
    db
      .select({
        id: performedSessions.id,
        activityId: performedSessions.activityId,
        source: performedSessions.source,
        createdAt: performedSessions.createdAt,
        movesDone: performedSessions.movesDone,
      })
      .from(performedSessions)
      .where(
        and(
          eq(performedSessions.userId, userId),
          between(performedSessions.localDate, w.from, w.to),
          // Mid-write: not there yet.
          ne(performedSessions.payloadHash, PENDING_HASH),
        ),
      ),
    db
      .select({ speciesId: gardenUnlocks.speciesId, date: gardenUnlocks.unlockedOn })
      .from(gardenUnlocks)
      .where(and(eq(gardenUnlocks.userId, userId), between(gardenUnlocks.unlockedOn, w.from, w.to))),
    db.all(plantCountsSql(userId, w)) as Promise<Array<{ atStart: number | null; atEnd: number | null; planted: number | null }>>,
    db
      .select({ kind: gardenEvents.wildlifeId, date: sql<string>`min(${gardenEvents.date})` })
      .from(gardenEvents)
      .where(and(eq(gardenEvents.userId, userId), eq(gardenEvents.kind, "wildlife_arrived"), between(gardenEvents.date, w.from, w.to)))
      .groupBy(gardenEvents.wildlifeId),
    db
      .select({ kind: gardenVisitors.kind, firstSeen: gardenVisitors.firstSeen })
      .from(gardenVisitors)
      .where(and(eq(gardenVisitors.userId, userId), gte(gardenVisitors.lastSeen, w.from), lte(gardenVisitors.firstSeen, w.to))),
    db
      .select({ role: coachMessages.role, n: sql<number>`count(*)` })
      .from(coachMessages)
      .where(and(eq(coachMessages.userId, userId), gte(coachMessages.at, fromInstant), lte(coachMessages.at, toInstant)))
      .groupBy(coachMessages.role),
    db
      .select({ date: sql<string>`substr(${coachMessages.at}, 1, 10)`, n: sql<number>`count(*)` })
      .from(coachMessages)
      .where(and(eq(coachMessages.userId, userId), eq(coachMessages.role, "user"), between(sql`substr(${coachMessages.at}, 1, 10)`, w.from, w.to)))
      .groupBy(sql`substr(${coachMessages.at}, 1, 10)`)
      .orderBy(sql`count(*) desc`, sql`substr(${coachMessages.at}, 1, 10)`)
      .limit(1),
    db
      .select({ n: sql<number>`count(*)` })
      .from(personalMoves)
      .where(
        and(
          eq(personalMoves.userId, userId),
          eq(personalMoves.status, "active"),
          between(sql`substr(${personalMoves.createdAt}, 1, 10)`, w.from, w.to),
        ),
      ),
  ]);

  // Activities: a local date and start minute each — the device's own local start, else the instant in the zone.
  const rows: WrappedActivityRow[] = [];
  const races: WrappedDto["races"] = [];
  for (const a of acts) {
    let date: LocalDate | null = null;
    let minute: number | null = null;
    if (a.startTimeLocal && /^\d{4}-\d{2}-\d{2}/.test(a.startTimeLocal)) {
      date = a.startTimeLocal.slice(0, 10);
      minute = minuteOf(a.startTimeLocal.slice(11, 16));
    } else {
      const p = localParts(tz, a.startTime);
      if (p) ({ date, minute } = p);
    }
    if (!date) continue;
    rows.push({
      date,
      minute,
      sport: a.sport,
      category: a.category,
      seconds: a.seconds,
      meters: num(a.meters),
      elevationMeters: num(a.elevation),
      avgHr: num(a.avgHr),
      cadenceSpm: num(a.cadence),
      bestKmSecPerKm: num(a.bestKm),
      tempC: num(a.tempC),
      windKph: num(a.windKph),
      feel: num(a.feel),
      title: a.title,
    });
    if (a.category === "race") races.push({ date, title: a.planTitle ?? a.title ?? "Race", meters: num(a.meters), seconds: a.seconds });
  }
  races.sort((a, b) => (a.date < b.date ? -1 : 1));

  // Performed sessions: one physical session once — the athlete's own record over the watch's copy.
  const chosen = new Set<string>([
    ...[...sessionPerActivity(sessions).values()].map((s) => s.id),
    ...sessions.filter((s) => !s.activityId).map((s) => s.id),
  ]);
  const kept = sessions.filter((s) => chosen.has(s.id));
  const setRows = (
    await Promise.all(
      chunkIds(kept.map((s) => s.id)).map((ids) =>
        db
          .select({
            session: performedSets.performedSessionId,
            exerciseId: performedSets.exerciseId,
            sets: sql<number>`count(*)`,
            reps: sql<number>`coalesce(sum(case when ${performedSets.reps} > 0 then ${performedSets.reps} else 0 end), 0)`,
            kg: sql<number>`coalesce(sum(case when ${performedSets.reps} > 0 and ${performedSets.loadKg} > 0 then ${performedSets.reps} * ${performedSets.loadKg} else 0 end), 0)`,
          })
          .from(performedSets)
          .where(and(inArray(performedSets.performedSessionId, ids), eq(performedSets.done, true)))
          .groupBy(performedSets.performedSessionId, performedSets.exerciseId),
      ),
    )
  ).flat();

  const idsBySession = new Map<string, Set<string>>();
  const note = (session: string, id: string) => {
    const set = idsBySession.get(session) ?? new Set<string>();
    set.add(asLibrary(id));
    idsBySession.set(session, set);
  };
  for (const s of kept) for (const m of Array.isArray(s.movesDone) ? s.movesDone : []) if (typeof m?.exerciseId === "string") note(s.id, m.exerciseId);
  for (const r of setRows) note(r.session, r.exerciseId);
  const allIds = new Set([...idsBySession.values()].flatMap((s) => [...s]));
  const library = allIds.size > 0 ? (await libraryFor(db, userId, allIds)).all : undefined;
  const nameOf = new Map<string, string>();
  const name = (id: string) => {
    let n = nameOf.get(id);
    if (n === undefined) {
      n = exerciseDisplayName(id, library);
      nameOf.set(id, n);
    }
    return n;
  };
  const moves: WrappedMoveSets[] = setRows.map((r) => ({ name: name(asLibrary(r.exerciseId)), sets: Number(r.sets), reps: Number(r.reps), kg: Number(r.kg) }));
  const strengthSessions = new Set(setRows.map((r) => r.session)).size;

  const coachBy = new Map(coach.map((c) => [c.role, Number(c.n)]));
  const yours = coachBy.get("user") ?? 0;
  const theirs = coachBy.get("coach") ?? 0;
  const counts = plantCounts[0];
  const savedMoves = Number(saves[0]?.n ?? 0);

  return computeWrapped({
    window: w,
    activities: rows,
    health: health.map((h) => ({ date: h.date, rhr: num(h.rhr), vo2: num(h.vo2) })),
    sleep: nights.map((n) => {
      const bed = n.start ? localParts(tz, n.start) : null;
      return { date: n.date, seconds: n.seconds, bedMinute: bed ? bed.minute : null };
    }),
    strength: { sessions: strengthSessions, moves },
    moveSessions: kept.map((s) => [...(idsBySession.get(s.id) ?? [])].map(name)),
    garden: {
      unlocked: unlocks
        .flatMap((u) => {
          const sp = SPECIES_BY_ID.get(u.speciesId);
          return sp ? [{ speciesId: u.speciesId, name: sp.name, rarity: sp.rarity, category: sp.category, date: u.date }] : [];
        })
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.speciesId < b.speciesId ? -1 : 1)),
      planted: Number(counts?.planted ?? 0),
      plantsAtStart: Number(counts?.atStart ?? 0),
      plantsNow: Number(counts?.atEnd ?? 0),
      wildlife: wildlife
        .flatMap((x) => (x.kind ? [{ kind: x.kind, date: x.date }] : []))
        .sort((a, b) => (a.date < b.date ? -1 : 1)),
      visitors: visitors.map((v) => ({ kind: v.kind, first: v.firstSeen >= w.from })).sort((a, b) => (a.kind < b.kind ? -1 : 1)),
    },
    coach: yours + theirs > 0 ? { yours, coach: theirs, busiest: coachBusiest[0] ? { date: coachBusiest[0].date, count: Number(coachBusiest[0].n) } : null } : null,
    saves: savedMoves > 0 ? { moves: savedMoves } : null,
    races,
  });
}

/**
 * Living plants when the year began and when it ended, and how many were planted in it, as one statement. The garden's
 * event log is not a ledger of plants (a resim or a seed adds plants with no `plant_added`), so the counts come from the
 * garden's own state: the weekly checkpoint before 1 January for the start; for the end, the saved garden
 * (`garden_state`'s snapshot) while the year is running, else the last checkpoint inside it. A dead plant stays in a snapshot as
 * habitat (state `dead`), so it is counted as planted but not as living.
 */
function plantCountsSql(userId: string, w: WrappedWindow) {
  const livingIn = (cmp: "<" | "<=", date: LocalDate) => sql`(
    SELECT count(*) FROM ${gardenSnapshots} s, json_each(s.snapshot, '$.plants') p
    WHERE s.id = (SELECT id FROM ${gardenSnapshots} WHERE ${gardenSnapshots.userId} = ${userId} AND ${gardenSnapshots.date} ${sql.raw(cmp)} ${date}
                  ORDER BY ${gardenSnapshots.date} DESC LIMIT 1)
      AND coalesce(json_extract(p.value, '$.state'), '') <> 'dead')`;
  const plantedIn = sql`(
    SELECT count(*) FROM ${gardenSnapshots} s, json_each(s.snapshot, '$.plants') p
    WHERE s.id = (SELECT id FROM ${gardenSnapshots} WHERE ${gardenSnapshots.userId} = ${userId} AND ${gardenSnapshots.date} <= ${w.to}
                  ORDER BY ${gardenSnapshots.date} DESC LIMIT 1)
      AND json_extract(p.value, '$.plantedAt') >= ${w.from})`;
  // The year running: the garden as it is now, its saved snapshot (`garden_state`), read the way the checkpoints are.
  const nowPlants = sql`${gardenState} g, json_each(g.snapshot, '$.plants') p WHERE g.user_id = ${userId}`;
  const atEnd = w.partial
    ? sql`(SELECT count(*) FROM ${nowPlants} AND coalesce(json_extract(p.value, '$.state'), '') <> 'dead')`
    : livingIn("<=", w.to);
  const planted = w.partial
    ? sql`(SELECT count(*) FROM ${nowPlants} AND json_extract(p.value, '$.plantedAt') >= ${w.from})`
    : plantedIn;
  return sql`SELECT ${livingIn("<", w.from)} AS atStart, ${atEnd} AS atEnd, ${planted} AS planted`;
}
