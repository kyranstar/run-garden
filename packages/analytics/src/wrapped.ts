/**
 * Run Garden Wrapped's fold (domain `wrapped.ts`): a year's rows in, the year's story numbers out. Pure — the worker
 * reads the rows (`services/wrapped.ts`) and passes the garden, coach and saves numbers through as read.
 *
 * Every figure here is plain arithmetic over what was recorded; nothing is estimated where a reading is missing. A
 * section with no rows is null, so the screen leaves its slide out rather than showing a zero.
 */
import {
  addDays,
  daysBetween,
  sportLabel,
  startOfIsoWeek,
  WRAPPED_KINDS,
  type LocalDate,
  type WrappedDto,
  type WrappedKind,
  type WrappedWindow,
} from "@rg/domain";

/** One session as Wrapped reads it: an activity row, its few telemetry readings, and the planned category it matched. */
export interface WrappedActivityRow {
  date: LocalDate;
  /** Local start, minutes after midnight; null when unknown. */
  minute: number | null;
  sport: string;
  /** The matched planned workout's category (yoga sessions planned on COROS arrive as sport "run"). */
  category: string | null;
  seconds: number;
  meters: number | null;
  elevationMeters: number | null;
  avgHr: number | null;
  cadenceSpm: number | null;
  bestKmSecPerKm: number | null;
  tempC: number | null;
  windKph: number | null;
  feel: number | null;
  title: string | null;
}

/** One move's logged sets in one session, already summed (SQLite does the per-set arithmetic). */
export interface WrappedMoveSets {
  name: string;
  sets: number;
  reps: number;
  /** Weight × reps, kilograms. */
  kg: number;
}

export interface WrappedInput {
  window: WrappedWindow;
  activities: WrappedActivityRow[];
  health: Array<{ date: LocalDate; rhr: number | null; vo2: number | null }>;
  sleep: Array<{ date: LocalDate; seconds: number; bedMinute: number | null }>;
  /** Logged sets, done only, one physical session counted once; `sessions` = sessions with a logged set. */
  strength: { sessions: number; moves: WrappedMoveSets[] };
  /** Each app session's moves (by name), one list per session. */
  moveSessions: string[][];
  garden: WrappedDto["garden"];
  coach: WrappedDto["coach"];
  saves: WrappedDto["saves"];
  races: WrappedDto["races"];
}

/** A run must be at least this long to hold the longest-run record (a mis-tagged stroll is not a run). */
const MIN_RECORD_RUN_METERS = 1000;
/** A best km faster than this is a GPS jump, not a run. */
const FASTEST_PLAUSIBLE_SEC_PER_KM = 150;
/** The moves Wrapped names, most practised first (the screen sets them as a flow of words). */
export const WRAPPED_TOP_MOVES = 12;
/** Sports that count steps on foot. */
const ON_FOOT = new Set(["run", "walk", "hike"]);

export function wrappedKindOf(sport: string, category: string | null): WrappedKind {
  if (category === "strength" || sport === "strength") return "strength";
  if (category === "yoga" || sport === "yoga") return "yoga";
  if (sport === "run") return "run";
  return "adventure";
}

const emptyKinds = (): Record<WrappedKind, number> => ({ run: 0, strength: 0, yoga: 0, adventure: 0 });

const round1 = (n: number) => Math.round(n * 10) / 10;

