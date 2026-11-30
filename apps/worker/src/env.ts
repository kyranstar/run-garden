import type { RunWire } from "@rg/domain";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;

  APP_URL: string;
  FIXTURE_MODE: string;
  AI_DEFAULT_ENABLED: string;
  /** "1" on the staging Worker: no crons, outbound fetch guarded. Var. */
  STAGING?: string;
  /** "1" turns on the hash-only parity endpoints (/api/admin/parity/*)
   * outside staging. Var; unset in production unless a rehearsal needs it. */
  PARITY_ENABLED?: string;
  /** "1" lets POST /api/import/standalone write (a dry run always answers). Off until the Phase 2d garden gate keeps
   * imported history out of the garden; 2d sets it in the same change. Var. */
  IMPORT_ENABLED?: string;
  /** "1" turns on program sessions on the watch (Phase 3, spec §6): the watch routes answer and queued pushes run.
   * A global switch, not a preference (ruling 3-R4). Absent (off) in every environment until the owner-approved first
   * push; off, nothing Phase 3 adds writes to COROS (unpushes and deletes still run, ruling 3-R10). Var. */
  WATCH_PUSH_ENABLED?: string;
  /** "1" turns on the coach designer (Stage 3): the `/api/coach/runs` routes answer and the hourly sweep steps
   * orphaned runs. Absent (a 404, no sweep) in production until the owner turns it on; on in local dev and the
   * fixture stack; always on in staging. Var. */
  COACH_DESIGNER?: string;
  /** "1" runs the coach designer's steps in a Durable Object's alarm (coach-run-stepper.ts), never in a client's
   * request: a closed tab can't kill a step. Anything else: the step runs in `POST /api/coach/runs/:id/step` itself, as
   * before. On in production (inert while the coach is off), local dev and the fixture stack; absent in staging. Var. */
  COACH_STEP_ALARM?: string;
  /** The coach's run stepper, one object per main run (`CoachRunStepper`, SQLite-backed). Absent: the switch is off. */
  COACH_RUN_STEPPER?: DurableObjectNamespace;
  /** "1" lets the hourly pass draft a coach plan's next stretch when the plan continues and is ending (plans with a
   * purpose §4.2; plan-drafts.ts): one coach run per ending, the only spend the athlete doesn't start. On only with the
   * step alarm too (`planDraftsOn`: a run with no alarm never steps) and the coach designer. Anything else, absent
   * everywhere until the owner turns it on: no draft, and every plan asks as it did. Var. */
  PLAN_DRAFTS?: string;
  /** "1" runs the THREAD coach (the old Plan coach, coach-wake.ts): Plan visits advise wakes, `/wake`, `/message` and a
   * question's answer wake it, and `/state` and the hourly cron mark its triggers. Anything else (absent in production,
   * §8 §6): it has stepped back — its routes answer for cached old clients without a wake, its old proposals stay
   * approvable, and its free signals are the coach's "needs you" chips (coach-nudges.ts). The escape hatch: set it as a
   * Worker var or secret, no deploy. Var. */
  THREAD_COACH?: string;
  /** "1" puts designed runs on the v2 run wire (§8 phase 2): a distance as a distance (`targetType 5`) and a part's
   * rounds as one repeat group. Anything else (absent everywhere, pinned): v1, phase 1's wire — every step a time, the
   * repeats written out. The owner's live check reads both through `POST /api/coros/spike/run-wire` first. Var. */
  RUN_WIRE_V2?: string;
  /** Fixture mode only (the fixture stack, local dev): a design call's deadline in ms, shorter than the 10 minutes
   * (llm-messages.ts `designModelTimeoutMs`), so the e2e's takeover of a step that died waits seconds, not 11 minutes.
   * Ignored outside fixture mode; never set in wrangler.toml (pinned). Var. */
  FIXTURE_MODEL_TIMEOUT_MS?: string;
  /** "1" lets the owner's phone ask this server to research a request (LifeOS build 2b-A; services/lifeos-research.ts): the
   * `/api/native/research` routes answer and a run's steps go in the run stepper's alarm, so it needs the step alarm too
   * (`researchOn`). Anything else, absent everywhere until the owner's go: every research route is a 404, a live run fails
   * at its next step (`switch_off`) and the phone falls back to its own research. Var. */
  LIFEOS_RESEARCH?: string;
  /** The music dock's Spotify app (2026-10-17): the owner's Client ID (public in a PKCE flow, so a var, not a secret).
   * Empty or unset, every `/api/music` route is a 404 and the dock draws nothing (routes/music.ts). Var. */
  SPOTIFY_CLIENT_ID?: string;

  // Secrets
  SESSION_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string; // base64, 32 bytes
  ALLOWED_GOOGLE_EMAIL: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;


  /** Vercel AI Gateway (OpenAI-compatible) — the only LLM path. Secret. */
  AI_GATEWAY_API_KEY?: string;
  /** Model slug behind the gateway; defaults to anthropic/claude-haiku-4.5. Var. */
  AI_GATEWAY_MODEL?: string;
  /** Override the gateway base URL if needed. Var. Ignored in fixture mode. */
  AI_GATEWAY_BASE_URL?: string;
  /** Fixture mode only: a recorded-model server on loopback (the coach replay
   * specs'). The one model a fixture-mode wake may call; without it, or when
   * it is not loopback, the wake answers with a canned reply. Var. */
  FIXTURE_MODEL_URL?: string;
  /** Plan Studio strong-tier model (full generate/major-revise); defaults to anthropic/claude-opus-5. Var. */
  AI_STUDIO_MODEL_STRONG?: string;
  /** Plan Studio cheap-tier model (minor edits); defaults to anthropic/claude-haiku-4.5. Var. */
  AI_STUDIO_MODEL_EDIT?: string;
  /** Ambient coach-read model; defaults to the strong tier. Var. */
  AI_COACH_READ_MODEL?: string;
  /** The coach designer's model on the gateway's native Messages endpoint (Stage 3); defaults to
   * anthropic/claude-opus-5.5 (llm-messages.ts). Var. */
  AI_DESIGN_MODEL?: string;
  /** Optional official COROS MCP bearer token for cloud reads / capability probing. */
  COROS_MCP_URL?: string;
  COROS_MCP_TOKEN?: string;
  /** SHA-256 (hex) of the token LifeOS reads the plan with (`/api/lifeos/plan`). Unset: the endpoint is off. Secret. */
  LIFEOS_TOKEN_SHA256?: string;
  /** SHA-256 (hex) of the token the saves extension posts with (`/api/saves/*`). Unset: the endpoints are off. Secret. */
  SAVES_TOKEN_SHA256?: string;
  /** The saved-posts import switch: only "1" is on (`savesImportEnabled`). Absent in production until the owner turns it on. Var. */
  SAVES_IMPORT?: string;
  /** The saved-posts filter's model (gateway id), also the matching judge's; unset: `FILTER_MODEL_DEFAULT` in services/saves-filter.ts. Var. */
  SAVES_FILTER_MODEL?: string;
  /** The extraction relay's body cap in bytes (default 20_000_000). */
  SAVES_RELAY_MAX_BYTES?: string;
  /** Only "1" creates new saves batches `held` (no release, no notice) for a bootstrap's curation; absent: `released` (services/saves-batches.ts). Unset in production since the saves-flow redesign; the switch remains for a future bootstrap. Var. */
  SAVES_HOLD_BATCHES?: string;
  /** Native device sign-in's kill switch (SLICE-CONTRACT revision 2 §10.2): only "1" is on (`nativeDevicesEnabled`). A
   * Worker SECRET, never a [vars] entry: a secret survives deploys, a declared var is reset by the next one. Anything else
   * (absent in every environment until the owner turns it on): a device token is 401 `device_access_off` on every route,
   * and pairing (minting, redeeming, confirming) is 404. Listing and revoking devices answer either way. Secret. */
  NATIVE_DEVICES?: string;
}

