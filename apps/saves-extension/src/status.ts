import { ADDED_LINE, alreadyInLine, HEALTH_LABELS, HEALTH_MARKS, redLine } from "@rg/saves";
import type { HealthColor, HealthLight, ImportHealthDto, LinkDto, SavePostStatus, SavesStatusDto } from "@rg/saves";
import { TOKEN_REFUSED } from "./errors.js";

// The popup's view of the import, as plain data: pure, so it is tested without a browser. The headline is the
// pipeline's health (the app's state); one post's trouble shows on that post's row, never in the headline — but while a
// health light is red the headline is never "Up to date" (audit 2026-11-05, bug 7). Under it, the health row (design
// 2026-11-05 §3.2): seven lights, the worst one's line, each light's failures one tap down. Every post opens its trail
// in the app (`/studio/saves/posts/:id`).

export type PopupAction = "check_now" | "process_anyway" | "retry" | "options";

/** What the background reports while no token is saved: the popup heads with it and points to Options. (The app URL
 * comes filled in with the build's own, so the token is what is missing.) */
export const NOT_CONFIGURED = "Add the app's token in Options";
/** What the background reports when the app refused the saved token (a 401): the popup heads with it, with Options. */
export { TOKEN_REFUSED };

/** The app errors the popup heads with in its own words (and answers with Options), never "App unreachable". */
const OPTIONS_FIXES: ReadonlySet<string> = new Set([NOT_CONFIGURED, TOKEN_REFUSED]);

/** A link only to an https page; anything else (javascript:, data:, http:) is plain text. */
export function safeHref(url: string): string | null {
  return url.startsWith("https://") ? url : null;
}

/**
 * A page of the app, at the app URL the options saved: an https origin, or a local http one (a dev build) — else null.
 * The popup's links into the app (a post's trail) are built only through here.
 */
export function appHref(appUrl: string | null | undefined, path: string): string | null {
  if (!appUrl) return null;
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  return `${url.origin}${path}`;
}

/** A post's trail in the app: the batches with that post's sheet open. */
const trailPath = (postId: string): string => `/studio/saves/posts/${encodeURIComponent(postId)}`;

/** A post key as the app's routes take it: 1 to 64 characters of the shortcode alphabet. */
export function isPostKey(key: unknown): key is string {
  return typeof key === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(key);
}

export interface PopupPost {
  id: string;
  /** Its source, which the popup's Retry and Process anyway name (an older app gives none: the feed's). */
  source: string | null;
  key: string;
  url: string;
  /** Its trail in the app, else null (no app URL saved). */
  trailHref: string | null;
  creator: string;
  status: string;
  reason: string | null;
  actions: PopupAction[];
}

/** One of a light's failures: the post, when, why; its trail in the app; the key Retry names, when the popup can. */
export interface PopupFailure {
  title: string;
  when: string;
  why: string;
  href: string | null;
  retryKey: string | null;
  /** The source Retry names with the key (null: the feed's). */
  retrySource: string | null;
  /** A read that failed before its post: the link Retry pastes again (audit 2026-11-06, I3), else null. */
  retryLink: string | null;
}

/** One light of the health row: its label, colour, glyph and word (never colour alone), its line, its failures. */
export interface PopupLight {
  light: HealthLight;
  label: string;
  color: HealthColor;
  mark: string;
  word: string;
  line: string | null;
  failures: PopupFailure[];
}

export interface PopupCheck {
  when: string;
  counts: string;
  error: string | null;
}

export interface PopupModel {
  headline: string;
  /** A check is running: the headline says so, Check now waits, and the popup re-reads the status while it lasts. */
  checking: boolean;
  /** Why the status could not be read (the app error), else "". */
  detail: string;
  lastCheck: string;
  nextCheck: string;
  /** "3 waiting" while calls to the app wait in the local queue, else "". */
  queue: string;
  totals: string;
  checks: PopupCheck[];
  posts: PopupPost[];
  spend: string;
  actions: PopupAction[];
  /** The health row, in its order; empty when the health could not be read. */
  lights: PopupLight[];
  /** The worst light's line while one isn't green, else "". */
  healthLine: string;
}

export interface PopupInput {
  status: SavesStatusDto | null;
  appError: string | null;
  queueSize: number;
  nextCheckAt: number | null;
  now: number;
  /** The background's word that a check is running in it right now (absent from an older background). */
  checking?: boolean;
  /** The health row's read (`GET /api/saves/health`): null when it could not be read. */
  health?: ImportHealthDto | null;
  /** The app URL the options saved: the popup's links into the app. */
  appUrl?: string | null;
}

/**
 * Is a check in progress? Only by the background's own word: a check row the app still holds open says the worker that
 * ran it died (bad wifi, a sleep, a reload) — the first live night a reloaded popup read such a row as running and kept
 * Check now locked (2026-10-26). The open row reads "did not finish"; Check now starts a fresh check.
 */
export function isChecking(input: PopupInput): boolean {
  return input.checking === true;
}

