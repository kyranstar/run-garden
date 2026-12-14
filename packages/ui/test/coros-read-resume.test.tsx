// @vitest-environment jsdom
/**
 * RAIN WHEN THE APP COMES BACK (review 2026-12-14, card 2). A resumed PWA does no navigation and the shell mounts once,
 * so the COROS pull that ran only on mount left the garden dry after a run until the half-hourly sweep. The read-now
 * query now pulls again when the page becomes visible, and a pull that ingested a run refreshes the garden.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCorosReadNow } from "../src/screens/use-coros-read.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
let visibility: DocumentVisibilityState = "visible";

function Probe() {
  const { state } = useCorosReadNow();
  return createElement("span", null, state);
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); // bubbles to window, as a browser fires it
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the COROS pull on resume", () => {
  it("pulls again when the app is shown after a while, and a pull that ingested a run refreshes the garden", async () => {
    const answers = [{ status: "ok", ingested: 0 }, { status: "ok", ingested: 1 }];
    const reads = vi.fn(async () => {
      const body = answers[Math.min(reads.mock.calls.length - 1, answers.length - 1)];
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", reads);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
    });
    await settle();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe("ok");

    // Back within the freshness window: no second pull.
    setVisibility("hidden");
    setVisibility("visible");
    await settle();
    expect(reads).toHaveBeenCalledTimes(1);

    // A run later: the app is shown again past the window and pulls.
    const later = Date.now() + 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    setVisibility("hidden");
    setVisibility("visible");
    await settle();
    expect(reads).toHaveBeenCalledTimes(2);
    const keys = invalidate.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey[0]);
    expect(keys).toContain("garden");
    expect(keys).toContain("today");
    // No "checking" flash on a resume: the earlier answer stands while the new pull runs.
    expect(host.textContent).toBe("ok");
  });

  it("an app opened in the background waits, then pulls when first shown", async () => {
    visibility = "hidden";
    const reads = vi.fn(async () => new Response(JSON.stringify({ status: "ok", ingested: 0 }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", reads);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
    });
    await settle();
    expect(reads).toHaveBeenCalledTimes(0);
    setVisibility("visible");
    await settle();
    expect(reads).toHaveBeenCalledTimes(1);
  });
});