export function computeWrapped(input: WrappedInput): WrappedDto {
  const { window: w } = input;
  const inWindow = (d: LocalDate) => d >= w.from && d <= w.to;
  const acts = input.activities.filter((a) => inWindow(a.date) && a.seconds > 0).sort((a, b) => (a.date === b.date ? (a.minute ?? 0) - (b.minute ?? 0) : a.date < b.date ? -1 : 1));

  const byKind: WrappedDto["totals"]["byKind"] = {
    run: { sessions: 0, seconds: 0 },
    strength: { sessions: 0, seconds: 0 },
    yoga: { sessions: 0, seconds: 0 },
    adventure: { sessions: 0, seconds: 0 },
  };
  const dayMap = new Map<LocalDate, Record<WrappedKind, number>>();
  const months = Array.from({ length: 12 }, emptyKinds);
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  const starts: WrappedDto["starts"] = [];
  const adventureCounts = new Map<string, number>();
  let seconds = 0;
  let runMeters = 0;
  let runs = 0;
  let elevation = 0;
  let beats = 0;
  let beatsSeen = false;
  let steps = 0;
  let stepsSeen = false;
  let feelSum = 0;
  let feelCount = 0;
  let longestRun: WrappedDto["records"]["longestRun"] = null;
  let fastestKm: WrappedDto["records"]["fastestKm"] = null;
  let biggestClimb: WrappedDto["records"]["biggestClimb"] = null;
  let longestSession: WrappedDto["records"]["longestSession"] = null;
  const temps: number[] = [];
  let coldest: { date: LocalDate; tempC: number; label: string } | null = null;
  let hottest: { date: LocalDate; tempC: number; label: string } | null = null;
  let windiest: { date: LocalDate; kph: number; label: string } | null = null;

  for (const a of acts) {
    const kind = wrappedKindOf(a.sport, a.category);
    const label = kind === "yoga" ? "Yoga" : kind === "strength" ? "Strength" : sportLabel(a.sport);
    byKind[kind].sessions++;
    byKind[kind].seconds += a.seconds;
    seconds += a.seconds;
    const day = dayMap.get(a.date) ?? emptyKinds();
    day[kind] += a.seconds;
    dayMap.set(a.date, day);
    months[Number(a.date.slice(5, 7)) - 1]![kind] += a.seconds;
    weekdays[isoWeekdayIndex(a.date)]!++;
    if (a.minute !== null) starts.push({ minute: a.minute, kind });
    if (kind === "adventure") adventureCounts.set(a.sport, (adventureCounts.get(a.sport) ?? 0) + 1);
    if (a.elevationMeters && a.elevationMeters > 0) {
      elevation += a.elevationMeters;
      if (!biggestClimb || a.elevationMeters > biggestClimb.meters) biggestClimb = { date: a.date, meters: Math.round(a.elevationMeters), label };
    }
    if (kind === "run") {
      runs++;
      if (a.meters && a.meters > 0) {
        runMeters += a.meters;
        if (a.meters >= MIN_RECORD_RUN_METERS && (!longestRun || a.meters > longestRun.meters)) {
          longestRun = { date: a.date, meters: Math.round(a.meters), seconds: a.seconds };
        }
      }
      if (a.bestKmSecPerKm && a.bestKmSecPerKm >= FASTEST_PLAUSIBLE_SEC_PER_KM && (!fastestKm || a.bestKmSecPerKm < fastestKm.secPerKm)) {
        fastestKm = { date: a.date, secPerKm: Math.round(a.bestKmSecPerKm) };
      }
    }
    if (!longestSession || a.seconds > longestSession.seconds) longestSession = { date: a.date, seconds: a.seconds, label };
    if (a.avgHr && a.avgHr > 30) {
      beats += (a.avgHr * a.seconds) / 60;
      beatsSeen = true;
    }
    if (a.cadenceSpm && a.cadenceSpm > 0 && ON_FOOT.has(a.sport)) {
      steps += (a.cadenceSpm * a.seconds) / 60;
      stepsSeen = true;
    }
    if (a.feel && a.feel >= 1 && a.feel <= 5) {
      feelSum += a.feel;
      feelCount++;
    }
    if (a.tempC !== null && Number.isFinite(a.tempC)) {
      const t = round1(a.tempC);
      temps.push(t);
      if (!coldest || t < coldest.tempC) coldest = { date: a.date, tempC: t, label };
      if (!hottest || t > hottest.tempC) hottest = { date: a.date, tempC: t, label };
    }
    if (a.windKph !== null && a.windKph > 0 && (!windiest || a.windKph > windiest.kph)) {
      windiest = { date: a.date, kph: Math.round(a.windKph), label };
    }
  }

  const days: WrappedDto["days"] = [...dayMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, k]) => {
      const total = k.run + k.strength + k.yoga + k.adventure;
      const kind = WRAPPED_KINDS.reduce((best, x) => (k[x] > k[best] ? x : best), "run" as WrappedKind);
      return { date, seconds: total, kind };
    });

  const first = acts[0];
  const disciplineSeconds = byKind.run.seconds + byKind.strength.seconds + byKind.yoga.seconds;
  const share = (n: number) => (disciplineSeconds > 0 ? Math.round((n / disciplineSeconds) * 1000) / 1000 : 0);

  return {
    year: w.year,
    from: w.from,
    to: w.to,
    partial: w.partial,
    empty: acts.length === 0,
    totals: {
      sessions: acts.length,
      activeDays: dayMap.size,
      days: daysBetween(w.from, w.to) + 1,
      seconds,
      byKind,
      runMeters: Math.round(runMeters),
      runs,
      elevationMeters: Math.round(elevation),
      adventures: [...adventureCounts.entries()]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .map(([sport, sessions]) => ({ sport, label: sportLabel(sport), sessions })),
    },
    days,
    months,
    weekdays,
    starts,
    streaks: { days: longestDayStreak(days.map((d) => d.date)), weeks: longestWeekStreak(days.map((d) => d.date)) },
    firstSession: first
      ? { date: first.date, sport: first.sport, label: wrappedKindOf(first.sport, first.category) === "yoga" ? "Yoga" : sportLabel(first.sport), minute: first.minute }
      : null,
    records: { longestRun, fastestKm, biggestClimb, longestSession },
    weather: coldest && hottest ? { temps, coldest, hottest, windiest } : null,
    body: {
      heartbeats: beatsSeen ? Math.round(beats) : null,
      steps: stepsSeen ? Math.round(steps) : null,
      feel: feelCount > 0 ? { avg: round1(feelSum / feelCount), count: feelCount } : null,
    },
    heart: heartOf(input.health.filter((h) => inWindow(h.date))),
    strength: strengthOf(input.strength),
    moves: movesOf(input.moveSessions),
    sleep: sleepOf(input.sleep.filter((s) => inWindow(s.date))),
    garden: input.garden,
    coach: input.coach,
    saves: input.saves,
    races: input.races.filter((r) => inWindow(r.date)),
    balance: { run: share(byKind.run.seconds), strength: share(byKind.strength.seconds), yoga: share(byKind.yoga.seconds) },
  };
}

