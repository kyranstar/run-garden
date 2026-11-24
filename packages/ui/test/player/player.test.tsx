// @vitest-environment jsdom
/**
 * THE PLAYER SCREEN (Phase 2b Task 4; mocks §4; spec §2b "Player"), driven against IndexedDB (fake-indexeddb) with no
 * network: what Start stored is what plays.
 *
 *  - full screen, no tab bar; "N of M", the step's block and name; a hold's get-ready and countdown; a set's target;
 *    Done → the log card (weights typed as "25", "25 lb", "12kg"; steppers through the place's bells; the profile's
 *    flag) → Confirm → the rest (+15 s, Skip);
 *  - the keyboard: Space only when no control has focus, Enter confirms the log, Esc closes a panel and carries on;
 *  - Review Focus 1 on the screen: hidden for two minutes mid-hold, visible again → the step and time the clock says;
 *  - ✕ asks, Leave keeps the session, and opening it again resumes on the same step with the timer where it was.
 */
import { act, createElement } from "react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionDto } from "@rg/api-client";
import { openOfflineDb, type OfflineDb } from "../../src/offline/idb.js";
import { saveBuild } from "../../src/offline/builds.js";
import { readLive, type LiveSession } from "../../src/offline/live.js";
import { saveExtras } from "../../src/player/stored.js";
import { PlayerScreen } from "../../src/screens/player.js";
import type { Cue, CuePlayer, SoundSettings } from "../../src/player/cue-player.js";
import { build, exercise, flagLabel, profiles, SLOT, T0, view } from "./fixtures.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let db: OfflineDb | null = null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  db?.close();
  db = null;
  vi.useRealTimers();
  try {
    localStorage.clear();
  } catch {
    // no storage
  }
});

const noCues: CuePlayer = {
  unlock: () => undefined,
  schedule: () => undefined,
  cancel: () => undefined,
  configure: () => undefined,
  preview: () => undefined,
  running: () => false,
};

/** A cue player that keeps what it was asked. */
function recordingCues(running: () => boolean = () => false) {
  const calls = { unlock: 0, cancel: 0, schedule: [] as Cue[][], configure: [] as SoundSettings[], preview: [] as Array<[string, string | undefined]> };
  const cues: CuePlayer = {
    unlock: () => void calls.unlock++,
    schedule: (list) => void calls.schedule.push([...list]),
    cancel: () => void calls.cancel++,
    configure: (settings) => void calls.configure.push({ ...settings }),
    preview: (cue, palette) => void calls.preview.push([cue, palette]),
    running,
  };
  return { cues, calls };
}

async function storedStart(b = build()): Promise<OfflineDb> {
  db = await openOfflineDb(new IDBFactory());
  await saveBuild(db, { workoutId: SLOT, build: b, view: view() } as unknown as SessionDto);
  await saveExtras(db, { workoutId: SLOT, title: "Program one", profiles: profiles(), savedAt: T0 });
  return db;
}

function mount(opts: { getSession?: () => Promise<SessionDto>; writeDelayMs?: number; noIndexedDb?: boolean; cues?: CuePlayer; wake?: () => () => void } = {}) {
  const getSession = vi.fn(opts.getSession ?? (() => Promise.reject(new TypeError("Failed to fetch"))));
  host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const player = createElement(PlayerScreen, {
    workoutId: SLOT,
    deps: {
      db: () => (opts.noIndexedDb ? Promise.reject(new Error("IndexedDB is unavailable")) : Promise.resolve(db!)),
      getSession,
      cues: opts.cues ?? noCues,
      wake: opts.wake ?? (() => () => undefined),
      ...(opts.writeDelayMs === undefined ? {} : { writeDelayMs: opts.writeDelayMs }),
    },
  });
  root = createRoot(host);
  act(() => {
    root!.render(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(
          MemoryRouter,
          { initialEntries: [`/session/${SLOT}`] },
          createElement(
            Routes,
            null,
            createElement(Route, { path: "/session/:workoutId", element: player }),
            createElement(Route, { path: "/", element: createElement("p", null, "today screen") }),
          ),
        ),
      ),
    );
  });
  return { getSession };
}

const flush = () => act(async () => void (await new Promise((r) => setImmediate(r))));
async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    if (await check()) return;
    await flush();
  }
  throw new Error(`timed out waiting for: ${what}\n${text()}`);
}

