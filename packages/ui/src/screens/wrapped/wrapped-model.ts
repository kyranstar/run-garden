/**
 * Run Garden Wrapped's slides (domain `wrapped.ts`): the year's numbers in, the story out — which slides there are, in
 * what order, on which ground, and every word on them. Pure, so the native app can tell the same story; the screen
 * (`wrapped.tsx`) only draws.
 *
 * A slide is there only when its numbers can carry it: no zero is ever shown as a fact. The grounds walk the garden's
 * seasons, night soil to frost, so the colour changes as the story moves on rather than at random.
 */
import type { WrappedDto, WrappedKind } from "@rg/domain";

export type Units = "km" | "mi";
export type WeightUnit = "kg" | "lb";

/** The slide's background: night soil, moss, plum dusk, pollen, rain, bark, frost. */
export type Ground = "night" | "moss" | "plum" | "pollen" | "rain" | "bark" | "frost";

interface Base {
  id: string;
  ground: Ground;
}

export interface LegendItem {
  kind: WrappedKind;
  label: string;
}

export type WrappedSlide =
  | (Base & { kind: "intro"; year: number; line: string; foot: string | null; speciesId: string | null })
  | (Base & {
      kind: "ring";
      year: number;
      big: string;
      line: string;
      /** Day of the year (0-based) → minutes and kind, active days only. */
      days: Array<{ index: number; minutes: number; kind: WrappedKind }>;
      daysInYear: number;
      legend: LegendItem[];
    })
  | (Base & { kind: "months"; big: string; line: string; foot: string; hours: Array<Record<WrappedKind, number>>; peak: number; legend: LegendItem[] })
  | (Base & { kind: "distance"; big: string; line: string; foot: string | null; marathons: number })
  | (Base & { kind: "climb"; big: string; line: string; foot: string | null; everests: number })
  | (Base & { kind: "clock"; big: string; line: string; foot: string | null; starts: Array<{ minute: number; kind: WrappedKind }>; legend: LegendItem[] })
  | (Base & { kind: "weekdays"; big: string; line: string; foot: string | null; counts: number[]; top: number })
  | (Base & {
      kind: "calendar";
      big: string;
      line: string;
      foot: string | null;
      /** One cell per day of the window from 1 January, Monday-aligned weeks; level 0 (none) to 4. */
      cells: Array<{ date: string; level: number; streak: boolean }>;
      /** Weekday of 1 January, Monday = 0. */
      offset: number;
    })
  | (Base & { kind: "records"; big: string; rows: Array<{ label: string; value: string; when: string }> })
  | (Base & { kind: "races"; big: string; rows: Array<{ label: string; value: string; when: string }> })
  | (Base & {
      kind: "weather";
      big: string;
      line: string;
      foot: string | null;
      temps: number[];
      unit: "°C" | "°F";
      coldest: number;
      hottest: number;
    })
  | (Base & { kind: "body"; rows: Array<{ value: string; label: string }> })
  | (Base & { kind: "heart"; big: string; line: string; foot: string | null; months: Array<number | null> })
  | (Base & {
      kind: "strength";
      big: string;
      line: string;
      things: { noun: string; count: number; icon: ThingIcon } | null;
      top: Array<{ name: string; value: string; share: number }>;
    })
  | (Base & { kind: "moves"; big: string; line: string; words: Array<{ name: string; weight: number }> })
  | (Base & { kind: "sleep"; big: string; line: string; foot: string | null; chart: NightChart })
  | (Base & {
      kind: "garden";
      big: string;
      line: string;
      foot: string | null;
      species: Array<{ id: string; name: string; when: string; rarity: string }>;
    })
  | (Base & { kind: "coach"; big: string; line: string; foot: string | null; yours: number; theirs: number })
  | (Base & { kind: "balance"; big: string; line: string; foot: string; shares: { run: number; strength: number; yoga: number } })
  | (Base & { kind: "outro"; big: string; line: string | null; stats: Array<{ value: string; label: string }>; persona: string | null });

export type ThingIcon = "dog" | "piano" | "car" | "elephant" | "whale";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const KM_PER_MI = 1.609344;
const LB_PER_KG = 2.20462;
const MARATHON_M = 42195;
const EVEREST_M = 8849;