/** Monday = 0. */
function isoWeekdayIndex(date: LocalDate): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** The longest run of consecutive dates (dates sorted, unique); the earliest wins a tie. */
export function longestDayStreak(dates: readonly LocalDate[]): { length: number; from: LocalDate; to: LocalDate } | null {
  return longestRunBy(dates, (a, b) => addDays(a, 1) === b);
}

/** The longest run of consecutive Monday-to-Sunday weeks holding a date; `from` and `to` are the weeks' Mondays. */
export function longestWeekStreak(dates: readonly LocalDate[]): { length: number; from: LocalDate; to: LocalDate } | null {
  return longestRunBy([...new Set(dates.map(startOfIsoWeek))].sort(), (a, b) => addDays(a, 7) === b);
}

function longestRunBy(items: readonly LocalDate[], next: (a: LocalDate, b: LocalDate) => boolean) {
  let best: { length: number; from: LocalDate; to: LocalDate } | null = null;
  let start = 0;
  for (let i = 0; i < items.length; i++) {
    if (i > 0 && !next(items[i - 1]!, items[i]!)) start = i;
    const length = i - start + 1;
    if (!best || length > best.length) best = { length, from: items[start]!, to: items[i]! };
  }
  return best;
}

function heartOf(rows: WrappedInput["health"]): WrappedDto["heart"] {
  const sums = Array.from({ length: 12 }, () => ({ sum: 0, n: 0 }));
  const vo2s: Array<{ date: LocalDate; v: number }> = [];
  for (const r of rows) {
    if (r.rhr !== null && r.rhr > 25 && r.rhr < 120) {
      const m = sums[Number(r.date.slice(5, 7)) - 1]!;
      m.sum += r.rhr;
      m.n++;
    }
    if (r.vo2 !== null && r.vo2 > 10) vo2s.push({ date: r.date, v: r.vo2 });
  }
  const rhrByMonth = sums.map((m) => (m.n > 0 ? round1(m.sum / m.n) : null));
  const known = rhrByMonth.filter((v): v is number => v !== null);
  if (known.length < 2) return null;
  vo2s.sort((a, b) => (a.date < b.date ? -1 : 1));
  return {
    rhrByMonth,
    rhrFirst: known[0]!,
    rhrLast: known[known.length - 1]!,
    vo2First: vo2s[0]?.v ?? null,
    vo2Last: vo2s[vo2s.length - 1]?.v ?? null,
  };
}

