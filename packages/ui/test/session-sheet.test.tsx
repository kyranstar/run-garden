// @vitest-environment jsdom
/**
 * Phase 2a Task 7 — the session sheet for program slots (mocks §2–3), driven against a stubbed worker.
 *
 *  - The pre-check comes first when today's reading is missing; answering it builds. With it answered, opening
 *    the sheet builds (or returns the stored build) without asking.
 *  - Built: mode · theme · time · place chips, each a short picker that rebuilds; one reason line; the moves by
 *    block with their format, dose, ↑ and New; ⇄ offers the alternatives and Use rebuilds with the swap; ⓘ opens
 *    the how-to (its rating controls wait for 2c — absent, not dead).
 *  - Start waits for the player (`features.player`); a day ahead is a preview; a day gone offers a move; a started
 *    session is read-only.
 *  - The words are the profile's own: the pre-check, the reading on the meta line, the care block, the note.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ReviewBasisDto, type SessionDto, type SessionExerciseDto, type WorkoutDto } from "@rg/api-client";
import { features } from "../src/features.js";
import { SessionSheet, blockLabel, blocksInPlayOrder, markDoneRefusal, reasonLine, removeRefusal, sendingPollClock } from "../src/components/session-sheet.js";
import { focusAfterRemove } from "../src/screens/week-view.js";
import { Sheet } from "../src/components.js";
import { WorkoutDetail } from "../src/screens/plan.js";
import { IDBFactory } from "fake-indexeddb";
import { offlineDb } from "../src/offline/idb.js";
import { loadBuild, saveBuild } from "../src/offline/builds.js";
import { newLiveSession, readLive, writeLive } from "../src/offline/live.js";
import { loadBasis, loadExtras } from "../src/player/stored.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TODAY = "2026-10-05";
const SLOT = "slot-p1-2026-10-05";

function ex(id: string, name: string, over: Partial<SessionExerciseDto> = {}): SessionExerciseDto {
  return {
    id,
    legacyIds: [],
    name,
    family: "x",
    patterns: [],
    regions: [],
    roles: [],
    equipment: { all: [], oneOf: [] },
    position: "standing",
    laterality: "bilateral",
    load: "external",
    dose: { type: "reps", range: [5, 8], sets: [3, 3], restSec: 75 },
    difficulty: 2,
    easier: [],
    harder: [],
    tags: [],
    text: { summary: `${name} summary.`, setup: [], steps: [], focus: [], mistakes: [], breathing: "", why: "", conditions: {} },
    conditions: {},
    ...over,
  } as SessionExerciseDto;
}

const timed = (slotKey: string, block: string, exerciseId: string, seconds: number, format = "flow", side: "Left" | "Right" | null = null) => ({
  kind: "timed", slotKey, block, exerciseId, side, setIndex: 0, setCount: 1, seconds, prepGap: 0, target: null,
  format: { id: format, group: null, round: null }, why: [], isNew: false, log: false,
});
const setStep = (slotKey: string, exerciseId: string, group: string, i: number) => ({
  kind: "set", slotKey, block: "core", exerciseId, side: null, setIndex: i, setCount: 3, seconds: 50, prepGap: 0, target: null,
  format: { id: "superset", group, round: null }, why: [], isNew: false, log: true,
});
const target = (reps: number, v: number, action = "start") => ({
  lo: 5, hi: 10, type: "reps", w: { v, u: "lb" }, reps, secs: null, graduate: null, last: null, lastDate: null, action, note: "",
});

function session(over: Partial<SessionDto> = {}): SessionDto {
  return {
    workoutId: SLOT,
    date: TODAY,
    contentState: "built",
    locked: false,
    checks: { "p-x": { pre: 1, feelingOff: false } },
    profiles: [{ profileId: "p-x", check: { label: "Knee / hip", min: 0, max: 10 }, care: "Knee care" }],
    choices: {
      modes: ["recovery", "consistent", "build"],
      themes: [
        { id: "hipsPosture", name: "Hips & posture", modes: ["consistent", "build"] },
        { id: "deskUnwind", name: "Desk unwind", modes: ["recovery", "consistent", "build"] },
      ],
      locations: [
        { id: "home", name: "Home" },
        { id: "gym", name: "Gym" },
      ],
    },
    view: {
      mode: "build",
      proposedMode: "build",
      modeReasons: ["Knee calm (1) · 3 sessions in the last 7 days."],
      theme: { id: "hipsPosture", name: "Hips & posture" },
      proposedTheme: { id: "hipsPosture", name: "Hips & posture" },
      themeReasons: [],
      minutes: 30,
      location: { id: "home", name: "Home" },
      block: { number: 2, week: 3, weeks: 5, core: [{ family: "squat", name: "Goblet squat" }], events: [] },
      newMove: "rowX",
    },
    build: {
      buildId: "b1",
      version: 1,
      engineVersion: "e",
      inputsHash: "h",
      builtAt: "2026-10-05T12:00:00.000Z",
      date: TODAY,
      mode: "build",
      modeReasons: [],
      theme: "hipsPosture",
      themeReasons: [],
      minutes: 30,
      locationId: "home",
      blockRef: "blk",
      weekOfBlock: 3,
      plannedSeconds: 1800,
      steps: [
        timed("arrive:0", "arrive", "breath", 90, "holds"),
        timed("prep:0", "prep", "catCow", 50),
        setStep("core:0", "goblet", "A", 0),
        setStep("core:1", "rowX", "B", 0),
        timed("care:0", "care", "chinTuck", 40, "holds"),
        timed("cooldown:0", "cooldown", "twist", 45, "flow", "Left"),
        timed("cooldown:0", "cooldown", "twist", 45, "flow", "Right"),
      ],
      items: [
        { slotKey: "arrive:0", block: "arrive", exerciseId: "breath", format: "holds", sets: 1, group: null, coreFamily: null, isNew: false, why: [] },
        { slotKey: "prep:0", block: "prep", exerciseId: "catCow", format: "flow", sets: 1, group: null, coreFamily: null, isNew: false, why: [] },
        { slotKey: "core:0", block: "core", exerciseId: "goblet", format: "superset", sets: 3, group: "A", coreFamily: "squat", isNew: false, why: ["Core lift · block 2 · week 3 of 5"] },
        { slotKey: "core:1", block: "core", exerciseId: "rowX", format: "superset", sets: 3, group: "B", coreFamily: "row", isNew: true, why: [] },
        { slotKey: "care:0", block: "care", exerciseId: "chinTuck", format: "holds", sets: 1, group: null, coreFamily: null, isNew: false, why: [] },
        { slotKey: "cooldown:0", block: "cooldown", exerciseId: "twist", format: "flow", sets: 1, group: null, coreFamily: null, isNew: false, why: [] },
      ],
      exercises: {
        breath: ex("breath", "Physiological sigh"),
        catCow: ex("catCow", "Cat-cow"),
        goblet: ex("goblet", "Goblet squat", {
          equipment: { all: ["kettlebell"], oneOf: [] },
          easier: ["boxSquat"],
          harder: ["frontRackSquat"],
          text: {
            summary: "Hold the weight at your chest and sit down between your heels.",
            setup: ["Feet a little wider than hips."],
            steps: ["Breathe in and sit.", "Stand by pushing the floor away."],
            focus: ["Knees track over toes"],
            mistakes: ["Weight pulls the shoulders forward"],
            breathing: "In on the way down",
            why: "",
            conditions: { "p-x": "Keep the knee soft at the bottom." },
          },
        }),
        rowX: ex("rowX", "Supported row", { laterality: "unilateral" }),
        chinTuck: ex("chinTuck", "Chin tucks"),
        twist: ex("twist", "Supine twist", { laterality: "unilateral" }),
        boxSquat: ex("boxSquat", "Goblet box squat"),
      },
      alternatives: {
        "core:0": [{ id: "boxSquat", name: "Goblet box squat", reasons: ["Same weight", "Hips: 5 days since trained"], steps: [], moveKey: "squat|hips", pairing: "any" }],
      },
      targets: {
        goblet: { ...target(6, 30, "up"), last: "25 lb × 8 · 25 lb × 8", lastDate: "2026-09-28" },
        rowX: target(10, 20),
      },
      newMove: "rowX",
      params: { checks: { "p-x": { pre: 1, feelingOff: false } }, overrides: {}, swaps: {} },
    },
    ...over,
  } as unknown as SessionDto;
}

function slot(over: Partial<WorkoutDto> = {}): WorkoutDto {
  return {
    id: SLOT,
    title: "Garden program · Hips & posture",
    category: "strength",
    qualitySubtype: null,
    sport: "strength",
    originalPlanDate: TODAY,
    lastVerifiedCorosDate: "",
    effectiveDate: TODAY,
    effectiveTime: "19:00",
    workoutSeconds: 1800,
    calendarSeconds: 1800,
    stageSummary: null,
    calendarSyncState: "synced",
    corosSyncState: "calendar_only",
    completionState: "scheduled",
    archived: false,
    origin: "program",
    contentState: "built",
    programId: "p1",
    ...over,
  } as WorkoutDto;
}

const PROGRAMS = {
  programs: [
    {
      id: "p1",
      kind: "adaptive",
      name: "Garden program",
      status: "active",
      config: { weeklyGoal: 4, preferredDays: [0, 2], defaultMinutes: 30, defaultLocationId: null, blockWeeks: 5, modes: ["recovery", "consistent", "build"], careProfiles: ["p-x"], placementWeeksAhead: 2 },
      block: { number: 2, week: 3, weeks: 5, core: [{ family: "squat", exerciseId: "goblet", name: "Goblet squat" }, { family: "hinge", exerciseId: "dl", name: "KB deadlift" }] },
      week: { placed: 4, done: 1, goal: 4 },
    },
  ],
  places: [],
  profiles: [],
};

interface Call {
  method: string;
  path: string;
  body: unknown;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

// The sheet writes the year only when it is not the current one ("Monday, October 5"), so the clock is pinned to TODAY's
// year (Date alone: timers stay real). Unpinned, the date assertions fail from 2027-01-01 (audit 2a-UI M9).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
  // Written against the dark state: each case starts with the player off and turns it on where it says so.
  features.player = false;
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  features.player = true;
  vi.unstubAllGlobals();
});

function mount(
  first: SessionDto,
  opts: {
    afterBuild?: (body: Record<string, unknown>) => SessionDto;
    stale?: SessionDto;
    today?: string;
    w?: WorkoutDto;
    detail?: boolean;
    /** The GET answers with this status (and no session) instead. */
    getStatus?: number;
    /** What `GET …/review-basis` answers: a basis, or "hang" (it never answers). By default a 404. */
    basis?: ReviewBasisDto | "hang";
    /** Asked first (the watch routes): an answer, or undefined to fall through. `set` changes what the GET answers. */
    route?: (call: Call, set: (next: SessionDto) => void) => Response | undefined;
    /** The query defaults, over `retry: false` (the app's own: `refetchOnWindowFocus: false`, `staleTime: 15_000`). */
    queries?: Record<string, unknown>;
    /** The history entry's state the sheet opens on (Today's links say `{ from: "today" }`). */
    state?: unknown;
    /** The session's read already in the cache: the sheet reopened. */
    primed?: SessionDto;
  } = {},
) {
  const calls: Call[] = [];
  let current = first;
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/\?.*$/, "");
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      const method = init?.method ?? "GET";
      calls.push({ method, path, body });
      const routed = opts.route?.({ method, path, body }, (next) => (current = next));
      if (routed) return routed;
      if (path === `/api/sessions/${SLOT}` && method === "GET") {
        return opts.getStatus ? json({ error: opts.getStatus === 404 ? "not_found" : "internal" }, opts.getStatus) : json(current);
      }
      if (path === `/api/sessions/${SLOT}/build`) {
        current = opts.afterBuild ? opts.afterBuild(body ?? {}) : { ...current, contentState: "built" };
        return json(current);
      }
      if (path === `/api/sessions/${SLOT}/start`) {
        // The day's inputs changed since the shown build: the server answers with the fresh one, once.
        if (opts.stale && (body as { buildId?: string } | null)?.buildId !== opts.stale.build?.buildId) {
          current = opts.stale;
          return json({ error: "stale", session: opts.stale }, 409);
        }
        current = { ...current, contentState: "started", locked: true };
        return json(current);
      }
      if (path === `/api/sessions/${SLOT}/review-basis` && opts.basis) {
        if (opts.basis === "hang") return new Promise<Response>(() => undefined);
        return json(opts.basis);
      }
      if (path === "/api/programs") return json(PROGRAMS);
      if (path === "/api/sync/notes") return json({ notes: [] });
      if (path.startsWith("/api/plan/workouts/")) return json({ ok: true, workout: opts.w ?? slot(), stages: [], match: null });
      return json({ error: "not_found" }, 404);
    }),
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, ...opts.queries } } });
  if (opts.primed) qc.setQueryData(["session", SLOT], opts.primed);
  const sheet = opts.detail
    ? createElement(WorkoutDetail, { w: opts.w ?? slot(), today: opts.today ?? TODAY, corosWritesEnabled: false, onClose: () => undefined })
    : createElement(SessionSheet, { w: opts.w ?? slot(), today: opts.today ?? TODAY, onClose: () => undefined });
  root = createRoot(host);
  act(() => {
    root!.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          MemoryRouter,
          { initialEntries: [{ pathname: "/plan", state: opts.state ?? null }] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: "/plan", element: sheet }),
            createElement(Route, { path: "/session/:id", element: createElement("p", null, "the player") }),
            createElement(Route, { path: "/studio/build/workout/:id", element: createElement(BuilderStub) }),
          ),
        ),
      ),
    );
  });
  return { calls, qc };
}