export const KIND_LABEL: Record<WrappedKind, [string, string]> = {
  run: ["run", "runs"],
  strength: ["lift", "lifts"],
  yoga: ["yoga session", "yoga sessions"],
  adventure: ["adventure", "adventures"],
};

// ── Small words ───────────────────────────────────────────────────────────

export const fmtInt = (n: number): string => Math.round(n).toLocaleString("en-US");
const count = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`;
/** "April 12". */
export const fmtDate = (date: string): string => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}`;
const fmtDistanceValue = (meters: number, units: Units, digits = 0): string => {
  const v = units === "mi" ? meters / 1000 / KM_PER_MI : meters / 1000;
  return v >= 100 || digits === 0 ? fmtInt(v) : v.toFixed(digits).replace(/\.0$/, "");
};
/** "3 h 12 m", "48 m". */
export const fmtHoursMinutes = (seconds: number): string => {
  const m = Math.round(seconds / 60);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h} h ${m % 60} m` : `${m} m`;
};
/** "5:12 am" from minutes after midnight (past 1440 wraps). */
export const fmtClockMinute = (minute: number): string => {
  const m = ((Math.round(minute) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
const fmtPace = (secPerKm: number, units: Units): string => {
  const sec = units === "mi" ? secPerKm * KM_PER_MI : secPerKm;
  const total = Math.round(sec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")} /${units}`;
};
const fmtClock = (seconds: number): string => {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const temp = (c: number, units: Units) => (units === "mi" ? Math.round((c * 9) / 5 + 32) : Math.round(c));
/** "−4°": a true minus sign. */
const fmtTemp = (c: number, units: Units) => `${temp(c, units) < 0 ? "−" : ""}${Math.abs(temp(c, units))}°`;
const article = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Day of the year, 0-based. */
export function dayIndex(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86_400_000);
}

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// ── The time of day ───────────────────────────────────────────────────────

/** The parts of the day a session can start in (a night runs past midnight to 4 am). */
export const DAY_PARTS: Array<{ id: string; from: number; to: number; persona: string; phrase: string }> = [
  { id: "morning", from: 4 * 60, to: 11 * 60, persona: "Morning mover", phrase: "before 11 am" },
  { id: "midday", from: 11 * 60, to: 14 * 60, persona: "Lunch-hour regular", phrase: "around lunch" },
  { id: "afternoon", from: 14 * 60, to: 17 * 60, persona: "Afternoon person", phrase: "in the afternoon" },
  { id: "evening", from: 17 * 60, to: 21 * 60, persona: "Evening regular", phrase: "between 5 and 9 pm" },
  { id: "night", from: 21 * 60, to: 28 * 60, persona: "Night owl", phrase: "after 9 pm" },
];
/** A morning person most of whose mornings began before this is an early riser. */
const EARLY = 7 * 60;

function partOf(minute: number) {
  const m = minute < 4 * 60 ? minute + 1440 : minute;
  return DAY_PARTS.find((p) => m >= p.from && m < p.to) ?? DAY_PARTS[DAY_PARTS.length - 1]!;
}

/** The time of day as a persona: the part most sessions began in; a morning of mostly pre-7 starts is an early riser's. */
export function clockPersona(minutes: readonly number[]): { persona: string; line: string } {
  const byPart = new Map<string, number>();
  for (const m of minutes) byPart.set(partOf(m).id, (byPart.get(partOf(m).id) ?? 0) + 1);
  const top = DAY_PARTS.reduce((best, p) => ((byPart.get(p.id) ?? 0) > (byPart.get(best.id) ?? 0) ? p : best), DAY_PARTS[0]!);
  const n = byPart.get(top.id) ?? 0;
  const total = fmtInt(minutes.length);
  if (top.id === "morning") {
    const early = minutes.filter((m) => m >= 4 * 60 && m < EARLY).length;
    if (early * 2 >= n) return { persona: "Early riser", line: `${fmtInt(early)} of your ${total} sessions started before 7 am.` };
  }
  return { persona: top.persona, line: `${fmtInt(n)} of your ${total} sessions started ${top.phrase}.` };
}