const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const control = (name: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>("button, a, input")].find((b) => {
    const t = (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
    return typeof name === "string" ? t === name : name.test(t);
  });
async function click(name: string | RegExp) {
  const b = control(name);
  if (!b) throw new Error(`no control ${String(name)}\n${text()}`);
  await act(async () => b.click());
}
async function press(key: string, target: EventTarget = document.body) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}
async function at(ms: number) {
  vi.setSystemTime(ms);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const S = 1000;

/** Walk to the first set (two flow sides, then the goblet squat). */
async function toFirstSet() {
  await until(() => text().includes("1 of 9"), "the first step");
  await click("Skip");
  await click("Skip");
  await until(() => text().includes("3 of 9"), "the first set");
}

describe("what Start stored plays with the network off", () => {
  it("full screen, no tab bar: the step, its count, the get-ready and the next side — and the network is never asked", async () => {
    await storedStart();
    const { getSession } = mount();
    await until(() => text().includes("1 of 9"), "the first step");
    expect(text()).toContain("Low lunge");
    expect(text()).toContain("Left side");
    expect(text()).toContain("Get ready");
    expect(text()).toContain("0:03");
    expect(text()).toContain("Next · Right side");
    expect(control("Plan")).toBeUndefined();
    expect(getSession).not.toHaveBeenCalled();
    // The session is in IndexedDB from the first moment, with a performed id made on this device.
    const live = await readLive(db!, SLOT);
    expect(live?.performedId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("the hold counts down from the wall clock after its get-ready", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await at(T0 + 13 * S);
    expect(text()).toContain("0:35");
    expect(text()).not.toContain("Get ready");
  });
});

describe("a set, the log card, the rest", () => {
  it("shows the target; Done opens the log card; a weight typed as 12kg is logged as typed; Confirm starts the rest", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    expect(text()).toContain("Goblet squat");
    expect(text()).toContain("set 1 of 3");
    expect(text()).toContain("reps @ 30 lb");
    await click("Done");
    const weight = control("Weight") as HTMLInputElement;
    expect(weight.value).toBe("30 lb");
    await type(weight, "12kg");
    await click(flagLabel());
    expect(control(flagLabel())!.getAttribute("aria-pressed")).toBe("true");
    await click(/^Confirm · rest 75 s$/);
    await until(() => text().includes("4 of 9"), "the rest");
    expect(text()).toContain("Rest");
    expect(text()).toContain("1:15");
    const live = await readLive<{ live: { entries: Record<string, { sets: Array<{ w: unknown; reps: number }>; flags: string[] }> } }>(db!, SLOT);
    // The writer debounces 250 ms; leaving the page flushes it.
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    await until(() => true, "flush");
    const stored = await readLive<{ live: { entries: Record<string, { sets: Array<{ w: unknown; reps: number }>; flags: string[] }> } }>(db!, SLOT);
    expect(stored?.recorder.live.entries.gobletSquat!.sets[0]!.w).toEqual({ v: 12, u: "kg" });
    expect(stored?.recorder.live.entries.gobletSquat!.flags.length).toBe(1);
    expect(live).toBeDefined();
  });

  it.each([
    ["25", { v: 25, u: "lb" }],
    ["25 lb", { v: 25, u: "lb" }],
    ["12kg", { v: 12, u: "kg" }],
  ])("the weight field takes %j", async (typed, want) => {
    await storedStart();
    mount();
    await toFirstSet();
    await click("Done");
    await type(control("Weight") as HTMLInputElement, typed);
    await click(/^Confirm/);
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    await until(() => true, "flush");
    const stored = await readLive<{ live: { entries: Record<string, { sets: Array<{ w: unknown }> }> } }>(db!, SLOT);
    expect(stored?.recorder.live.entries.gobletSquat!.sets[0]!.w).toEqual(want);
  });

  it("the steppers move through the place's bells and the reps by one", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    await click("Done");
    await click("Heavier");
    expect((control("Weight") as HTMLInputElement).value).toBe("35 lb");
    await click("Heavier");
    expect((control("Weight") as HTMLInputElement).value).toBe("35 lb");
    await click("Lighter");
    await click("Lighter");
    expect((control("Weight") as HTMLInputElement).value).toBe("20 lb");
    await click("Fewer reps");
    expect((control("Reps") as HTMLInputElement).value).toBe("5");
  });

  it("a rest takes +15 s and Skip", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    await click("Done");
    await click(/^Confirm/);
    await until(() => text().includes("4 of 9"), "the rest");
    await click("+15 s");
    expect(text()).toContain("1:30");
    await click("Skip");
    await until(() => text().includes("5 of 9"), "the next set");
  });
});

describe("⇄ mid-session", () => {
  it("Use plays the alternative; after it ⇄ offers the planned move back first (Task 5)", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    await click("Swap");
    await until(() => !!document.querySelector('[role="dialog"]'), "the swap list");
    expect(text()).toContain("Weighted split squat");
    // Every Use is a full-size button: 44px tall (styles.css `.choice-move > .btn`), never the 36px small one.
    const uses = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].filter((b) => b.textContent === "Use");
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect([...u.classList]).toEqual(["btn"]);
    await click("Use");
    await until(() => !document.querySelector('[role="dialog"]'), "the list closed");
    expect(text()).toContain("Weighted split squat");
    expect(text()).toContain("3 of 9");
    await click("Swap");
    await until(() => !!document.querySelector('[role="dialog"]'), "the swap list again");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("Goblet squat");
  });
});

describe("the keyboard", () => {
  it("Space is Done when nothing has focus — but not while a button has focus", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    const swap = control("Swap")!;
    swap.focus();
    await press(" ", swap);
    expect(control("Weight")).toBeUndefined();
    swap.blur();
    await press(" ");
    expect(control("Weight")).toBeDefined();
  });

  it("Enter confirms the log card from its weight field", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    await press(" ");
    const weight = control("Weight") as HTMLInputElement;
    await press("Enter", weight);
    await until(() => text().includes("4 of 9"), "the rest");
  });

  it("I opens the how-to and holds the countdown; Esc closes it and the countdown carries on", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await at(T0 + 13 * S);
    await press("i");
    await until(() => !!document.querySelector('[role="dialog"]'), "the how-to");
    await at(T0 + 73 * S);
    await press("Escape");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    // 10 s of the hold were gone when the how-to opened; the minute it was open does not count.
    expect(text()).toContain("0:35");
    await at(T0 + 78 * S);
    expect(text()).toContain("0:30");
  });

  it("→ and ← step", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await press("ArrowRight");
    expect(text()).toContain("2 of 9");
    await press("ArrowLeft");
    expect(text()).toContain("1 of 9");
  });
});

describe("moving on when a timer ends, on a phone too (ruling 2b-R8)", () => {
  it("the player's Settings is a 44px button at every width; its sheet holds the setting, which is kept on the device", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    const settings = control("Settings")!;
    // Only the shared 44px icon box: nothing that hides it below md (styles.css: `.player-icon`; the key list alone is md+).
    expect([...settings.classList]).toEqual(["player-icon"]);
    await click("Settings");
    await until(() => !!document.querySelector('[role="dialog"]'), "the sheet");
    const toggle = control("Move on when a timer is done")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await click("Move on when a timer is done");
    expect(control("Move on when a timer is done")!.getAttribute("aria-pressed")).toBe("false");
    expect(localStorage.getItem("rg-player-auto-advance")).toBe("0");
    await press("Escape");
    // Opened again later: still off.
    act(() => root!.unmount());
    host?.remove();
    mount();
    await until(() => text().includes("1 of 9"), "the same step");
    await click("Settings");
    await until(() => !!document.querySelector('[role="dialog"]'), "the sheet again");
    expect(control("Move on when a timer is done")!.getAttribute("aria-pressed")).toBe("false");
  });

  it("? still opens it from the keyboard", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await press("?");
    await until(() => !!document.querySelector('[role="dialog"]'), "the sheet");
    expect(control("Move on when a timer is done")).toBeDefined();
    expect(document.querySelector('[role="dialog"] .player-keylist dl')).not.toBeNull();
  });
});