function strengthOf(s: WrappedInput["strength"]): WrappedDto["strength"] {
  const per = new Map<string, { sets: number; reps: number; kg: number }>();
  for (const m of s.moves) {
    const held = per.get(m.name) ?? { sets: 0, reps: 0, kg: 0 };
    held.sets += m.sets;
    held.reps += Math.max(0, m.reps);
    held.kg += Math.max(0, m.kg);
    per.set(m.name, held);
  }
  const all = [...per.values()];
  const sets = all.reduce((n, m) => n + m.sets, 0);
  if (sets === 0) return null;
  return {
    sessions: s.sessions,
    sets,
    reps: all.reduce((n, m) => n + m.reps, 0),
    kg: Math.round(all.reduce((n, m) => n + m.kg, 0)),
    topMoves: [...per.entries()]
      .sort((a, b) => b[1].sets - a[1].sets || b[1].kg - a[1].kg || (a[0] < b[0] ? -1 : 1))
      .slice(0, 5)
      .map(([name, m]) => ({ name, sets: m.sets, reps: m.reps, kg: Math.round(m.kg) })),
  };
}

function movesOf(sessions: WrappedInput["moveSessions"]): WrappedDto["moves"] {
  const count = new Map<string, number>();
  for (const moves of sessions) for (const name of new Set(moves)) count.set(name, (count.get(name) ?? 0) + 1);
  if (count.size === 0) return null;
  return {
    distinct: count.size,
    top: [...count.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, WRAPPED_TOP_MOVES)
      .map(([name, sessions]) => ({ name, sessions })),
  };
}

function sleepOf(rows: WrappedInput["sleep"]): WrappedDto["sleep"] {
  const nights = rows.filter((r) => r.seconds >= 2 * 3600 && r.seconds <= 16 * 3600);
  if (nights.length < 7) return null;
  const total = nights.reduce((s, r) => s + r.seconds, 0);
  const longest = nights.reduce((a, b) => (b.seconds > a.seconds ? b : a));
  return {
    nights: nights.length,
    avgSeconds: Math.round(total / nights.length),
    totalSeconds: total,
    longest: { date: longest.date, seconds: longest.seconds },
    byNight: [...nights].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((r) => ({ date: r.date, seconds: r.seconds })),
    // Evening bedtimes stay as they are; one after midnight reads as the night before's, past 1440.
    bedtimes: nights.flatMap((r) => (r.bedMinute === null ? [] : [r.bedMinute < 12 * 60 ? r.bedMinute + 1440 : r.bedMinute])),
  };
}
