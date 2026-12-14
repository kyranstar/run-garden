// @vitest-environment jsdom
/**
 * THE NEW SHAPE, PLAN (2026-10-17 design §6): the week first — "This week" with ‹ ›, one line that folds in the plan,
 * the count done and the race ("Aug 10–16 · Fall Half Block, week 5 of 12 · 1 of 6 done · Race in 24 days"), then the
 * days; "Your plans" as one list, a row each with its kind and its state, each opening its sheet; the plan sheet's
 * actions open the coach with the request written (never a canned chat message); no floating thread-coach window, no
 * pill, no per-day Ask (the nav's coach sees the open workout instead).
 *
 * Synthetic data only.
 */
import { act, createElement, type ReactElement } from "react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoachPlanDto, PlanDetailResponse, PlanSummaryDto, PlanWeekResponse, ProgramDto, TrainingLineDto, WorkoutDto } from "@rg/api-client";
import { CoachOpenContext, type CoachOpener } from "../src/screens/studio/coach-ask.js";
import { CourseSheet, planRequests, PlanSheet, usePlanSummaries } from "../src/screens/plan-sheet.js";
import { planEntries, planRowState, YourPlans } from "../src/screens/plan-cards.js";
import { RaceMismatchNotice, WeeklyBrief } from "../src/screens/plan-brief.js";
import { WeekView, weekLine, weekPlanName, weekTitle } from "../src/screens/week-view.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => undefined;
const src = (file: string) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src", file), "utf8");

function client(prime: Array<{ key: unknown[]; data: unknown }> = []): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } });
  for (const p of prime) qc.setQueryData(p.key, p.data);
  return qc;
}

function wrap(el: ReactElement, coach: CoachOpener | null, qc = client()): ReactElement {
  const routed = createElement(MemoryRouter, null, el);
  return createElement(QueryClientProvider, { client: qc }, coach ? createElement(CoachOpenContext.Provider, { value: coach }, routed) : routed);
}

const workout = (over: Partial<WorkoutDto> = {}): WorkoutDto =>
  ({
    id: "w1",
    title: "Tempo 40 min",
    category: "quality",
    qualitySubtype: null,
    sport: "run",
    effectiveDate: "2026-08-11",
    effectiveTime: "07:00",
    workoutSeconds: 2400,
    calendarSeconds: 2400,
    completionState: "scheduled",
    ...over,
  }) as WorkoutDto;

const week = (over: Partial<PlanWeekResponse> = {}): PlanWeekResponse => ({
  weekStart: "2026-08-10",
  days: Array.from({ length: 7 }, (_, i) => ({
    date: `2026-08-${10 + i}`,
    workouts: i === 1 ? [workout()] : i === 3 ? [workout({ id: "r1", title: "Rest", category: "rest" })] : [],
  })),
  plannedSeconds: 18300,
  doneCount: 1,
  sessionCount: 6,
  weekIndex: 5,
  weekTotal: 12,
  adherence4w: { pct: 86, trend: "up" },
  loadRatio: 1.04,
  adventureDays: 0,
  headline: "on_track",
  focus: null,
  ...over,
});

const weekProps = {
  today: "2026-08-11",
  ghostsByDate: new Map(),
  jumpWeeks: [],
  onPick: noop,
  onOpenWorkout: noop,
  onGhostTap: noop,
  onStep: noop,
  onBrief: noop,
};

