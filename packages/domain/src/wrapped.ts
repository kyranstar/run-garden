/**
 * Run Garden Wrapped: the year looked back on, a story of slides. The worker reads the year's rows and the analytics
 * package (`computeWrapped`) folds them into this DTO; the UI's `wrapped-model.ts` turns it into slides.
 *
 * The season: December wraps the year it is in (so far), January the year just ended. Any other month has no Wrapped
 * of its own, though a past year can still be asked for by number.
 */
import type { LocalDate } from "./time.js";

/** What a session counts as in Wrapped: the three disciplines, and every other sport as an adventure. */
export type WrappedKind = "run" | "strength" | "yoga" | "adventure";
export const WRAPPED_KINDS: readonly WrappedKind[] = ["run", "strength", "yoga", "adventure"] as const;

export interface WrappedWindow {
  year: number;
  /** 1 January of the year. */
  from: LocalDate;
  /** The last day read: 31 December, or today while the year is still going. */
  to: LocalDate;
  /** True while the year is still going (a December look). */
  partial: boolean;
}

/** The year `year` as Wrapped reads it on `today`; null for a year that has not begun. */
export function wrappedWindowFor(year: number, today: LocalDate): WrappedWindow | null {
  if (!Number.isInteger(year) || year < 2000) return null;
  const from = `${year}-01-01`;
  const end = `${year}-12-31`;
  if (today < from) return null;
  const partial = today < end;
  return { year, from, to: partial ? today : end, partial };
}

/** The Wrapped in season on `today`: December's own year, January's last year; null from February to November. */
export function wrappedWindowOn(today: LocalDate): WrappedWindow | null {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (month === 12) return wrappedWindowFor(year, today);
  if (month === 1) return wrappedWindowFor(year - 1, today);
  return null;
}

export interface WrappedDto {
  year: number;
  from: LocalDate;
  to: LocalDate;
  partial: boolean;
  /** No session in the window: the screen says so instead of showing zeros. */
  empty: boolean;
  totals: {
    sessions: number;
    /** Days with at least one session. */
    activeDays: number;
    /** Days in the window. */
    days: number;
    seconds: number;
    byKind: Record<WrappedKind, { sessions: number; seconds: number }>;
    runMeters: number;
    runs: number;
    /** Climbed on every session that reported it. */
    elevationMeters: number;
    /** Adventure sports, most sessions first. */
    adventures: Array<{ sport: string; label: string; sessions: number }>;
  };
  /** Every active day, in date order: its minutes and the kind that took most of them. */
  days: Array<{ date: LocalDate; seconds: number; kind: WrappedKind }>;
  /** Twelve months (index 0 = January): seconds by kind. */
  months: Array<Record<WrappedKind, number>>;
  /** Sessions by weekday, Monday first. */
  weekdays: number[];
  /** Every session's local start (minutes after midnight) and kind. */
  starts: Array<{ minute: number; kind: WrappedKind }>;
  streaks: {
    /** The longest run of consecutive days with a session. */
    days: { length: number; from: LocalDate; to: LocalDate } | null;
    /** The longest run of consecutive Monday-to-Sunday weeks with a session. */
    weeks: { length: number; from: LocalDate; to: LocalDate } | null;
  };
  firstSession: { date: LocalDate; sport: string; label: string; minute: number | null } | null;
  records: {
    longestRun: { date: LocalDate; meters: number; seconds: number } | null;
    fastestKm: { date: LocalDate; secPerKm: number } | null;
    biggestClimb: { date: LocalDate; meters: number; label: string } | null;
    longestSession: { date: LocalDate; seconds: number; label: string } | null;
  };
  /** Outdoor sessions with a weather reading. */
  weather: {
    temps: number[];
    coldest: { date: LocalDate; tempC: number; label: string };
    hottest: { date: LocalDate; tempC: number; label: string };
    windiest: { date: LocalDate; kph: number; label: string } | null;
  } | null;
  body: {
    /** Heartbeats while training: average heart rate × minutes, summed. */
    heartbeats: number | null;
    /** Steps on foot (runs, walks, hikes): average cadence × minutes, summed. */
    steps: number | null;
    /** The watch's post-session feel, 1–5. */
    feel: { avg: number; count: number } | null;
  };
  heart: {
    /** Average resting heart rate by month (index 0 = January); null for a month without readings. */
    rhrByMonth: Array<number | null>;
    rhrFirst: number;
    rhrLast: number;
    vo2First: number | null;
    vo2Last: number | null;
  } | null;
  strength: {
    sessions: number;
    sets: number;
    reps: number;
    /** Weight × reps over every loaded set, kilograms. */
    kg: number;
    topMoves: Array<{ name: string; sets: number; reps: number; kg: number }>;
  } | null;
  /** Moves practised in the app's sessions (any discipline). */
  moves: { distinct: number; top: Array<{ name: string; sessions: number }> } | null;
  sleep: {
    nights: number;
    avgSeconds: number;
    totalSeconds: number;
    longest: { date: LocalDate; seconds: number };
    /** Each night counted, by the day it ended, in date order. */
    byNight: Array<{ date: LocalDate; seconds: number }>;
    /** Lights out, minutes after midnight (after-midnight bedtimes run past 1440). Empty when the watch's sleep feed
     * gives no start times (COROS's gives only lengths). */
    bedtimes: number[];
  } | null;
  garden: {
    /** Species first unlocked this year, in order. */
    unlocked: Array<{ speciesId: string; name: string; rarity: "common" | "uncommon" | "rare"; category: string; date: LocalDate }>;
    planted: number;
    plantsAtStart: number;
    plantsNow: number;
    /** Wildlife that arrived this year, first arrival of each kind. */
    wildlife: Array<{ kind: string; date: LocalDate }>;
    /** Rare visitors seen this year; `first` when this year was the first sighting. */
    visitors: Array<{ kind: string; first: boolean }>;
  };
  coach: { yours: number; coach: number; busiest: { date: LocalDate; count: number } | null } | null;
  /** Saved posts turned into personal moves this year. */
  saves: { moves: number } | null;
  races: Array<{ date: LocalDate; title: string; meters: number | null; seconds: number }>;
  /** Share of discipline time (adventures aside): run + strength + yoga = 1, or all 0. */
  balance: { run: number; strength: number; yoga: number };
}