describe("Review Focus 1 on the screen — locked mid-hold", () => {
  type Stored = { live: { secs: Record<string, number>; reached: number[] } };
  async function lockAt(ms: number) {
    await at(ms);
    await act(async () => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  async function unlockAt(ms: number) {
    vi.setSystemTime(ms);
    await act(async () => {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  async function kept(): Promise<LiveSession<Stored> | undefined> {
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    await until(() => true, "flush");
    return readLive<Stored>(db!, SLOT);
  }

  it("comes back on the step and the time the wall clock says: the next hold, part held, the one before judged at its full time", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    // 10 s into the Left side's 45 s hold, the phone locks…
    await lockAt(T0 + 13 * S);
    // …and is unlocked at 70 s: Left ran out at 48 s, Right's get-ready ended at 51 s, so 19 s of it are held.
    await unlockAt(T0 + 70 * S);
    expect(text()).toContain("2 of 9");
    expect(text()).toContain("Right side");
    expect(text()).not.toContain("Get ready");
    expect(text()).toContain("0:26");
    const live = await kept();
    expect(live).toMatchObject({ stepIndex: 1, timerAnchor: T0 + 48 * S, timerBankedMs: 0, paused: false });
    // Left was held its whole 45 s while the phone was locked — never the 10 s seen before it locked.
    expect(live?.recorder.live.secs.lowLunge).toBe(45);
    expect(live?.recorder.live.reached).toEqual([0, 1]);
  });

  it("a longer lock passes both holds, each at its full time, and waits on the set", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await lockAt(T0 + 13 * S);
    // Unlocked 2 minutes later: Left ended at 48 s, Right (3 + 45 s) at 96 s; the set waits for Done.
    await unlockAt(T0 + 133 * S);
    expect(text()).toContain("3 of 9");
    expect(text()).toContain("Goblet squat");
    const live = await kept();
    expect(live).toMatchObject({ stepIndex: 2, timerAnchor: T0 + 96 * S });
    expect(live?.recorder.live.secs.lowLunge).toBe(90);
  });
});

describe("what a tap changes is kept at once (ruling 2b-R13)", () => {
  type Stored = { live: { entries: Record<string, { sets: Array<{ w: unknown; done: boolean }> }>; reached: number[] } };

  it("a confirmed set is in IndexedDB straight away — no pagehide, no wait for the writer's debounce", async () => {
    await storedStart();
    // The writer would wait a minute: only a flush at the tap can have written what follows.
    mount({ writeDelayMs: 60_000 });
    await toFirstSet();
    await click("Done");
    await type(control("Weight") as HTMLInputElement, "40 lb");
    await click(/^Confirm/);
    await until(() => text().includes("4 of 9"), "the rest");
    // The tab is killed here: nothing more runs. What IndexedDB holds is what a relaunch resumes.
    let stored = await readLive<Stored>(db!, SLOT);
    for (let i = 0; i < 20 && stored?.stepIndex !== 3; i++) {
      await flush();
      stored = await readLive<Stored>(db!, SLOT);
    }
    expect(stored?.stepIndex).toBe(3);
    expect(stored?.recorder.live.entries.gobletSquat!.sets[0]).toMatchObject({ w: { v: 40, u: "lb" }, done: true });
  });

  it("so are Skip and a swap", async () => {
    await storedStart();
    mount({ writeDelayMs: 60_000 });
    await until(() => text().includes("1 of 9"), "the first step");
    await click("Skip");
    await until(async () => (await readLive(db!, SLOT))?.stepIndex === 1, "Skip kept at once");
    await click("Skip");
    await until(async () => (await readLive(db!, SLOT))?.stepIndex === 2, "the second Skip kept at once");
    await click("Swap");
    await until(() => !!document.querySelector('[role="dialog"]'), "the swap list");
    await click("Use");
    await until(async () => ((await readLive<{ swaps: unknown[] }>(db!, SLOT))?.recorder.swaps.length ?? 0) === 1, "the swap kept at once");
  });
});

describe("a session this device keeps nothing of (started on another, opened from Today, a link or a reload)", () => {
  const started = (over: Record<string, unknown> = {}) => ({ workoutId: SLOT, contentState: "started", build: build(), view: view(), profiles: profiles(), ...over }) as unknown as SessionDto;
  const banner = () => document.querySelector(".player-count-title")?.textContent;

  it("a Studio workout is named by its own title, as Start names it — never \"Session\"", async () => {
    mount({ getSession: async () => started({ title: "Leg day", origin: "studio" }) });
    await until(() => text().includes("1 of 9"), "the first step");
    expect(banner()).toBe("Leg day · ");
  });

  it("a programme's session by its programme: the row's title without the theme its build appended", async () => {
    mount({ getSession: async () => started({ title: "Garden program · Desk unwind", origin: "program" }) });
    await until(() => text().includes("1 of 9"), "the first step");
    expect(banner()).toBe("Garden program · ");
  });

  it("a read from a server before the title: the theme, as before", async () => {
    mount({ getSession: async () => started() });
    await until(() => text().includes("1 of 9"), "the first step");
    expect(banner()).toBe("Desk unwind · ");
  });
});

describe("a device with no IndexedDB (audit 2b-B I-2)", () => {
  it("plays the session started online — and says from the first moment that it isn't being kept here", async () => {
    const started = { workoutId: SLOT, contentState: "started", build: build(), view: view(), profiles: profiles() } as unknown as SessionDto;
    mount({ noIndexedDb: true, getSession: async () => started });
    await until(() => text().includes("1 of 9"), "the first step");
    expect(text()).toContain("This session isn't being kept on this device.");
    // Nothing ever clears it: no write can land.
    await click("Skip");
    await at(T0 + 5 * S);
    expect(text()).toContain("This session isn't being kept on this device.");
  });
});

describe("keeping the session on the device", () => {
  it("when a write fails (storage full), the athlete is told; when one lands again, the warning goes", async () => {
    await storedStart();
    const real = db!;
    let full = true;
    db = {
      ...real,
      put: async (store: string, key: string, value: unknown) => {
        if (store === "live" && full) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        return real.put(store as never, key, value);
      },
    } as OfflineDb;
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await click("Skip");
    // The writer waits 250 ms (real time) before it writes.
    for (let i = 0; i < 50 && !text().includes("isn't being kept on this device"); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    expect(text()).toContain("isn't being kept on this device");
    full = false;
    await click("Skip");
    await at(T0 + 1000);
    for (let i = 0; i < 40 && text().includes("isn't being kept"); i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      await at(T0 + 1000 + i);
    }
    expect(text()).not.toContain("isn't being kept");
  });
});

/**
 * The footer's actions in order: each one's words, and whether it is the primary one. Every one is a 44px `.btn`. Back
 * (the step before, beside them on every step) is checked on its own.
 */
function actions(): Array<[string, boolean]> {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>(".player-actions button:not(.player-back)")];
  for (const b of buttons) expect(b.classList.contains("btn")).toBe(true);
  return buttons.map((b) => [b.textContent!.trim(), b.classList.contains("btn-primary")]);
}
const hint = () => document.querySelector(".player-kbd")!.textContent!.replace(/\s+/g, " ");

describe("a paused session (Stage 2 minors)", () => {
  it("every step offers Resume while paused — a set and a rest too — as its primary action, and says Paused; Resume carries the clocks on", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await at(T0 + 13 * S);
    await click("Pause");
    // Skip from a paused hold: the next hold arrives paused, then the set.
    await click("Skip");
    await until(() => text().includes("2 of 9"), "the right side");
    expect(actions()).toEqual([["Resume", true], ["Skip", false]]);
    await click("Skip");
    await until(() => text().includes("3 of 9"), "the set");
    expect(text()).toContain("Paused");
    expect(actions()).toEqual([["Resume", true], ["Done", false]]);
    expect(hint()).toContain("Space Resume");
    // Done still logs the set while paused; the rest after it arrives paused, Resume first.
    await click("Done");
    expect(actions()).toEqual([["Confirm · rest 75 s", true]]);
    await click(/^Confirm/);
    await until(() => text().includes("4 of 9"), "the rest");
    expect(text()).toContain("Paused");
    expect(actions()).toEqual([["Resume", true], ["−15 s", false], ["+15 s", false], ["Skip", false]]);
    expect(hint()).toContain("Space Resume");
    await at(T0 + 60 * S);
    expect(text()).toContain("1:15");
    // Space is the primary action: Resume, never Next.
    await press(" ");
    expect(text()).toContain("4 of 9");
    expect(text()).not.toContain("Paused");
    expect(actions()).toEqual([["−15 s", false], ["+15 s", false], ["Skip", false]]);
    await at(T0 + 70 * S);
    expect(text()).toContain("1:05");
    // The session's running time carries on with it: 13 s before the pause, running again from the Resume.
    await until(async () => (await readLive(db!, SLOT))?.paused === false, "the Resume kept at once");
    const live = await readLive<{ session: { anchor: number | null; bankedMs: number } }>(db!, SLOT);
    expect(live?.recorder.session).toEqual({ anchor: T0 + 60 * S, bankedMs: 13 * S });
  });

  it("a hold run out with auto-advance off, left paused: Resume, then its Next", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await click("Settings");
    await click("Move on when a timer is done");
    await press("Escape");
    await at(T0 + 60 * S);
    expect(actions()).toEqual([["Next", true]]);
    await click("Leave the session");
    await until(() => !!control(/^Leave$/), "the question");
    await click(/^Leave$/);
    await until(() => text().includes("today screen"), "Today");
    act(() => root!.unmount());
    mount();
    await until(() => text().includes("1 of 9"), "the same hold");
    expect(text()).toContain("Paused");
    expect(actions()).toEqual([["Resume", true], ["Next", false]]);
    await click("Next");
    await until(() => text().includes("2 of 9"), "the next side, still paused");
    expect(actions()).toEqual([["Resume", true], ["Skip", false]]);
  });

  it("a set left paused (✕ → Leave) opens again with Resume", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    await click("Leave the session");
    await until(() => !!control(/^Leave$/), "the question");
    await click(/^Leave$/);
    await until(() => text().includes("today screen"), "Today");
    act(() => root!.unmount());
    mount();
    await until(() => text().includes("3 of 9"), "the same set");
    expect(text()).toContain("Paused");
    expect(actions()).toEqual([["Resume", true], ["Done", false]]);
    await click("Resume");
    expect(text()).not.toContain("Paused");
    expect(actions()).toEqual([["Done", true]]);
  });
});