describe("the week first", () => {
  it("the title says which week in words: this, next, last, else its dates", () => {
    expect(weekTitle("2026-08-10", "2026-08-11")).toBe("This week");
    expect(weekTitle("2026-08-17", "2026-08-11")).toBe("Next week");
    expect(weekTitle("2026-08-03", "2026-08-11")).toBe("Last week");
    expect(weekTitle("2026-08-24", "2026-08-11")).toBe("Aug 24–30");
  });

  it("one line folds in the plan and its week, the count done, and the race", () => {
    expect(weekLine({ week: week(), planName: "Fall Half Block", race: { daysToRace: 24, phase: "build" } })).toBe(
      "Aug 10–16 · Fall Half Block, week 5 of 12 · 1 of 6 done · Race in 24 days",
    );
  });

  it("…and leaves out what it does not know, never inventing a part", () => {
    expect(weekLine({ week: week({ weekIndex: null, weekTotal: null }), planName: null, race: null })).toBe("Aug 10–16 · 1 of 6 done");
    expect(weekLine({ week: week(), planName: null, race: null })).toBe("Aug 10–16 · week 5 of 12 · 1 of 6 done");
    expect(weekLine({ week: week({ sessionCount: 0, doneCount: 0 }), planName: null, race: null })).toBe("Aug 10–16 · week 5 of 12");
  });

  it("the race in words: tomorrow, the day itself; a race gone by says nothing here", () => {
    const line = (daysToRace: number, phase: "build" | "taper" | "race_week" | "post") =>
      weekLine({ week: week({ weekIndex: null }), planName: null, race: { daysToRace, phase } });
    expect(line(1, "race_week")).toBe("Aug 10–16 · 1 of 6 done · Race tomorrow");
    expect(line(0, "race_week")).toBe("Aug 10–16 · 1 of 6 done · Race day");
    expect(line(-3, "post")).toBe("Aug 10–16 · 1 of 6 done");
    // Either sign of a race gone by is enough on its own: its phase, or a countdown past zero.
    expect(line(0, "post")).toBe("Aug 10–16 · 1 of 6 done");
    expect(line(-1, "taper")).toBe("Aug 10–16 · 1 of 6 done");
  });

  it("the plan the line names: the week's main plan (no sessions told: a tie between a line's phases goes to the later start — training lines §3.6), none when no block holds it", () => {
    const block = (id: string, startDate: string, endDate: string): CoachPlanDto => ({ ...runPlan, id, name: id, startDate, endDate });
    // The three phases are one running line (each starts within a week of the last's end).
    const plans = [block("Short", "2026-08-03", "2026-08-30"), block("Long", "2026-07-13", "2026-10-04"), block("Later", "2026-09-07", "2026-11-01")];
    expect(weekPlanName(plans, "2026-08-10")).toBe("Short");
    expect(weekPlanName(plans, "2026-10-26")).toBe("Later");
    expect(weekPlanName(plans, "2026-09-14")).toBe("Later");
    expect(weekPlanName(plans, "2026-11-09")).toBeNull();
    // A block that starts mid-week holds that week; one that ended the Sunday before does not.
    expect(weekPlanName([block("Midweek", "2026-08-12", "2026-08-30")], "2026-08-10")).toBe("Midweek");
    expect(weekPlanName([block("Done", "2026-07-13", "2026-08-09")], "2026-08-10")).toBeNull();
  });

  it("the week's head: its title, ‹ ›, and the line as one button that opens the week's brief", () => {
    const html = renderToStaticMarkup(
      wrap(createElement(WeekView, { ...weekProps, week: week(), planName: "Fall Half Block", race: { daysToRace: 24, phase: "build" } }), null),
    );
    expect(html).toMatch(/<h2 class="plan-week-title"[^>]*>This week<\/h2>/);
    expect(html).toContain('aria-label="Previous week"');
    expect(html).toContain('aria-label="Next week"');
    const line = /<button type="button" class="plan-week-line"[^>]*>([\s\S]*?)<\/button>/.exec(html);
    expect(line).not.toBeNull();
    expect(line![1]!.replace(/<[^>]+>/g, "")).toBe("Aug 10–16 · Fall Half Block, week 5 of 12 · 1 of 6 done · Race in 24 days");
    // Two plans holding the week (review-3's re-check): the main one, no count of another's, "+1" for the other.
    const two = renderToStaticMarkup(wrap(createElement(WeekView, { ...weekProps, week: week(), planName: "Fall Half Block", planWeekOf: null, planMore: 1, race: null }), null));
    expect(/<button type="button" class="plan-week-line"[^>]*>([\s\S]*?)<\/button>/.exec(two)![1]!.replace(/<[^>]+>/g, "")).toBe("Aug 10–16 · Fall Half Block +1 · 1 of 6 done");
    // The plan's week was a pill of its own; it is the line's now.
    expect(html).not.toContain("pill pill-neutral num");
  });

  it("a day no longer carries its own Ask: the nav's coach sees what is open", () => {
    const html = renderToStaticMarkup(wrap(createElement(WeekView, { ...weekProps, week: week() }), { open: noop }));
    expect(html).not.toContain("ask-coach");
    expect(src("screens/week-view.tsx")).not.toContain("AskCoach");
  });

  it("the brief behind the line holds no two-race-dates notice: the page shows it, answerable, not the sheet", () => {
    const mismatch = { workoutId: "w9", plannedDate: "2026-10-04", raceDate: "2026-10-11", title: "Half marathon" };
    const inSheet = renderToStaticMarkup(wrap(createElement(WeeklyBrief, { week: week({ raceMismatch: mismatch }), today: "2026-08-11" }), null));
    expect(inSheet).not.toContain("Two race dates");
    const onPage = renderToStaticMarkup(wrap(createElement(RaceMismatchNotice, { mismatch, onResolve: noop }), null));
    expect(onPage).toContain("Two race dates");
    expect(onPage).toContain("The plan is right");
  });

  it("rest days are dashed; today is marked", () => {
    const html = renderToStaticMarkup(wrap(createElement(WeekView, { ...weekProps, week: week() }), null));
    expect(html).toContain("is-today");
    expect(html).toContain("cal-rest");
    const css = src("styles.css");
    expect(/\.cal-rest \{[^}]*border-style: dashed/.test(css)).toBe(true);
  });
});

const runPlan: CoachPlanDto = {
  id: "cp1",
  discipline: "run",
  name: "Fall Half Block",
  status: "active",
  startDate: "2026-07-13",
  endDate: "2026-10-04",
  raceDate: "2026-10-04",
  source: "coach",
};
const liftPlan: CoachPlanDto = { ...runPlan, id: "cp2", discipline: "lift", name: "Strength Block", startDate: "2026-09-21", endDate: "2026-10-25", raceDate: null };
// The plan sheet still opens a bucket by its own id (the detail route answers kind "loose"); the list never shows one.
const loose: CoachPlanDto = { ...runPlan, id: "cp3", discipline: "mobility", name: "Coach one-offs", kind: "loose", holds: { sessions: 2, done: 1, firstDate: "2026-08-12", lastDate: "2026-08-14" } };
const program = {
  id: "pg1",
  kind: "adaptive",
  name: "Strength & mobility",
  status: "active",
  config: {},
  block: { number: 2, week: 3, weeks: 5, core: [] },
  week: { placed: 3, done: 1, goal: 3 },
} as unknown as ProgramDto;

