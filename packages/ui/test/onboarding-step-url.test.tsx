// @vitest-environment jsdom
/**
 * Onboarding keeps its step in the address (`/onboarding?step=calendar`), not in component memory (quick fixes):
 *
 *  - each Continue and Back writes the step into the URL;
 *  - a reload — the wizard mounted afresh at that URL — resumes the same step;
 *  - Calendar's Connect sends Google sign-in back to the Calendar step, and that return resumes there even though COROS
 *    is connected by then (it used to land on "You're already set up");
 *  - with no step in the URL a connected account still sees "already set up", and "Run setup again anyway" puts the
 *    first step in the URL.
 *
 * Rendered against a stubbed worker. Synthetic data only.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_USER_PREFERENCES } from "@rg/domain";
import { Onboarding, onboardingPath, stepIndexOf } from "../src/screens/onboarding.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let location = "";

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

function LocationProbe() {
  const l = useLocation();
  location = `${l.pathname}${l.search}`;
  return null;
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 300; i += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`waited for ${what}\n${host?.textContent}`);
}

/** The onboarding route at `url`, as a page load: a new query client and router, nothing carried over. */
async function load(url: string, o: { corosConnected: boolean }) {
  act(() => root?.unmount());
  host?.remove();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (u: string) => {
      const path = u.replace(/\?.*$/, "");
      const body =
        path === "/api/plan/today"
          ? { sync: { corosConnected: o.corosConnected, calendarConnected: false, pendingCorosJobs: 0, corosWritesEnabled: false } }
          : path === "/api/coros/status"
            ? { connected: o.corosConnected }
            : path === "/api/settings"
              ? { prefs: DEFAULT_USER_PREFERENCES, llm: null }
              : path === "/api/calendar/preview"
                ? { days: [], eventCount: 0 }
                : path === "/api/auth/me"
                  // The COROS step's Settings card reads `connections` (settings.tsx); `{}` made it throw whenever this
                  // answer landed before the test ended — the test's one flake.
                  ? { userId: "u", email: "fixture@example.com", connections: [], fixtureMode: true, restore: null }
                  : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const routes = createElement(
    Routes,
    null,
    createElement(Route, {
      path: "/onboarding",
      element: createElement("div", null, createElement(LocationProbe), createElement(Onboarding, { onDone: () => undefined })),
    }),
  );
  act(() => {
    root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [url] }, routes)));
  });
  await until(() => !host!.textContent!.includes("One moment"), "onboarding");
}

const words = () => (host?.textContent ?? "").replace(/\s+/g, " ");
const press = async (label: string) => {
  const b = [...host!.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`no "${label}" button in\n${words()}`);
  await act(async () => b.click());
};
const onCalendarStep = () => words().includes("Run Garden uses Google Calendar to:");

describe("onboarding's step in the URL", () => {
  it("each step is written into the address, and a reload resumes it", async () => {
    await load("/onboarding", { corosConnected: false });
    expect(words()).toContain("Get started");
    await press("Get started");
    expect(location).toBe("/onboarding?step=coros");
    await until(() => words().includes("Skip for now"), "the COROS step");
    await press("Skip for now");
    expect(location).toBe("/onboarding?step=calendar");
    expect(onCalendarStep()).toBe(true);

    // Reload: everything in memory is gone, the address is not.
    await load(location, { corosConnected: false });
    expect(onCalendarStep()).toBe(true);

    await press("Back");
    expect(location).toBe("/onboarding?step=coros");
  });

  it("returning from Google's sign-in lands on the Calendar step, though COROS is connected by then", async () => {
    await load(onboardingPath("calendar"), { corosConnected: false });
    const connect = [...host!.querySelectorAll<HTMLAnchorElement>("a")].find((a) => a.textContent?.includes("Connect Google Calendar"))!;
    const href = new URL(connect.getAttribute("href")!, "https://app.example");
    expect(href.pathname).toBe("/api/auth/google/start");
    expect(href.searchParams.get("mode")).toBe("calendar");
    expect(href.searchParams.get("redirect")).toBe("/onboarding?step=calendar");

    await load(href.searchParams.get("redirect")!, { corosConnected: true });
    expect(words()).not.toContain("You're already set up");
    expect(onCalendarStep()).toBe(true);
  });

  it("with no step in the address a connected account is already set up; running setup again starts at the first step", async () => {
    await load("/onboarding", { corosConnected: true });
    expect(words()).toContain("You're already set up");
    await press("Run setup again anyway");
    expect(location).toBe("/onboarding?step=value");
    expect(words()).toContain("Get started");
  });

  it("a step the wizard doesn't have is no step", () => {
    expect(stepIndexOf("calendar")).toBe(2);
    expect(stepIndexOf(null)).toBeNull();
    expect(stepIndexOf("nope")).toBeNull();
  });
});
