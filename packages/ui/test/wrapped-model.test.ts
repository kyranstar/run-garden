/**
 * Wrapped's slides (screens/wrapped/wrapped-model.ts): which slides a year earns, in what order, on which ground, and
 * their words. Synthetic data only (wrapped-fixture.ts).
 */
import { describe, expect, it } from "vitest";
import { computeWrapped } from "@rg/analytics";
import { wrappedWindowFor } from "@rg/domain";
import {
  balancePersona,
  clockPersona,
  creatureName,
  dayIndex,
  fmtClockMinute,
  HERBARIUM_MAX,
  listOf,
  nightChart,
  pressedPlates,
  weighAgainst,
  withDistinctGrounds,
  wrappedSlides,
  type WrappedSlide,
} from "../src/screens/wrapped/wrapped-model.js";
import { syntheticYear, syntheticYearInput } from "./wrapped-fixture.js";

const KM = { units: "km" as const, weightUnit: "kg" as const };
const slideOf = <K extends WrappedSlide["kind"]>(slides: WrappedSlide[], kind: K) => slides.find((s) => s.kind === kind) as Extract<WrappedSlide, { kind: K }> | undefined;

describe("wrappedSlides", () => {
  it("a full year tells the whole story, in order", () => {
    const slides = wrappedSlides(syntheticYear(), KM);
    expect(slides.map((s) => s.kind)).toEqual([
      "intro",
      "ring",
      "months",
      "distance",
      "climb",
      "clock",
      "weekdays",
      "calendar",
      "records",
      "races",
      "weather",
      "body",
      "heart",
      "strength",
      "moves",
      "sleep",
      "garden",
      "coach",
      "balance",
      "outro",
    ]);
  });

  it("never puts two slides in a row on the same ground, and keeps the discipline hues on dark grounds", () => {
    const slides = wrappedSlides(syntheticYear(), KM);
    slides.forEach((s, i) => {
      if (i > 0) expect(s.ground).not.toBe(slides[i - 1]!.ground);
    });
    for (const s of slides.filter((x) => ["ring", "months", "clock"].includes(x.kind))) expect(["night", "moss", "plum"]).toContain(s.ground);
  });

  it("an empty year is a greeting and a goodbye", () => {
    const empty = computeWrapped({ ...syntheticYearInput(), activities: [] });
    const slides = wrappedSlides(empty, KM);
    expect(slides.map((s) => s.kind)).toEqual(["intro", "outro"]);
    expect(slideOf(slides, "intro")?.line).toBe("Nothing logged this year yet.");
  });

  it("leaves out what a year can't back: no lifting, no strength slide; no heart rate, no heart slide", () => {
    const input = syntheticYearInput();
    const thin = computeWrapped({ ...input, strength: { sessions: 0, moves: [] }, health: [], sleep: [], coach: null });
    const kinds = wrappedSlides(thin, KM).map((s) => s.kind);
    expect(kinds).not.toContain("strength");
    expect(kinds).not.toContain("heart");
    expect(kinds).not.toContain("sleep");
    expect(kinds).not.toContain("coach");
  });

  it("says the ring's fact, the partial year and the closing line", () => {
    const w = syntheticYear();
    const slides = wrappedSlides(w, KM);
    const ring = slideOf(slides, "ring")!;
    expect(ring.big).toBe(String(w.totals.sessions));
    expect(ring.line).toBe(`sessions, on ${w.totals.activeDays} of 342 days.`);
    expect(ring.days).toHaveLength(w.days.length);
    expect(slideOf(slides, "intro")?.foot).toBe("So far: January 1 to December 8.");
    expect(slideOf(slides, "outro")?.line).toBe("The year isn't over. What's left of December still counts.");
    // A whole year (read in January) says neither.
    const whole = wrappedSlides(syntheticYear("2027-01-10"), KM);
    expect(slideOf(whole, "intro")?.foot).toBeNull();
    expect(slideOf(whole, "outro")?.line).toBeNull();
  });

  it("speaks the athlete's units", () => {
    const w = syntheticYear();
    const km = slideOf(wrappedSlides(w, KM), "distance")!;
    const mi = slideOf(wrappedSlides(w, { units: "mi", weightUnit: "lb" }), "distance")!;
    expect(km.big).toMatch(/ km$/);
    expect(mi.big).toMatch(/ mi$/);
    expect(slideOf(wrappedSlides(w, { units: "mi", weightUnit: "lb" }), "strength")!.big).toMatch(/ lb$/);
    expect(slideOf(wrappedSlides(w, { units: "mi", weightUnit: "lb" }), "weather")!.unit).toBe("°F");
  });

  it("names the race and the records", () => {
    const slides = wrappedSlides(syntheticYear(), KM);
    expect(slideOf(slides, "races")!.rows).toEqual([{ label: "Spring half", value: "21.1 km in 1:40:35", when: "April 11, at 4:46 /km" }]);
    expect(slideOf(slides, "records")!.rows.map((r) => r.label)).toEqual(["Fastest km", "Longest run", "Longest session (hike)"]);
  });

  it("the weekday slide names the busiest day", () => {
    const w = syntheticYear();
    const s = slideOf(wrappedSlides(w, KM), "weekdays")!;
    const top = w.weekdays.indexOf(Math.max(...w.weekdays));
    expect(s.top).toBe(top);
    expect(s.big).toBe(`${["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][top]}s`);
  });

  it("the garden slide counts species and says who arrived", () => {
    const s = slideOf(wrappedSlides(syntheticYear(), KM), "garden")!;
    expect(s.big).toBe("6 new species");
    expect(s.line).toBe("Your garden went from 14 plants to 55.");
    expect(s.foot).toBe("Bees, butterflies and frogs arrived in the garden. First visit from a heron.");
  });

  it("draws the nights on their own days, with no bedtimes at all (COROS gives lengths only)", () => {
    const input = syntheticYearInput();
    const w = computeWrapped({ ...input, sleep: input.sleep.map((n) => ({ ...n, bedMinute: null })) });
    const s = slideOf(wrappedSlides(w, KM), "sleep")!;
    expect(s.line).toBe(`of sleep a night, over ${w.sleep!.nights} nights.`);
    expect(s.chart.bars).toHaveLength(w.sleep!.nights);
    expect(s.chart.bars.filter((b) => b.longest)).toHaveLength(1);

    const chart = nightChart(
      [
        { date: "2026-08-30", seconds: 7 * 3600 },
        { date: "2026-08-31", seconds: 6.5 * 3600 },
        { date: "2026-09-12", seconds: 11 * 3600 + 50 * 60 },
        { date: "2026-10-02", seconds: 8 * 3600 },
      ],
      8 * 3600,
      "2026-09-12",
    );
    expect(chart.span).toBe(34);
    expect(chart.bars.map((b) => b.at)).toEqual([0, 1, 13, 33]);
    expect(chart.bars[2]).toEqual({ at: 13, hours: 11 + 50 / 60, longest: true, label: "September 12: 11 h 50 m" });
    // A night past ten hours lifts the top to the next even hour; the floor stays at four.
    expect(chart.top).toBe(12);
    expect(chart.floor).toBe(4);
    // August's two last nights leave no room for its name before September's; October, two days old at the end, none
    // for its own.
    expect(chart.months).toEqual([{ at: 2, label: "Sep" }]);
    const early = nightChart([{ date: "2026-08-10", seconds: 3 * 3600 }, { date: "2026-10-20", seconds: 8 * 3600 }], 5.5 * 3600, "2026-10-20");
    expect(early.months).toEqual([
      { at: 0, label: "Aug" },
      { at: 22, label: "Sep" },
      { at: 52, label: "Oct" },
    ]);
    // A three-hour night lowers the floor to two.
    expect(early.floor).toBe(2);
    expect(chart.summary).toBe("4 nights of sleep from August 30 to October 2, 8 h 0 m on average.");
    expect(nightChart([], 0, "").bars).toEqual([]);
  });

  it("names a visitor in words, not by its id", () => {
    const input = syntheticYearInput();
    const w = computeWrapped({ ...input, garden: { ...input.garden, visitors: [{ kind: "luna_moth", first: true }, { kind: "owl", first: true }] } });
    expect(slideOf(wrappedSlides(w, KM), "garden")!.foot).toBe("Bees, butterflies and frogs arrived in the garden. First visits from a luna moth and an owl.");
    expect(creatureName("luna_moth")).toBe("luna moth");
  });

  it("a garden begun this year has no 'from': it holds its plants now, or held them by the year's end", () => {
    const input = syntheticYearInput();
    const begun = (today?: string) => {
      const i = syntheticYearInput(today);
      return computeWrapped({ ...i, garden: { ...input.garden, plantsAtStart: 0, plantsNow: 14 } });
    };
    expect(slideOf(wrappedSlides(begun(), KM), "garden")!.line).toBe("Your garden began this year, and holds 14 plants now.");
    expect(slideOf(wrappedSlides(begun("2027-01-10"), KM), "garden")!.line).toBe("Your garden began this year, and held 14 plants by December 31.");
  });

  it("presses every species while they fit, else the rarest eight, in the order they arrived", () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, rarity: "common" }));
    expect(pressedPlates(six)).toEqual({ shown: six, more: 0 });
    const rarities = ["common", "rare", "common", "uncommon", "common", "common", "rare", "uncommon", "common", "common", "uncommon", "common"];
    const twelve = rarities.map((rarity, i) => ({ id: `s${i}`, rarity }));
    const { shown, more } = pressedPlates(twelve);
    expect(more).toBe(4);
    // Two rare, three uncommon, then the three earliest common — kept in arrival order.
    expect(shown.map((s) => s.id)).toEqual(["s0", "s1", "s2", "s3", "s4", "s6", "s7", "s10"]);
    expect(HERBARIUM_MAX).toBe(8);
  });

  it("the heart slide counts the beats saved only when resting heart rate fell", () => {
    const s = slideOf(wrappedSlides(syntheticYear(), KM), "heart")!;
    expect(s.big).toMatch(/^\d+ → \d+$/);
    expect(s.foot).toMatch(/fewer beats a minute at rest/);
    const input = syntheticYearInput();
    const flat = computeWrapped({ ...input, health: input.health.map((h) => ({ ...h, rhr: 52, vo2: null })) });
    expect(slideOf(wrappedSlides(flat, KM), "heart")!.foot).toBeNull();
  });
});