describe("Your plans, one list", () => {
  it("each row says its kind and its state", () => {
    const today = "2026-08-11";
    expect(planRowState({ kind: "program", program }, today)).toEqual({ kind: "Program", state: "Block 2 · week 3 of 5 · 1 of 3 this week" });
    expect(planRowState({ kind: "plan", plan: runPlan }, today)).toEqual({ kind: "Running plan", state: "Week 5 of 12 · until Oct 4" });
    expect(planRowState({ kind: "plan", plan: liftPlan }, today)).toEqual({ kind: "Lifting plan", state: "From Sep 21" });
    expect(planRowState({ kind: "plan", plan: { ...runPlan, status: "draft", source: "studio" } }, today)).toEqual({ kind: "Running plan", state: "Draft — not on your watch" });
    expect(planRowState({ kind: "plan", plan: { ...runPlan, source: "coros" } }, today)).toEqual({ kind: "Running plan", state: "From COROS · week 5 of 12" });
  });

  it("one list under one heading, a row a button, programs first then plans in time order", () => {
    const html = renderToStaticMarkup(
      wrap(createElement(YourPlans, { plans: [liftPlan, runPlan], programs: { programs: [program], places: [], profiles: [] }, today: "2026-08-11", onOpenPlan: noop, onOpenLine: noop }), { open: noop }),
    );
    expect(html).toMatch(/<h2[^>]*>Your plans<\/h2>/);
    const rows = [...html.matchAll(/<button type="button" class="plan-row"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    expect(rows).toEqual([
      "Strength &amp; mobility Program · Block 2 · week 3 of 5 · 1 of 3 this week",
      "Fall Half Block Running plan · Week 5 of 12 · until Oct 4",
      "Strength Block Lifting plan · From Sep 21",
    ]);
    // No sport sections, no sparklines: the sheet holds the detail.
    expect(html).not.toContain("plan-section");
    expect(html).not.toContain("<svg");
  });

  it("a retired plan is nowhere; a finished one is under Past plans, not on the live list", () => {
    const html = renderToStaticMarkup(
      wrap(createElement(YourPlans, { plans: [{ ...runPlan, status: "retired" }, { ...liftPlan, status: "completed" }], programs: undefined, today: "2026-08-11", onOpenPlan: noop, onOpenLine: noop }), null),
    );
    expect(html).not.toContain("Fall Half Block");
    const [live, past] = html.split("Past plans");
    expect(live).not.toContain("Strength Block");
    expect(past).toContain("Strength Block");
  });

  it("its foot: a new program, and a plan asked of the coach (§8 §6: thread-coach-steps-back)", () => {
    const html = renderToStaticMarkup(wrap(createElement(YourPlans, { plans: [], programs: undefined, today: "2026-08-11", onOpenPlan: noop, onOpenLine: noop }), { open: noop }));
    expect(html).toContain("New program…");
    expect(html).toContain("Plan with the coach");
  });
});

describe("a course in Your plans (plans with a purpose): a row of its own, and a small sheet", () => {
  const summary = (over: Partial<PlanSummaryDto> = {}): PlanSummaryDto => ({
    id: "c1",
    kind: "course",
    name: "Evening practice",
    purpose: "A made-up practice.",
    brief: "Keep the order.",
    onEnd: "continue",
    pausedUntil: null,
    objectiveIds: [],
    status: "active",
    lineKey: null,
    listedAs: "c1",
    course: { session: 3, of: 10 },
    prompt: null,
    ...over,
  });
  const today = "2026-08-11";
  const rowsOf = (html: string) => [...html.matchAll(/<button type="button" class="plan-row"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
  const listed = (summaries: PlanSummaryDto[], over: Partial<Parameters<typeof YourPlans>[0]> = {}) =>
    renderToStaticMarkup(wrap(createElement(YourPlans, { plans: [], programs: undefined, today, onOpenPlan: noop, onOpenLine: noop, summaries, ...over }), null));

  it("its row reads \"Practice · Session 3 of 10\"", () => {
    expect(planRowState({ kind: "course", plan: summary() }, today)).toEqual({ kind: "Practice", state: "Session 3 of 10" });
    expect(rowsOf(listed([summary()]))).toEqual(["Evening practice Practice · Session 3 of 10"]);
  });

  it("a second course needs no change here: its numbers and its words are the server's", () => {
    const second = summary({ id: "c2", name: "Morning sit", course: { session: 2, of: 4 } });
    const third = summary({ id: "c3", name: "Open floor", course: { after: "Whatever comes next" } });
    expect(rowsOf(listed([second, third]))).toEqual(["Morning sit Practice · Session 2 of 4", "Open floor Practice · Whatever comes next"]);
  });

  it("nothing of any one course is written in the UI", () => {
    for (const file of ["screens/plan-cards.tsx", "screens/plan-words.ts", "components/session-sheet.tsx"]) {
      const text = src(file);
      expect(text, file).not.toMatch(/floor practice/i);
      expect(text, file).not.toMatch(/\bof 10\b/);
      expect(text, file).not.toMatch(/\btre\b/i);
    }
  });

  it("every other kind's summary is no course's row", () => {
    const { live, past } = planEntries([], [], undefined, today, [summary({ id: "a", kind: "adaptive" }), summary({ id: "b", kind: "coach" }), summary({ id: "d", kind: "coros_import" })]);
    expect([...live, ...past]).toEqual([]);
  });

  it("programs first, then courses by name, then what starts when", () => {
    const html = listed([summary({ id: "z", name: "Zed" }), summary({ id: "a", name: "Abel" })], { plans: [runPlan], programs: { programs: [program], places: [], profiles: [] } });
    expect(rowsOf(html).map((r) => r.split(" ")[0])).toEqual(["Strength", "Abel", "Zed", "Fall"]);
  });

  it("a stopped course goes under Past plans, and says it stopped", () => {
    const html = listed([summary({ status: "retired" })]);
    const [live, past] = html.split("Past plans");
    expect(live).not.toContain("Evening practice");
    expect(rowsOf(past!)).toEqual(["Evening practice Practice · Stopped"]);
  });

  it("one the server can't place reads as its kind alone, with no stray separator", () => {
    expect(rowsOf(listed([summary({ course: null })]))).toEqual(["Evening practice Practice"]);
  });

  it("its row says its schedule under its state: its days, its rhythm and its time (R1.6)", () => {
    const every2 = summary({ schedule: { days: [0], time: "19:30", everyWeeks: 2, from: "2026-11-23" } });
    expect(rowsOf(listed([every2]))).toEqual(["Evening practice Practice · Session 3 of 10 Mon · every 2 weeks · 19:30"]);
    expect(listed([every2])).toContain('<span class="plan-row-state plan-row-schedule">Mon · every 2 weeks · 19:30</span>');
    expect(rowsOf(listed([summary({ schedule: { days: [0, 4], time: "19:30", everyWeeks: 1, from: null } })]))).toEqual(["Evening practice Practice · Session 3 of 10 Mon · Fri · 19:30"]);
    // A stopped one has no schedule ahead of it.
    const [, past] = listed([summary({ status: "retired", schedule: { days: [0], time: "19:30", everyWeeks: 2, from: "2026-11-23" } })]).split("Past plans");
    expect(rowsOf(past!)).toEqual(["Evening practice Practice · Stopped"]);
  });

  it("its sheet says its schedule too", () => {
    const html = renderToStaticMarkup(wrap(createElement(CourseSheet, { plan: summary({ schedule: { days: [0], time: "19:30", everyWeeks: 2, from: "2026-11-23" } }), onClose: noop }), null));
    expect(html).toContain('<p class="faint plan-schedule">Mon · every 2 weeks · 19:30</p>');
  });

  describe("a row takes its name from its plan (R2)", () => {
    const phases: TrainingLineDto["phases"] = [
      { id: "r1", discipline: "run", status: "active", name: "Base", startDate: "2026-08-03", endDate: "2026-08-23", planRaceDate: null, futureSessions: 0 },
      { id: "r2", discipline: "run", status: "active", name: "Race build", startDate: "2026-08-24", endDate: "2026-09-13", planRaceDate: null, futureSessions: 0 },
    ];
    const line: TrainingLineDto = { key: "run:r1", programId: null, discipline: "run", name: "Running", phases, currentPhaseId: "r1", startDate: "2026-08-03", endDate: "2026-09-13", goalRaceDate: null, ended: false };
    const coach = (over: Partial<PlanSummaryDto>) => summary({ kind: "coach", course: null, listedAs: null, ...over });

    it("a line's plan name wins over the sport, and its sub-line then says what the title no longer does", () => {
      expect(rowsOf(listed([coach({ id: "plan-1", name: "Autumn build", lineKey: line.key })], { lines: [line] }))).toEqual(["Autumn build Running · Phase 1 of 2 · Base · week 2 of 3"]);
    });

    it("a plan named as its sport reads as it always has", () => {
      expect(rowsOf(listed([coach({ id: "plan-1", name: "Running", lineKey: line.key })], { lines: [line] }))).toEqual(["Running Phase 1 of 2 · Base · week 2 of 3"]);
    });

    it("no matching plan: the sport, as before", () => {
      expect(rowsOf(listed([coach({ id: "plan-1", name: "Autumn build", lineKey: "lift:x" })], { lines: [line] }))).toEqual(["Running Phase 1 of 2 · Base · week 2 of 3"]);
    });

    it("a plan row by the id it's listed as, a program by its own", () => {
      expect(rowsOf(listed([coach({ id: "plan-s", name: "From the Studio", listedAs: runPlan.id })], { plans: [runPlan] }))).toEqual(["From the Studio Running plan · Week 5 of 12 · until Oct 4"]);
      expect(rowsOf(listed([summary({ id: program.id, kind: "adaptive", name: "Named plan", listedAs: program.id, course: null })], { programs: { programs: [program], places: [], profiles: [] } }))).toEqual(["Named plan Program · Block 2 · week 3 of 5 · 1 of 3 this week"]);
    });

    it("a COROS plan by its own id: it's listed as nothing else", () => {
      const coros = { ...runPlan, id: "coros-1", source: "coros" as const };
      expect(rowsOf(listed([summary({ id: "coros-1", kind: "coros_import", name: "Their name for it", listedAs: null, course: null })], { plans: [coros] }))).toEqual(["Their name for it Running plan · From COROS · week 5 of 12"]);
    });

    it("rows starting the same day hold their order when the plan's names land: a row takes its new name where it stands", () => {
      const zebra = { ...runPlan, id: "p-zebra", name: "Zebra" };
      const mango = { ...runPlan, id: "p-mango", name: "Mango" };
      const order = (summaries: PlanSummaryDto[]) => planEntries([zebra, mango], [], undefined, today, summaries).live.map((e) => (e.kind === "plan" ? e.plan.id : ""));
      expect(order([])).toEqual(["p-mango", "p-zebra"]);
      expect(order([coach({ id: "x", name: "Aardvark", listedAs: "p-zebra" })])).toEqual(["p-mango", "p-zebra"]);
    });

    it("rows ending the same day hold theirs too, under Past plans", () => {
      const over = { ...runPlan, startDate: "2026-06-01", endDate: "2026-07-01" };
      const order = (summaries: PlanSummaryDto[]) => planEntries([{ ...over, id: "p-zebra", name: "Zebra" }, { ...over, id: "p-mango", name: "Mango" }], [], undefined, today, summaries).past.map((e) => (e.kind === "plan" ? e.plan.id : ""));
      expect(order([])).toEqual(["p-mango", "p-zebra"]);
      expect(order([coach({ id: "x", name: "Aardvark", listedAs: "p-zebra" })])).toEqual(["p-mango", "p-zebra"]);
    });

    it("a one-phase line with no plan is called by its block, a many-phase one by its sport", () => {
      const one: TrainingLineDto = { ...line, key: "run:r1", phases: [phases[0]!], endDate: phases[0]!.endDate };
      expect(rowsOf(listed([], { lines: [one] }))[0]).toMatch(/^Base /);
      expect(rowsOf(listed([], { lines: [line] }))[0]).toMatch(/^Running /);
    });

    it("two lines starting the same day hold theirs: each by its own name, its sport or its one phase's", () => {
      const lift: TrainingLineDto = { ...line, key: "lift:l1", discipline: "lift", name: "Lifting", phases: phases.map((p) => ({ ...p, id: `l-${p.id}`, discipline: "lift" as const })) };
      const order = (summaries: PlanSummaryDto[]) => planEntries([], [], [line, lift], today, summaries).live.map((e) => (e.kind === "line" ? e.line.key : ""));
      expect(order([])).toEqual(["lift:l1", "run:r1"]);
      expect(order([coach({ id: "a", name: "Zoo", lineKey: "lift:l1" }), coach({ id: "b", name: "Autumn build", lineKey: "run:r1" })])).toEqual(["lift:l1", "run:r1"]);
    });
  });

  describe("its sheet", () => {
    let liveRoot: Root | null = null;
    let liveHost: HTMLDivElement | null = null;
    afterEach(() => {
      act(() => liveRoot?.unmount());
      liveHost?.remove();
      liveRoot = null;
      liveHost = null;
      vi.unstubAllGlobals();
    });

    /** The list as the page draws it, reading its plans as the page does, against a stubbed worker. */
    function open(first: PlanSummaryDto, stop: (call: number) => Response | Promise<Response>, after: PlanSummaryDto = { ...first, status: "retired" }) {
      const calls: string[] = [];
      let stops = 0;
      let current = first;
      const asJson = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
          const method = init?.method ?? "GET";
          calls.push(`${method} ${url}`);
          if (url === "/api/plans") return asJson({ plans: [current] });
          if (url === `/api/plans/${first.id}/stop`) {
            stops += 1;
            current = after;
            return stop(stops);
          }
          if (url === "/api/sessions/watch/drain") return asJson({ ran: false, pending: 0 });
          return asJson({ error: "not_found" }, 404);
        }),
      );
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const List = () => createElement(YourPlans, { plans: [], programs: undefined, today, onOpenPlan: noop, onOpenLine: noop, summaries: usePlanSummaries() });
      liveHost = document.createElement("div");
      document.body.appendChild(liveHost);
      liveRoot = createRoot(liveHost);
      act(() => liveRoot!.render(wrap(createElement(List), null, qc)));
      return { calls, qc, stops: () => calls.filter((c) => c.endsWith("/stop")).length };
    }
    const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
    const until = async (check: () => boolean, what: string, passes = 400) => {
      for (let i = 0; i < passes; i += 1) {
        if (check()) return;
        await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
      }
      throw new Error(`timed out waiting for: ${what}\n${text()}`);
    };
    const control = (name: string) => [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.replace(/\s+/g, " ").trim() === name);
    const press = async (name: string) => {
      const b = control(name);
      if (!b) throw new Error(`no control ${name}\n${text()}`);
      await act(async () => b.click());
    };
    const asJson = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    const row = () => [...document.querySelectorAll<HTMLElement>(".plan-row")].find((b) => b.textContent?.includes("Evening practice"))!;

    async function openSheet(first = summary(), stop: (call: number) => Response | Promise<Response> = () => asJson({ more: false }), after?: PlanSummaryDto) {
      const out = open(first, stop, after);
      await until(() => !!row(), "the row");
      await act(async () => row().click());
      await until(() => !!document.querySelector("[role=dialog]"), "the sheet");
      return out;
    }

    it("says what's on the plan sheet, with no settings: its purpose, how it ends, the brief one tap down", async () => {
      await openSheet();
      const dialog = document.querySelector("[role=dialog]")!;
      expect(dialog.textContent).toContain("Evening practice");
      expect(dialog.textContent).toContain("A made-up practice.");
      expect(dialog.textContent).toContain("Extended at its end");
      expect(dialog.textContent).not.toContain("Keep the order.");
      await press("How it works");
      expect(dialog.textContent).toContain("Keep the order.");
      // It says where it's got to, as its row does.
      expect(dialog.textContent).toContain("Session 3 of 10");
      // Nothing to set here: a Rename, a Retire or a form would be a settings sheet.
      for (const none of ["Rename", "Retire…", "Save"]) expect(control(none), none).toBeUndefined();
      expect(dialog.querySelector("input, select, textarea")).toBeNull();
    });

    it("Stop asks first, in the app's own confirm, and sends nothing until it's answered", async () => {
      const confirm = vi.fn();
      vi.stubGlobal("confirm", confirm);
      const { stops } = await openSheet();
      await press("Stop this plan…");
      await until(() => !!control("Stop the plan"), "the confirm");
      expect(text()).toContain("Stop this plan?");
      expect(confirm).not.toHaveBeenCalled();
      expect(stops()).toBe(0);
      await press("Cancel");
      await until(() => !control("Stop the plan"), "the confirm closed");
      expect(stops()).toBe(0);
      expect(control("Stop this plan…")).toBeTruthy();
    });

    it("confirmed, it calls the route until nothing's left, says so, and the row moves to Past plans", async () => {
      const { stops } = await openSheet(summary(), (n) => asJson({ more: n < 3 }));
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => text().includes("Stopped. Its sessions ahead have been taken off."), "the line");
      expect(stops()).toBe(3);
      expect(document.querySelector("[role=status]")?.textContent).toContain("Stopped.");
      // The button pressed has gone, and the focus doesn't fall to the page.
      await until(() => document.activeElement === document.querySelector("[role=status]"), "the focus on the line");
      expect(control("Stop the plan")).toBeUndefined();
      expect(control("Stop this plan…")).toBeUndefined();
      await until(() => document.querySelector(".plan-past")?.textContent?.includes("Evening practice") === true, "the row under Past plans");
    });

    it("stopped, there's no Stop to press again and no word of how it would have gone on, though the list hasn't said so yet", async () => {
      await openSheet(summary({ pausedUntil: "2026-12-01" }), () => asJson({ more: false }), summary({ pausedUntil: "2026-12-01" }));
      expect(text()).toContain("Extended at its end");
      expect(text()).toContain("Paused until");
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => text().includes("Stopped."), "the line");
      expect(control("Stop this plan…")).toBeUndefined();
      expect(text()).not.toContain("Extended at its end");
      expect(text()).not.toContain("Paused until");
    });

    it("a stopped one read from the list says neither either, a pause left on it or not", async () => {
      await openSheet(summary({ status: "retired", pausedUntil: "2026-12-01" }));
      const dialog = document.querySelector("[role=dialog]")!;
      expect(dialog.textContent).toContain("Stopped");
      expect(dialog.textContent).toContain("A made-up practice.");
      expect(dialog.textContent).not.toContain("Extended at its end");
      expect(dialog.textContent).not.toContain("Paused until");
      expect(dialog.querySelector(".plan-words-line")).toBeNull();
      await press("How it works");
      expect(dialog.textContent).toContain("Keep the order.");
    });

    it("stops early on `waiting`, and says what's still on its way", async () => {
      const { stops } = await openSheet(summary(), (n) => asJson(n === 2 ? { more: true, waiting: true } : { more: true }));
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => text().includes("A session still being sent to your watch will be taken off once it's there."), "the line");
      expect(stops()).toBe(2);
    });

    it("gives up at its bound with no error: the rest comes off by itself", async () => {
      const { stops } = await openSheet(summary(), () => asJson({ more: true }));
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => text().includes("The rest will be taken off for you."), "the line");
      expect(stops()).toBe(30);
      expect(document.querySelector("[role=alert]")).toBeNull();
    });

    it("a failure part way isn't an error", async () => {
      const { stops } = await openSheet(summary(), (n) => (n === 1 ? asJson({ more: true }) : asJson({ error: "internal" }, 500)));
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => text().includes("The rest will be taken off for you."), "the line");
      expect(stops()).toBe(2);
      expect(document.querySelector("[role=alert]")).toBeNull();
    });

    it("a failure on the first send is: the confirm stays open and says so, the row stays, and pressing again goes on", async () => {
      const { stops } = await openSheet(summary(), (n) => (n === 1 ? asJson({ error: "internal" }, 500) : asJson({ more: false })), summary());
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => text().includes("That didn't go through — try again."), "the error");
      expect(control("Stop the plan")).toBeTruthy();
      expect(document.querySelector(".plan-past")).toBeNull();
      await press("Stop the plan");
      await until(() => text().includes("Stopped."), "stopped");
      expect(stops()).toBe(2);
    });

    it("a refusal with its own words says them", async () => {
      await openSheet(summary(), () => asJson({ error: "x", why: "Not now." }, 409), summary());
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => text().includes("Not now."), "the words");
    });

    it("the confirm can't be closed while it runs: what comes of it needs somewhere to be said", async () => {
      let answer: (() => void) | null = null;
      const { stops } = await openSheet(summary(), () => new Promise<Response>((resolve) => (answer = () => resolve(asJson({ more: false })))));
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => answer !== null, "the send");
      expect((control("Cancel") as HTMLButtonElement).disabled).toBe(true);
      expect((control("Stop the plan") as HTMLButtonElement).disabled).toBe(true);
      await act(async () => answer!());
      await until(() => text().includes("Stopped."), "stopped");
      expect(stops()).toBe(1);
    });

    it("what a stop changes is read again, and the watch's queue is run", async () => {
      const { calls, qc } = await openSheet();
      for (const k of ["plan", "plan-week", "today", "coach-plans", "coach-state"]) qc.setQueryData([k], { any: 1 });
      await press("Stop this plan…");
      await press("Stop the plan");
      await until(() => text().includes("Stopped."), "stopped");
      for (const k of ["plan", "plan-week", "today", "coach-plans", "coach-state"]) expect(qc.getQueryState([k])?.isInvalidated, k).toBe(true);
      await until(() => calls.includes("POST /api/sessions/watch/drain"), "the drain");
    });

    it("a stopped one's sheet has nothing to press, and says it stopped", async () => {
      await openSheet(summary({ status: "retired" }));
      expect(control("Stop this plan…")).toBeUndefined();
      expect(document.querySelector("[role=dialog]")?.textContent).toContain("Stopped");
      expect(document.querySelector("[role=dialog]")?.textContent).not.toContain("Session 3 of 10");
    });
  });
});