describe("leave and come back", () => {
  it("✕ asks; Leave keeps the session; opening it again resumes on the same step with the timer where it was", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await at(T0 + 13 * S);
    await click("Leave the session");
    await until(() => !!control(/^Leave$/), "the question");
    await click(/^Leave$/);
    await until(() => text().includes("today screen"), "Today");
    const live = await readLive(db!, SLOT);
    expect(live).toMatchObject({ stepIndex: 0, paused: true });
    act(() => root!.unmount());
    // Ten minutes later, opened again: the same step, 35 s of the hold left, waiting to carry on.
    vi.setSystemTime(T0 + 613 * S);
    mount();
    await until(() => text().includes("1 of 9"), "the same step");
    expect(text()).toContain("0:35");
    expect(control("Resume")).toBeDefined();
  });
});

// ── The sound pass (2026-10-17) ─────────────────────────────────────────────────────────────────────────────────

/** A tap on the stage, away from every control. */
const stage = () => document.querySelector<HTMLElement>(".player-main")!.click();
/** The cues as [seconds after T0, the cue] — a tick by its count. */
const rel = (cues: readonly Cue[]): Array<[number, string]> => cues.map((c) => [(c.at - T0) / 1000, c.kind === "tick" ? `tick${c.n}` : c.kind]);
const css = () => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../src/styles.css"), "utf8");