// ── Nights ────────────────────────────────────────────────────────────────

export interface NightChart {
  /** Days from the first night counted to the last, inclusive: a bar sits on its day, a gap is a night not counted. */
  span: number;
  /** The chart's top, whole hours: ten, or the next even hour above the longest night. */
  top: number;
  /** Its floor: four hours, or lower when a night was shorter. Nights are dots, read by position, so the floor need not be zero. */
  floor: number;
  avgHours: number;
  bars: Array<{ at: number; hours: number; longest: boolean; label: string }>;
  /** Where each month after the first night's begins (the first night's month at 0). */
  months: Array<{ at: number; label: string }>;
  /** One line for a screen reader. */
  summary: string;
}

/** The year's nights as dots on their own days, the longest marked. */
export function nightChart(byNight: ReadonlyArray<{ date: string; seconds: number }>, avgSeconds: number, longestDate: string): NightChart {
  const first = byNight[0];
  const last = byNight[byNight.length - 1];
  if (!first || !last) return { span: 1, top: 10, floor: 4, avgHours: avgSeconds / 3600, bars: [], months: [], summary: "No nights counted." };
  const origin = dayIndex(first.date);
  const span = dayIndex(last.date) - origin + 1;
  const most = Math.max(...byNight.map((n) => n.seconds)) / 3600;
  const least = Math.min(...byNight.map((n) => n.seconds)) / 3600;
  const year = Number(first.date.slice(0, 4));
  const months: NightChart["months"] = [{ at: 0, label: MONTHS[Number(first.date.slice(5, 7)) - 1]!.slice(0, 3) }];
  for (let m = Number(first.date.slice(5, 7)) + 1; m <= Number(last.date.slice(5, 7)); m += 1) {
    months.push({ at: dayIndex(`${year}-${String(m).padStart(2, "0")}-01`) - origin, label: MONTHS[m - 1]!.slice(0, 3) });
  }
  // A first night late in its month leaves no room for that month's name before the next one's; a month only just begun
  // at the end has no room for its own.
  if (months.length > 1 && months[1]!.at < span * 0.075) months.shift();
  if (months.length > 1 && months[months.length - 1]!.at > span * 0.925) months.pop();
  return {
    span,
    top: Math.max(10, Math.ceil(most / 2) * 2),
    floor: Math.min(4, Math.max(0, Math.floor((least - 0.5) / 2) * 2)),
    avgHours: avgSeconds / 3600,
    bars: byNight.map((n) => ({
      at: dayIndex(n.date) - origin,
      hours: n.seconds / 3600,
      longest: n.date === longestDate,
      label: `${fmtDate(n.date)}: ${fmtHoursMinutes(n.seconds)}`,
    })),
    months,
    summary: `${count(byNight.length, "night", "nights")} of sleep from ${fmtDate(first.date)} to ${fmtDate(last.date)}, ${fmtHoursMinutes(avgSeconds)} on average.`,
  };
}

// ── The herbarium ─────────────────────────────────────────────────────────

/** Plates a card holds: two rows of four, or one or two rows of three up to six. */
export const HERBARIUM_MAX = 8;
const RARITY_RANK: Record<string, number> = { rare: 0, uncommon: 1, common: 2 };

/**
 * Which of the year's species get a plate: all of them while they fit, else the rarest (earliest first among equals),
 * shown in the order they arrived. `more` counts the rest.
 */