const detail: PlanDetailResponse = {
  plan: runPlan,
  weeks: [],
  progressions: [],
  sessions: { planned: 48, done: 20 },
  adherencePct: 86,
} as unknown as PlanDetailResponse;

describe("the plan sheet's actions open the coach with the words written", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = host = null;
  });

  function mount(plan: CoachPlanDto, coach: CoachOpener | null) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const qc = client([{ key: ["plan-detail", plan.id], data: { ...detail, plan } }]);
    act(() =>
      root!.render(
        wrap(createElement(PlanSheet, { planId: plan.id, plans: [plan], onClose: noop, onRetire: async () => null, onRename: noop }), coach, qc),
      ),
    );
  }
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name);

  it("the words: the plan named plainly, never doubled", () => {
    expect(planRequests("Fall Half Block")).toEqual({
      ask: "How is my Fall Half Block plan going?",
      extend: "Extend my Fall Half Block plan by two weeks",
      windDown: "Wind down my Fall Half Block plan",
    });
    expect(planRequests("Base plan").ask).toBe("How is my Base plan going?");
  });

  it("Ask about this plan opens the conversation with its request (Extend and Wind down too: thread-coach-steps-back)", () => {
    const calls: unknown[] = [];
    mount(runPlan, { open: (a) => calls.push(a) });
    act(() => button("Ask about this plan")!.click());
    expect(calls).toEqual([{ request: "How is my Fall Half Block plan going?" }]);
  });

  it("Retire… stays the app's own two-step confirm (the coach retires no plan in this wave)", () => {
    mount(runPlan, { open: noop });
    act(() => button("Retire…")!.click());
    expect(document.body.textContent).toContain("Retire this plan?");
  });

  it("a loose bucket is offered no Extend or Wind down; a COROS plan none of the coach's actions but Ask", () => {
    mount(loose, { open: noop });
    expect(button("Extend")).toBeUndefined();
    expect(button("Wind down")).toBeUndefined();
    expect(button("Ask about this plan")).toBeDefined();
  });

  it("without the conversation coach, its Ask is not drawn", () => {
    mount(runPlan, null);
    expect(button("Ask about this plan")).toBeUndefined();
    expect(button("Rename")).toBeDefined();
  });

  it("no canned chat message is left in the sheet", () => {
    const sheet = src("screens/plan-sheet.tsx");
    expect(sheet).not.toContain("onCanned");
    expect(sheet).not.toContain("Start the interview");
  });
});