describe("the session's cues", () => {
  it("are planned from Start on, cancelled by a pause, and planned again from the clock by Resume", async () => {
    await storedStart();
    const { cues, calls } = recordingCues();
    mount({ cues });
    await until(() => text().includes("1 of 9"), "the first step");
    // The left side's get-ready into go, its switch, the right side's get-ready into go, its end into the set.
    expect(rel(calls.schedule.at(-1)!)).toEqual([
      [1, "tick2"], [2, "tick1"], [3, "go"],
      [48, "switch"], [49, "tick2"], [50, "tick1"], [51, "go"],
      [93, "tick3"], [94, "tick2"], [95, "tick1"], [96, "next"],
    ]);
    await at(T0 + 13 * S);
    const cancelled = calls.cancel;
    await click("Pause");
    expect(calls.cancel).toBe(cancelled + 1);
    await at(T0 + 20 * S);
    await click("Resume");
    // 13 s ran before the pause: the left side now ends 35 s after the Resume.
    expect(rel(calls.schedule.at(-1)!).slice(0, 4)).toEqual([[55, "switch"], [56, "tick2"], [57, "tick1"], [58, "go"]]);
  });

  it("a session ended by a tap plays done at once", async () => {
    await storedStart();
    const { cues, calls } = recordingCues();
    mount({ cues });
    await until(() => text().includes("1 of 9"), "the first step");
    await click("Leave the session");
    await until(() => !!control("End and review"), "the question");
    await click("End and review");
    await until(() => !text().includes("1 of 9"), "the review");
    expect(calls.schedule.at(-1)).toEqual([{ at: T0 + 50, kind: "done" }]);
  });

  it("a session that runs out to its end has its done once: from the plan, never again at the finish", async () => {
    const only = build().steps[0]!;
    await storedStart(build({ steps: [{ ...only, prepGap: 0, seconds: 10 }], plannedSeconds: 10 }));
    const { cues, calls } = recordingCues();
    mount({ cues });
    await until(() => text().includes("1 of 1"), "the one hold");
    expect(rel(calls.schedule.at(-1)!)).toEqual([[7, "tick3"], [8, "tick2"], [9, "tick1"], [10, "done"]]);
    await at(T0 + 10 * S + 200);
    await until(() => !text().includes("1 of 1"), "the review");
    expect(calls.schedule.at(-1)).toEqual([]);
  });

  it("auto-advance off: the last hold's done plays at its end, and a Next tapped long after it plays none again", async () => {
    localStorage.setItem("rg-player-auto-advance", "0");
    const only = build().steps[0]!;
    await storedStart(build({ steps: [{ ...only, prepGap: 0, seconds: 10 }], plannedSeconds: 10 }));
    const { cues, calls } = recordingCues();
    mount({ cues });
    await until(() => text().includes("1 of 1"), "the one hold");
    expect(rel(calls.schedule.at(-1)!).at(-1)).toEqual([10, "done"]);
    // Its done has played; 50 s later (planned again at the half-minutes in between), Next ends the session.
    await at(T0 + 10 * S + 200);
    await at(T0 + 35 * S);
    await at(T0 + 60 * S);
    await click("Next");
    await until(() => !text().includes("1 of 1"), "the review");
    expect(calls.schedule.at(-1)).toEqual([]);
  });

  it("the palette: soft keys for an ordinary session, bowls for a calm one, with the volume kept on the device", async () => {
    await storedStart();
    const first = recordingCues();
    mount({ cues: first.cues });
    await until(() => text().includes("1 of 9"), "the first step");
    expect(first.calls.configure.at(-1)).toEqual({ on: true, volume: 0.7, palette: "keys" });
    act(() => root!.unmount());
    host?.remove();
    db?.close();
    localStorage.setItem("rg-player-sound", JSON.stringify({ on: true, volume: 0.4, choice: "auto" }));
    await storedStart(build({ mode: "recovery" }));
    const calm = recordingCues();
    mount({ cues: calm.cues });
    await until(() => text().includes("1 of 9"), "the first step again");
    expect(calm.calls.configure.at(-1)).toEqual({ on: true, volume: 0.4, palette: "bowl" });
  });

  it("audio unlocks on a tap (pointerup, touchend or click) and keeps trying until it runs; coming back to the page tries too", async () => {
    await storedStart();
    let runs = false;
    const { cues, calls } = recordingCues(() => runs);
    mount({ cues });
    await until(() => text().includes("1 of 9"), "the first step");
    const base = calls.unlock;
    await act(async () => window.dispatchEvent(new Event("pointerup")));
    await act(async () => window.dispatchEvent(new Event("touchend")));
    expect(calls.unlock).toBe(base + 2);
    runs = true;
    await act(async () => window.dispatchEvent(new Event("click")));
    expect(calls.unlock).toBe(base + 3);
    // Running: the tap listeners are gone.
    await act(async () => window.dispatchEvent(new Event("pointerup")));
    await act(async () => window.dispatchEvent(new Event("click")));
    expect(calls.unlock).toBe(base + 3);
    await at(T0 + 1 * S);
    expect(calls.unlock).toBe(base + 4);
    expect(text()).not.toContain("Tap for sound");
    // Later the context stops running (iOS left it interrupted): the taps listen again, and the player says so.
    runs = false;
    await at(T0 + 2 * S);
    expect(text()).toContain("Tap for sound");
    await act(async () => window.dispatchEvent(new Event("pointerup")));
    expect(calls.unlock).toBe(base + 6);
  });

  it("while audio is locked (a reload, a cold start) the player says, quietly, to tap for sound — not with sound off", async () => {
    await storedStart();
    mount({ cues: recordingCues(() => false).cues });
    await until(() => text().includes("1 of 9"), "the first step");
    expect(document.querySelector(".player-hint")?.textContent).toBe("Tap for sound");
    act(() => root!.unmount());
    host?.remove();
    localStorage.setItem("rg-player-sound", JSON.stringify({ on: false, volume: 0.7, choice: "auto" }));
    mount({ cues: recordingCues(() => false).cues });
    await until(() => text().includes("1 of 9"), "the same step");
    expect(text()).not.toContain("Tap for sound");
  });
});