describe("the small words", () => {
  it("weighs a year of lifting against something there are 3 to 40 of", () => {
    expect(weighAgainst(52_000)).toEqual({ noun: "elephants", count: 8.7, icon: "elephant" });
    expect(weighAgainst(9_000)).toEqual({ noun: "cars", count: 6, icon: "car" });
    expect(weighAgainst(2_000)).toEqual({ noun: "grand pianos", count: 5, icon: "piano" });
    expect(weighAgainst(50)).toBeNull();
  });

  it("names the time of day most sessions started in; a morning of mostly pre-7 starts is an early riser's", () => {
    const at = (h: number, m = 0) => h * 60 + m;
    // Mornings outnumber evenings only once dawn and later morning count as one part.
    const split = [...Array(6).fill(at(6, 30)), ...Array(5).fill(at(8)), ...Array(8).fill(at(18))];
    expect(clockPersona(split)).toEqual({ persona: "Early riser", line: "6 of your 19 sessions started before 7 am." });
    const late = [...Array(3).fill(at(6, 30)), ...Array(6).fill(at(9)), ...Array(4).fill(at(18))];
    expect(clockPersona(late)).toEqual({ persona: "Morning mover", line: "9 of your 13 sessions started before 11 am." });
    // Past midnight is still the night before.
    expect(clockPersona([at(1), at(23), at(22), at(18)]).persona).toBe("Night owl");
    // The synthetic year: dawn runs and Saturday long runs outweigh the evening lifts.
    expect(slideOf(wrappedSlides(syntheticYear(), KM), "clock")!.big).toBe("Morning mover");
  });

  it("finds the persona of the mix", () => {
    expect(balancePersona({ run: 0.7, strength: 0.2, yoga: 0.1 }).name).toBe("The deep root");
    expect(balancePersona({ run: 0.3, strength: 0.5, yoga: 0.2 }).name).toBe("The oak");
    expect(balancePersona({ run: 0.3, strength: 0.3, yoga: 0.4 }).name).toBe("The willow");
    expect(balancePersona({ run: 0.4, strength: 0.35, yoga: 0.25 }).name).toBe("The whole garden");
  });

  it("formats clocks, days and lists", () => {
    expect(fmtClockMinute(312)).toBe("5:12 am");
    expect(fmtClockMinute(1470)).toBe("12:30 am");
    expect(fmtClockMinute(720)).toBe("12:00 pm");
    expect(dayIndex("2026-01-01")).toBe(0);
    expect(dayIndex("2026-12-31")).toBe(364);
    expect(listOf(["a"])).toBe("a");
    expect(listOf(["a", "b", "c"])).toBe("a, b and c");
  });

  it("gives a repeated ground its alternate, even three in a row", () => {
    const base = { id: "x", kind: "body" as const, rows: [] };
    const out = withDistinctGrounds([
      { ...base, ground: "night" },
      { ...base, ground: "night" },
      { ...base, ground: "night" },
    ]);
    expect(out.map((s) => s.ground)).toEqual(["night", "moss", "night"]);
  });
});

describe("the fixture itself", () => {
  it("is a 2026 window read on December 8", () => {
    expect(syntheticYearInput().window).toEqual(wrappedWindowFor(2026, "2026-12-08"));
  });
});
