// @vitest-environment jsdom
/**
 * Wrapped's story (screens/wrapped/wrapped.tsx), rendered whole: it opens on the year, a tap on the right or → moves
 * on, a tap on the left or ← goes back, Escape closes, and the last slide offers the way home and the way round again.
 * Every slide renders without throwing. Synthetic data only (wrapped-fixture.ts).
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WrappedStory } from "../src/screens/wrapped/wrapped.js";
import { wrappedSlides } from "../src/screens/wrapped/wrapped-model.js";
import { syntheticYear } from "./wrapped-fixture.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onHome = vi.fn();
const data = syntheticYear();
const count = wrappedSlides(data, { units: "km", weightUnit: "kg" }).length;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  onClose.mockReset();
  onHome.mockReset();
  act(() => root.render(createElement(WrappedStory, { data, units: "km", weightUnit: "kg", onClose, onHome })));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const slideKind = () => host.querySelector(".wr-slide")!.className.replace(/.*wr-slide-/, "");
const click = (sel: string) => act(() => (host.querySelector(sel) as HTMLButtonElement).click());
const key = (k: string) => act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: k })));

describe("WrappedStory", () => {
  it("opens on the year, with a segment for every slide", () => {
    expect(slideKind()).toBe("intro");
    expect(host.querySelector(".wr-year")?.textContent).toBe("2026");
    expect(host.querySelectorAll(".wr-seg")).toHaveLength(count);
    expect(host.querySelector(".wr-progress")?.getAttribute("aria-label")).toBe(`Slide 1 of ${count}`);
  });

  it("moves on with a tap on the right or →, and back with the left or ←", () => {
    click(".wr-tap-next");
    expect(slideKind()).toBe("ring");
    key("ArrowRight");
    expect(slideKind()).toBe("months");
    key("ArrowLeft");
    click(".wr-tap-prev");
    expect(slideKind()).toBe("intro");
    // Not before the first.
    expect((host.querySelector(".wr-tap-prev") as HTMLButtonElement).disabled).toBe(true);
  });

  it("renders every slide, and the last offers home and the way round again", () => {
    for (let i = 1; i < count; i++) {
      key("ArrowRight");
      expect(host.querySelector(".wr-slide")).not.toBeNull();
    }
    expect(slideKind()).toBe("outro");
    expect(host.textContent).toContain("That was 2026.");
    click(".wr-actions .wr-btn:not(.wr-btn-quiet)");
    expect(onHome).toHaveBeenCalledTimes(1);
    click(".wr-actions .wr-btn-quiet");
    expect(slideKind()).toBe("intro");
  });

  it("closes on Escape and on the close button", () => {
    key("Escape");
    click(".wr-close");
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