describe("the sound settings in the player's Settings", () => {
  it("sound on/off, the volume (live) and the sounds, each with a preview — above \"Move on when a timer is done\"", async () => {
    await storedStart();
    const { cues, calls } = recordingCues();
    mount({ cues });
    await until(() => text().includes("1 of 9"), "the first step");
    await click("Settings");
    await until(() => !!document.querySelector('[role="dialog"]'), "the sheet");
    const sound = document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]')!;
    expect(sound.getAttribute("aria-checked")).toBe("true");
    expect(sound.compareDocumentPosition(control("Move on when a timer is done")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const radios = [...document.querySelectorAll<HTMLElement>('[role="dialog"] [role="radio"]')];
    expect(radios.map((r) => [r.textContent!.replace(/\s+/g, " ").trim(), r.getAttribute("aria-checked")])).toEqual([
      ["Automatic Soft keys; bowls for calm sessions", "true"],
      ["Soft keys", "false"],
      ["Bowls", "false"],
      ["Kalimba", "false"],
    ]);
    // A preview is the countdown into go, in that sound; Automatic's is this session's (soft keys).
    await click("Play Bowls");
    await click("Play Automatic");
    expect(calls.preview).toEqual([["count", "bowl"], ["count", "keys"]]);
    await act(async () => radios[3]!.click());
    expect(calls.configure.at(-1)).toEqual({ on: true, volume: 0.7, palette: "kalimba" });
    expect(JSON.parse(localStorage.getItem("rg-player-sound")!)).toEqual({ on: true, volume: 0.7, choice: "kalimba" });
    const volume = control("Volume") as HTMLInputElement;
    expect(volume.type).toBe("range");
    await type(volume, "40");
    expect(calls.configure.at(-1)).toEqual({ on: true, volume: 0.4, palette: "kalimba" });
    await act(async () => sound.click());
    expect(calls.configure.at(-1)).toEqual({ on: false, volume: 0.4, palette: "kalimba" });
    expect(JSON.parse(localStorage.getItem("rg-player-sound")!)).toEqual({ on: false, volume: 0.4, choice: "kalimba" });
  });
});

describe("the ring/silent switch, said once", () => {
  const nav = navigator as unknown as { audioSession?: unknown };
  beforeEach(() => {
    nav.audioSession = { type: "auto" };
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 5 });
  });
  afterEach(() => {
    delete nav.audioSession;
    delete (navigator as unknown as Record<string, unknown>).maxTouchPoints;
  });
  const HINT = "Cues follow your ring/silent switch.";

  it("on a phone with an audio session, the first session with sound on says it — and never again", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    expect(text()).toContain(HINT);
    act(() => root!.unmount());
    host?.remove();
    mount();
    await until(() => text().includes("1 of 9"), "the same step");
    expect(text()).not.toContain(HINT);
  });

  it("OK puts it away", async () => {
    await storedStart();
    mount();
    await until(() => text().includes(HINT), "the hint");
    await click("OK");
    expect(text()).not.toContain(HINT);
  });

  it("not with sound off, nor without an audio session (a laptop)", async () => {
    localStorage.setItem("rg-player-sound", JSON.stringify({ on: false, volume: 0.7, choice: "auto" }));
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    expect(text()).not.toContain(HINT);
    localStorage.clear();
    delete nav.audioSession;
    act(() => root!.unmount());
    host?.remove();
    mount();
    await until(() => text().includes("1 of 9"), "the same step");
    expect(text()).not.toContain(HINT);
  });
});

