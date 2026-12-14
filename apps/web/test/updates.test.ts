import { describe, expect, it } from "vitest";
import { UPDATES, busyPath, momentOf, shouldReload, type UpdateMoment } from "../src/updates.js";

const T = 1_000_000;
const fresh = (over: Partial<UpdateMoment> = {}): UpdateMoment => ({
  now: T + 5_000,
  shownAt: T,
  visible: true,
  path: "/",
  typing: false,
  ...over,
});

describe("shouldReload: a new build is loaded only where it can't cost anything", () => {
  it("right after the app comes back into view, on an ordinary screen", () => {
    expect(shouldReload(fresh())).toBe(true);
    expect(shouldReload(fresh({ path: "/plan" }))).toBe(true);
    expect(shouldReload(fresh({ now: T + UPDATES.FRESH_MS }))).toBe(true);
  });

  it("not later in a visit: that waits for the next return", () => {
    expect(shouldReload(fresh({ now: T + UPDATES.FRESH_MS + 1 }))).toBe(false);
  });

  it("never with the app out of view or a box being typed in", () => {
    expect(shouldReload(fresh({ visible: false }))).toBe(false);
    expect(shouldReload(fresh({ typing: true }))).toBe(false);
  });

  it("never in a running session, onboarding or the Studio", () => {
    for (const path of ["/session/abc", "/onboarding", "/studio", "/studio/build/x"]) {
      expect(busyPath(path)).toBe(true);
      expect(shouldReload(fresh({ path }))).toBe(false);
    }
    for (const path of ["/", "/growth", "/settings", "/sessions", "/studios"]) expect(busyPath(path)).toBe(false);
  });
});

describe("momentOf", () => {
  const doc = (tagName: string | null, isContentEditable = false, visibilityState: DocumentVisibilityState = "visible") =>
    ({ visibilityState, activeElement: tagName === null ? null : ({ tagName, isContentEditable } as unknown as Element) }) as Pick<
      Document,
      "visibilityState" | "activeElement"
    >;

  it("reads typing from the focused element", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) expect(momentOf(doc(tag), "/", T, T).typing).toBe(true);
    expect(momentOf(doc("DIV", true), "/", T, T).typing).toBe(true);
    expect(momentOf(doc("BODY"), "/", T, T).typing).toBe(false);
    expect(momentOf(doc("BUTTON"), "/", T, T).typing).toBe(false);
    expect(momentOf(doc(null), "/", T, T).typing).toBe(false);
  });

  it("reads visibility and keeps the path", () => {
    const m = momentOf(doc("BODY", false, "hidden"), "/session/1", T + 1, T);
    expect(m).toEqual({ now: T + 1, shownAt: T, visible: false, path: "/session/1", typing: false });
  });
});
