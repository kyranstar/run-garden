// @vitest-environment jsdom
/**
 * Rest mode from the garden (quick fixes): the garden's own drawer, "Your garden", starts and ends rest mode with the
 * same control Settings → Garden has (`RestModeControls`) — the same words, the same call (`POST /api/garden/rest-mode`)
 * — and the garden follows: the scene's "Rest mode — nothing declines" line comes and goes with it.
 *
 * The garden home is rendered whole against a stubbed worker that keeps rest mode's state (only the canvas scene is
 * stubbed). Synthetic data only.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialSnapshot } from "@rg/garden-engine";
import { GardenScreen } from "../src/screens/garden.js";
import { CoachOpenContext } from "../src/screens/studio/coach-ask.js";

vi.mock("@rg/garden-renderer", () => ({ GardenScene: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TODAY = "2026-10-05";

const run = {
  id: "run-1",
  title: "Easy Run",
  category: "easy",
  qualitySubtype: null,
  sport: "run",
  originalPlanDate: TODAY,
  lastVerifiedCorosDate: TODAY,
  effectiveDate: TODAY,
  effectiveTime: "07:00",
  workoutSeconds: 2700,
  calendarSeconds: 2700,
  stageSummary: "45 min easy",
  calendarSyncState: "synced",
  corosSyncState: "synced",
  completionState: "scheduled",
  archived: false,
  origin: null,
  contentState: null,
  programId: null,
};

const today = {
  today: TODAY,
  nextWorkout: run,
  upcoming: [run],
  todaySessions: [{ workout: run, build: null }],
  conditions: [],
  unresolved: [],
  needsAttention: [],
  sync: { pendingCorosJobs: 0, corosConnected: true, corosWritesEnabled: false, calendarConnected: true },
  readiness: { latest: null, baseline: null, sampleDays: 10, verdict: { level: "good", reasons: [] } },
  focus: null,
  consistency: { weeks: [], adherencePct: null, streakWeeks: 0 },
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let restMode: { active: boolean; until: string | null };
let posts: unknown[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T08:00:00`));
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })) as unknown as typeof window.matchMedia;
  restMode = { active: false, until: null };
  posts = [];
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 300; i += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`waited for ${what}\n${host?.textContent}`);
}

async function mount() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, req?: RequestInit) => {
      const path = url.replace(/\?.*$/, "");
      const method = req?.method ?? "GET";
      if (path === "/api/garden/rest-mode" && method === "POST") {
        const body = JSON.parse(String(req!.body)) as { active: boolean; until?: string | null };
        posts.push(body);
        restMode = { active: body.active, until: body.until ?? null };
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const body =
        path === "/api/plan/today"
          ? today
          : path === "/api/garden"
            ? {
                snapshot: initialSnapshot("2026-09-01"),
                events: [],
                seen: null,
                restMode,
                balance: { run: { days: 1, health: 1 }, strength: { days: 3, health: 0.8 }, yoga: { days: 5, health: 0.6 }, overall: 0.8 },
                codex: [],
                species: [],
                wildlife: [],
                visitors: [],
              }
            : path === "/api/settings"
              ? { prefs: { units: "km", timezone: "America/Los_Angeles" } }
              : path === "/api/plan/workouts"
                ? { today: TODAY, workouts: [run], plan: null }
                : path === "/api/today/body"
                  ? { workoutId: "run-1", answer: null, change: null, open: true, areas: [] }
                  : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  const el = createElement(CoachOpenContext.Provider, { value: { open: () => undefined } }, createElement(MemoryRouter, null, createElement(GardenScreen)));
  act(() => {
    root!.render(createElement(QueryClientProvider, { client: qc }, el));
  });
  await until(() => !!host!.querySelector(".garden-handle"), "the home");
}

const words = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const dialog = () => [...document.querySelectorAll<HTMLElement>("[role=dialog]")].at(-1) ?? null;
const restSection = () => dialog()?.querySelector<HTMLElement>('section[aria-labelledby="garden-rest-h"]') ?? null;
const button = (label: string) => [...(restSection()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => words(b) === label) ?? null;
const hudSaysRest = () => words(host).includes("Rest mode — nothing declines while you're away.");

async function openDrawer() {
  await act(async () => host!.querySelector<HTMLButtonElement>(".garden-handle")!.click());
  await until(() => !!restSection(), "the drawer's rest mode");
}

describe("rest mode from the garden drawer", () => {
  it("starts rest mode with the Settings control's words and call, and the garden says so", async () => {
    await mount();
    await openDrawer();
    expect(words(restSection()!.querySelector("h3"))).toBe("Rest mode");
    expect(words(restSection())).toContain("For injury, illness, travel, or a planned break: pause all garden decline. No reasons asked.");
    expect(hudSaysRest()).toBe(false);

    await act(async () => button("Start rest mode")!.click());
    await until(() => !!button("End rest mode"), "rest mode on");

    expect(posts).toEqual([{ active: true, until: null }]);
    expect(words(restSection())).toContain("Rest mode is active — your garden is peacefully dormant and won't decline.");
    await until(hudSaysRest, "the scene's rest line");
  });

  it("passes the optional end date, and ends rest mode from the same place", async () => {
    await mount();
    await openDrawer();
    const input = restSection()!.querySelector<HTMLInputElement>('input[type="date"]')!;
    const label = restSection()!.querySelector<HTMLLabelElement>("label")!;
    expect(label.htmlFor).toBe(input.id);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "2026-10-19");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Start rest mode")!.click());
    await until(() => !!button("End rest mode"), "rest mode on");
    expect(posts).toEqual([{ active: true, until: "2026-10-19" }]);
    expect(words(restSection())).toMatch(/Until .+\./);

    await act(async () => button("End rest mode")!.click());
    await until(() => !!button("Start rest mode"), "rest mode off");
    expect(posts).toEqual([
      { active: true, until: "2026-10-19" },
      { active: false, until: null },
    ]);
    await until(() => !hudSaysRest(), "the scene's rest line gone");
  });
});