export function pressedPlates<T extends { rarity: string }>(species: readonly T[]): { shown: T[]; more: number } {
  if (species.length <= HERBARIUM_MAX) return { shown: [...species], more: 0 };
  const keep = new Set(
    species
      .map((s, i) => ({ i, rank: RARITY_RANK[s.rarity] ?? 3 }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .slice(0, HERBARIUM_MAX)
      .map((x) => x.i),
  );
  return { shown: species.filter((_, i) => keep.has(i)), more: species.length - HERBARIUM_MAX };
}

// ── The balance ───────────────────────────────────────────────────────────

/** The year's training mix as a plant of the garden. */
export function balancePersona(b: { run: number; strength: number; yoga: number }): { name: string; line: string } {
  if (b.run >= 0.6) return { name: "The deep root", line: "Mostly miles. Roots like that hold the whole bed together." };
  if (b.strength >= 0.45) return { name: "The oak", line: "Built on lifting. Slow growth, hard wood." };
  if (b.yoga >= 0.35) return { name: "The willow", line: "Plenty of time on the mat. Bends, doesn't break." };
  return { name: "The whole garden", line: "A bit of everything, so every bed got water." };
}

// ── Things to weigh a year of lifting against ─────────────────────────────

const THINGS: Array<{ kg: number; one: string; many: string; icon: ThingIcon }> = [
  { kg: 140_000, one: "blue whale", many: "blue whales", icon: "whale" },
  { kg: 6_000, one: "elephant", many: "elephants", icon: "elephant" },
  { kg: 1_500, one: "car", many: "cars", icon: "car" },
  { kg: 400, one: "grand piano", many: "grand pianos", icon: "piano" },
  { kg: 30, one: "labrador", many: "labradors", icon: "dog" },
];

/** The biggest thing the year's lifting comes to at least three of (never more than 40, so the picture stays a picture). */
export function weighAgainst(kg: number): { noun: string; count: number; icon: ThingIcon } | null {
  for (const t of THINGS) {
    const n = kg / t.kg;
    if (n >= 3 && n <= 40) {
      const shown = n < 10 ? Math.round(n * 10) / 10 : Math.round(n);
      return { noun: shown === 1 ? t.one : t.many, count: shown, icon: t.icon };
    }
  }
  return null;
}

// ── The slides ────────────────────────────────────────────────────────────

const legendOf = (w: WrappedDto): LegendItem[] =>
  (["run", "strength", "yoga", "adventure"] as const)
    .filter((k) => w.totals.byKind[k].sessions > 0)
    .map((k) => {
      const n = w.totals.byKind[k].sessions;
      const [one, many] = KIND_LABEL[k];
      return { kind: k, label: count(n, one, many) };
    });

export function wrappedSlides(w: WrappedDto, opts: { units: Units; weightUnit: WeightUnit }): WrappedSlide[] {
  const { units, weightUnit } = opts;
  const out: WrappedSlide[] = [];
  const firstSpecies = w.garden.unlocked[0]?.speciesId ?? null;

  out.push({
    id: "intro",
    kind: "intro",
    ground: "night",
    year: w.year,
    line: w.empty ? "Nothing logged this year yet." : "Your year in the garden.",
    foot: w.partial ? `So far: January 1 to ${fmtDate(w.to)}.` : null,
    speciesId: firstSpecies,
  });
  if (w.empty) {
    out.push({ id: "outro", kind: "outro", ground: "frost", big: "See you out there.", line: null, stats: [], persona: null });
    return out;
  }

  const t = w.totals;
  const legend = legendOf(w);

  out.push({
    id: "ring",
    kind: "ring",
    ground: "moss",
    year: w.year,
    big: fmtInt(t.sessions),
    line: `${t.sessions === 1 ? "session" : "sessions"}, on ${fmtInt(t.activeDays)} of ${fmtInt(t.days)} days.`,
    days: w.days.map((d) => ({ index: dayIndex(d.date), minutes: Math.round(d.seconds / 60), kind: d.kind })),
    daysInYear: isLeap(w.year) ? 366 : 365,
    legend,
  });

  const hoursByMonth = w.months.map((m) => ({ run: m.run / 3600, strength: m.strength / 3600, yoga: m.yoga / 3600, adventure: m.adventure / 3600 }));
  const monthTotals = hoursByMonth.map((m) => m.run + m.strength + m.yoga + m.adventure);
  const peak = monthTotals.reduce((best, v, i) => (v > monthTotals[best]! ? i : best), 0);
  const hours = t.seconds / 3600;
  const fullDays = Math.floor(hours / 24);
  out.push({
    id: "months",
    kind: "months",
    ground: "night",
    big: `${fmtInt(hours)} hours`,
    line:
      fullDays >= 1
        ? `of moving. That's ${count(fullDays, "whole day", "whole days")} and ${count(Math.round(hours - fullDays * 24), "hour", "hours")}, end to end.`
        : "of moving, end to end.",
    foot: `Biggest month: ${MONTHS[peak]}, ${fmtInt(monthTotals[peak]!)} hours.`,
    hours: hoursByMonth,
    peak,
    legend,
  });

  if (t.runMeters >= 5000) {
    const marathons = t.runMeters / MARATHON_M;
    const lr = w.records.longestRun;
    out.push({
      id: "distance",
      kind: "distance",
      ground: "rain",
      big: `${fmtDistanceValue(t.runMeters, units)} ${units}`,
      line:
        marathons >= 1
          ? `run. ${marathons >= 2 ? `${Math.floor(marathons)} marathons` : "A marathon"}, laid end to end${marathons - Math.floor(marathons) >= 0.1 ? ", and then some" : ""}.`
          : `run, across ${count(t.runs, "run", "runs")}.`,
      foot: lr ? `Longest: ${fmtDistanceValue(lr.meters, units, 1)} ${units} on ${fmtDate(lr.date)}.` : null,
      marathons,
    });
  }

  if (t.elevationMeters >= 300) {
    const everests = t.elevationMeters / EVEREST_M;
    const bc = w.records.biggestClimb;
    const climbed = units === "mi" ? `${fmtInt(t.elevationMeters * 3.28084)} ft` : `${fmtInt(t.elevationMeters)} m`;
    out.push({
      id: "climb",
      kind: "climb",
      ground: "bark",
      big: climbed,
      line:
        everests >= 1.05
          ? `climbed. Everest, ${(Math.round(everests * 10) / 10).toFixed(1)} times over.`
          : everests >= 0.95
            ? "climbed. That's Everest, base to summit."
            : `climbed. ${Math.round(everests * 100)}% of the way up Everest.`,
      foot: bc ? `Biggest climb: ${units === "mi" ? `${fmtInt(bc.meters * 3.28084)} ft` : `${fmtInt(bc.meters)} m`}, ${article(bc.label)} ${lower(bc.label)} on ${fmtDate(bc.date)}.` : null,
      everests,
    });
  }

  if (w.starts.length >= 10) {
    const { persona, line } = clockPersona(w.starts.map((s) => s.minute));
    const real = w.starts.map((s) => s.minute).filter((m) => m >= 3 * 60);
    const earliest = real.length ? Math.min(...real) : null;
    out.push({
      id: "clock",
      kind: "clock",
      ground: "plum",
      big: persona,
      line,
      foot: earliest !== null ? `Earliest start: ${fmtClockMinute(earliest)}.` : null,
      starts: w.starts,
      legend,
    });
  }

  if (t.sessions >= 7) {
    const top = w.weekdays.reduce((best, v, i) => (v > w.weekdays[best]! ? i : best), 0);
    const quiet = w.weekdays.reduce((best, v, i) => (v < w.weekdays[best]! ? i : best), 0);
    const runnerUp = Math.max(...w.weekdays.filter((_, i) => i !== top));
    const lead = w.weekdays[top]! - runnerUp;
    out.push({
      id: "weekdays",
      kind: "weekdays",
      ground: "pollen",
      big: `${WEEKDAYS[top]}s`,
      line: lead > 0 ? `were yours: ${count(w.weekdays[top]!, "session", "sessions")}, ${fmtInt(lead)} more than any other day.` : `were yours: ${count(w.weekdays[top]!, "session", "sessions")}.`,
      foot: quiet !== top ? `Quietest: ${WEEKDAYS[quiet]}s, with ${fmtInt(w.weekdays[quiet]!)}.` : null,
      counts: w.weekdays,
      top,
    });
  }

  const ds = w.streaks.days;
  const ws = w.streaks.weeks;
  if ((ds && ds.length >= 3) || (ws && ws.length >= 3)) {
    const byDate = new Map(w.days.map((d) => [d.date, d.seconds]));
    const levelOf = (s: number | undefined) => (!s ? 0 : s < 30 * 60 ? 1 : s < 60 * 60 ? 2 : s < 120 * 60 ? 3 : 4);
    const cells: Array<{ date: string; level: number; streak: boolean }> = [];
    for (let i = 0; i <= dayIndex(w.to); i++) {
      const date = new Date(Date.UTC(w.year, 0, 1 + i)).toISOString().slice(0, 10);
      cells.push({ date, level: levelOf(byDate.get(date)), streak: !!ds && ds.length >= 3 && date >= ds.from && date <= ds.to });
    }
    const showDays = !!ds && ds.length >= 3;
    out.push({
      id: "calendar",
      kind: "calendar",
      ground: "frost",
      big: showDays ? `${ds!.length} days` : `${ws!.length} weeks`,
      line: showDays
        ? `in a row, ${fmtDate(ds!.from)} to ${fmtDate(ds!.to)}. Your longest streak.`
        : `in a row with at least one session, from the week of ${fmtDate(ws!.from)}.`,
      foot: showDays && ws && ws.length >= 3 ? `And ${fmtInt(ws.length)} weeks running with at least one session.` : null,
      cells,
      offset: (new Date(Date.UTC(w.year, 0, 1)).getUTCDay() + 6) % 7,
    });
  }

  const rec: Array<{ label: string; value: string; when: string }> = [];
  if (w.records.fastestKm) rec.push({ label: "Fastest km", value: fmtPace(w.records.fastestKm.secPerKm, units), when: fmtDate(w.records.fastestKm.date) });
  if (w.records.longestRun) rec.push({ label: "Longest run", value: `${fmtDistanceValue(w.records.longestRun.meters, units, 1)} ${units}`, when: fmtDate(w.records.longestRun.date) });
  if (w.records.longestSession) rec.push({ label: `Longest session (${lower(w.records.longestSession.label)})`, value: fmtHoursMinutes(w.records.longestSession.seconds), when: fmtDate(w.records.longestSession.date) });
  if (rec.length >= 2) out.push({ id: "records", kind: "records", ground: "night", big: "Bests of the year", rows: rec });

  if (w.races.length > 0) {
    out.push({
      id: "races",
      kind: "races",
      ground: "bark",
      big: w.races.length === 1 ? "One race" : `${fmtInt(w.races.length)} races`,
      rows: w.races.map((r) => ({
        label: r.title,
        value: r.meters ? `${fmtDistanceValue(r.meters, units, 1)} ${units} in ${fmtClock(r.seconds)}` : fmtClock(r.seconds),
        when: r.meters && r.meters >= 1000 ? `${fmtDate(r.date)}, at ${fmtPace(r.seconds / (r.meters / 1000), units)}` : fmtDate(r.date),
      })),
    });
  }

  const wx = w.weather;
  if (wx && wx.temps.length >= 5 && wx.hottest.tempC - wx.coldest.tempC >= 5) {
    const wind = wx.windiest ? (units === "mi" ? `${fmtInt(wx.windiest.kph / KM_PER_MI)} mph` : `${fmtInt(wx.windiest.kph)} km/h`) : null;
    out.push({
      id: "weather",
      kind: "weather",
      ground: "rain",
      big: `${fmtTemp(wx.coldest.tempC, units)} to ${fmtTemp(wx.hottest.tempC, units)}`,
      line: `You went out in all of it. The coldest was ${article(wx.coldest.label)} ${lower(wx.coldest.label)} on ${fmtDate(wx.coldest.date)}; the hottest, ${article(wx.hottest.label)} ${lower(wx.hottest.label)} on ${fmtDate(wx.hottest.date)}.`,
      foot: wx.windiest && wind ? `Windiest: ${wind}, ${fmtDate(wx.windiest.date)}.` : null,
      temps: wx.temps.map((c) => temp(c, units)),
      unit: units === "mi" ? "°F" : "°C",
      coldest: temp(wx.coldest.tempC, units),
      hottest: temp(wx.hottest.tempC, units),
    });
  }

  const bodyRows: Array<{ value: string; label: string }> = [];
  if (w.body.heartbeats && w.body.heartbeats >= 1000) bodyRows.push({ value: fmtInt(w.body.heartbeats), label: "heartbeats while you trained" });
  if (w.body.steps && w.body.steps >= 1000) bodyRows.push({ value: fmtInt(w.body.steps), label: "steps on your feet, running and walking" });
  if (w.body.feel && w.body.feel.count >= 5) bodyRows.push({ value: `${w.body.feel.avg.toFixed(1)} of 5`, label: `how your sessions felt, on average, over ${fmtInt(w.body.feel.count)} ratings` });
  if (bodyRows.length > 0) out.push({ id: "body", kind: "body", ground: "night", rows: bodyRows });

  const h = w.heart;
  if (h) {
    const drop = Math.round(h.rhrFirst - h.rhrLast);
    const vo2 = h.vo2First !== null && h.vo2Last !== null && Math.round(h.vo2Last) > Math.round(h.vo2First) ? `VO2max went from ${Math.round(h.vo2First)} to ${Math.round(h.vo2Last)}.` : null;
    out.push({
      id: "heart",
      kind: "heart",
      ground: "plum",
      big: `${Math.round(h.rhrFirst)} → ${Math.round(h.rhrLast)}`,
      line: "Your resting heart rate, first month to last.",
      foot:
        drop >= 1
          ? `${drop} fewer ${drop === 1 ? "beat" : "beats"} a minute at rest. That's ${fmtInt(drop * 1440)} fewer a day.${vo2 ? ` ${vo2}` : ""}`
          : vo2,
      months: h.rhrByMonth,
    });
  }

  const st = w.strength;
  if (st && st.sets >= 10) {
    const max = Math.max(...st.topMoves.map((m) => m.sets), 1);
    const weight = weightUnit === "lb" ? st.kg * LB_PER_KG : st.kg;
    const things = st.kg > 0 ? weighAgainst(st.kg) : null;
    out.push({
      id: "strength",
      kind: "strength",
      ground: "bark",
      big: st.kg >= 100 ? `${fmtInt(weight)} ${weightUnit}` : `${fmtInt(st.reps)} reps`,
      line:
        st.kg >= 100
          ? `lifted${things ? `: about ${things.count} ${things.noun}` : ""}, over ${count(st.sets, "set", "sets")}.`
          : `over ${count(st.sets, "set", "sets")} in ${count(st.sessions, "session", "sessions")}.`,
      things: st.kg >= 100 ? things : null,
      top: st.topMoves.slice(0, 4).map((m) => ({ name: m.name, value: count(m.sets, "set", "sets"), share: m.sets / max })),
    });
  }

  const mv = w.moves;
  if (mv && mv.distinct >= 5 && mv.top[0]) {
    const max = mv.top[0].sessions;
    out.push({
      id: "moves",
      kind: "moves",
      ground: "moss",
      big: `${fmtInt(mv.distinct)} moves`,
      line: `practised. The one you kept coming back to: ${mv.top[0].name}, in ${count(mv.top[0].sessions, "session", "sessions")}.`,
      words: mv.top.map((m) => ({ name: m.name, weight: m.sessions / max })),
    });
  }

  const sl = w.sleep;
  if (sl) {
    const sorted = [...sl.bedtimes].sort((a, b) => a - b);
    const usual = sorted.length >= 7 ? sorted[Math.floor(sorted.length / 2)]! : null;
    out.push({
      id: "sleep",
      kind: "sleep",
      ground: "plum",
      big: fmtHoursMinutes(sl.avgSeconds),
      line: `of sleep a night, over ${count(sl.nights, "night", "nights")}.${usual !== null ? ` Lights out, usually around ${fmtClockMinute(usual)}.` : ""}`,
      foot: `Longest: ${fmtHoursMinutes(sl.longest.seconds)} on ${fmtDate(sl.longest.date)}.`,
      chart: nightChart(sl.byNight, sl.avgSeconds, sl.longest.date),
    });
  }

  const g = w.garden;
  if (g.unlocked.length > 0 || g.planted > 0) {
    const arrivals = g.wildlife.map((x) => creatureName(x.kind));
    const firsts = g.visitors.filter((v) => v.first).map((v) => creatureName(v.kind));
    const notes: string[] = [];
    if (arrivals.length > 0) notes.push(`${capitalize(listOf(arrivals))} arrived in the garden.`);
    if (firsts.length > 0) notes.push(`First ${firsts.length === 1 ? "visit" : "visits"} from ${articleList(firsts)}.`);
    out.push({
      id: "garden",
      kind: "garden",
      ground: "moss",
      big: g.unlocked.length > 0 ? `${count(g.unlocked.length, "new species", "new species")}` : `${count(g.planted, "plant", "plants")}`,
      line:
        g.plantsAtStart === 0 && g.plantsNow > 0
          ? // A garden begun this year has no "from".
            `Your garden began this year, and ${w.partial ? "holds" : "held"} ${count(g.plantsNow, "plant", "plants")} ${w.partial ? "now" : "by December 31"}.`
          : g.plantsNow > g.plantsAtStart
            ? `Your garden went from ${count(g.plantsAtStart, "plant", "plants")} to ${fmtInt(g.plantsNow)}.`
            : g.planted > 0
              ? `${count(g.planted, "plant", "plants")} planted this year.`
              : "New to your codex this year.",
      foot: notes.length > 0 ? notes.join(" ") : null,
      species: g.unlocked.map((u) => ({ id: u.speciesId, name: u.name, when: MONTHS[Number(u.date.slice(5, 7)) - 1]!, rarity: u.rarity })),
    });
  }

  const c = w.coach;
  if (c && c.yours >= 5) {
    out.push({
      id: "coach",
      kind: "coach",
      ground: "frost",
      big: fmtInt(c.yours),
      line: `messages to your coach. It wrote back ${fmtInt(c.coach)}.`,
      foot: c.busiest && c.busiest.count >= 3 ? `Busiest day: ${fmtDate(c.busiest.date)}, ${count(c.busiest.count, "message", "messages")} from you.` : null,
      yours: c.yours,
      theirs: c.coach,
    });
  }

  const b = w.balance;
  const persona = b.run + b.strength + b.yoga > 0 ? balancePersona(b) : null;
  if (persona) {
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    out.push({
      id: "balance",
      kind: "balance",
      ground: "pollen",
      big: persona.name,
      line: `Running ${pct(b.run)}, strength ${pct(b.strength)}, yoga and mobility ${pct(b.yoga)} of your training time.`,
      foot: persona.line,
      shares: b,
    });
  }

  const stats: Array<{ value: string; label: string }> = [
    { value: fmtInt(t.sessions), label: "sessions" },
    { value: fmtInt(t.seconds / 3600), label: "hours" },
  ];
  if (t.runMeters >= 5000) stats.push({ value: fmtDistanceValue(t.runMeters, units), label: `${units} run` });
  if (g.unlocked.length > 0) stats.push({ value: fmtInt(g.unlocked.length), label: g.unlocked.length === 1 ? "new species" : "new species" });
  else if (ds) stats.push({ value: fmtInt(ds.length), label: "day streak" });
  out.push({
    id: "outro",
    kind: "outro",
    ground: "frost",
    big: `That was ${w.year}.`,
    line: w.partial ? "The year isn't over. What's left of December still counts." : null,
    stats,
    persona: persona?.name ?? null,
  });

  return withDistinctGrounds(out);
}

/**
 * Where a slide left out brings two of the same ground together, the later one takes its alternate, so every tap
 * changes the colour. A slide drawn in the discipline hues keeps to the dark grounds they were checked against.
 */
const ALTERNATE: Record<Ground, Ground> = {
  night: "moss",
  moss: "night",
  plum: "night",
  pollen: "frost",
  rain: "frost",
  bark: "plum",
  frost: "rain",
};

export function withDistinctGrounds(slides: WrappedSlide[]): WrappedSlide[] {
  const out: WrappedSlide[] = [];
  for (const s of slides) {
    const before = out[out.length - 1]?.ground;
    out.push(s.ground === before ? { ...s, ground: ALTERNATE[s.ground] } : s);
  }
  return out;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "a, b and c". */
export function listOf(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** "a heron and an owl". */
/** A wildlife or visitor kind as words: `luna_moth` is a luna moth. */
export function creatureName(kind: string): string {
  return kind.replace(/_/g, " ");
}

function articleList(kinds: string[]): string {
  return listOf(kinds.map((k) => `${article(k)} ${k}`));
}