// Passes, not the clock (Date is faked here): 5 ms each, about 1 s by default. A wait that may be slow on a loaded runner
// passes its own count and its test its own timeout, so it never runs on into the next test.
async function until(check: () => boolean, what: string, passes = 200): Promise<void> {
  for (let i = 0; i < passes; i += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  throw new Error(`timed out waiting for: ${what}\n${document.body.textContent}`);
}

const body = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const button = (name: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>("button, a")].find((b) => {
    const t = (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
    return typeof name === "string" ? t === name : name.test(t);
  });
const click = async (name: string | RegExp) => {
  const b = button(name);
  if (!b) throw new Error(`no control ${String(name)}\n${body()}`);
  await act(async () => {
    b.click();
  });
};
const builds = (calls: Call[]) => calls.filter((c) => c.path.endsWith("/build"));
/** A few passes for anything that wrongly follows. */
const settle = async () => {
  for (let i = 0; i < 12; i += 1) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};

// ── The pre-check ──────────────────────────────────────────────────────────

describe("the pre-check", () => {
  it("comes first when today's reading is missing — in the profile's words — and nothing is built until it is answered", async () => {
    const { calls } = mount(session({ contentState: "outline", checks: {}, build: null, view: null }), {
      afterBuild: () => session(),
    });
    await until(() => body().includes("Knee / hip right now"), "the pre-check");
    expect(document.querySelectorAll(".check-scale button")).toHaveLength(11);
    expect(body()).toContain("Block 2 · week 3 of 5");
    expect(body()).toContain("Goblet squat · KB deadlift");
    expect(button("Move")).toBeTruthy();
    expect(button("Skip")).toBeTruthy();
    expect(builds(calls)).toHaveLength(0);
    // The number first, then Feeling off: both count — nothing is sent until Build (ruling 2a-R14; audit 2a-UI I3).
    expect((button("Build") as HTMLButtonElement).disabled).toBe(true);
    await click("3");
    expect(builds(calls)).toHaveLength(0);
    await click("Feeling off");
    expect(builds(calls)).toHaveLength(0);
    await click("Build");
    await until(() => body().includes("Goblet squat"), "the built session");
    expect(builds(calls).map((c) => c.body)).toEqual([{ checks: { "p-x": { pre: 3, feelingOff: true } } }]);
  });

  it("Feeling off alone is an answer (ruling 2a-R14)", async () => {
    const { calls } = mount(session({ contentState: "outline", checks: {}, build: null, view: null }), { afterBuild: () => session() });
    await until(() => body().includes("Knee / hip right now"), "the pre-check");
    await click("Feeling off");
    await click("Build");
    await until(() => body().includes("Goblet squat"), "the built session");
    expect(builds(calls).map((c) => c.body)).toEqual([{ checks: { "p-x": { pre: null, feelingOff: true } } }]);
  });

  it("Build waits for every profile: a number or Feeling off each (ruling 2a-R14)", async () => {
    const two = {
      profiles: [
        { profileId: "p-x", check: { label: "Knee / hip", min: 0, max: 10 }, care: "Knee care" },
        { profileId: "p-y", check: { label: "Wrist", min: 0, max: 10 }, care: null },
      ],
    };
    const { calls } = mount(session({ ...two, contentState: "outline", checks: {}, build: null, view: null }), {
      afterBuild: () => session(two),
    });
    await until(() => body().includes("Wrist right now"), "the pre-check");
    const scale = (label: string) => document.querySelector<HTMLElement>(`[role=radiogroup][aria-label="${label}"]`)!;
    await act(async () => {
      [...scale("Knee / hip").querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "2")!.click();
    });
    expect((button("Build") as HTMLButtonElement).disabled).toBe(true);
    const offs = [...document.querySelectorAll<HTMLButtonElement>(".check-off")];
    await act(async () => {
      offs[1]!.click();
    });
    expect((button("Build") as HTMLButtonElement).disabled).toBe(false);
    await click("Build");
    await until(() => builds(calls).length === 1, "the build");
    expect(builds(calls)[0]!.body).toEqual({ checks: { "p-x": { pre: 2, feelingOff: false }, "p-y": { pre: null, feelingOff: true } } });
  });

  it("the reading on the when-line reopens the pre-check with that reading; Build rebuilds with the change (ruling 2a-R14)", async () => {
    const { calls } = mount(session(), {
      afterBuild: (b) => session({ checks: (b as { checks?: SessionDto["checks"] }).checks ?? session().checks }),
    });
    await until(() => body().includes("Supported row"), "the built session");
    const reading = button("Knee 1")!;
    expect(reading.getAttribute("aria-expanded")).toBe("false");
    await click("Knee 1");
    expect(button("Knee 1")!.getAttribute("aria-expanded")).toBe("true");
    expect(body()).toContain("Knee / hip right now");
    expect(body()).not.toContain("Supported row");
    expect([...document.querySelectorAll(".check-scale [aria-checked=true]")].map((b) => b.textContent)).toEqual(["1"]);
    await click("Feeling off");
    await click("Build");
    await until(() => body().includes("Supported row"), "the rebuilt session");
    expect(builds(calls).slice(1).map((c) => c.body)).toEqual([{ checks: { "p-x": { pre: 1, feelingOff: true } } }]);
    expect(body()).toContain("Knee 1 · off");
    expect(body()).not.toContain("right now");
  });

  it("the reading is plain text where nothing can be rebuilt: a started session, a day gone", async () => {
    mount(session({ contentState: "started", locked: true }), { w: slot({ contentState: "started" }) });
    await until(() => body().includes("Supported row"), "the moves");
    expect(body()).toContain("Knee 1");
    expect(button("Knee 1")).toBeUndefined();
  });

  it("answered already (the Today chip): opening builds with what the day holds, without asking", async () => {
    const { calls } = mount(session({ contentState: "outline", build: null, view: null }), { afterBuild: () => session() });
    await until(() => body().includes("Supported row"), "the built session");
    expect(body()).not.toContain("right now");
    expect(builds(calls).map((c) => c.body)).toEqual([{}]);
  });
});

// ── Built ──────────────────────────────────────────────────────────────────

describe("a built session", () => {
  it("chips, one reason line, the moves by block with format, dose, ↑ and New; the reading on the meta line", async () => {
    mount(session());
    await until(() => body().includes("Supported row"), "the moves");
    const chips = [...document.querySelectorAll(".session-chips button")].map((b) => b.textContent?.replace(/\s+/g, " ").trim());
    expect(chips).toEqual(["Build ▾", "Hips & posture ▾", "30 min ▾", "Home ▾"]);
    expect(body()).toContain("Knee calm (1) · 3 sessions in the last 7 days.");
    expect(body()).toContain("Monday, October 5 at 7 PM · Knee 1");
    const heads = [...document.querySelectorAll(".session-block-head")].map((h) => h.textContent?.replace(/\s+/g, " ").trim());
    expect(heads).toEqual(["Arrive", "Prep · Flow", "Core · Superset", "Knee care", "Cool-down · Flow"]);
    const rows = [...document.querySelectorAll(".session-move")].map((r) => r.textContent?.replace(/\s+/g, " ").trim());
    expect(rows).toContain("A Goblet squat 3 × 6 @ 30 lb ↑");
    expect(rows).toContain("B Supported row New 3 × 10 @ 20 lb each side");
    expect(rows).toContain("Supine twist 45 s each side");
  });

  it("⇄ only where the slot has alternatives", async () => {
    mount(session());
    await until(() => body().includes("Supported row"), "the moves");
    expect(button("Swap Goblet squat")).toBeTruthy();
    expect(button("Swap Supported row")).toBeUndefined();
    expect(button("How to do Supported row")).toBeTruthy();
  });

  it("the mode chip opens a short picker of the program's modes; picking one rebuilds", async () => {
    const { calls } = mount(session());
    await until(() => body().includes("Supported row"), "the moves");
    await click("Build ▾");
    expect([...document.querySelectorAll(".choice-list button")].map((b) => b.textContent)).toEqual(["Recovery", "Consistent", "Build"]);
    await click("Recovery");
    await until(() => builds(calls).length === 2, "the rebuild");
    expect(builds(calls)[1]!.body).toEqual({ overrides: { mode: "recovery" } });
  });

  it("the theme picker offers the themes the session's mode can take; time and place rebuild too", async () => {
    const { calls } = mount(session({ view: { ...session().view!, mode: "recovery" } }));
    await until(() => body().includes("Supported row"), "the moves");
    await click("Hips & posture ▾");
    expect([...document.querySelectorAll(".choice-list button")].map((b) => b.textContent)).toEqual(["Desk unwind"]);
    await click("Desk unwind");
    await click("30 min ▾");
    await click("45 min");
    await click("Home ▾");
    await click("Gym");
    await until(() => builds(calls).length === 4, "three rebuilds");
    expect(builds(calls).slice(1).map((c) => c.body)).toEqual([
      { overrides: { theme: "deskUnwind" } },
      { overrides: { minutes: 45 } },
      { overrides: { locationId: "gym" } },
    ]);
  });

  it("⇄ lists the alternatives with their reasons; Use rebuilds with the swap; no 'Don't show again' before 2c", async () => {
    const { calls } = mount(session());
    await until(() => body().includes("Supported row"), "the moves");
    await click("Swap Goblet squat");
    expect(body()).toContain("Goblet box squat");
    expect(body()).toContain("Same weight · Hips: 5 days since trained");
    expect(body()).not.toContain("Don't show again");
    // A full-size button, 44px tall (styles.css `.choice-move > .btn`), as on the player's ⇄ sheet (audit 2b-B I-1).
    const uses = [...document.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === "Use");
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect([...u.classList]).toEqual(["btn"]);
    await click("Use");
    await until(() => builds(calls).length === 2, "the rebuild");
    expect(builds(calls)[1]!.body).toEqual({ swaps: { "core:0": { from: "goblet", to: "boxSquat" } } });
  });

  it("ⓘ opens the how-to: dose, why, summary, setup, steps, cues, the profile's note, easier/harder, last time — no rating controls yet", async () => {
    mount(session());
    await until(() => body().includes("Supported row"), "the moves");
    await click("How to do Goblet squat");
    const how = document.querySelector(".howto")!.textContent!.replace(/\s+/g, " ");
    expect(how).toContain("3 × 5–8 · rest 75 s · kettlebell");
    expect(how).toContain("Core lift · block 2 · week 3 of 5");
    expect(how).toContain("Hold the weight at your chest and sit down between your heels.");
    expect(how).toContain("Feet a little wider than hips.");
    expect(how).toContain("Breathe in and sit.");
    expect(how).toContain("Knees track over toes · Weight pulls the shoulders forward · In on the way down");
    expect(how).toContain("Knee");
    expect(how).toContain("Keep the knee soft at the bottom.");
    expect(how).toContain("Easier · Goblet box squat");
    expect(how).toContain("Harder · Front rack squat");
    expect(how).toContain("Last time · Sep 28");
    expect(how).toContain("25 lb × 8 · 25 lb × 8");
    for (const word of ["👍", "👎", "Not for me", "Pin"]) expect(how).not.toContain(word);
  });
});

// ── Start, and the days around today ────────────────────────────────────────

describe("the blocks' order on the sheet", () => {
  it("follows the order the player plays them: a jumping day's jumps (accessory) before the core lifts", () => {
    const steps = (...blocks: string[]) => ({ steps: blocks.map((block) => ({ block })) });
    expect(blocksInPlayOrder(steps("arrive", "prep", "core", "accessory", "care", "cooldown"))).toEqual(["arrive", "prep", "core", "accessory", "care", "cooldown"]);
    expect(blocksInPlayOrder(steps("arrive", "prep", "prep", "accessory", "core", "core", "care", "cooldown"))).toEqual(["arrive", "prep", "accessory", "core", "care", "cooldown"]);
    expect(blocksInPlayOrder(steps("arrive", "cooldown"))).toEqual(["arrive", "cooldown", "prep", "core", "accessory", "care"]);
  });

  it("a block of jumps reads \"Jumps\" whatever block it plays as; any other block reads its own name", () => {
    const jump = { contraction: ["plyometric"] as const };
    const row = { contraction: ["isotonic"] as const };
    expect(blockLabel("accessory", [jump, jump])).toBe("Jumps");
    expect(blockLabel("accessory", [row, row])).toBe("Accessory");
    expect(blockLabel("accessory", [jump, row])).toBe("Accessory");
    expect(blockLabel("accessory", [])).toBe("Accessory");
    // A document's jumps built before a power part played as the accessory block (final review I1) still read "Jumps".
    expect(blockLabel("core", [jump])).toBe("Jumps");
    expect(blockLabel("core", [row])).toBe("Core");
    expect(blockLabel("prep", [undefined])).toBe("Prep");
  });

  it("a hand-picked jumping day the profile emptied says why on the reason line; a proposed theme's reasons stay off it", () => {
    const why = "Jumps need a calm jaw (2 or less) — you're at 4.";
    const base = { modeReasons: ["Jaw calm (1)."], theme: { id: "plyoIntro" }, proposedTheme: { id: "hipsPosture" } };
    expect(reasonLine({ ...base, themeReasons: [why] })).toBe(`Jaw calm (1). ${why}`);
    expect(reasonLine({ ...base, themeReasons: [] })).toBe("Jaw calm (1).");
    expect(reasonLine({ ...base, theme: { id: "hipsPosture" }, themeReasons: ["Catches up on hips."] })).toBe("Jaw calm (1).");
  });

  it("the sheet shows that line", async () => {
    const why = "Jumps need a calm jaw (2 or less) — you're at 4.";
    const s = session();
    mount({ ...s, view: { ...s.view!, theme: { id: "plyoIntro", name: "Jumps and landings" }, themeReasons: [why] } });
    await until(() => body().includes(why), "the held-back line");
  });
});

describe("Start", () => {
  it("is hidden until the player ships", async () => {
    mount(session());
    await until(() => body().includes("Supported row"), "the moves");
    expect(button(/^Start/)).toBeUndefined();
  });

  it("with the player: Start · 30 min locks the session and goes to the player", async () => {
    features.player = true;
    vi.stubGlobal("indexedDB", new IDBFactory());
    const { calls } = mount(session());
    await until(() => body().includes("Supported row"), "the moves");
    await click("Start · 30 min");
    await until(() => body().includes("the player"), "the player route");
    const start = calls.find((c) => c.path.endsWith("/start") && c.method === "POST");
    expect(start?.body).toEqual({ buildId: session().build!.buildId });
  });

  it("with the player: Start leaves the locked build, its name and the profiles on the device for the player (2b-R1)", async () => {
    features.player = true;
    vi.stubGlobal("indexedDB", new IDBFactory());
    mount(session());
    await until(() => body().includes("Supported row"), "the moves");
    await click("Start · 30 min");
    await until(() => body().includes("the player"), "the player route");
    const db = await offlineDb();
    const stored = await loadBuild(db, SLOT);
    expect(stored?.build.buildId).toBe(session().build!.buildId);
    expect(await loadExtras(db, SLOT)).toMatchObject({ title: "Garden program", profiles: session().profiles });
  });

  it("with the player: Start brings the review's basis in the same tap, before the player opens (ruling 2b-R10)", async () => {
    features.player = true;
    vi.stubGlobal("indexedDB", new IDBFactory());
    const basis = {
      workoutId: SLOT,
      buildId: session().build!.buildId,
      records: { weeklyGoal: 4, awarded: [], bests: {}, weekCounts: {}, weekStreaks: {}, weekFamilies: {}, calm: {}, count: 3, topBlock: 1, heaviestBellKg: null },
      graduation: { block: null, sessions: [], unit: "lb" },
      prefs: { ratings: {}, excluded: [] },
      exercises: {},
    } as unknown as ReviewBasisDto;
    const { calls } = mount(session(), { basis });
    await until(() => body().includes("Supported row"), "the moves");
    await click("Start · 30 min");
    await until(() => body().includes("the player"), "the player route");
    // Already on the device when the player opens: a network gone right after Start still leaves the review its records.
    expect(await loadBasis(await offlineDb(), SLOT)).toEqual(basis);
    const order = calls.map((c) => c.path.split("/").pop());
    expect(order.indexOf("review-basis")).toBeGreaterThan(order.indexOf("start"));
  });

  it("with the player: a basis slow to come never holds Start up for long — the player opens, and fetches it itself", async () => {
    features.player = true;
    vi.stubGlobal("indexedDB", new IDBFactory());
    mount(session(), { basis: "hang" });
    await until(() => body().includes("Supported row"), "the moves");
    const at = performance.now();
    await click("Start · 30 min");
    for (let i = 0; i < 600 && !body().includes("the player"); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 5));
      });
    }
    expect(body()).toContain("the player");
    expect(performance.now() - at).toBeLessThan(3_000);
  });

  it("with the player: when the device can't keep the session, the sheet says so and Continue goes on (audit 2b-B I-2)", async () => {
    features.player = true;
    vi.stubGlobal("indexedDB", new IDBFactory());
    const db = await offlineDb();
    // The storage is full (or the database gone): what Start leaves on the device can't be written.
    const put = vi.spyOn(db, "put").mockRejectedValue(new DOMException("The quota has been exceeded.", "QuotaExceededError"));
    try {
      const { calls } = mount(session());
      await until(() => body().includes("Supported row"), "the moves");
      await click("Start · 30 min");
      await until(() => body().includes("isn't being kept on this device"), "the warning");
      expect(body()).not.toContain("the player");
      expect(calls.filter((c) => c.path.endsWith("/start"))).toHaveLength(1);
      await click("Continue");
      await until(() => body().includes("the player"), "the player route");
    } finally {
      put.mockRestore();
    }
  });

  it("with the player: a stale build is replaced by the fresh one, and Start names it", async () => {
    features.player = true;
    const first = session();
    const fresh: SessionDto = {
      ...first,
      build: { ...first.build!, buildId: "b-fresh", version: first.build!.version + 1 },
      view: { ...first.view!, minutes: 25 },
    };
    const { calls } = mount(first, { stale: fresh });
    await until(() => body().includes("Supported row"), "the moves");
    await click("Start · 30 min");
    await until(() => !!button("Start · 25 min"), "the fresh build's Start");
    expect(body()).not.toContain("the player");
    await click("Start · 25 min");
    await until(() => body().includes("the player"), "the player route");
    expect(calls.filter((c) => c.path.endsWith("/start")).map((c) => c.body)).toEqual([
      { buildId: first.build!.buildId },
      { buildId: "b-fresh" },
    ]);
  });
});