describe("the Plan screen keeps no coach window of its own", () => {
  const plan = src("screens/plan.tsx");
  it("no floating window, no pill, no sheet of its own, no ?coach=1", () => {
    expect(plan).not.toContain("CoachWindow");
    expect(plan).not.toContain("coach-pill");
    expect(plan).not.toContain('params.get("coach")');
    expect(plan).not.toContain("WINDOW_OPEN_KEY");
    expect(plan).not.toContain("cannedSend");
  });

  it("the thread coach's pending suggestions and its question stay, as cards", () => {
    expect(plan).toContain("<ThreadCoachCards {...coachProps}");
  });

  it("the open workout's sheet is what the coach sees — and, modal, it keeps its own Ask (the integrated review, I3)", () => {
    expect(plan).toContain("useCoachSeeing(selected ? workoutFocus(selected) : null)");
    expect(plan).toContain('<AskCoach focus={workoutFocus(w)} wrap="session-ask-row" />');
  });

  it("the week comes first; the sync panel only when something is wrong; no race strip or brief card of their own", () => {
    const body = plan.slice(plan.indexOf('<div className="plan-page-col">'));
    expect(body.indexOf("<WeekView")).toBeGreaterThan(-1);
    expect(body.indexOf("<WeekView")).toBeLessThan(body.indexOf("<YourPlans"));
    expect(body).toContain("<SyncPanel quietWhenHealthy />");
    expect(body).not.toContain("<RaceStrip units={units} />\n        <WeeklyBrief");
  });
});