describe("the player, by touch (the sound pass's quality of life)", () => {
  it("Back, beside the step's actions, goes to the step before; on the first step it waits", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    const back = () => document.querySelector<HTMLButtonElement>(".player-actions .player-back")!;
    expect(back().getAttribute("aria-label")).toBe("Back");
    expect(back().disabled).toBe(true);
    await click("Skip");
    await until(() => text().includes("2 of 9"), "the right side");
    expect(back().disabled).toBe(false);
    await act(async () => back().click());
    expect(text()).toContain("1 of 9");
  });

  it("−15 s beside +15 s on a rest: it shortens the rest, never below 0 — at 0 the rest is over", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    await click("Done");
    await click(/^Confirm/);
    await until(() => text().includes("4 of 9"), "the rest");
    expect(actions()).toEqual([["−15 s", false], ["+15 s", false], ["Skip", false]]);
    await click("−15 s");
    expect(text()).toContain("1:00");
    // 60 s left: four more, and it is at 0 — over (its −15 s gone with its timer).
    for (let i = 0; i < 4; i++) await click("−15 s");
    expect(control("−15 s")).toBeUndefined();
    await at(T0 + 100);
    await until(() => text().includes("5 of 9"), "the next set");
  });

  it("a tap on the stage pauses a timer running down, and resumes; a tap on a control does only what it does", async () => {
    await storedStart();
    mount({ cues: recordingCues(() => true).cues });
    await until(() => text().includes("1 of 9"), "the first step");
    // The get-ready, then the hold: each pauses and resumes.
    await act(async () => document.querySelector<HTMLElement>("h1.player-name")!.click());
    expect(text()).toContain("Paused");
    expect(document.querySelector(".player")!.classList.contains("is-paused")).toBe(true);
    await act(async () => stage());
    expect(text()).not.toContain("Paused");
    await at(T0 + 13 * S);
    await act(async () => stage());
    expect(text()).toContain("Paused");
    await act(async () => stage());
    expect(text()).not.toContain("Paused");
  });

  it("a set waits for Done: a tap on it pauses nothing, so its rest never starts paused", async () => {
    await storedStart();
    mount({ cues: recordingCues(() => true).cues });
    await toFirstSet();
    await act(async () => document.querySelector<HTMLElement>("h1.player-name")!.click());
    expect(text()).not.toContain("Paused");
    await click("Done");
    await click("Heavier");
    await act(async () => document.querySelector<HTMLElement>(".player-log")!.click());
    await click(/^Confirm/);
    await until(() => text().includes("4 of 9"), "the rest");
    expect(text()).not.toContain("Paused");
    // A rest runs down: a tap pauses it.
    await act(async () => stage());
    expect(text()).toContain("Paused");
  });

  it("a timer already over (auto-advance off) is not paused by a tap; a paused set is resumed by one", async () => {
    await storedStart();
    mount({ cues: recordingCues(() => true).cues });
    await until(() => text().includes("1 of 9"), "the first step");
    await click("Settings");
    await click("Move on when a timer is done");
    await press("Escape");
    await at(T0 + 60 * S);
    await act(async () => stage());
    expect(text()).not.toContain("Paused");
    expect(actions()).toEqual([["Next", true]]);
    // Paused on the right side, Skip to the set: it arrives paused, and a tap resumes it.
    await click("Next");
    await until(() => text().includes("2 of 9"), "the right side");
    await click("Pause");
    await click("Skip");
    await until(() => text().includes("3 of 9"), "the set, paused");
    expect(text()).toContain("Paused");
    await act(async () => stage());
    expect(text()).not.toContain("Paused");
  });

  it("the tap that unlocks audio after a reload pauses nothing; the next one does", async () => {
    await storedStart();
    const { cues, calls } = recordingCues(() => false);
    mount({ cues });
    await until(() => text().includes("1 of 9"), "the first step");
    const base = calls.unlock;
    await act(async () => stage());
    expect(calls.unlock).toBe(base + 1);
    expect(text()).not.toContain("Paused");
    await act(async () => stage());
    expect(text()).toContain("Paused");
  });

  it("the session's time left shows on phones too (no longer md and up only)", () => {
    const sheet = css();
    const hidden = sheet.slice(sheet.indexOf(".player-count-title"), sheet.indexOf(".player-tools {"));
    expect(hidden).toContain("display: none");
    expect(hidden).not.toContain(".player-count-left {\n  display: none");
    expect(hidden).not.toMatch(/\.player-count-left,?\s*\{?\s*display: none/);
  });

  it("the screen stays on while paused, and is let go after 10 minutes of it", async () => {
    await storedStart();
    const lock = { held: 0, released: 0 };
    mount({ wake: () => (lock.held++, () => void lock.released++) });
    await until(() => text().includes("1 of 9"), "the first step");
    expect(lock).toEqual({ held: 1, released: 0 });
    await at(T0 + 13 * S);
    await click("Pause");
    await at(T0 + 9 * 60 * S);
    expect(lock).toEqual({ held: 1, released: 0 });
    await at(T0 + 13 * S + 10 * 60 * S);
    expect(lock).toEqual({ held: 1, released: 1 });
    await click("Resume");
    expect(lock).toEqual({ held: 2, released: 1 });
  });

  it("the last 3 s of a timer, in step with its ticks: the ring's colour shifts and the number pulses, a new pulse each second", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    await at(T0 + 44 * S);
    expect(document.querySelector(".player-ring.is-ending")).toBeNull();
    expect(document.querySelector(".player-big.is-ending")).toBeNull();
    // The left side's last 3 s have no ticks (they give way to the right side's get-ready): no pulse.
    await at(T0 + 45 * S);
    expect(document.querySelector(".player-big.is-ending")).toBeNull();
    // The right side's get-ready ticks at 49 and 50 s into go.
    await at(T0 + 49 * S);
    const two = document.querySelector(".player-big.is-ending");
    expect(document.querySelector(".player-ring.is-ending")).not.toBeNull();
    expect(two?.textContent).toBe("0:02");
    await at(T0 + 50 * S);
    const one = document.querySelector(".player-big.is-ending");
    expect(one?.textContent).toBe("0:01");
    expect(one).not.toBe(two);
    // The right side's hold ends with its own ticks (93–95 s).
    await at(T0 + 93 * S);
    expect(document.querySelector(".player-big.is-ending")?.textContent).toBe("0:03");
    // Paused, it waits: no pulse.
    await click("Pause");
    expect(document.querySelector(".player-big.is-ending")).toBeNull();
  });

  it("the pulse is for motion only: reduced motion keeps the colour and drops the pulse", () => {
    const sheet = css();
    const pulse = sheet.indexOf("animation: player-pulse");
    expect(pulse).toBeGreaterThan(-1);
    const motionOk = sheet.lastIndexOf("@media (prefers-reduced-motion: no-preference)", pulse);
    expect(motionOk).toBeGreaterThan(-1);
    // Inside that block: no rule closes the block between its start and the pulse.
    expect(sheet.slice(motionOk, pulse)).not.toMatch(/\n\}/);
    expect(sheet).toMatch(/\.player-ring\.is-ending \.player-ring-fill \{[^}]*stroke: var\(--/);
  });
});

// ── The move's how at a glance (the owner, 2026-10-19: "a bit of the instructions … without opening the whole info
// screen") ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Every summary line on the stage, in order. */
const howtoLines = () => [...document.querySelectorAll<HTMLElement>(".player-howto")].map((p) => p.textContent);
/** The library's own summary of a move (never typed here). */
const summaryOf = (id: string) => exercise(id).text.summary;
/** What sits right under the move's name. */
const underName = () => document.querySelector("h1.player-name")?.nextElementSibling as HTMLElement | null;