describe("a day ahead, a day gone, a started session", () => {
  it("a day ahead: no pre-check, a preview build, no Start even with the player", async () => {
    features.player = true;
    const tomorrow = "2026-10-06";
    const { calls } = mount(session({ date: tomorrow, contentState: "outline", checks: {}, build: null, view: null }), {
      w: slot({ effectiveDate: tomorrow, contentState: "outline" }),
      afterBuild: () => session({ date: tomorrow, contentState: "outline", checks: {} }),
    });
    await until(() => body().includes("Supported row"), "the preview");
    expect(body()).not.toContain("right now");
    expect(builds(calls).map((c) => c.body)).toEqual([{}]);
    expect(button(/^Start/)).toBeUndefined();
  });

  it("a day ahead, its provisional copy on the watch (the watch mirrors the plan §3.2): the status line says so — still no pre-check, no Start", async () => {
    features.player = true;
    const tomorrow = "2026-10-06";
    const ahead = session({ date: tomorrow, contentState: "outline", checks: {}, watch: { state: "on_watch" } });
    mount(session({ date: tomorrow, contentState: "outline", checks: {}, build: null, view: null, watch: { state: "on_watch" } }), {
      w: slot({ effectiveDate: tomorrow, contentState: "outline" }),
      afterBuild: () => ahead,
    });
    await until(() => body().includes("Supported row"), "the preview");
    expect(document.querySelector('.sheet-foot [role="status"]')!.textContent).toBe("On your watch");
    expect(button("What's on your watch")).toBeTruthy();
    expect(body()).not.toContain("right now");
    expect(button(/^Start/)).toBeUndefined();
  });

  it("a day gone: Move to today, and nothing is built", async () => {
    const { calls } = mount(session({ date: "2026-10-03", contentState: "outline", checks: {}, build: null, view: null }), {
      w: slot({ effectiveDate: "2026-10-03", contentState: "outline" }),
    });
    await until(() => !!button("Move to today"), "the move offer");
    // A static line, never a spinner for a build that will never start (audit 2a-UI I2, M11b).
    await until(() => !document.querySelector("[role=status]"), "the session loaded");
    expect(document.querySelector(".spinner")).toBeNull();
    expect(body()).toContain("Nothing was built for this day");
    expect(builds(calls)).toHaveLength(0);
    await click("Move to today");
    await until(() => calls.some((c) => c.path.endsWith("/move")), "the move");
    expect(calls.find((c) => c.path.endsWith("/move"))!.body).toEqual({ toDate: TODAY, toTime: "19:00" });
  });

  describe("a session the watch completed (auto-matched: `completed`, still an outline or built)", () => {
    const WORDS = "This session is done, so it stays as it is on your plan.";
    const done = (over: Partial<SessionDto> = {}) => session({ contentState: "outline", build: null, view: null, checks: {}, profiles: [], completionState: "completed", course: { markDone: null, held: null }, ...over });

    it("on its day, and on a day gone: no Move, no Skip, no Move to today", async () => {
      for (const date of [TODAY, "2026-10-03"]) {
        mount(done({ date }), { w: slot({ effectiveDate: date, completionState: "completed" }), afterBuild: () => done({ date }) });
        await until(() => !!document.querySelector(".session-status .pill"), "the pill");
        await settle();
        expect(button("Move")).toBeUndefined();
        expect(button("Skip")).toBeUndefined();
        expect(button("Move to today")).toBeUndefined();
        act(() => root?.unmount());
        host?.remove();
      }
    });

    it("a session not done keeps all three", async () => {
      mount(session({ date: "2026-10-03", contentState: "outline", checks: {}, build: null, view: null }), { w: slot({ effectiveDate: "2026-10-03", contentState: "outline" }) });
      await until(() => !!button("Move to today") && !!button("Move"), "the offers");
      expect(button("Skip")).toBeTruthy();
    });

    it("a stale sheet's Skip, refused: the server's words stay on the sheet, and it reads the session again", async () => {
      const { calls } = mount(session(), {
        route: (c, set) => {
          if (c.path.endsWith("/skip")) {
            set(done());
            return new Response(JSON.stringify({ error: "session_completed", why: WORDS }), { status: 409, headers: { "Content-Type": "application/json" } });
          }
          return undefined;
        },
      });
      await until(() => !!button("Skip"), "Skip");
      await click("Skip");
      await until(() => body().includes(WORDS), "the refusal's words");
      await until(() => !button("Skip"), "the sheet read again");
      expect(calls.filter((c) => c.path === `/api/sessions/${SLOT}` && c.method === "GET").length).toBeGreaterThan(1);
    });

    it("two refusals in a row: the sheet says the latest, not the first", async () => {
      const first = "This session was started and may still be running on another device, so it stays as it is.";
      const second = "This session is done, so it stays as it is on your plan.";
      mount(session({ date: "2026-10-03", contentState: "outline", checks: {}, build: null, view: null }), {
        w: slot({ effectiveDate: "2026-10-03", contentState: "outline" }),
        route: (c) =>
          c.path.endsWith("/move")
            ? new Response(JSON.stringify({ error: "session_under_way", why: first }), { status: 409, headers: { "Content-Type": "application/json" } })
            : c.path.endsWith("/skip")
              ? new Response(JSON.stringify({ error: "session_completed", why: second }), { status: 409, headers: { "Content-Type": "application/json" } })
              : undefined,
      });
      // The Skip refused first, then Move to today: the newer one is what the athlete just pressed.
      await until(() => !!button("Skip"), "Skip");
      await click("Skip");
      await until(() => body().includes(second), "the first refusal");
      await until(() => !!button("Move to today"), "the move offer");
      await click("Move to today");
      await until(() => body().includes(first), "the second refusal");
      expect(body()).not.toContain(second);
    });

    it("a refusal, then a newer press on its way and then through: the old words go, and no stand-in line shows at any point", async () => {
      const under = "This session was started and may still be running on another device, so it stays as it is.";
      let release: (r: Response) => void = () => undefined;
      mount(session({ date: "2026-10-03", contentState: "outline", checks: {}, build: null, view: null }), {
        w: slot({ effectiveDate: "2026-10-03", contentState: "outline" }),
        route: (c) =>
          c.path.endsWith("/skip")
            ? new Response(JSON.stringify({ error: "session_under_way", why: under }), { status: 409, headers: { "Content-Type": "application/json" } })
            : c.path.endsWith("/move")
              ? (new Promise<Response>((r) => (release = r)) as unknown as Response)
              : undefined,
      });
      await until(() => !!button("Skip"), "Skip");
      await click("Skip");
      await until(() => body().includes(under), "the skip's refusal");
      await until(() => !!button("Move to today"), "the move offer");
      await click("Move to today");
      await settle();
      // The move is on its way: the skip's refusal is not what was pressed last, and nothing stands in for an error — no
      // alert at all, not even an empty one (M-5).
      expect(body()).not.toContain(under);
      expect(body()).not.toContain("Couldn't change it");
      expect(document.querySelectorAll(".session-refused[role=alert]")).toHaveLength(0);
      await act(async () => release(new Response(JSON.stringify({ workoutId: SLOT, corosSyncState: "calendar_only" }), { status: 200, headers: { "Content-Type": "application/json" } })));
      await settle();
      expect(body()).not.toContain(under);
      expect(body()).not.toContain("Couldn't change it");
      expect(document.querySelectorAll(".session-refused[role=alert]")).toHaveLength(0);
    });

    it("a stale sheet's Move to today, refused while it is under way: the server's words", async () => {
      const under = "This session was started and may still be running on another device, so it stays as it is.";
      mount(session({ date: "2026-10-03", contentState: "outline", checks: {}, build: null, view: null }), {
        w: slot({ effectiveDate: "2026-10-03", contentState: "outline" }),
        route: (c) => (c.path.endsWith("/move") ? new Response(JSON.stringify({ error: "session_under_way", why: under }), { status: 409, headers: { "Content-Type": "application/json" } }) : undefined),
      });
      await until(() => !!button("Move to today"), "the move offer");
      await click("Move to today");
      await until(() => body().includes(under), "the refusal's words");
    });
  });

  it("a day gone that was built on its day: that build, read-only, with Move to today", async () => {
    const gone = "2026-10-03";
    const { calls } = mount(session({ date: gone, build: { ...session().build!, date: gone } }), { w: slot({ effectiveDate: gone }) });
    await until(() => body().includes("Supported row"), "the day's build");
    expect(document.querySelectorAll(".session-chips button")).toHaveLength(0);
    expect(button("Swap Goblet squat")).toBeUndefined();
    expect(button("Move to today")).toBeTruthy();
    expect(builds(calls)).toHaveLength(0);
  });

  it("started yesterday: Continue stays while its save would be taken; the day before, not (ruling 2b-R16)", async () => {
    features.player = true;
    const yesterday = "2026-10-04";
    const startedOn = (date: string) =>
      session({ date, contentState: "started", locked: true, build: { ...session().build!, date } });
    mount(startedOn(yesterday), { w: slot({ effectiveDate: yesterday, contentState: "started" }) });
    await until(() => body().includes("Supported row"), "the moves");
    expect(button("Continue")).toBeTruthy();
    expect(button("Move to today")).toBeUndefined();
    await click("Continue");
    await until(() => body().includes("the player"), "the player route");
    act(() => root?.unmount());
    host?.remove();
    const older = "2026-10-03";
    mount(startedOn(older), { w: slot({ effectiveDate: older, contentState: "started" }) });
    await until(() => body().includes("Supported row"), "the moves");
    expect(button("Continue")).toBeUndefined();
  });

  it("done on the server, in progress on this device (saved on another device, ruling 2b-R18): no Continue — this copy is offered for Discard only", async () => {
    features.player = true;
    vi.stubGlobal("indexedDB", new IDBFactory());
    const db = await offlineDb();
    await saveBuild(db, { workoutId: SLOT, build: session().build, view: session().view } as unknown as SessionDto);
    await writeLive(db, newLiveSession({ workoutId: SLOT, buildId: session().build!.buildId, recorder: {} }));
    const { calls } = mount(session({ contentState: "done", locked: true }), { w: slot({ contentState: "done" }) });
    await until(() => body().includes("Saved on another device"), "the device's copy");
    expect(button("Continue")).toBeUndefined();
    await click("Discard this device's copy");
    await until(() => !!button("Discard this copy"), "the question");
    await click("Discard this copy");
    await until(() => !body().includes("Saved on another device"), "the copy gone");
    expect(await readLive(db, SLOT)).toBeUndefined();
    expect(await loadBuild(db, SLOT)).toBeUndefined();
    // The server's slot is left as it is: nothing but reads.
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("done, and nothing of it on this device: nothing to offer", async () => {
    features.player = true;
    vi.stubGlobal("indexedDB", new IDBFactory());
    mount(session({ contentState: "done", locked: true }), { w: slot({ contentState: "done", completionState: "completed" }) });
    await until(() => body().includes("Supported row"), "the moves");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(body()).not.toContain("Saved on another device");
    expect(button("Continue")).toBeUndefined();
  });

  it("started: read-only — no swaps, no pickers, nothing built; Continue only with the player", async () => {
    const started = session({ contentState: "started", locked: true });
    const { calls } = mount(started, { w: slot({ contentState: "started" }) });
    await until(() => body().includes("Supported row"), "the moves");
    expect(button("Swap Goblet squat")).toBeUndefined();
    expect(document.querySelectorAll(".session-chips button")).toHaveLength(0);
    expect(builds(calls)).toHaveLength(0);
    expect(button("Continue")).toBeUndefined();
    expect(button("How to do Goblet squat")).toBeTruthy();
  });
});

describe("pins from the 2a UI re-review (U3, U5, U7, U8)", () => {
  it("U3: a started session's when-line shows the reading it was built with, not a later one", async () => {
    const started = session({
      contentState: "started",
      locked: true,
      checks: { "p-x": { pre: 5, feelingOff: true } },
      build: { ...session().build!, params: { ...session().build!.params, checks: { "p-x": { pre: 1, feelingOff: false } } } },
    });
    mount(started, { w: slot({ contentState: "started" }) });
    await until(() => body().includes("Supported row"), "the moves");
    expect(body()).toContain("Knee 1");
    expect(body()).not.toContain("Knee 5");
  });

  it("U5: a build that adopts the stored one (same build, the row now built) refreshes Today and Plan", async () => {
    const { calls } = mount(session({ contentState: "outline" }), { afterBuild: () => session({ contentState: "built" }) });
    await until(() => builds(calls).length === 1, "the build");
    await until(() => calls.filter((c) => c.path === "/api/programs").length === 2, "the program card refetched");
  });

  it("U5: a build that changes nothing refreshes nothing", async () => {
    const { calls } = mount(session(), { afterBuild: () => session() });
    await until(() => builds(calls).length === 1, "the build");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(calls.filter((c) => c.path === "/api/programs")).toHaveLength(1);
  });

  it("U7: after Build, focus stays in the sheet — on the reading", async () => {
    const { calls } = mount(session({ checks: {}, contentState: "outline", build: null, view: null }), { afterBuild: () => session() });
    await until(() => body().includes("right now"), "the pre-check");
    await act(async () => {
      document.querySelector<HTMLButtonElement>(".check-scale [role=radio]")!.click();
    });
    await click("Build");
    await until(() => builds(calls).length === 1 && body().includes("Supported row"), "the build");
    await until(() => document.activeElement?.classList.contains("session-reading") === true, "focus on the reading");
  });

  it("U8 (S3): a skipped session's reading is plain text — nothing there can be rebuilt", async () => {
    mount(session(), { w: slot({ completionState: "skipped" }) });
    await until(() => body().includes("Supported row"), "the moves");
    expect(body()).toContain("Knee 1");
    expect(button("Knee 1")).toBeUndefined();
  });

  it("U8 (S8b): reopening the pre-check from the reading fills in Feeling off as it stands", async () => {
    mount(session({ checks: { "p-x": { pre: 1, feelingOff: true } } }));
    await until(() => body().includes("Supported row"), "the moves");
    await click("Knee 1 · off");
    expect(button("Feeling off")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("U8 (S15): Un-skip refreshes Today and Plan", async () => {
    const { calls } = mount(session({ contentState: "outline", checks: {}, build: null, view: null }), {
      w: slot({ contentState: "outline", completionState: "skipped" }),
    });
    await until(() => body().includes("Skipped"), "the skipped session");
    const before = calls.filter((c) => c.path === "/api/programs").length;
    await click("Un-skip");
    await until(() => calls.filter((c) => c.path === "/api/programs").length > before, "the program card refetched");
  });
});

describe("a skipped session (ruling 2a-R15)", () => {
  it("shows Skipped and Un-skip: no pre-check, nothing built on open, no Skip or Move", async () => {
    const { calls } = mount(session({ contentState: "outline", checks: {}, build: null, view: null }), {
      w: slot({ contentState: "outline", completionState: "skipped" }),
    });
    await until(() => body().includes("Skipped"), "the skipped session");
    expect(button("Un-skip")).toBeTruthy();
    expect(body()).not.toContain("right now");
    expect(document.querySelector(".spinner")).toBeNull();
    expect(button("Skip")).toBeUndefined();
    expect(button("Move")).toBeUndefined();
    expect(builds(calls)).toHaveLength(0);
    await click("Un-skip");
    await until(() => calls.some((c) => c.path.endsWith("/unskip")), "the un-skip");
    expect(calls.find((c) => c.path.endsWith("/unskip"))).toMatchObject({ method: "POST", path: `/api/plan/workouts/${SLOT}/unskip` });
    expect(builds(calls)).toHaveLength(0);
  });

  it("built before it was skipped: the build is shown read-only, never rebuilt", async () => {
    features.player = true;
    const { calls } = mount(session(), { w: slot({ completionState: "skipped" }) });
    await until(() => body().includes("Supported row"), "the moves");
    expect(document.querySelectorAll(".session-chips button")).toHaveLength(0);
    expect(button("Swap Goblet squat")).toBeUndefined();
    expect(button(/^Start/)).toBeUndefined();
    expect(button("Un-skip")).toBeTruthy();
    expect(builds(calls)).toHaveLength(0);
  });
});

describe("the sheet's edges (audit 2a-UI M6, M7)", () => {
  it("no pinned foot when there is nothing to do: while loading, and on a started session without the player", async () => {
    mount(session({ contentState: "started", locked: true }), { w: slot({ contentState: "started" }) });
    expect(body()).toContain("Loading the session");
    expect(document.querySelector(".sheet-foot")).toBeNull();
    await until(() => body().includes("Supported row"), "the moves");
    expect(document.querySelector(".sheet-foot")).toBeNull();
  });

  it("a session gone from the plan (404) says so; any other failure says it couldn't load", async () => {
    mount(session(), { getStatus: 404 });
    await until(() => !body().includes("Loading the session"), "the answer");
    expect(body()).toContain("This session is no longer in the plan");
    act(() => root?.unmount());
    host?.remove();
    mount(session(), { getStatus: 500 });
    await until(() => !body().includes("Loading the session"), "the answer");
    expect(body()).not.toContain("no longer in the plan");
    expect(body()).toContain("Couldn't load this session");
  });
});

describe("WorkoutDetail branches on origin", () => {
  it("a program slot opens the session sheet, titled by its program", async () => {
    const { calls } = mount(session(), { detail: true });
    await until(() => body().includes("Supported row"), "the session sheet");
    expect(document.querySelector("[role=dialog] h2")?.textContent).toBe("Garden program");
    expect(calls.some((c) => c.path === `/api/sessions/${SLOT}`)).toBe(true);
    expect(calls.some((c) => c.path === `/api/plan/workouts/${SLOT}`)).toBe(false);
  });

  it("a Studio workout, and a template's, open the session sheet too (the server's app-authored rule; Stage 2)", async () => {
    for (const origin of ["studio", "template"]) {
      if (root) act(() => root!.unmount());
      host?.remove();
      const { calls } = mount(session(), { detail: true, w: slot({ origin, programId: "studio-u1" }) });
      await until(() => body().includes("Supported row"), `the session sheet (${origin})`);
      expect(calls.some((c) => c.path === `/api/sessions/${SLOT}`), origin).toBe(true);
      expect(calls.some((c) => c.path === `/api/plan/workouts/${SLOT}`), origin).toBe(false);
    }
  });

  it("a NULL-origin coach session with a document opens the watch-shaped sheet, which offers Edit in Studio; a programme session's sheet does not", async () => {
    const coach = slot({ id: "cw-1", title: "Coach lift", origin: null, contentState: null, programId: null, hasDoc: true } as Partial<WorkoutDto>);
    mount(session(), { detail: true, w: coach });
    await until(() => body().includes("Coach lift"), "the workout sheet");
    expect(button("Edit in Studio")?.getAttribute("href")).toBe("/studio/build/workout/cw-1");
    act(() => root?.unmount());
    host?.remove();
    mount(session(), { detail: true });
    await until(() => body().includes("Supported row"), "the session sheet");
    expect(button("Edit in Studio")).toBeUndefined();
  });

  it("a run keeps the workout sheet", async () => {
    const run = slot({ id: "run-1", title: "Threshold 5x5", category: "quality", sport: "run", origin: null, contentState: null, programId: null });
    const { calls } = mount(session(), { detail: true, w: run });
    await until(() => body().includes("Threshold 5x5"), "the workout sheet");
    expect(calls.some((c) => c.path.startsWith("/api/sessions/"))).toBe(false);
  });

  it("a run done on its day, its copy since re-dated on COROS: the day stayed, and no line says an update is on its way (JOINT Fix 6)", async () => {
    const done = slot({ id: "run-1", title: "Threshold 5x5", category: "quality", sport: "run", origin: null, contentState: null, programId: null, completionState: "completed", lastVerifiedCorosDate: "2026-10-09", corosSyncState: "synced" });
    mount(session(), { detail: true, w: done });
    await until(() => body().includes("Threshold 5x5"), "the workout sheet");
    expect(body()).not.toContain("COROS still shows");
    expect(body()).not.toContain("the update is on its way");
  });

  it("a stale workout sheet's Skip it, refused: the server's words on the sheet", async () => {
    const words = "This session is done, so it stays as it is on your plan.";
    const asking = slot({ id: "run-1", title: "Threshold 5x5", category: "quality", sport: "run", origin: null, contentState: null, programId: null, completionState: "unresolved", effectiveDate: "2026-10-02" });
    mount(session(), {
      detail: true,
      w: asking,
      route: (c) => (c.path.endsWith("/skip") ? new Response(JSON.stringify({ error: "session_completed", why: words }), { status: 409, headers: { "Content-Type": "application/json" } }) : undefined),
    });
    await until(() => !!button("Skip it"), "Skip it");
    await click("Skip it");
    await until(() => body().includes(words), "the refusal's words");
  });

  it("a stale workout sheet's Remove, refused: the server's words in the dialog", async () => {
    const words = "This session is done, so it stays as it is on your plan.";
    const run = slot({ id: "run-1", title: "Threshold 5x5", category: "quality", sport: "run", origin: null, contentState: null, programId: null });
    mount(session(), {
      detail: true,
      w: run,
      route: (c) => (c.path.endsWith("/remove") ? new Response(JSON.stringify({ error: "session_completed", why: words }), { status: 409, headers: { "Content-Type": "application/json" } }) : undefined),
    });
    await until(() => !!button("Remove from plan"), "Remove from plan");
    await click("Remove from plan");
    // The confirm's own button (the sheet's foot has one of the same name).
    const confirm = () => document.querySelector<HTMLElement>("button.btn-danger");
    await until(() => !!confirm(), "the confirm");
    await act(async () => confirm()!.click());
    await until(() => body().includes(words), "the refusal's words");
  });

  it("a run done on its day, its COROS copy re-dated since, as the server sends it now (corosSyncView `synced`): no pill, no line", async () => {
    const done = slot({ id: "run-1", title: "Threshold 5x5", category: "quality", sport: "run", origin: null, contentState: null, programId: null, completionState: "completed", lastVerifiedCorosDate: "2026-10-09", corosSyncState: "synced", corosSyncView: "synced" } as Partial<WorkoutDto>);
    mount(session(), { detail: true, w: done });
    await until(() => body().includes("Threshold 5x5"), "the workout sheet");
    expect(body()).not.toContain("Not synced to COROS");
    expect(body()).not.toContain("still has this on");
  });

  it("a run still to come whose day disagrees with COROS keeps its line", async () => {
    const open = slot({ id: "run-1", title: "Threshold 5x5", category: "quality", sport: "run", origin: null, contentState: null, programId: null, lastVerifiedCorosDate: "2026-10-09", corosSyncState: "calendar_only" });
    mount(session(), { detail: true, w: open });
    await until(() => body().includes("Threshold 5x5"), "the workout sheet");
    expect(body()).toContain("Your COROS watch still has this on");
  });
});

// ── A one-off says so (training lines §3.4, 2026-10-20) ─────────────────────

describe("a one-off's sheet says One-off where a programme session names its programme", () => {
  const run = (planId: string) =>
    slot({ id: "run-1", title: "Easy 40", category: "easy", sport: "run", origin: null, contentState: null, programId: null, planId });
  /** The workout sheet's kind line: the word beside the category dot. */
  const kindLine = () => (document.querySelector("[role=dialog] .category-dot")?.nextElementSibling?.textContent ?? "").replace(/\s+/g, " ").trim();

  it("a coach one-off (its plan is a one-off bucket) opens the workout sheet, which says One-off", async () => {
    mount(session(), { detail: true, w: run("adhoc-run-u1") });
    await until(() => body().includes("Easy 40"), "the workout sheet");
    expect(kindLine()).toBe("Easy · One-off");
  });

  it("a session of a plan says its kind and nothing more: no One-off", async () => {
    mount(session(), { detail: true, w: run("cp-base-1") });
    await until(() => body().includes("Easy 40"), "the workout sheet");
    expect(kindLine()).toBe("Easy");
    expect(body()).not.toContain("One-off");
  });

  it("a Studio-bucket session is a one-off too: the Studio's bucket is no plan (plans with a purpose §3.3)", async () => {
    mount(session(), { w: slot({ origin: "studio", programId: "studio-u1", planId: "studio-u1" }) });
    await until(() => body().includes("Supported row"), "the session sheet");
    expect(document.querySelector(".session-when")?.textContent).toContain("One-off");
  });

  it("a Studio workout's sheet says One-off where the workout sheet is the one that opens", async () => {
    mount(session(), { detail: true, w: run("studio-u1") });
    await until(() => body().includes("Easy 40"), "the workout sheet");
    expect(kindLine()).toBe("Easy · One-off");
  });

  it("a programme session still names its programme, and is no one-off", async () => {
    mount(session(), { w: slot({ planId: "prog-p1" }) });
    await until(() => body().includes("Supported row"), "the session sheet");
    expect(document.querySelector("[role=dialog] h2")?.textContent).toBe("Garden program");
    expect(body()).not.toContain("One-off");
  });

  it("an app session filed as a one-off says so too", async () => {
    mount(session(), { w: slot({ planId: "adhoc-mobility-u1", programId: null }) });
    await until(() => body().includes("Supported row"), "the session sheet");
    expect(document.querySelector(".session-when")?.textContent).toContain("One-off");
  });
});

// ── The watch: a status, not buttons (the watch mirrors the plan §3.9) ─────────────────────────

describe("the watch line is a status (the watch mirrors the plan §3.9)", () => {
  const PREVIEW = {
    buildId: "b1",
    stamp: "Garden program — 2026-10-05",
    steps: [
      { name: "Goblet Squat", freeText: false, target: { kind: "reps", reps: 6 }, grams: 13608, load: { v: 30, u: "lb" }, overview: "Knees track over your toes.", restSeconds: 0 },
      { name: "Supported row", freeText: true, target: { kind: "reps", reps: 10 }, grams: 9072, load: { v: 20, u: "lb" }, overview: "left side", restSeconds: 75 },
    ],
    freeText: 1,
    refusal: null,
    digest: "d-first",
  };
  const answer = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  const watchCalls = (calls: Call[]) => calls.filter((c) => /watch/.test(c.path)).map((c) => `${c.method} ${c.path.replace(`/api/sessions/${SLOT}`, "…")}`);
  /** Nothing of the old buttons: no Send, no Take off, no Keep or Leave of the watch's version. */
  const OLD_BUTTONS = /Send to watch|Take off watch|Leave the watch|Keep the watch's version|Send this version|Send the new version/;
  const label = () => document.querySelector('.sheet-foot [role="status"]')?.textContent ?? null;

  /** The watch routes as the worker answers them: each write answers its state, the drain runs it, the GET shows it. */
  function watchRoutes(opts: { afterKeepOff?: SessionDto; afterPutOn?: SessionDto; afterRetry?: SessionDto; afterDrain?: SessionDto; keepOff?: () => Response | undefined } = {}) {
    return (c: Call, set: (next: SessionDto) => void): Response | undefined => {
      if (c.path === `/api/sessions/${SLOT}/watch-preview`) return answer(PREVIEW);
      if (c.path === `/api/sessions/${SLOT}/keep-off-watch`) {
        const own = opts.keepOff?.();
        if (own) return own;
        const next = opts.afterKeepOff ?? session({ watch: { state: "kept_off" } });
        set(next);
        return answer(next);
      }
      if (c.path === `/api/sessions/${SLOT}/put-on-watch`) {
        const next = opts.afterPutOn ?? session({ watch: { state: "updating" } });
        set(next);
        return answer(next);
      }
      if (c.path === `/api/sessions/${SLOT}/retry-watch`) {
        const next = opts.afterRetry ?? session({ watch: { state: "sending" } });
        set(next);
        return answer(next);
      }
      if (c.path === "/api/sessions/watch/drain") {
        if (opts.afterDrain) set(opts.afterDrain);
        return answer({ ran: true, pending: 0 });
      }
      return undefined;
    };
  }

  it("watch: null (the switch off): nothing about the watch", async () => {
    features.player = true;
    mount(session({ watch: null }));
    await until(() => body().includes("Supported row"), "the moves");
    expect(document.querySelector(".watch-state")).toBeNull();
    expect(button(OLD_BUTTONS)).toBeUndefined();
  });

  it("each state says itself, verbatim — and none offers Send, Take off, Keep or Leave", async () => {
    features.player = true;
    const cases: Array<[SessionDto["watch"], string]> = [
      [{ state: "on_watch" }, "On your watch"],
      [{ state: "updating" }, "Updating your watch…"],
      [{ state: "sending" }, "Sending to your watch…"],
      [{ state: "failed", retrying: true }, "Couldn't reach COROS — retrying"],
      // Nothing will queue it again (the sweep's own rules): never "retrying".
      [{ state: "failed", retrying: false }, "Couldn't reach COROS"],
      [{ state: "kept_off" }, "Kept off your watch"],
      [{ state: "closed_by_check" }, "Closed by today's check"],
      [{ state: "off_watch" }, "Not on your watch: removed in the COROS app"],
      [{ state: "unavailable", reason: "too_long" }, "Not on your watch: too long for the watch"],
      [{ state: "unavailable", reason: "writes_off" }, "Not on your watch: COROS updates are off in Settings"],
      [{ state: "unavailable", reason: "not_connected" }, "Not on your watch: COROS isn't connected"],
      [{ state: "unavailable", reason: "not_today" }, "Not on your watch: Run Garden sends it nearer the day"],
      [{ state: "unavailable", reason: "precheck" }, "Not on your watch: Run Garden sends it after today's check"],
    ];
    for (const [watch, words] of cases) {
      mount(session({ watch }));
      await until(() => label() === words, `"${words}"`);
      expect(button(OLD_BUTTONS)).toBeUndefined();
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it("each state's actions: Keep off on a copy on its way or on the watch; Retry and Keep off on a failed push; Put on when kept off; else none", async () => {
    features.player = true;
    const cases: Array<[SessionDto["watch"], string[]]> = [
      [{ state: "on_watch" }, ["What's on your watch", "Keep off my watch"]],
      [{ state: "updating" }, ["Keep off my watch"]],
      [{ state: "sending" }, ["Keep off my watch"]],
      [{ state: "failed" }, ["Retry", "Keep off my watch"]],
      [{ state: "failed", retrying: false }, ["Retry", "Keep off my watch"]],
      [{ state: "kept_off" }, ["Put on my watch"]],
      [{ state: "closed_by_check" }, []],
      [{ state: "unavailable", reason: "too_long" }, []],
      [{ state: "off_watch" }, []],
    ];
    for (const [watch, actions] of cases) {
      mount(session({ watch }), { route: (c) => (c.path === "/api/sessions/watch/drain" ? answer({ ran: false, pending: 0 }) : undefined) });
      await until(() => body().includes("Supported row") && !!label(), "the watch line");
      const row = document.querySelector(".sheet-foot .watch-state")!;
      expect([...row.querySelectorAll("button")].map((b) => b.textContent), JSON.stringify(watch)).toEqual(actions);
      // The session's own actions stay below it, whatever the watch says.
      expect([button("Start · 30 min"), button("Move"), button("Skip")].every(Boolean)).toBe(true);
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it("updating says the lag: an old copy's delete can wait for the hourly", async () => {
    features.player = true;
    mount(session({ watch: { state: "updating" } }), { route: (c) => (c.path === "/api/sessions/watch/drain" ? answer({ ran: false, pending: 1 }) : undefined) });
    await until(() => label() === "Updating your watch…", "updating");
    expect(body()).toContain("Taking an old copy off can take up to an hour.");
  });

  it("Keep off my watch asks first, then keeps it off — the drain runs, the line says Kept off with Put on my watch, focused", async () => {
    features.player = true;
    const { calls } = mount(session({ locked: true, lockedBy: "watch", watch: { state: "on_watch" } }), { route: watchRoutes() });
    await until(() => label() === "On your watch", "On your watch");
    await click("Keep off my watch");
    expect(body()).toContain("Keep this session off your watch?");
    expect(body()).toContain("It will be taken off your watch and kept in the app. Put it back on any time.");
    expect(calls.some((c) => c.path.endsWith("/keep-off-watch"))).toBe(false);
    const confirm = [...document.querySelectorAll<HTMLButtonElement>(".btn-danger")].find((b) => b.textContent === "Keep off my watch")!;
    await act(async () => confirm.click());
    await until(() => label() === "Kept off your watch", "kept off");
    await until(() => document.activeElement === button("Put on my watch"), "focus on Put on my watch");
    expect(watchCalls(calls).slice(-2)).toEqual(["POST …/keep-off-watch", "POST /api/sessions/watch/drain"]);
  });

  it("a failed Keep off says so, and the confirm stays open to try again (audit 3-B UI-3)", async () => {
    features.player = true;
    let offline = true;
    const routes = watchRoutes();
    mount(session({ watch: { state: "on_watch" } }), {
      route: (c, set) => {
        if (c.path.endsWith("/keep-off-watch") && offline) throw new TypeError("Failed to fetch");
        return routes(c, set);
      },
    });
    await until(() => label() === "On your watch", "On your watch");
    await click("Keep off my watch");
    const confirm = () => [...document.querySelectorAll<HTMLButtonElement>(".btn-danger")].find((b) => b.textContent === "Keep off my watch")!;
    await act(async () => confirm().click());
    await until(() => body().includes("Couldn't take it off — try again."), "the failure");
    expect(body()).toContain("Keep this session off your watch?");
    offline = false;
    await act(async () => confirm().click());
    await until(() => label() === "Kept off your watch", "kept off");
    expect(body()).not.toContain("Keep this session off your watch?");
  });

  it("Put on my watch, today: put on, then today's build asked for (its day build goes on, M1) — then the drain chain", async () => {
    features.player = true;
    const { calls } = mount(session({ watch: { state: "kept_off" } }), {
      route: watchRoutes({ afterDrain: session({ locked: true, lockedBy: "watch", watch: { state: "on_watch" } }) }),
    });
    await until(() => label() === "Kept off your watch", "kept off");
    const before = builds(calls).length;
    await click("Put on my watch");
    await until(() => label() === "On your watch", "on the watch after the chain");
    const after = calls.slice(calls.findIndex((c) => c.path.endsWith("/put-on-watch"))).filter((c) => c.path.startsWith("/api/sessions/"));
    expect(after.map((c) => `${c.method} ${c.path.replace(`/api/sessions/${SLOT}`, "…")}`).slice(0, 4)).toEqual([
      "POST …/put-on-watch",
      "GET …",
      "POST …/build",
      "POST /api/sessions/watch/drain",
    ]);
    expect(builds(calls).length).toBe(before + 1);
  });

  it("Put on my watch, a day ahead: no build asked for (its copy is the drain's) — the drain chain alone", async () => {
    features.player = true;
    const tomorrow = "2026-10-06";
    const ahead = session({ date: tomorrow, contentState: "outline", checks: {}, watch: { state: "kept_off" } });
    const { calls } = mount(ahead, {
      w: slot({ effectiveDate: tomorrow, contentState: "outline" }),
      afterBuild: () => ahead,
      route: watchRoutes({ afterPutOn: { ...ahead, watch: { state: "updating" } } }),
    });
    await until(() => label() === "Kept off your watch", "kept off");
    const before = builds(calls).length;
    await click("Put on my watch");
    await until(() => calls.some((c) => c.path === "/api/sessions/watch/drain"), "the drain");
    expect(builds(calls).length).toBe(before);
    expect(watchCalls(calls)).toEqual(["POST …/put-on-watch", "POST /api/sessions/watch/drain"]);
  });

  it("Retry on a failed push queues that push again (retry-watch, no preview, no digest) — never Send — then the drain", async () => {
    features.player = true;
    const { calls } = mount(session({ watch: { state: "failed" } }), { route: watchRoutes() });
    await until(() => label() === "Couldn't reach COROS — retrying", "failed");
    await click("Retry");
    await until(() => label() === "Sending to your watch…", "sending again");
    expect(watchCalls(calls).slice(0, 2)).toEqual(["POST …/retry-watch", "POST /api/sessions/watch/drain"]);
    expect(calls.some((c) => c.path.endsWith("/send-to-watch") || c.path.endsWith("/watch-preview"))).toBe(false);
    expect(calls.find((c) => c.path.endsWith("/retry-watch"))!.body).toEqual({});
  });

  it("a failed push offers Keep off beside Retry, on both wordings — the sweep may keep re-queuing it for hours: Keep off asks first, then keeps it off", async () => {
    features.player = true;
    for (const [watch, words] of [
      [{ state: "failed", retrying: true }, "Couldn't reach COROS — retrying"],
      [{ state: "failed", retrying: false }, "Couldn't reach COROS"],
    ] as const) {
      const { calls } = mount(session({ watch }), { route: watchRoutes() });
      await until(() => label() === words, words);
      expect(button("Retry")).toBeTruthy();
      await click("Keep off my watch");
      expect(body()).toContain("Keep this session off your watch?");
      expect(calls.some((c) => c.path.endsWith("/keep-off-watch"))).toBe(false);
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>(".btn-danger")].find((b) => b.textContent === "Keep off my watch")!.click());
      await until(() => label() === "Kept off your watch", "kept off");
      expect(calls.some((c) => c.path.endsWith("/retry-watch"))).toBe(false);
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it("a failed push nothing will retry: Couldn't reach COROS, with Retry all the same", async () => {
    features.player = true;
    mount(session({ watch: { state: "failed", retrying: false } }), { route: watchRoutes() });
    await until(() => label() === "Couldn't reach COROS", "failed, not retrying");
    expect(button("Retry")).toBeTruthy();
  });

  it("a refused Retry says why under the line when the line stays (no connection, writes off) — the 409's own words", async () => {
    features.player = true;
    for (const [error, words] of [
      ["not_connected", "COROS isn't connected — reconnect it in Settings, then try again."],
      ["writes_off", "COROS updates are off in Settings — turn them on, then try again."],
    ] as const) {
      mount(session({ watch: { state: "failed", retrying: false } }), {
        route: (c) => (c.path.endsWith("/retry-watch") ? answer({ error }, 409) : undefined),
      });
      await until(() => label() === "Couldn't reach COROS", "failed");
      await click("Retry");
      await until(() => !!document.querySelector('.sheet-foot .watch-state [role="alert"]'), "the refusal");
      expect(document.querySelector('.sheet-foot .watch-state [role="alert"]')!.textContent).toBe(words);
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it("What's on your watch: the copy's steps, read-only — no Send", async () => {
    features.player = true;
    mount(session({ watch: { state: "on_watch" } }), { route: watchRoutes() });
    await until(() => label() === "On your watch", "On your watch");
    await click("What's on your watch");
    await until(() => body().includes("Garden program — 2026-10-05"), "the preview");
    expect(body()).toContain("Goblet Squat");
    expect(button("Send")).toBeUndefined();
  });

  it("one status region in the foot, kept from state to state (audit 3-B UI-10)", async () => {
    features.player = true;
    mount(session({ watch: { state: "on_watch" } }), { route: watchRoutes() });
    await until(() => label() === "On your watch", "On your watch");
    const status = () => document.querySelectorAll('.sheet-foot [role="status"]');
    expect(status()).toHaveLength(1);
    const region = status()[0]!;
    await click("Keep off my watch");
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>(".btn-danger")].find((b) => b.textContent === "Keep off my watch")!.click());
    await until(() => region.textContent === "Kept off your watch", "kept off, in the same region");
    expect(status()).toHaveLength(1);
    expect(status()[0]).toBe(region);
    expect(region.contains(button("Put on my watch")!)).toBe(false);
  });

  it("SENT IS NOT STARTED: a build locked only for the watch stays changeable — the re-check, the choices, ⇄ — and is built on open", async () => {
    features.player = true;
    const sent = session({ locked: true, lockedBy: "watch", watch: { state: "on_watch" } });
    const { calls } = mount(sent, { afterBuild: () => sent });
    await until(() => body().includes("Supported row") && builds(calls).length === 1, "the sheet, built on open");
    // The reading reopens the pre-check; the chips pick; ⇄ swaps.
    expect(document.querySelector("button.session-reading")).not.toBeNull();
    expect(document.querySelectorAll(".session-chips button").length).toBeGreaterThan(0);
    expect(document.querySelector('[aria-label^="Swap"]') ?? button(/⇄|Swap/)).toBeTruthy();
    expect([button("Start · 30 min"), button("Move"), button("Skip")].every(Boolean)).toBe(true);
  });

  it("…and a started one stays read-only: no re-check, no choices, no build on open", async () => {
    features.player = true;
    const started = session({ contentState: "started", locked: true, lockedBy: "started", watch: { state: "on_watch" } });
    const { calls } = mount(started);
    await until(() => body().includes("Supported row"), "the moves");
    expect(document.querySelector("button.session-reading")).toBeNull();
    expect(document.querySelectorAll(".session-chips button")).toHaveLength(0);
    expect(builds(calls)).toHaveLength(0);
  });

  it("a build that sends the day's copy (updating or sending) runs the drain chain at once", async () => {
    features.player = true;
    const { calls } = mount(session({ watch: { state: "on_watch" } }), {
      afterBuild: () => session({ locked: true, lockedBy: "watch", watch: { state: "updating" } }),
      route: (c) => (c.path === "/api/sessions/watch/drain" ? answer({ ran: true, pending: 0 }) : undefined),
    });
    await until(() => calls.some((c) => c.path === "/api/sessions/watch/drain"), "the drain after the build");
    expect(calls.findIndex((c) => c.path.endsWith("/build"))).toBeLessThan(calls.findIndex((c) => c.path === "/api/sessions/watch/drain"));
  });

  it("a skipped session whose copy is coming off says so, with nothing to press beside Un-skip", async () => {
    features.player = true;
    for (const watch of [{ state: "updating" }, { state: "on_watch" }] as const) {
      mount(session({ watch }), { w: slot({ completionState: "skipped" }), route: (c) => (c.path === "/api/sessions/watch/drain" ? answer({ ran: false, pending: 0 }) : undefined) });
      await until(() => !!button("Un-skip") && !!label(), "the skipped sheet");
      expect(button("Keep off my watch")).toBeUndefined();
      expect(button("Start · 30 min")).toBeUndefined();
      act(() => root?.unmount());
      host?.remove();
    }
    // Nothing on the watch, nothing coming off: nothing about the watch, as before (2a-R15).
    mount(session({ watch: { state: "unavailable", reason: "not_today" } }), { w: slot({ completionState: "skipped" }) });
    await until(() => !!button("Un-skip") && body().includes("Supported row"), "the skipped sheet, loaded");
    expect(document.querySelector(".watch-state")).toBeNull();
  });

  it("opened while the watch is catching up (updating): the drain chain at once — one job a request until none is left — then the session read again", async () => {
    features.player = true;
    let left = 2;
    const { calls } = mount(session({ locked: true, lockedBy: "watch", watch: { state: "updating" } }), {
      afterBuild: () => session({ locked: true, lockedBy: "watch", watch: { state: "updating" } }),
      route: (c, set) => {
        if (c.path !== "/api/sessions/watch/drain") return undefined;
        left -= 1;
        if (left <= 0) set(session({ locked: true, lockedBy: "watch", watch: { state: "on_watch" } }));
        return answer({ ran: true, pending: Math.max(left, 0) });
      },
    });
    await until(() => label() === "On your watch", "the state after the chain");
    expect(watchCalls(calls).slice(0, 2)).toEqual(["POST /api/sessions/watch/drain", "POST /api/sessions/watch/drain"]);
  });

  it("opened with nothing waiting (on the watch, kept off, not on it): no drain", async () => {
    features.player = true;
    for (const watch of [{ state: "on_watch" }, { state: "kept_off" }, { state: "unavailable", reason: "too_long" }] as const) {
      const { calls } = mount(session({ watch }));
      await until(() => !!label(), "the watch line");
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(watchCalls(calls)).toEqual([]);
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it("a skip, and an un-skip, run the drain chain after them: the copy comes off the watch, and goes back on", async () => {
    features.player = true;
    const drained = (calls: Call[]) => calls.filter((c) => c.path === "/api/sessions/watch/drain").length;
    const skipping = mount(session(), { route: watchRoutes() });
    await until(() => !!button("Skip"), "Skip");
    await click("Skip");
    await until(() => drained(skipping.calls) === 1, "the drain after the skip");
    expect(skipping.calls.findIndex((c) => c.path.endsWith("/skip"))).toBeLessThan(skipping.calls.findIndex((c) => c.path === "/api/sessions/watch/drain"));
    act(() => root?.unmount());
    host?.remove();

    const unskipping = mount(session({ contentState: "outline", checks: {}, build: null, view: null }), {
      w: slot({ contentState: "outline", completionState: "skipped" }),
      route: watchRoutes(),
    });
    await until(() => !!button("Un-skip"), "Un-skip");
    await click("Un-skip");
    await until(() => drained(unskipping.calls) === 1, "the drain after the un-skip");
  });

  it("Move to today: the moved session's day build is asked for (M1), then the drain chain", async () => {
    features.player = true;
    const gone = "2026-10-03";
    const { calls } = mount(session({ date: gone, contentState: "outline", checks: {}, build: null, view: null, watch: { state: "unavailable", reason: "not_today" } }), {
      w: slot({ effectiveDate: gone, contentState: "outline" }),
      route: (c, set) => {
        if (c.path === "/api/plan/workouts/" + SLOT + "/move") {
          // Moved onto today, whose check is answered: the session the next read finds.
          set(session({ watch: { state: "updating" } }));
          return answer({ workoutId: SLOT, corosSyncState: "calendar_only" });
        }
        if (c.path === "/api/sessions/watch/drain") return answer({ ran: false, pending: 0 });
        return undefined;
      },
    });
    await until(() => !!button("Move to today"), "the move offer");
    await click("Move to today");
    await until(() => builds(calls).length >= 1 && calls.some((c) => c.path === "/api/sessions/watch/drain"), "the build, then the drain", 400);
    const moved = calls.findIndex((c) => c.path.endsWith("/move"));
    expect(moved).toBeLessThan(calls.findIndex((c) => c.path.endsWith("/build")));
    expect(calls.findIndex((c) => c.path.endsWith("/build"))).toBeLessThan(calls.findIndex((c) => c.path === "/api/sessions/watch/drain"));
  });
});

describe("while Sending…, the sheet reads again on a backoff and then stops (audit 3-B UI-1)", () => {
  // The poll's own clock (`sendingPollClock`) is driven here, second by second; every other timer is the real one (a
  // global fake advanced by minutes also fires the test runner's own RPC timeouts).
  const clock = { now: 0, seq: 0, due: [] as Array<{ at: number; id: number; run: () => void }> };
  const real = { ...sendingPollClock };
  beforeEach(() => {
    clock.now = 0;
    clock.due = [];
    sendingPollClock.set = (run, ms) => {
      clock.seq += 1;
      clock.due.push({ at: clock.now + ms, id: clock.seq, run });
      return clock.seq;
    };
    sendingPollClock.clear = (id) => {
      clock.due = clock.due.filter((t) => t.id !== id);
    };
  });
  afterEach(() => Object.assign(sendingPollClock, real));
  /** Let what a tick started (the drain, the read, React's render) land. */
  const settle = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 2));
      });
    }
  };
  const advance = async (ms: number) => {
    const end = clock.now + ms;
    // Bounded (5048df5): a timer that keeps scheduling itself at the same moment fails the test, never loops forever.
    for (let runs = 0; ; runs++) {
      clock.due.sort((a, b) => a.at - b.at);
      const next = clock.due[0];
      if (!next || next.at > end) break;
      if (runs >= 50) throw new Error(`the fake clock ran 50 timers before ${end} — it is not advancing`);
      clock.due.shift();
      clock.now = next.at;
      next.run();
      await settle();
    }
    clock.now = end;
  };
  const reads = (calls: Call[]) => calls.filter((c) => c.method === "GET" && c.path === `/api/sessions/${SLOT}`).length;
  const drains = (calls: Call[]) => calls.filter((c) => c.path === "/api/sessions/watch/drain").length;
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  /** The drain runs nothing (COROS unreachable, the job backing off): the push stays queued. */
  const stuck = (c: Call): Response | undefined => (c.path === "/api/sessions/watch/drain" ? json({ ran: false, pending: 1 }) : undefined);

  async function loaded(what: string) {
    await until(() => body().includes(what), what);
    await settle();
  }

  /** Seconds after `t0` (on the poll's clock) of each read and each drain, over `seconds`. */
  async function timeline(calls: Call[], seconds: number, t0 = clock.now) {
    const out = { reads: [] as number[], drains: [] as number[] };
    let r = reads(calls);
    let d = drains(calls);
    for (let s = 0; s < seconds; s += 1) {
      await advance(1_000);
      for (; reads(calls) > r; r += 1) out.reads.push(Math.round((clock.now - t0) / 1_000));
      for (; drains(calls) > d; d += 1) out.drains.push(Math.round((clock.now - t0) / 1_000));
    }
    return out;
  }
  /** The page's clock moves on too (React Query's staleness reads `Date`). */
  const later = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));

  it("opened on Sending…: reads at 4, 8, 16, 31, 61 s and each minute to about five minutes — one drain, ≈30 s in — then none", async () => {
    features.player = true;
    const { calls } = mount(session({ locked: true, watch: { state: "sending" } }), { route: stuck });
    await loaded("Sending to your watch…");
    const seen = await timeline(calls, 15 * 60);
    expect(seen.reads).toEqual([4, 8, 16, 31, 61, 121, 181, 241, 301]);
    expect(seen.drains).toEqual([31]);
    // Still Sending… (the hourly lane runs the push): it says so, and reads no more.
    expect(body()).toContain("Sending to your watch…");
  });

  it("after Retry: the drain at once, then the same backoff — two drains in all", async () => {
    features.player = true;
    const routes = (c: Call, set: (next: SessionDto) => void): Response | undefined => {
      if (c.path.endsWith("/retry-watch")) {
        const next = session({ locked: true, watch: { state: "sending" } });
        set(next);
        return json(next);
      }
      return stuck(c);
    };
    const { calls } = mount(session({ locked: true, watch: { state: "failed" } }), { route: routes });
    await loaded("Couldn't reach COROS — retrying");
    const t0 = clock.now;
    expect(drains(calls)).toBe(0);
    await click("Retry");
    await settle();
    // The drain at once (in Retry's own tap), and its read.
    expect(drains(calls)).toBe(1);
    const seen = await timeline(calls, 15 * 60, t0);
    expect(seen.drains).toEqual([31]);
    expect(seen.reads).toEqual([4, 8, 16, 31, 61, 121, 181, 241, 301]);
    expect(drains(calls)).toBe(2);
  });

  it("stops at once when the state moves on", async () => {
    features.player = true;
    let n = 0;
    const { calls } = mount(session({ locked: true, watch: { state: "sending" } }), {
      route: (c) => {
        if (c.method === "GET" && c.path === `/api/sessions/${SLOT}` && (n += 1) >= 3) return json(session({ locked: true, watch: { state: "on_watch" } }));
        return stuck(c);
      },
    });
    await loaded("Sending to your watch…");
    const seen = await timeline(calls, 10 * 60);
    expect(seen.reads).toEqual([4, 8]);
    expect(seen.drains).toEqual([]);
    expect(body()).toContain("On your watch");
  });

  it("reads nothing while the page is hidden or after the sheet closes", async () => {
    features.player = true;
    const { calls } = mount(session({ locked: true, watch: { state: "sending" } }), { route: stuck });
    await loaded("Sending to your watch…");
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    try {
      const hidden = await timeline(calls, 10 * 60);
      expect(hidden).toEqual({ reads: [], drains: [] });
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
    act(() => root?.unmount());
    host?.remove();

    // Closed while Sending… (the sheet is unmounted): nothing more, from the first read on.
    const again = mount(session({ locked: true, watch: { state: "sending" } }), { route: stuck });
    await loaded("Sending to your watch…");
    act(() => root?.unmount());
    root = null;
    expect(await timeline(again.calls, 10 * 60)).toEqual({ reads: [], drains: [] });
  });

  it("coming back to the page while still Sending… reads once (its poll may have stopped) — the app reads nothing on focus otherwise", async () => {
    features.player = true;
    const app = { refetchOnWindowFocus: false, staleTime: 15_000 };
    const { calls } = mount(session({ locked: true, watch: { state: "sending" } }), { route: stuck, queries: app });
    await loaded("Sending to your watch…");
    await timeline(calls, 10 * 60);
    later(10 * 60_000);
    const before = reads(calls);
    await act(async () => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    expect(reads(calls)).toBe(before + 1);
    act(() => root?.unmount());
    host?.remove();

    // Not sending (the switch off, or on the watch): the app's own rule — nothing read on coming back.
    for (const watch of [null, { state: "on_watch" }]) {
      const other = mount(session({ locked: true, watch } as Partial<SessionDto>), { route: stuck, queries: app });
      await loaded("Supported row");
      later(60_000);
      const was = reads(other.calls);
      await act(async () => {
        window.dispatchEvent(new Event("visibilitychange"));
      });
      await settle();
      expect(reads(other.calls)).toBe(was);
      act(() => root?.unmount());
      host?.remove();
    }
  });
});

describe("with the switch off, the sheet is as it was before the watch (audit 3-B UI-13, UI-2)", () => {
  for (const watch of ["null", "absent"] as const) {
    it(`a locked build still built (a Start whose two writes split; sent before the switch went off), watch ${watch}: read-only, no foot`, async () => {
      features.player = true;
      const s = session({ locked: true, contentState: "built", ...(watch === "null" ? { watch: null } : {}) } as Partial<SessionDto>);
      if (watch === "absent") delete (s as { watch?: unknown }).watch;
      mount(s);
      await until(() => body().includes("Supported row"), "the moves");
      expect(document.querySelector(".sheet-foot")).toBeNull();
      expect(button("Start · 30 min")).toBeUndefined();
      expect(button("Move")).toBeUndefined();
      expect(button("Skip")).toBeUndefined();
      expect(document.querySelectorAll(".session-chips button")).toHaveLength(0);
    });

    it(`watch ${watch}: the foot's action row sits straight in the foot, with no wrapper`, async () => {
      features.player = true;
      const s = session(watch === "null" ? ({ watch: null } as Partial<SessionDto>) : {});
      if (watch === "absent") delete (s as { watch?: unknown }).watch;
      mount(s);
      await until(() => !!button("Start · 30 min"), "Start");
      expect(document.querySelector(".session-foot")).toBeNull();
      const row = document.querySelector(".sheet-foot > .btn-row");
      expect([...(row?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual(["Start · 30 min", "Move", "Skip"]);
    });
  }

  it("a locked build still built and SENT (the watch says so): Start, Move and Skip stay", async () => {
    features.player = true;
    for (const state of ["sending", "on_watch", "failed"] as const) {
      mount(session({ locked: true, contentState: "built", watch: { state } } as Partial<SessionDto>));
      await until(() => body().includes("Supported row"), "the moves");
      expect([button("Start · 30 min"), button("Move"), button("Skip")].every(Boolean)).toBe(true);
      act(() => root?.unmount());
      host?.remove();
    }
  });
});

// ── Stage 2 whole-branch review: a document workout in the sheet (I1, I2, M1, M2) ──────────────────────────────────

/** Where Edit in Studio lands: the builder's address, and the way back it was handed. */
function BuilderStub() {
  const loc = useLocation();
  return createElement("p", null, `the builder at ${loc.pathname}, back to ${JSON.stringify((loc.state as { from?: unknown } | null)?.from ?? null)}`);
}

/** A planned Studio workout today, built from its document: a warm-up and a main part, its effort Develop. */
function docSession(over: Partial<SessionDto> = {}): SessionDto {
  const base = session();
  return session({
    choices: { modes: [], themes: [], locations: [] },
    view: { ...base.view!, mode: "build", proposedMode: "build", modeReasons: [], theme: null, proposedTheme: null, block: null, newMove: null, minutes: 25 },
    build: {
      ...base.build!,
      theme: null,
      blockRef: null,
      weekOfBlock: null,
      targets: {},
      newMove: null,
      alternatives: {},
      fromDoc: {
        rev: 1,
        swaps: [],
        blocked: [],
        effort: "develop",
        parts: [
          { purpose: "warmup", keys: ["prep:0"] },
          { purpose: "main", keys: ["core:0", "core:1"] },
        ],
        doses: { "prep:0": "8 reps", "core:0": "3 × 5–8", "core:1": "3 × 10 each side" },
      },
      steps: base.build!.steps.filter((s) => ["prep:0", "core:0", "core:1"].includes(s.slotKey)),
      items: base.build!.items.filter((i) => ["prep:0", "core:0", "core:1"].includes(i.slotKey)),
    },
    ...over,
  } as Partial<SessionDto>);
}
/** A document workout as the server sends one: `hasDoc` (a stored document) with it. */
const docRow = (over: Partial<WorkoutDto> = {}) => slot({ id: SLOT, origin: "studio", programId: null, title: "Leg day", hasDoc: true, ...over } as Partial<WorkoutDto>);

describe("a document workout in the sheet (Stage 2 whole-branch review)", () => {
  let studioWas = false;
  beforeEach(() => {
    studioWas = features.studio;
    features.studio = true;
  });
  afterEach(() => {
    features.studio = studioWas;
  });

  it("a session with videos links to each, opening away from the app; one with none says nothing of them", async () => {
    const videos = [
      { label: "Full instructions", url: "https://video.test/one" },
      { label: "Follow-along", url: "https://video.test/two" },
    ];
    mount(docSession({ videos }), { w: docRow() });
    await until(() => body().includes("Goblet squat"), "the build");
    const links = [...document.querySelectorAll<HTMLAnchorElement>(".session-videos a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href"), a.target, a.rel])).toEqual([
      ["Full instructions", "https://video.test/one", "_blank", "noopener noreferrer"],
      ["Follow-along", "https://video.test/two", "_blank", "noopener noreferrer"],
    ]);
  });

  it("a session with no videos has no line for them", async () => {
    mount(docSession(), { w: docRow() });
    await until(() => body().includes("Goblet squat"), "the build");
    expect(document.querySelector(".session-videos")).toBeNull();
  });

  it("says its effort as the Studio does — never a mode's word — with no Theme, and its length is no picker it would ignore (M1, I2)", async () => {
    mount(docSession(), { w: docRow() });
    await until(() => body().includes("Goblet squat"), "the build");
    const chips = [...document.querySelectorAll(".session-chip")].map((c) => c.textContent);
    expect(chips).toEqual(["Develop", "25 min", "Home"]);
    expect(document.querySelectorAll("button.session-chip").length).toBe(0);
    expect(body()).not.toContain("Consistent");
    expect(body()).not.toContain("Theme");
  });

  it("names its moves by their parts, as the Studio does, each dose in the builder's words (M2)", async () => {
    mount(docSession(), { w: docRow() });
    await until(() => body().includes("Goblet squat"), "the build");
    expect([...document.querySelectorAll(".session-block-head")].map((h) => h.textContent!.split(" · ")[0])).toEqual(["Warm-up", "Main"]);
    expect(body()).not.toMatch(/\bCore\b|\bPrep\b/);
    expect(body()).toContain("3 × 5–8");
    expect(body()).toContain("3 × 10 each side");
    expect(body()).not.toContain("3 sets");
  });

  it("offers Edit in Studio, whose way back is Plan — or Today, when it was opened from there (I1)", async () => {
    mount(docSession(), { w: docRow() });
    await until(() => !!button("Edit in Studio"), "Edit in Studio");
    expect(button("Edit in Studio")!.getAttribute("href")).toBe(`/studio/build/workout/${SLOT}`);
    await click("Edit in Studio");
    await until(() => body().includes("the builder at"), "the builder");
    expect(body()).toContain(`the builder at /studio/build/workout/${SLOT}, back to "plan"`);

    act(() => root?.unmount());
    host?.remove();
    mount(docSession(), { w: docRow(), state: { from: "today" } });
    await until(() => !!button("Edit in Studio"), "Edit in Studio");
    await click("Edit in Studio");
    await until(() => body().includes("the builder at"), "the builder");
    expect(body()).toContain('back to "today"');
  });

  it("a coach session (NULL origin, cw- id, with a document) today or later is editable in the session sheet", async () => {
    mount(docSession(), { w: docRow({ id: "cw-1", origin: null, hasDoc: true } as Partial<WorkoutDto>) });
    await until(() => !!button("Edit in Studio"), "Edit in Studio");
    expect(button("Edit in Studio")!.getAttribute("href")).toBe("/studio/build/workout/cw-1");
  });

  it("offers no Edit in Studio for a revisable coach session with no document, in either sheet — the builder opens a stored one (D1)", async () => {
    // The session sheet (Today's card), then the watch-shaped sheet (the Plan's row): revisable, and nothing to open.
    mount(docSession(), { w: docRow({ origin: null, hasDoc: false } as Partial<WorkoutDto>) });
    await until(() => body().includes("Goblet squat"), "the build");
    expect(button("Edit in Studio")).toBeUndefined();
    act(() => root?.unmount());
    host?.remove();
    const coach = slot({ id: "cw-3", title: "Coach lift", origin: null, contentState: null, programId: null, hasDoc: false } as Partial<WorkoutDto>);
    mount(session(), { detail: true, w: coach });
    await until(() => body().includes("Coach lift") && body().includes("Remove from plan"), "the workout sheet");
    expect(button("Edit in Studio")).toBeUndefined();
  });

  it("offers no Edit in Studio for what the Studio may not change: a programme session, one under way, one done, the Studio off", async () => {
    mount(session(), { w: slot() });
    await until(() => body().includes("Goblet squat"), "the build");
    expect(button("Edit in Studio")).toBeUndefined();
    for (const w of [docRow({ contentState: "started" }), docRow({ completionState: "completed" })]) {
      act(() => root?.unmount());
      host?.remove();
      mount(docSession(), { w });
      await until(() => body().includes("Goblet squat"), "the build");
      expect(button("Edit in Studio")).toBeUndefined();
    }
    features.studio = false;
    act(() => root?.unmount());
    host?.remove();
    mount(docSession(), { w: docRow() });
    await until(() => body().includes("Goblet squat"), "the build");
    expect(button("Edit in Studio")).toBeUndefined();
  });

  it("an engine build keeps its mode, theme and time pickers, and its blocks' names", async () => {
    mount(session(), { w: slot() });
    await until(() => body().includes("Goblet squat"), "the build");
    expect([...document.querySelectorAll("button.session-chip")].map((c) => c.textContent)).toEqual(["Build ▾", "Hips & posture ▾", "30 min ▾", "Home ▾"]);
    expect([...document.querySelectorAll(".session-block-head")].map((h) => h.textContent!.split(" · ")[0])).toEqual(["Arrive", "Prep", "Core", "Knee care", "Cool-down"]);
  });
});

// ── CUJ wave: a document workout's dead ends, its targets, its removal and its second life (B2, B3, R4, R6) ─────────

describe("a document workout in the sheet, CUJ wave", () => {
  let studioWas = false;
  let playerWas = false;
  beforeEach(() => {
    studioWas = features.studio;
    playerWas = features.player;
    features.studio = true;
    features.player = true;
  });
  afterEach(() => {
    features.studio = studioWas;
    features.player = playerWas;
  });
  const gatedOn = (over: Partial<NonNullable<SessionDto["build"]>["fromDoc"]>) => {
    const s = docSession();
    return { ...s, build: { ...s.build!, fromDoc: { ...s.build!.fromDoc!, ...over } } } as SessionDto;
  };

  it("today's check keeps a move out that nothing stands in for: says so, Start waits, and Edit in Studio is there (B3)", async () => {
    const why = "Goblet squat isn't allowed with today's Knee / hip check at 7.";
    mount(gatedOn({ blocked: [{ path: "parts[1].items[0].libraryId", code: "condition_gate", message: why, severity: "error" }] }), { w: docRow() });
    await until(() => body().includes(why), "the reason");
    expect(body()).toContain(`${why} Start waits until it can.`);
    expect((button(/^Start/) as HTMLButtonElement).disabled).toBe(true);
    expect(button("Edit in Studio")).toBeDefined();
  });

  it("each move today's check stood in for is said, one line each, before it locks (B3)", async () => {
    mount(gatedOn({ swaps: [{ path: "parts[1].items[0]", from: "goblet", to: "boxSquat", reason: "today's check" }] }), { w: docRow() });
    await until(() => body().includes("Goblet squat → Goblet box squat: today's check"), "the swap");
    expect(document.querySelector(".session-swaps")!.getAttribute("aria-label")).toBe("Today's check changes this workout");
  });

  it("a move stood in for is named by the library when the build no longer holds it, never by its id (B3)", async () => {
    mount(gatedOn({ swaps: [{ path: "parts[1].items[0]", from: "halfKneelingPress", to: "boxSquat", reason: "today's check" }] }), { w: docRow() });
    await until(() => !!document.querySelector(".session-swaps li"), "the swap");
    expect(document.querySelector(".session-swaps li")!.textContent).toMatch(/^Half-kneeling one-arm press → /);
  });

  it("a Start the day's check refuses (409 gated) is said, never swallowed (B3)", async () => {
    const why = "Supported row isn't allowed with today's Knee / hip check at 7.";
    mount(docSession(), {
      w: docRow(),
      route: (call) =>
        call.path === `/api/sessions/${SLOT}/start`
          ? new Response(JSON.stringify({ error: "gated", issues: [{ path: "x", code: "condition_gate", message: why, severity: "error" }] }), { status: 409, headers: { "Content-Type": "application/json" } })
          : undefined,
    });
    await until(() => !!button(/^Start/), "Start");
    await click(/^Start/);
    await until(() => !!document.querySelector(".session-refused[role=alert]"), "the refusal");
    expect(document.querySelector(".session-refused[role=alert]")!.textContent).toBe(`${why} Edit it in the Studio to change it.`);
  });

  it("its moves' targets are said where a build carries them and no words of its own (R4)", async () => {
    const s = gatedOn({ doses: undefined });
    s.build!.targets = { goblet: { lo: 5, hi: 8, type: "reps", w: { v: 25, u: "lb" }, reps: null, secs: null, action: "hold", note: "" } } as never;
    mount(s, { w: docRow() });
    await until(() => body().includes("Goblet squat"), "the build");
    expect(body()).toContain("3 × 5–8 @ 25 lb");
  });

  it("a Studio workout still to do can be removed, asked first (R6)", async () => {
    const { calls } = mount(docSession(), {
      w: docRow(),
      route: (call) => (call.method === "DELETE" && call.path === `/api/workouts/${SLOT}` ? new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }) : undefined),
    });
    await until(() => !!button("Remove"), "Remove");
    // Still to do: it can change, so it is no "Do it again" yet.
    expect(button("Do it again")).toBeUndefined();
    await click("Remove");
    await until(() => body().includes("Remove this workout?"), "the confirm");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const confirm = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].filter((b) => b.textContent === "Remove").pop()!;
    await act(async () => confirm.click());
    await until(() => calls.some((c) => c.method === "DELETE" && c.path === `/api/workouts/${SLOT}`), "the DELETE");
  });

  it("a done Studio workout: Do it again opens a copy in the Studio, and Save as template keeps it as one (B2)", async () => {
    const done = docRow({ completionState: "completed", contentState: "done" });
    const doc = { version: 1, title: "Leg day", intent: { summary: "Leg day", goals: [], focus: [], effort: "develop" }, parts: [], source: { kind: "studio" } };
    const { calls } = mount(docSession({ contentState: "done", locked: true }), {
      w: done,
      route: (call) => {
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
        if (call.path === `/api/workouts/${SLOT}/doc`) return json({ doc, rev: 1, derived: null });
        if (call.method === "POST" && call.path === "/api/templates") return json({ template: { id: "t-new", name: (call.body as { name: string }).name }, warnings: [] }, 201);
        return undefined;
      },
    });
    await until(() => !!button("Do it again"), "Do it again");
    expect(button("Edit in Studio")).toBeUndefined();
    expect(button("Remove")).toBeUndefined();
    expect(button("Do it again")!.getAttribute("href")).toBe(`/studio/build/again/${SLOT}`);
    await click("Save as template");
    await until(() => body().includes("Saved “Leg day” as a template."), "the line");
    expect(calls.find((c) => c.method === "POST" && c.path === "/api/templates")!.body).toMatchObject({ name: "Leg day", doc, clientId: expect.any(String) });
    // Saved once: the button gives way to the line, and focus is on it (re-review N3, N4).
    expect(button("Save as template")).toBeUndefined();
    expect(document.activeElement?.textContent).toBe("Saved “Leg day” as a template.");
    expect(calls.filter((c) => c.method === "POST" && c.path === "/api/templates")).toHaveLength(1);
  });

  it("Save as template at the templates' limit says what to do, as the builder does, and keeps the button (re-review N5)", async () => {
    const done = docRow({ completionState: "completed", contentState: "done" });
    const doc = { version: 1, title: "Leg day", intent: { summary: "Leg day", goals: [], focus: [], effort: "develop" }, parts: [], source: { kind: "studio" } };
    mount(docSession({ contentState: "done", locked: true }), {
      w: done,
      route: (call) => {
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
        if (call.path === `/api/workouts/${SLOT}/doc`) return json({ doc, rev: 1, derived: null });
        if (call.method === "POST" && call.path === "/api/templates") return json({ error: "too_many" }, 409);
        return undefined;
      },
    });
    await until(() => !!button("Save as template"), "Save as template");
    await click("Save as template");
    await until(() => body().includes("You have as many templates as you can keep. Delete one first."), "the refusal");
    expect(button("Save as template")).toBeDefined();
  });

  it("a Remove the server refuses says why and what to do, in the confirm (re-review N5)", async () => {
    mount(docSession(), {
      w: docRow(),
      route: (call) =>
        call.method === "DELETE" ? new Response(JSON.stringify({ error: "not_removable", reason: "started" }), { status: 409, headers: { "Content-Type": "application/json" } }) : undefined,
    });
    await until(() => !!button("Remove"), "Remove");
    await click("Remove");
    const confirm = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].filter((b) => b.textContent === "Remove").pop()!;
    await act(async () => confirm.click());
    await until(() => body().includes("It's under way. Open it and discard it first, then remove it."), "the refusal");
  });

  it("on a flare day, a document above Recover says the day's go-Recover line, as the builder does, with Edit in Studio (CUJ re-walk §2.6)", async () => {
    const tmjView = { profileId: "tmj", check: { label: "Jaw / head", min: 0, max: 10 }, care: "Jaw care" };
    mount(docSession({ profiles: [tmjView], checks: { tmj: { pre: 6, feelingOff: false } } } as Partial<SessionDto>), { w: docRow() });
    await until(() => body().includes("Jaw/head is at 6 today — an easy day helps it settle."), "the line");
    const line = document.querySelector(".session-advice")!;
    expect(line.textContent).toContain("Jaw/head is at 6 today — an easy day helps it settle.");
    expect(line.querySelector("a")!.textContent).toBe("Edit in Studio");
  });

  it("…and none at Recover, nor on a calm day", async () => {
    const tmjView = { profileId: "tmj", check: { label: "Jaw / head", min: 0, max: 10 }, care: "Jaw care" };
    const recover = docSession({ profiles: [tmjView], checks: { tmj: { pre: 6, feelingOff: false } } } as Partial<SessionDto>);
    recover.build!.fromDoc!.effort = "recover";
    mount(recover, { w: docRow() });
    await until(() => body().includes("Goblet squat"), "the build");
    expect(document.querySelector(".session-advice")).toBeNull();
  });

  it("Remove's confirm says the watch too when the workout is on it (re-review N5)", async () => {
    mount({ ...docSession(), watch: { state: "on_watch" } } as SessionDto, { w: docRow() });
    await until(() => !!button("Remove") && body().includes("Goblet squat"), "the session read");
    await click("Remove");
    await until(() => body().includes("Remove this workout?"), "the confirm");
    expect(body()).toContain("It will be taken off your plan, your calendar and your watch.");
  });

  /**
   * The Plan's week, as the sheet leaves it — the day's cell, this workout's card and another — and the sheet open on
   * the workout with its Remove confirm up. `programs` answers the plan's reads after the DELETE (by default, as before it).
   */
  async function removing(opts: { queries?: Record<string, unknown>; programs?: () => Response | undefined } = {}) {
    const week = document.createElement("div");
    week.className = "plan-week-grid";
    week.innerHTML = `<div data-date="${TODAY}"><div class="plan-week-date" tabindex="-1">MON 5</div><div class="plan-week-items"><button class="cal-card" data-workout="${SLOT}">Leg day</button><button class="cal-card" data-workout="w-other">Easy run</button></div></div>`;
    document.body.appendChild(week);
    let deleted = false;
    const { calls } = mount(docSession(), {
      w: docRow(),
      queries: opts.queries,
      route: (call) => {
        if (call.method === "DELETE") {
          deleted = true;
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return deleted && call.path === "/api/programs" ? opts.programs?.() : undefined;
      },
    });
    await until(() => !!button("Remove") && body().includes("Goblet squat"), "the session read");
    await click("Remove");
    const confirm = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].filter((b) => b.textContent === "Remove").pop()!;
    const reads = () => calls.filter((c) => c.path === "/api/programs").length;
    const before = reads();
    return { week, confirm, readsAfterDelete: () => reads() - before };
  }
  const onNextCard = () => document.activeElement?.textContent === "Easy run";

  it("removed: focus goes to the next card of its day, never to the page (re-review N3)", async () => {
    const { week, confirm } = await removing();
    try {
      await act(async () => confirm.click());
      await until(onNextCard, "focus on the next card");
    } finally {
      week.remove();
    }
  });

  it("…and stays there when the confirm closes after it moved — the deploy runner's order (2026-10-19)", async () => {
    const { week, confirm } = await removing();
    try {
      // React commits the confirm's close when this act ends; the focus moves on inside it. That order failed the deploy
      // twice (the closing confirm gave the focus back to the sheet, for good): here it is every time.
      let confirmUpAsItMoved = false;
      await act(async () => {
        confirm.click();
        for (let i = 0; i < 200 && !onNextCard(); i += 1) await new Promise((r) => setTimeout(r, 5));
        confirmUpAsItMoved = onNextCard() && body().includes("Remove this workout?");
      });
      expect(confirmUpAsItMoved).toBe(true);
      expect(body()).not.toContain("Remove this workout?");
      expect(document.activeElement?.textContent).toBe("Easy run");
    } finally {
      week.remove();
    }
  });

  it("…and waits on no read of the plan: one that fails, retried as the app retries, holds nothing (2026-10-19)", async () => {
    const failed = () => new Response(JSON.stringify({ error: "internal" }), { status: 500, headers: { "Content-Type": "application/json" } });
    const { week, confirm, readsAfterDelete } = await removing({
      queries: { retry: (count: number) => count < 2 },
      programs: failed,
    });
    try {
      await act(async () => confirm.click());
      await until(onNextCard, "focus on the next card");
      // The read went out once; its retries (1 s, then 2 s) are still to come.
      expect(readsAfterDelete()).toBe(1);
    } finally {
      week.remove();
    }
  });

  it("a run removed from the plan: focus goes to the next card of its day as well, never to the page (2026-10-19)", async () => {
    const week = document.createElement("div");
    week.className = "plan-week-grid";
    week.innerHTML = `<div data-date="${TODAY}"><div class="plan-week-date" tabindex="-1">MON 5</div><div class="plan-week-items"><button class="cal-card" data-workout="${SLOT}">Tempo run</button><button class="cal-card" data-workout="w-other">Easy run</button></div></div>`;
    document.body.appendChild(week);
    try {
      const run = slot({ origin: null, programId: null, sport: "run", category: "easy", title: "Tempo run", contentState: undefined });
      const { calls } = mount(session(), { w: run, detail: true });
      await until(() => !!button("Remove from plan"), "Remove from plan");
      await click("Remove from plan");
      // The confirm's own button (the sheet's foot has one of the same name).
      const asked = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((d) => d.querySelector("h2")?.textContent === "Remove this from the plan?")!;
      const confirm = [...asked.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Remove from plan")!;
      // The confirm's close held back as on the deploy runner: the focus moves on inside it, and stays.
      await act(async () => {
        confirm.click();
        for (let i = 0; i < 200 && !onNextCard(); i += 1) await new Promise((r) => setTimeout(r, 5));
      });
      expect(calls.some((c) => c.method === "POST" && c.path === `/api/plan/workouts/${SLOT}/remove`)).toBe(true);
      expect(document.activeElement?.textContent).toBe("Easy run");
    } finally {
      week.remove();
    }
  });


  it("a Studio workout whose day passed undone can be done again too (B2)", async () => {
    mount(docSession(), { w: docRow({ effectiveDate: "2026-10-04", originalPlanDate: "2026-10-04" }) });
    await until(() => !!button("Do it again"), "Do it again");
    expect(button("Edit in Studio")).toBeUndefined();
  });

  it("a Studio workout under way today is not done with: no Do it again until it is (B2)", async () => {
    mount(docSession({ contentState: "started", locked: true }), { w: docRow({ contentState: "started" }) });
    await until(() => body().includes("Goblet squat"), "the build");
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(button("Do it again")).toBeUndefined();
    expect(button("Edit in Studio")).toBeUndefined();
  });

  it("a done workout not made in the Studio has no Do it again (B2)", async () => {
    mount(session({ contentState: "done", locked: true }), { w: slot({ completionState: "completed", contentState: "done" }) });
    await until(() => body().includes("Hips"), "the sheet");
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(button("Do it again")).toBeUndefined();
    expect(button("Save as template")).toBeUndefined();
  });
});

describe("Remove's refusals say what to do (re-review N5)", () => {
  it("each reason, a gone workout and no connection, in plain words", () => {
    const refused = (status: number, body: unknown) => removeRefusal(new ApiError(status, body));
    expect(refused(409, { error: "not_removable", reason: "started" })).toBe("It's under way. Open it and discard it first, then remove it.");
    expect(refused(409, { error: "not_removable", reason: "done" })).toBe("It's done, so it stays on your plan. Close this to see it there.");
    expect(refused(409, { error: "not_removable", reason: "sending" })).toBe("It's being sent to your watch. Try again once it's there.");
    expect(refused(409, { error: "not_removable", reason: "not_studio" })).toBe("Only a workout made in the Studio can be removed. Skip this one instead.");
    expect(refused(404, { error: "not_found" })).toBe("It's gone already. Close this to see your plan.");
    expect(refused(500, { error: "internal" })).toBe("Couldn't remove it. Try again.");
    expect(removeRefusal(new TypeError("Failed to fetch"))).toBe("Removing needs a connection — try again once you're online.");
  });
});

describe("focus after a workout is removed from the week (re-review N3)", () => {
  const week = (cards: string[]) => {
    const el = document.createElement("div");
    el.className = "plan-week-grid";
    el.innerHTML = `<h2 class="plan-week-title" tabindex="-1">Oct 12–18</h2><div data-date="2026-10-15"><div class="plan-week-date" tabindex="-1">THU 15</div><div class="plan-week-items">${cards.map((id) => `<button class="cal-card" data-workout="${id}">${id}</button>`).join("")}</div></div>`;
    document.body.appendChild(el);
    return el;
  };

  it("the next card of the day, else the day's heading, else the week's", () => {
    let el = week(["gone", "next"]);
    focusAfterRemove("2026-10-15", "gone");
    expect(document.activeElement?.textContent).toBe("next");
    el.remove();
    el = week(["gone"]);
    focusAfterRemove("2026-10-15", "gone");
    expect(document.activeElement?.textContent).toBe("THU 15");
    el.remove();
    el = week([]);
    focusAfterRemove("2026-10-20", "gone");
    expect(document.activeElement?.textContent).toBe("Oct 12–18");
    el.remove();
  });
});

describe("a dialog closing gives the focus back only while it is still the dialog's (2026-10-19)", () => {
  const sheet = (open: boolean) =>
    createElement(Sheet, { open, onClose: () => undefined, title: "A sheet", children: createElement("button", { type: "button" }, "Inside") });

  it("from inside it, or dropped to the page, the focus goes back to what opened it; moved elsewhere, it stays there", () => {
    const outside = document.createElement("div");
    outside.innerHTML = `<button id="opener">Open</button><button id="elsewhere">Elsewhere</button>`;
    document.body.appendChild(outside);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const opener = document.getElementById("opener")!;
    try {
      for (const [where, after] of [
        ["inside", "opener"],
        ["page", "opener"],
        ["elsewhere", "elsewhere"],
      ] as const) {
        opener.focus();
        act(() => root!.render(sheet(true)));
        expect(document.activeElement?.getAttribute("role")).toBe("dialog");
        if (where === "inside") document.querySelector<HTMLElement>('[role="dialog"] button:not([aria-label])')!.focus();
        if (where === "page") (document.activeElement as HTMLElement).blur();
        if (where === "elsewhere") document.getElementById("elsewhere")!.focus();
        act(() => root!.render(sheet(false)));
        expect(document.activeElement?.id, where).toBe(after);
      }
    } finally {
      outside.remove();
    }
  });
});

/**
 * START FROM THE WORKOUT SHEET (the owner, 2026-11-04: "start the workout just from the workout details popup rather
 * than forcing us to click edit in studio"). A coach or watch-plan session (NULL origin) today, with a document: Start
 * on its sheet sends its document back unchanged (which takes it into the Studio), reads the row again, and plays it
 * from the session sheet — built and started with no second press.
 */
describe("Start on the workout sheet of a coach or watch-plan session", () => {
  let studioWas = false;
  beforeEach(() => {
    studioWas = features.studio;
    features.studio = true;
    features.player = true;
  });
  afterEach(() => {
    features.studio = studioWas;
  });

  const DOC = { version: 1, title: "Leg day", intent: { summary: "Legs.", goals: [], focus: [], effort: "develop" }, parts: [], source: { kind: "coach" } };
  const coachRow = (over: Partial<WorkoutDto> = {}) =>
    slot({
      id: SLOT,
      origin: null,
      programId: null,
      contentState: null,
      title: "Leg day",
      hasDoc: true,
      exercises: [{ name: "Goblet squat", line: "Goblet squat 3×8", onWatch: true, moveId: "gobletSquat" }],
      ...over,
    } as Partial<WorkoutDto>);

  /** The doc routes, and the row read again — the Studio's own once the revise has landed. */
  function adoption(opts: { put?: (body: unknown) => Response } = {}) {
    let adopted = false;
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    return (call: Call): Response | undefined => {
      if (call.path === `/api/workouts/${SLOT}/doc` && call.method === "GET") return json({ doc: DOC, derived: { estimatedMinutes: 25 }, rev: null, origin: null });
      if (call.path === `/api/workouts/${SLOT}/doc` && call.method === "PUT") {
        if (opts.put) return opts.put(call.body);
        adopted = true;
        return json({ workout: { id: SLOT }, rev: 1, watchHasOlder: false, warnings: [] });
      }
      if (call.path === `/api/plan/workouts/${SLOT}`) {
        return json({ workout: adopted ? coachRow({ origin: "studio", contentState: "outline" }) : coachRow(), stages: [], match: null });
      }
      return undefined;
    };
  }

  it("takes it into the Studio, builds it and opens the player — one press", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const { calls } = mount(docSession(), { w: coachRow(), detail: true, route: adoption() });
    await until(() => !!button("Start"), "Start on the workout sheet");
    // Its moves are explained where they are named, on the sheet that offers Start.
    expect(document.querySelector("button.move-term")?.textContent).toBe("Goblet squat");
    expect(button("Edit in Studio")).toBeTruthy();
    expect(calls.some((c) => c.path.startsWith("/api/sessions/"))).toBe(false);
    await click("Start");
    await until(() => body().includes("the player"), "the player route", 400);
    const put = calls.find((c) => c.path === `/api/workouts/${SLOT}/doc` && c.method === "PUT");
    expect(put?.body).toEqual({ doc: DOC, baseRev: 0 });
    const order = calls.map((c) => `${c.method} ${c.path}`);
    const at = (p: string) => order.findIndex((o) => o === p);
    expect(at(`PUT /api/workouts/${SLOT}/doc`)).toBeGreaterThan(at(`GET /api/workouts/${SLOT}/doc`));
    expect(at(`POST /api/sessions/${SLOT}/build`)).toBeGreaterThan(at(`PUT /api/workouts/${SLOT}/doc`));
    expect(at(`POST /api/sessions/${SLOT}/start`)).toBeGreaterThan(at(`POST /api/sessions/${SLOT}/build`));
    expect(calls.find((c) => c.path.endsWith("/start"))?.body).toEqual({ buildId: docSession().build!.buildId });
  }, 15_000);

  it("a swap today's check made waits for the athlete's own Start, shown with the build", async () => {
    const base = docSession();
    const swapped = docSession({
      build: { ...base.build!, fromDoc: { ...base.build!.fromDoc!, swaps: [{ path: "parts[1].items[0]", from: "goblet", to: "boxSquat", reason: "Knee is up today" }] } },
    } as Partial<SessionDto>);
    const { calls } = mount(swapped, { w: coachRow(), detail: true, route: adoption(), afterBuild: () => swapped });
    await until(() => !!button("Start"), "Start on the workout sheet");
    await click("Start");
    await until(() => !!button(/^Start · \d+ min$/), "the session sheet's own Start", 400);
    expect(body()).toContain("Knee is up today");
    expect(calls.some((c) => c.path.endsWith("/start"))).toBe(false);
    expect(body()).not.toContain("the player");
  }, 15_000);

  it("a refusal is said on the sheet, and nothing is built", async () => {
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    const { calls } = mount(docSession(), {
      w: coachRow(),
      detail: true,
      route: adoption({ put: () => json({ error: "stale_revision" }, 409) }),
    });
    await until(() => !!button("Start"), "Start on the workout sheet");
    await click("Start");
    await until(() => body().includes("This workout was changed elsewhere"), "the refusal");
    expect(calls.some((c) => c.path.startsWith("/api/sessions/"))).toBe(false);
    expect(button("Start")).toBeTruthy();
  });

  it("is offered only for today's: another day's session, a run, or one with no document has none", async () => {
    mount(docSession(), { w: coachRow({ effectiveDate: "2026-10-06" }), detail: true, route: adoption() });
    await until(() => !!button("Edit in Studio"), "the sheet");
    expect(button("Start")).toBeUndefined();
    act(() => root?.unmount());
    host?.remove();

    mount(docSession(), { w: coachRow({ sport: "run", category: "easy", exercises: undefined }), detail: true, route: adoption() });
    await until(() => !!button("Remove from plan"), "the sheet");
    expect(button("Start")).toBeUndefined();
    act(() => root?.unmount());
    host?.remove();

    mount(docSession(), { w: coachRow({ hasDoc: false }), detail: true, route: adoption() });
    await until(() => !!button("Remove from plan"), "the sheet");
    expect(button("Start")).toBeUndefined();
  });
});

// ── A course's session: Mark done, and never stuck on "Building the session" ────────────────────────────────

describe("a course's session offers Mark done, and nothing else does (plans with a purpose §4.2)", () => {
  const offered = { course: { markDone: "offer", held: null } } as const;
  const markedSession = () => session({ contentState: "outline", build: null, view: null, checks: {}, profiles: [], course: { markDone: "marked", held: null } });
  /** The mark's route: it answers and changes what the session reads as. */
  const markRoute = (after: (done: boolean) => SessionDto, answer: (done: boolean) => Response | null = () => null) => (call: Call, set: (next: SessionDto) => void) => {
    if (call.path !== `/api/plan/workouts/${SLOT}/mark-done`) return undefined;
    const done = (call.body as { done: boolean }).done;
    const refused = answer(done);
    if (refused) return refused;
    set(after(done));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  it("today's, with the rest of what the sheet offers", async () => {
    mount(session(offered));
    await until(() => !!button("Mark done"), "Mark done");
    expect(button("Move")).toBeTruthy();
    expect(button("Skip")).toBeTruthy();
  });

  it("a day gone's, beside Move to today", async () => {
    mount(session({ ...offered, date: "2026-10-03", build: null, view: null }), { w: slot({ effectiveDate: "2026-10-03" }) });
    await until(() => !!button("Mark done"), "Mark done");
    expect(button("Move to today")).toBeTruthy();
  });

  it("any other session has none: no course on the read, or nothing the course can offer", async () => {
    mount(session());
    await until(() => body().includes("Supported row"), "the built session");
    expect(button("Mark done")).toBeUndefined();
    act(() => root?.unmount());
    host?.remove();
    mount(session({ course: { markDone: null, held: null } }));
    await until(() => body().includes("Supported row"), "the built session");
    expect(button("Mark done")).toBeUndefined();
    expect(button("Undo")).toBeUndefined();
  });

  it("pressed, it says so, and all it then offers is the undo; undone, it's offered again", async () => {
    const { calls, qc } = mount(session(offered), {
      route: markRoute((done) => (done ? markedSession() : session(offered))),
    });
    qc.setQueryData(["garden"], { any: 1 });
    qc.setQueryData(["plans"], { plans: [] });
    await until(() => !!button("Mark done"), "Mark done");
    await click("Mark done");
    await until(() => body().includes("Marked done"), "the mark said");
    const marks = () => calls.filter((c) => c.path.endsWith("/mark-done")).map((c) => c.body);
    expect(marks()).toEqual([{ done: true }]);
    expect(document.querySelector(".session-status .pill")?.textContent).toContain("Completed");
    // Nothing else to do to it now: it's done.
    expect(button("Undo")).toBeTruthy();
    for (const other of ["Mark done", "Move", "Skip", "Start · 30 min"]) expect(button(other), other).toBeUndefined();
    // What reads it heard: the garden credits it, and the plan's count moves.
    expect(qc.getQueryState(["garden"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["plans"])?.isInvalidated).toBe(true);

    // Marking owes the watch nothing; undoing can.
    const drains = () => calls.filter((c) => c.path === "/api/sessions/watch/drain").length;
    expect(drains()).toBe(0);
    await click("Undo");
    await until(() => !!button("Mark done"), "offered again");
    expect(marks()).toEqual([{ done: true }, { done: false }]);
    expect(body()).not.toContain("Marked done");
    expect(drains()).toBe(1);
  });

  describe("whether it's completed is the session's to say, not a row the page read before", () => {
    const past = "2026-10-03";
    const open = () => session({ date: past, contentState: "outline", build: null, view: null, checks: {}, profiles: [], completionState: "unresolved", course: { markDone: "offer", held: null } });
    const markedPast = () => ({ ...markedSession(), date: past, completionState: "completed" as const });

    it("undone on a day gone with the row still saying completed: no pill beside Mark done", async () => {
      mount(markedPast(), { w: slot({ effectiveDate: past, completionState: "completed" }), route: markRoute((done) => (done ? markedPast() : open())) });
      await until(() => !!button("Undo"), "Undo");
      await click("Undo");
      await until(() => !!button("Mark done"), "Mark done");
      expect(document.querySelector(".session-status .pill")).toBeNull();
      expect(body()).toContain("Nothing was built for this day.");
    });

    it("the watch's line comes back with it", async () => {
      const onWatch = { state: "on_watch" } as SessionDto["watch"];
      mount({ ...open(), watch: onWatch }, { w: slot({ effectiveDate: past, completionState: "completed" }) });
      await until(() => !!button("Mark done"), "Mark done");
      expect(body()).toContain("On your watch");
    });

    it("a read that says completed wins over a row that doesn't", async () => {
      const done = () => session({ contentState: "outline", build: null, view: null, checks: {}, profiles: [], completionState: "completed", course: { markDone: null, held: null } });
      mount(done(), { w: slot({ completionState: "scheduled" }), afterBuild: done });
      await until(() => !!document.querySelector(".session-status .pill"), "the pill");
      expect(body()).not.toContain("can't be set up");
    });

    it("a read from before it said so falls back on the row", async () => {
      const older = () => session({ contentState: "outline", build: null, view: null, checks: {}, profiles: [] });
      mount(older(), { w: slot({ completionState: "completed" }), afterBuild: older });
      await until(() => !!document.querySelector(".session-status .pill"), "the pill");
    });

    it("what reads the row by itself hears of it: one outside the page's window keeps its own read", async () => {
      const { qc } = mount(session(offered), { route: markRoute((done) => (done ? markedSession() : session(offered))) });
      qc.setQueryData(["workout", SLOT], { workout: slot() });
      await until(() => !!button("Mark done"), "Mark done");
      await click("Mark done");
      await until(() => body().includes("Marked done"), "the mark said");
      expect(qc.getQueryState(["workout", SLOT])?.isInvalidated).toBe(true);
    });
  });

  it("a session already marked isn't built on opening: nothing is asked of a session that's over", async () => {
    const { calls } = mount(markedSession());
    await until(() => body().includes("Marked done"), "the mark said");
    await settle();
    expect(builds(calls)).toEqual([]);
    expect(body()).not.toContain("Building the session");
  });

  it("marked, with a build and a check unanswered: nothing's asked, and its moves stay to read", async () => {
    const { calls } = mount(session({ checks: {}, course: { markDone: "marked", held: null } }));
    await until(() => body().includes("Marked done"), "the mark said");
    expect(body()).not.toContain("right now");
    expect(body()).toContain("Supported row");
    expect(button("Swap Supported row")).toBeUndefined();
    await settle();
    expect(builds(calls)).toEqual([]);
  });

  it("marked on a day gone, it says it's done, not that nothing was built", async () => {
    mount({ ...markedSession(), date: "2026-10-03" }, { w: slot({ effectiveDate: "2026-10-03" }) });
    await until(() => body().includes("Marked done"), "the mark said");
    expect(body()).not.toContain("Nothing was built");
    expect(button("Move to today")).toBeUndefined();
  });

  it("refused, it says the server's own words, and the session stays as it was", async () => {
    const why = "It's under way. Finish it or discard it first.";
    mount(session(offered), {
      route: markRoute(
        () => session(offered),
        () => new Response(JSON.stringify({ error: "under_way", why }), { status: 409, headers: { "Content-Type": "application/json" } }),
      ),
    });
    await until(() => !!button("Mark done"), "Mark done");
    await click("Mark done");
    await until(() => body().includes(why), "the refusal");
    expect(document.querySelector("[role=alert]")?.textContent).toContain(why);
    expect(button("Mark done")).toBeTruthy();
  });

  it("a failure with no words says what to do; a lost connection says that", () => {
    expect(markDoneRefusal(new ApiError(500, null))).toBe("Couldn't mark it. Try again.");
    expect(markDoneRefusal(new TypeError("Failed to fetch"))).toBe("Marking it needs a connection. Try again once you're online.");
    expect(markDoneRefusal(new ApiError(409, { error: "x", why: "Its day hasn't come." }))).toBe("Its day hasn't come.");
  });
});

describe("the sheet never sticks on \"Building the session\": build null with no POST in flight", () => {
  const AHEAD = "2026-10-09";
  const outlineAhead = () => session({ date: AHEAD, contentState: "outline", build: null, view: null, checks: {}, profiles: [], course: { markDone: null, held: null } });
  const previewOf = () => session({ date: AHEAD, contentState: "outline", checks: {}, profiles: [], course: { markDone: null, held: null } });
  const spinning = () => body().includes("Building the session");
  const asJson = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });

  afterEach(() => onlineManager.setOnline(true));

  it("a preview open while the network returns: the read that answers no build is built past, without reopening", async () => {
    const { calls } = mount(outlineAhead(), {
      w: slot({ effectiveDate: AHEAD }),
      // The read never serves an outline's preview; a build does, as the server does.
      route: (call) => (call.path.endsWith("/build") ? asJson(previewOf()) : undefined),
      queries: { staleTime: 0 },
    });
    await until(() => body().includes("Supported row"), "the preview");
    expect(builds(calls)).toHaveLength(1);

    // The app's refetch on reconnect, past its 15 s `staleTime`.
    const reads = () => calls.filter((c) => c.method === "GET" && c.path === `/api/sessions/${SLOT}`).length;
    const before = reads();
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await until(() => reads() > before, "the read on reconnect");
    await until(() => builds(calls).length === 2, "built again");
    await until(() => body().includes("Supported row") && !spinning(), "the preview again");
    await settle();
    expect(builds(calls)).toHaveLength(2);
  });

  it("a reopen where the POST answers before the GET: the late read's no-build is built past too", async () => {
    let answerRead: (() => void) | null = null;
    let held = 0;
    const { calls } = mount(outlineAhead(), {
      w: slot({ effectiveDate: AHEAD }),
      // Reopened: the session's read is in the cache, so the sheet builds at once while its read is still out.
      primed: outlineAhead(),
      queries: { staleTime: 0 },
      route: (call) => {
        if (call.path.endsWith("/build")) return asJson(previewOf());
        if (call.method === "GET" && call.path === `/api/sessions/${SLOT}` && held === 0) {
          held += 1;
          return new Promise<Response>((resolve) => {
            answerRead = () => resolve(asJson(outlineAhead()));
          }) as unknown as Response;
        }
        return undefined;
      },
    });
    await until(() => body().includes("Supported row"), "the POST's preview");
    expect(answerRead).not.toBeNull();
    await act(async () => answerRead!());
    await until(() => builds(calls).length === 2, "built again");
    await until(() => body().includes("Supported row") && !spinning(), "the preview again");
    await settle();
    expect(builds(calls)).toHaveLength(2);
  });

  describe("a held outline today answers POST with no build: a plain line about why, and Mark done", () => {
    const heldBy = (held: "paused" | "starting" | "stopped" | null, over: Partial<SessionDto> = {}) => () =>
      session({ contentState: "outline", build: null, view: null, checks: {}, profiles: [], course: { markDone: "offer", held }, ...over });

    it.each([
      ["paused", "This plan is paused, so this session isn't set up."],
      ["starting", "This plan is still being set up, so this session isn't ready yet."],
      ["stopped", "This plan was stopped, so this session isn't set up."],
    ] as const)("%s", async (held, words) => {
      const heldNow = heldBy(held);
      const { calls } = mount(heldNow(), { afterBuild: heldNow });
      await until(() => body().includes(words), "the line");
      expect(spinning()).toBe(false);
      expect(button("Mark done")).toBeTruthy();
      // Once: an answer of no build isn't asked again.
      await settle();
      expect(builds(calls)).toHaveLength(1);
      expect(spinning()).toBe(false);
    });

    it("one held for no reason the plan gives, such as a session the day refuses, says it plainly too", async () => {
      const heldNow = heldBy(null);
      const { calls } = mount(heldNow(), { afterBuild: heldNow });
      await until(() => body().includes("This session can't be set up right now."), "the line");
      expect(button("Mark done")).toBeTruthy();
      await settle();
      expect(builds(calls)).toHaveLength(1);
    });

    it("a day ahead its course can't make a preview for says the same, not a spinner", async () => {
      const { calls } = mount(outlineAhead(), { w: slot({ effectiveDate: AHEAD }), afterBuild: outlineAhead });
      await until(() => body().includes("This session can't be set up right now."), "the line");
      expect(spinning()).toBe(false);
      await settle();
      expect(builds(calls)).toHaveLength(1);
    });

    it("a plan holding it asks no pre-check: there's nothing for the answer to build", async () => {
      const heldNow = () => session({ contentState: "outline", build: null, view: null, checks: {}, course: { markDone: "offer", held: "paused" } });
      mount(heldNow(), { afterBuild: heldNow });
      await until(() => body().includes("This plan is paused"), "the line");
      expect(body()).not.toContain("right now");
      expect(button("Build")).toBeUndefined();
    });

    it("a session the day refuses still asks it: an answer can change what the day allows", async () => {
      const refused = () => session({ contentState: "outline", build: null, view: null, checks: {}, course: { markDone: "offer", held: null } });
      mount(refused(), { afterBuild: refused });
      await until(() => body().includes("Knee / hip right now"), "the pre-check");
    });

    it("the videos stay on it: watching one is how it gets done", async () => {
      const heldNow = heldBy("paused", { videos: [{ label: "Watch it", url: "https://example.com/v" }] });
      mount(heldNow(), { afterBuild: heldNow });
      await until(() => body().includes("This plan is paused"), "the line");
      expect(document.querySelector(".session-videos a")?.textContent).toBe("Watch it");
    });

    it("a later read that says the row has moved on is built, not left saying it's held", async () => {
      const heldNow = heldBy("paused");
      const writtenNow = heldBy(null, { origin: "studio" });
      let lifted = false;
      const { calls, qc } = mount(heldNow(), {
        route: (call, set) => {
          if (call.path.endsWith("/build")) return asJson(lifted ? session({ origin: "studio", checks: {}, profiles: [], course: { markDone: "offer", held: null } }) : heldNow());
          if (lifted) set(writtenNow());
          return undefined;
        },
      });
      await until(() => body().includes("This plan is paused"), "the line");
      lifted = true;
      await act(async () => {
        await qc.invalidateQueries({ queryKey: ["session", SLOT] });
      });
      await until(() => builds(calls).length === 2, "built again");
      await until(() => body().includes("Supported row"), "the session");
      expect(body()).not.toContain("paused");
    });
  });

  it("a read landing while a build is out asks for no second one", async () => {
    let answer: (() => void) | null = null;
    const { calls, qc } = mount(outlineAhead(), {
      w: slot({ effectiveDate: AHEAD }),
      route: (call) =>
        call.path.endsWith("/build")
          ? (new Promise<Response>((resolve) => {
              answer = () => resolve(asJson(previewOf()));
            }) as unknown as Response)
          : undefined,
    });
    await until(() => answer !== null, "the build asked");
    const reads = () => calls.filter((c) => c.method === "GET" && c.path === `/api/sessions/${SLOT}`).length;
    const before = reads();
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ["session", SLOT] });
    });
    expect(reads()).toBeGreaterThan(before);
    await settle();
    expect(builds(calls)).toHaveLength(1);
    await act(async () => answer!());
    await until(() => body().includes("Supported row"), "the preview");
    await settle();
    expect(builds(calls)).toHaveLength(1);
  });

  it("a build that failed says so, and isn't asked again by itself", async () => {
    const { calls } = mount(outlineAhead(), {
      w: slot({ effectiveDate: AHEAD }),
      route: (call) => (call.path.endsWith("/build") ? new Response(JSON.stringify({ error: "internal" }), { status: 500, headers: { "Content-Type": "application/json" } }) : undefined),
    });
    await until(() => body().includes("Couldn't build this session"), "the failure");
    await settle();
    expect(builds(calls)).toHaveLength(1);
    expect(spinning()).toBe(false);
  });

  it("an outline completed another way says so", async () => {
    const done = () => session({ contentState: "outline", build: null, view: null, checks: {}, profiles: [], course: { markDone: null, held: null } });
    mount(done(), { w: slot({ completionState: "completed" }), afterBuild: done });
    await until(() => !!document.querySelector(".session-status .pill"), "the pill");
    expect(document.querySelector(".session-status .pill")?.textContent).toContain("Completed");
    expect(spinning()).toBe(false);
    await settle();
    expect(body()).not.toContain("can't be set up");
  });

  it("a build in flight is still a spinner", async () => {
    let answer: (() => void) | null = null;
    const heldNow = () => session({ contentState: "outline", build: null, view: null, checks: {}, profiles: [], course: { markDone: "offer", held: "paused" } });
    mount(heldNow(), {
      route: (call) =>
        call.path.endsWith("/build")
          ? (new Promise<Response>((resolve) => {
              answer = () => resolve(asJson(heldNow()));
            }) as unknown as Response)
          : undefined,
    });
    await until(() => answer !== null, "the build asked");
    expect(spinning()).toBe(true);
    await act(async () => answer!());
    await until(() => body().includes("This plan is paused"), "the line");
    expect(spinning()).toBe(false);
  });
});