/** The newest check row the app holds open while no check runs here: it died with its worker. */
export function lastCheckDied(input: PopupInput): boolean {
  const newest = input.status?.checks[0];
  return !input.checking && !!newest && newest.finishedAt === null;
}

export const CHECKING = "Checking…";
export const CHECK_DIED = "The extension didn't finish the last check — Check now starts a new one";

const HEADLINES: Record<Exclude<SavesStatusDto["state"], "error">, string> = {
  ok: "Up to date",
  // Before any check has run: nothing is up to date yet (verbatim audit gap 10; an added state — the six keep their copy).
  idle: "No check yet",
  login_needed: "Instagram wants you to log in again",
  feed_changed: "Instagram changed something — the extension needs an update",
  paused_budget: "Paused — import budget",
};

/** The checks the popup lists (spec §8: the last 10, each with its filtered count). */
const MAX_CHECKS = 10;
const MAX_POSTS = 8;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function span(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))} min`;
  if (ms < DAY) return `${Math.round(ms / HOUR)} h`;
  return `${Math.round(ms / DAY)} d`;
}

/** "2 h ago", or "just now" within a minute. */
export function ago(iso: string | null, now: number): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "never";
  const d = now - t;
  return d < MINUTE ? "just now" : `${span(d)} ago`;
}

function until(at: number | null, now: number): string {
  if (at === null) return "—";
  const d = at - now;
  return d < MINUTE ? "soon" : `in ${span(d)}`;
}

const dollars = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;

function postActions(status: SavePostStatus): PopupAction[] {
  return status === "filtered_out" ? ["process_anyway"] : status === "failed" ? ["retry"] : [];
}

function headlineOf(input: PopupInput): string {
  const { status } = input;
  // No token, or one the app refused: what to do, never "App unreachable" (audit 2026-11-06, I1).
  if (!status) return input.appError && OPTIONS_FIXES.has(input.appError) ? input.appError : "App unreachable";
  if (isChecking(input)) return CHECKING;
  // A red light: never "Up to date" (nor "No check yet", which says nothing is wrong) — the worst light's line.
  const red = redLine(input.health);
  if (red && (status.state === "ok" || status.state === "idle")) return red;
  if (status.state !== "error") return HEADLINES[status.state];
  return `Error: ${input.appError ?? status.checks[0]?.errorCode ?? "the last check failed"}`;
}

/** The health row's lights, each with its failures; a failure's Retry only for a post the popup lists with Retry or
 * Process anyway (it names posts by their key). */
function lightsOf(input: PopupInput, posts: readonly { id: string; key: string; source?: string | null; actions: PopupAction[] }[]): PopupLight[] {
  const health = input.health;
  if (!health || !Array.isArray(health.lights)) return [];
  const retryable = new Map(posts.filter((p) => p.actions.length > 0).map((p) => [p.id, { key: p.key, source: p.source ?? null }]));
  return health.lights.map((l) => ({
    light: l.light,
    label: HEALTH_LABELS[l.light] ?? l.light,
    color: l.color,
    mark: HEALTH_MARKS[l.color]?.mark ?? "–",
    word: HEALTH_MARKS[l.color]?.word ?? "",
    line: l.line,
    failures: l.failures.map((f) => ({
      title: f.title,
      when: ago(f.at, input.now),
      why: f.why,
      href: f.postId ? appHref(input.appUrl, trailPath(f.postId)) : null,
      retryKey: f.postId ? (retryable.get(f.postId)?.key ?? null) : null,
      retrySource: f.postId ? (retryable.get(f.postId)?.source ?? null) : null,
      retryLink: !f.postId && typeof f.retryLink === "string" && safeHref(f.retryLink) ? f.retryLink : null,
    })),
  }));
}

export function popupModel(input: PopupInput): PopupModel {
  const { status, now } = input;
  const checking = isChecking(input);
  const all = (status?.posts ?? []).map((p) => ({ id: p.id, key: p.key, source: p.source ?? null, actions: postActions(p.status) }));
  const posts: PopupPost[] = (status?.posts ?? [])
    .map((p) => ({
      id: p.id,
      source: p.source ?? null,
      key: p.key,
      url: p.url,
      trailHref: appHref(input.appUrl, trailPath(p.id)),
      creator: p.creator.name ?? p.creator.handle,
      status: p.status.replace(/_/g, " "),
      reason: p.status === "failed" ? (p.error ?? p.reason) : p.reason,
      actions: postActions(p.status),
    }))
    // Posts that want a hand first; the rest keep the app's order (newest first).
    .sort((a, b) => Number(b.actions.length > 0) - Number(a.actions.length > 0))
    .slice(0, MAX_POSTS);

  const offered = new Set(posts.flatMap((p) => p.actions));
  const actions: PopupAction[] = status ? ["check_now"] : [input.appError && OPTIONS_FIXES.has(input.appError) ? "options" : "retry"];
  for (const a of ["process_anyway", "retry"] as const) if (offered.has(a) && !actions.includes(a)) actions.push(a);

  return {
    headline: headlineOf(input),
    // The headline already says a token's trouble: no line under it saying it again.
    detail: status ? (lastCheckDied(input) ? CHECK_DIED : "") : input.appError && OPTIONS_FIXES.has(input.appError) ? "" : (input.appError ?? ""),
    lastCheck: ago(status?.lastCheckAt ?? null, now),
    nextCheck: until(input.nextCheckAt, now),
    queue: input.queueSize > 0 ? `${input.queueSize} waiting` : "",
    totals: status ? `${status.totals.moves} moves from ${status.totals.posts} posts` : "",
    checking,
    checks: (status?.checks ?? []).slice(0, MAX_CHECKS).map((c, i) => ({
      when: ago(c.startedAt, now),
      counts:
        c.finishedAt !== null
          ? `${c.found} found · ${c.fresh} new · ${c.filtered} filtered · ${c.extracted} extracted · ${c.failed} failed`
          : i === 0 && checking
            ? "in progress"
            : "not finished",
      error: c.errorCode,
    })),
    posts,
    spend: status ? `${dollars(status.spend.spentMicros)} of ${dollars(status.spend.capMicros)} this month` : "",
    actions,
    lights: status ? lightsOf(input, all) : [],
    healthLine: status ? (input.health?.worst ?? "") : "",
  };
}

// --- Pasted links (design 2026-11-05 §3.1): the field's answer, and the recent links (the app's, merged with what the
// extension still holds that the app hasn't got).

/** A link the extension holds until the app has it (links.ts `LocalLink`). */
export interface PopupLocalLink {
  source: string;
  key: string;
  url: string;
  error: { code: string; message: string } | null;
}

/** The background's answer to the field's Add. `waiting`: the app couldn't be reached, so the link is kept here until it can. */
export type AddLinkAnswer =
  | { ok: true; added: true; waiting?: boolean }
  | { ok: true; known: { postId: string; firstSeenAt: string } }
  | { ok: false; message: string };

export type PopupLinkAction =
  | { kind: "add"; url: string; label: "Retry" }
  | { kind: "process"; source: string; key: string; label: "Retry" | "Import anyway" };

export interface PopupLink {
  /** The video's or post's title (a stranger's words: text), else its link. */
  title: string;
  words: string;
  /** Its trail in the app, once the app has its post. */
  href: string | null;
  action: PopupLinkAction | null;
}

/** The field's answer in a line. */
export function addAnswerLine(a: AddLinkAnswer): string {
  if (!a.ok) return a.message;
  if ("known" in a) return alreadyInLine(a.known.firstSeenAt);
  return a.waiting ? KEPT_LINE : ADDED_LINE;
}

/** A link added while the app can't be reached: it waits here, and goes once the app answers. */
export const KEPT_LINE = "Kept here — the extension sends it to the app once it can reach it.";

/**
 * Why the links the extension still holds aren't moving, while the app can't be asked: the token refused or missing,
 * or the app unreachable — so they read "Waiting …", never "Reading" (audit 2026-11-06, I1). Null while the app answers.
 */
export function linksHeld(input: Pick<PopupInput, "status" | "appError">): string | null {
  if (input.status) return null;
  if (input.appError === TOKEN_REFUSED) return "Waiting — the app refused the token";
  if (input.appError === NOT_CONFIGURED) return "Waiting — add the app's token in Options";
  return "Waiting for the app";
}

/** A known link's trail in the app. */
export const linkTrailHref = (appUrl: string | null | undefined, postId: string): string | null => appHref(appUrl, trailPath(postId));

const MAX_LINKS = 8;

/** The recent links: the ones only the extension holds first (reading, or failed with Retry), then the app's. */
export function popupLinks(
  app: readonly LinkDto[] | null,
  local: readonly PopupLocalLink[],
  appUrl: string | null | undefined,
  /** `linksHeld`: why the links held here aren't moving now (the app refused the token, …), else null. */
  held: string | null = null,
): PopupLink[] {
  const known = new Set((app ?? []).map((l) => `${l.source}:${l.key}`));
  const mine: PopupLink[] = local
    .filter((l) => !known.has(`${l.source}:${l.key}`))
    .map((l) => ({
      title: l.url,
      words: l.error ? `Failed: ${l.error.message}` : (held ?? "Reading"),
      href: null,
      action: l.error ? { kind: "add", url: l.url, label: "Retry" } : null,
    }));
  const theirs: PopupLink[] = (app ?? []).map((l) => ({
    title: l.title || l.url,
    words: l.words,
    href: l.postId ? appHref(appUrl, trailPath(l.postId)) : null,
    action:
      l.action === "import_anyway"
        ? { kind: "process", source: l.source, key: l.key, label: "Import anyway" }
        : l.action === "retry"
          ? l.postId
            ? { kind: "process", source: l.source, key: l.key, label: "Retry" }
            : { kind: "add", url: l.url, label: "Retry" }
          : null,
  }));
  return [...mine, ...theirs].slice(0, MAX_LINKS);
}