export const stagingEnabled = (env: Env): boolean => env.STAGING === "1";

/** The watch switch (Phase 3): only "1" is on. A missing env (a test host with none) is off. */
export const watchPushEnabled = (env: Env | undefined): boolean => env?.WATCH_PUSH_ENABLED === "1";

/** The coach designer's switch: staging, or COACH_DESIGNER = "1". A missing env (a test host with none) is off. */
export const coachDesignerEnabled = (env: Env | undefined): boolean =>
  !!env && (stagingEnabled(env) || env.COACH_DESIGNER === "1");

/** The run wire (§8 phase 2): only "1" is v2. A missing env (a test host with none) is v1. */
export const runWireOf = (env: Env | undefined): RunWire => (env?.RUN_WIRE_V2 === "1" ? "v2" : "v1");

/** The thread coach's switch (§8 §6): only "1" is on. A missing env (a test host with none) is off. */
export const threadCoachEnabled = (env: Env | undefined): boolean => env?.THREAD_COACH === "1";

export function fixtureModeEnabled(env: Env): boolean {
  return env.FIXTURE_MODE === "1";
}

/** The saved-posts import (`/api/saves/*`): only "1" is on. A missing env (a test host with none) is off. */
export const savesImportEnabled = (env: Env | undefined): boolean => env?.SAVES_IMPORT === "1";

/** Native device sign-in (`NATIVE_DEVICES`, a secret): only "1" is on. A missing env (a test host with none) is off. */
export const nativeDevicesEnabled = (env: Env | undefined): boolean => env?.NATIVE_DEVICES === "1";