describe("a plan's row asks what comes next (plans with a purpose §4): the line the rule gives, tapped to open the coach", () => {
  const today = "2026-08-11";
  const WORDS = { kind: "whats_next" as const, label: "Plan what comes after my running plan", request: "Plan what comes after my running plan — its last day is in 12 days." };
  const summary = (over: Partial<PlanSummaryDto> = {}): PlanSummaryDto => ({
    id: "cp1", kind: "coach", name: "Fall Half Block", purpose: null, brief: null, onEnd: "ask", pausedUntil: null, objectiveIds: [], status: "active",
    lineKey: null, listedAs: null, course: null, prompt: WORDS, ...over,
  });
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    host = root = null;
    vi.unstubAllGlobals();
  });
  function mount(summaries: PlanSummaryDto[], coach: CoachOpener | null, over: Partial<Parameters<typeof YourPlans>[0]> = {}) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(wrap(createElement(YourPlans, { plans: [runPlan], programs: undefined, today, onOpenPlan: noop, onOpenLine: noop, summaries, ...over }), coach)));
  }
  const prompts = () => [...document.querySelectorAll<HTMLButtonElement>(".plan-row-prompt")];

  it("shows the label as its own line under the row, and a tap opens the coach with the chip's request written, spending nothing", () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const open = vi.fn();
    mount([summary()], { open });
    expect(prompts().map((b) => b.textContent)).toEqual([WORDS.label]);
    // A line of its own, never inside the row's own button (a button in a button is not a button).
    expect(prompts()[0]!.closest(".plan-row")).toBeNull();
    expect(document.querySelectorAll("li")).toHaveLength(1);
    act(() => prompts()[0]!.click());
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ request: WORDS.request });
    expect(fetched).not.toHaveBeenCalled();
  });

  it("a plan whose rule says nothing has no line; nor does a row with the coach off", () => {
    mount([summary({ prompt: null })], { open: noop });
    expect(prompts()).toEqual([]);
    act(() => root!.unmount());
    host!.remove();
    mount([summary()], null);
    expect(prompts()).toEqual([]);
    expect(document.body.textContent).toContain("Fall Half Block");
  });

  it("a long name in the line wraps, as the row's own name does", () => {
    const css = src("styles.css");
    expect(/\.plan-row-prompt \{[^}]*overflow-wrap: anywhere/.test(css)).toBe(true);
    expect(/\.plan-row-name \{[^}]*overflow-wrap: anywhere/.test(css)).toBe(true);
  });

  it("a next stretch ready opens the coach where its proposal is, and writes nothing: a request sent would start a run", () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const open = vi.fn();
    mount([summary({ prompt: { kind: "draft_ready", label: "Next stretch ready for my lifting plan", request: "Next stretch ready for my lifting plan." } })], { open });
    expect(prompts().map((b) => b.textContent)).toEqual(["Next stretch ready for my lifting plan"]);
    act(() => prompts()[0]!.click());
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("a draft that came to nothing says so under the line, which still writes the chip's request", () => {
    const open = vi.fn();
    const note = "The coach didn't draft it: this week's AI budget was spent.";
    mount([summary({ prompt: { ...WORDS, request: `${WORDS.request} ${note}`, note } })], { open });
    expect(document.querySelector(".plan-row-note")?.textContent).toBe(note);
    // Its own line, never inside the tappable one.
    expect(prompts()[0]!.textContent).toBe(WORDS.label);
    act(() => prompts()[0]!.click());
    expect(open).toHaveBeenCalledWith({ request: `${WORDS.request} ${note}` });
    // No note: no line.
    act(() => root!.unmount());
    host!.remove();
    mount([summary()], { open });
    expect(document.querySelector(".plan-row-note")).toBeNull();
  });

  it("a plan that has run out is a Past row, and its question stays there while the server gives it (spec §4.1)", () => {
    const open = vi.fn();
    mount([summary({ prompt: { ...WORDS, request: "Plan what comes after my running plan — its last day was 10 days ago." } })], { open }, { plans: [{ ...runPlan, endDate: "2026-08-01" }] });
    expect(document.querySelector(".plan-past")).not.toBeNull();
    expect(document.querySelector(".plan-past")!.querySelectorAll(".plan-row-prompt")).toHaveLength(1);
    act(() => prompts()[0]!.click());
    expect(open).toHaveBeenCalledWith({ request: "Plan what comes after my running plan — its last day was 10 days ago." });
    // Past 21 days the server says nothing, and the row has no line.
    act(() => root!.unmount());
    host!.remove();
    mount([summary({ prompt: null })], { open }, { plans: [{ ...runPlan, endDate: "2026-08-01" }] });
    expect(prompts()).toEqual([]);
  });

  it("a training line's row takes its plan's line by the line's key", () => {
    const line: TrainingLineDto = {
      key: "run:r1", programId: null, discipline: "run", name: "Running", currentPhaseId: "r1", startDate: "2026-07-13", endDate: "2026-08-23", goalRaceDate: null, ended: false,
      phases: [{ id: "r1", discipline: "run", status: "active", name: "Base", startDate: "2026-07-13", endDate: "2026-08-23", planRaceDate: null, futureSessions: 0 }],
    };
    const open = vi.fn();
    mount([summary({ id: "plan-r1", lineKey: line.key })], { open }, { plans: [], lines: [line] });
    expect(prompts()).toHaveLength(1);
    act(() => prompts()[0]!.click());
    expect(open).toHaveBeenCalledWith({ request: WORDS.request });
  });
});
