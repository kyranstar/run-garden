/**
 * When a new build reaches the phone.
 *
 * The service worker swaps in silently (skipWaiting + clientsClaim, vite.config.ts), but the page already open keeps
 * running the old bundle: an installed PWA brought back from the app switcher makes no navigation, so the new build
 * painted only after iOS happened to throw the app out of memory. main.tsx now asks for a new worker on launch, each
 * time the app comes back into view and hourly in view (as before), and when a new one takes over it reloads, but only
 * at a moment that can't cost anything:
 *
 * - within FRESH_MS of the app being opened or brought back into view (the screen the person is looking at is the one
 *   they just came back to, not one they are halfway through),
 * - with nothing being typed (a focused text box, text area, select or editable element),
 * - and not on a screen that holds live or unsaved work: a session in the player, onboarding, or the Studio.
 *
 * Any other time the reload waits for the next time the app comes back into view. So a deploy is on the phone by the
 * second time the app is opened after it, at the latest, and never reloads under a running session or a half-typed box.
 * Same rule as the chess trainer's ADR-094.
 */
export const UPDATES = {
  /** Asks for a new service worker this often while the app stays in view. */
  CHECK_EVERY_MS: 60 * 60 * 1000,
  /** A new build that takes over this soon after the app came into view is loaded at once. */
  FRESH_MS: 30_000,
} as const;

export interface UpdateMoment {
  now: number;
  /** When the app was last opened or brought back into view. */
  shownAt: number;
  visible: boolean;
  /** location.pathname */
  path: string;
  /** A text box, text area, select or editable element has the focus. */
  typing: boolean;
}

/** Screens that hold live or unsaved work: a reload there could stop a session or drop a draft. */
const BUSY_PATH = /^\/(session|onboarding|studio)(\/|$)/;

export function busyPath(path: string): boolean {
  return BUSY_PATH.test(path);
}

export function shouldReload(m: UpdateMoment): boolean {
  return m.visible && !m.typing && !busyPath(m.path) && m.now - m.shownAt <= UPDATES.FRESH_MS;
}

/** What the page says about this moment, for shouldReload. */
export function momentOf(
  doc: Pick<Document, "visibilityState" | "activeElement">,
  path: string,
  now: number,
  shownAt: number,
): UpdateMoment {
  const el = doc.activeElement as HTMLElement | null;
  const typing = !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? ""));
  return { now, shownAt, visible: doc.visibilityState === "visible", path, typing };
}