describe("the move's how, in one quiet line", () => {
  it("the get-ready, the hold and a set each say their move's summary right under its name — plain words, no control, nothing announced", async () => {
    await storedStart();
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    expect(text()).toContain("Get ready");
    expect(underName()!.tagName).toBe("P");
    expect(underName()!.className).toBe("player-howto");
    expect(underName()!.textContent).toBe(summaryOf("lowLunge"));
    expect(underName()!.closest("button, a, label, [role], [tabindex], [aria-live]")).toBeNull();
    expect(howtoLines()).toEqual([summaryOf("lowLunge")]);
    // The hold itself, once the get-ready is over: the same line, where it was.
    await at(T0 + 13 * S);
    expect(text()).not.toContain("Get ready");
    expect(underName()!.textContent).toBe(summaryOf("lowLunge"));
    await click("Skip");
    await click("Skip");
    await until(() => text().includes("3 of 9"), "the first set");
    expect(underName()!.textContent).toBe(summaryOf("gobletSquat"));
    expect(howtoLines()).toEqual([summaryOf("gobletSquat")]);
  });

  it("a rest says the next move's summary under its Next line", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    await click("Done");
    await click(/^Confirm/);
    await until(() => text().includes("4 of 9"), "the rest");
    const next = document.querySelector(".player-next")!;
    expect(next.textContent).toMatch(/^Next · Goblet squat/);
    expect(next.nextElementSibling?.className).toBe("player-howto");
    expect(next.nextElementSibling?.textContent).toBe(summaryOf("gobletSquat"));
    expect(howtoLines()).toEqual([summaryOf("gobletSquat")]);
  });

  it("a move with no summary draws nothing — no empty line — and neither does a rest before it, nor a move the slice lacks", async () => {
    const b = build();
    const blank = (id: string, summary: string) => ({ ...b.exercises[id]!, text: { ...b.exercises[id]!.text, summary } });
    const { reclinedButterfly: _gone, ...kept } = b.exercises;
    await storedStart(build({ exercises: { ...kept, lowLunge: blank("lowLunge", ""), gobletSquat: blank("gobletSquat", "  ") } }));
    mount();
    await until(() => text().includes("1 of 9"), "the first step");
    expect(document.querySelector(".player-howto")).toBeNull();
    expect(underName()!.className).toBe("player-meta");
    await click("Skip");
    await click("Skip");
    await until(() => text().includes("3 of 9"), "the first set");
    expect(document.querySelector(".player-howto")).toBeNull();
    await click("Done");
    await click(/^Confirm/);
    await until(() => text().includes("4 of 9"), "the rest");
    expect(document.querySelector(".player-next")!.textContent).toMatch(/^Next · Goblet squat/);
    expect(document.querySelector(".player-howto")).toBeNull();
    // A move that has one says it.
    for (let i = 0; i < 10 && !text().includes("8 of 9"); i++) await press("ArrowRight");
    expect(howtoLines()).toEqual([summaryOf("wallSit")]);
    // The new move's how-to opened over it: closed, and on to the stretch, missing from the slice — named by its id,
    // no line under it.
    await press("Escape");
    await press("ArrowRight");
    await until(() => text().includes("9 of 9"), "the stretch");
    expect(document.querySelector("h1.player-name")!.textContent).toBe("reclinedButterfly");
    expect(document.querySelector(".player-howto")).toBeNull();
  });

  it("the set done, its log card is the step: the summary steps aside while the card is open, and is back when it closes", async () => {
    await storedStart();
    mount();
    await toFirstSet();
    expect(howtoLines()).toEqual([summaryOf("gobletSquat")]);
    await click("Done");
    expect(document.querySelector(".player-log")).not.toBeNull();
    expect(document.querySelector(".player-howto")).toBeNull();
    await press("Escape");
    expect(document.querySelector(".player-log")).toBeNull();
    expect(underName()!.textContent).toBe(summaryOf("gobletSquat"));
  });

  it("quiet and short — the soft ink a step down, three lines at most — and on a short screen the ring and the stage's margins make its room", () => {
    const sheet = css();
    const rule = sheet.match(/\n\.player-howto \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("color: var(--ink-soft)");
    expect(rule).toContain("font-size: var(--text-sm)");
    expect(rule).toContain("-webkit-line-clamp: 3");
    expect(rule).toContain("overflow: hidden");
    // After the ring's and the summary's own rules, or theirs would win.
    const short = sheet.indexOf("@media (max-height: 740px)");
    expect(short).toBeGreaterThan(sheet.indexOf("\n.player-ring {"));
    expect(short).toBeGreaterThan(sheet.indexOf("\n.player-howto {"));
    const block = sheet.slice(short, sheet.indexOf("\n}", short));
    expect(block).toMatch(/\.player-ring \{\s*width: min\(180px, 62vw\);/);
    expect(block).toMatch(/\.player-main \{\s*gap: var\(--space-3\);\s*padding-block: var\(--space-4\);/);
    expect(block).toMatch(/\.player-howto \{\s*-webkit-line-clamp: 2;\s*line-clamp: 2;/);
  });

  it("a tap on the summary is the stage's: it pauses the hold, and the next one resumes it", async () => {
    await storedStart();
    mount({ cues: recordingCues(() => true).cues });
    await until(() => text().includes("1 of 9"), "the first step");
    await at(T0 + 13 * S);
    await act(async () => document.querySelector<HTMLElement>(".player-howto")!.click());
    expect(text()).toContain("Paused");
    expect(document.querySelector(".player")!.classList.contains("is-paused")).toBe(true);
    await act(async () => document.querySelector<HTMLElement>(".player-howto")!.click());
    expect(text()).not.toContain("Paused");
    // Nothing opened: the how-to stays the ⓘ's.
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
