# Architecture

Run Garden as the code stands today. Every claim names the file that backs it;
when the code changes, change this page with it.

Run Garden is a pnpm monorepo of source-consumed TypeScript packages: each
internal package exports `src/` directly and Vite, wrangler and vitest compile
the TypeScript, so no package has a build step of its own (e.g.
`packages/coros/package.json` `exports`).

There is no desktop app and no Mac bridge any more. The worker talks to COROS
itself (`packages/coros`, `apps/worker/src/services/coros-*.ts`); a stale
bridge poller that still calls `/api/devices/*` gets `410 Gone`
(`apps/worker/src/index.ts`, `bridgeGone`).

## Deployables

| App | What it is | Entry |
|---|---|---|
| `apps/worker` | Cloudflare Worker: Hono API under `/api/*`, the crons, D1, one Durable Object class, and the built PWA served as static assets | `src/index.ts`, `wrangler.toml` |
| `apps/web` | React PWA; a thin shell that mounts `App` from `@rg/ui` and registers the service worker | `src/main.tsx`, `vite.config.ts` |
| `apps/saves-extension` | Chrome MV3 extension that reads the owner's saved posts in their own browser and sends the training ones to Run Garden | `manifest.json`, `build.mjs` |

## Packages

| Package | Owns |
|---|---|
| `@rg/domain` | Shared types and Zod schemas: sync states (`states.ts`), job kinds and payloads (`jobs.ts`), preferences, time math |
| `@rg/database` | D1 schema (Drizzle, `src/schema/*.ts`) and the SQL migrations in `migrations/` |
| `@rg/coros` | The COROS Training Hub client (`client.ts`), the read snapshot (`snapshot.ts`), history backfill fetch, the three write executors — move (`write-executor.ts`), create/delete (`create-executor.ts`), content rewrite (`content-executor.ts`) — and the watch program builders (`program-watch.ts`) |
| `@rg/providers` | Raw→normalized COROS shapes, planned↔completed matching, the fixture provider |
| `@rg/scheduling` | Workout classification, duration estimates, calendar blocks, reschedule candidates |
| `@rg/calendar` | Pure Google Calendar reconciliation: desired vs actual events → operations |
| `@rg/analytics` | Deterministic metrics |
| `@rg/garden-engine` | Deterministic, seeded garden simulation |
| `@rg/garden-renderer` | SVG garden scene (React) |
| `@rg/session-engine`, `@rg/workout`, `@rg/exercise-library` | Session planning and building, workout documents and converters, the exercise catalog |
| `@rg/saves` | Saved-post normalizing, review and prompts |
| `@rg/api-client` | Typed fetch client the UI uses for `/api/*` |
| `@rg/ui` | Every screen and component of the app (`src/screens/*.tsx`), React Router + TanStack Query |

Dependencies are declared in each `package.json`: the worker pulls in every
server-side package; the web app only `@rg/ui`, `@rg/api-client`,
`@rg/domain` and the two garden packages.

## The worker

`apps/worker/src/index.ts` mounts one Hono router per area from `routes/`
(`/api/plan`, `/api/garden`, `/api/coros`, `/api/calendar`, `/api/coach/*`,
`/api/settings`, `/api/sync`, `/api/sessions`, `/api/native`, `/api/saves`,
…) and serves everything else from the `ASSETS` binding — the built
`apps/web/dist` (`wrangler.toml` `[assets]`). Business logic lives in
`services/`:

| Area | Files |
|---|---|
| Auth | `auth/google.ts` (Google OAuth; only `ALLOWED_GOOGLE_EMAIL` may sign in), `auth/sessions.ts` (cookie sessions), `auth/native-devices.ts` (paired phone device tokens, stored only as SHA-256) |
| COROS connection | `services/coros-connection.ts`: the password hash and session token live encrypted (`TOKEN_ENCRYPTION_KEY`) in `provider_connections`; `corosClient()` resumes the session or logs in |
| COROS reads | `services/coros-read.ts` (`corosReadNow`, `corosSweepAccount`), `services/backfill.ts` (`runBackfillChunkCloud`), `services/coros-mcp.ts` (sleep from the official COROS MCP, OAuth) |
| COROS writes | `services/jobs.ts` (the job queue: `applyMove`, `emitPendingWork`, `claimNextJob`, `applyJobResult`), `services/coros-write-cloud.ts` (`executeCloudJobs`), `services/watch-push.ts` and `services/mirror.ts` (program sessions on the watch) |
| Calendar | `services/calendar-sync.ts` (`syncCalendar`), `services/google-calendar.ts` |
| Garden | `services/garden-sync.ts` (`advanceGarden`), `services/engine-inputs.ts` |
| Coach / LLM | `services/llm.ts` (the LLM call site, via the AI Gateway, with a spend budget), `services/coach-*.ts`, `services/coach-run-stepper.ts` |
| Ops | `services/sync-status.ts`, `services/locks.ts`, `services/account-*.ts` (export, restore) |

Feature switches are `[vars]` in `wrangler.toml` (`WATCH_PUSH_ENABLED`,
`COACH_DESIGNER`, `COACH_STEP_ALARM`, `PLAN_DRAFTS`, `LIFEOS_RESEARCH`,
`SAVES_IMPORT`, …), read through `src/env.ts`. `FIXTURE_MODE = "1"` (local
dev, `wrangler.dev.toml`) swaps the real providers for fixtures and enables the
`/api/dev/*` seed routes.

### D1

One database, binding `DB` (`wrangler.toml` `[[d1_databases]]`). Schema in
`packages/database/src/schema/`, migrations in `packages/database/migrations`
(applied with `wrangler d1 migrations apply`), queried through Drizzle
(`services/db.ts`).

### Durable Objects

One class, `CoachRunStepper` (`services/coach-run-stepper.ts`, re-exported
from `src/index.ts`), bound as `COACH_RUN_STEPPER` and SQLite-backed (the `v1`
migration in `wrangler.toml`). One object per coach-designer run; its alarm
runs the run's steps, so a closed tab or a locked phone can't kill one. Used
only while `COACH_STEP_ALARM = "1"`.

### Crons

`wrangler.toml` `[triggers]`, dispatched by `scheduled()` in `src/index.ts`.
Every per-account loop skips accounts being restored and the QA account
(`allUserIds`), and each account's pass writes a `sync_runs` row.

| Schedule (UTC) | Function | What it runs |
|---|---|---|
| `*/30 * * * *` | `halfHourly` | Per account: Google Calendar sync (`syncCalendar`); then `corosHalfHour` — the COROS cloud read (`corosSweepAccount`), the MCP sleep pull (`corosMcpSleepSweep`), one history chunk (`runBackfillChunkCloud`). Then the stale-backfill sweep and purges of expired sessions, native rows and OAuth states |
| `15 * * * *` | `hourly` | Account-wide first: research-run retention, stranded run rows, plan registry backfill, course finishes, program slot placement, due course sessions, plan drafts. Then per account: completion reconcile, garden advance, legacy sync heal, coach triggers (thread coach only), proposal sweep, and **at most one heavy step**: the garden's multi-day walk, one coach read, one mirror record, one COROS write (`executeCloudJobs`, `cap: 1`), coach-run steps, or a few document backfills |
| `0 20 * * MON` | `weekly` | Per account: last week's facts (`computeWeeklyFacts`) and the weekly review (`generateWeeklyReview`) |

Staging (`[env.staging]`) has no crons, and `scheduled()` returns at once when
`STAGING = "1"`.

## COROS reads

Training Hub has no webhooks, so the worker pulls:

- **On demand**: `POST /api/coros/read-now` and `POST /api/sync/read-now` call
  `corosReadNow` (`routes/coros.ts`, `routes/sync.ts`). It is single-flighted
  per user with a 90 s freshness window (`READ_FRESHNESS_MS`) and reads the
  next 7 days of schedule and 14 days of activities, plus a full 90-day
  schedule import when the last one is over 6 hours old (constants at the top
  of `services/coros-read.ts`).
- **Half-hourly**: the same read through `corosSweepAccount`.
- **History**: `runBackfillChunkCloud` walks older history a chunk per cron.
- **Sleep**: the official COROS MCP (`services/coros-mcp.ts`), throttled
  inside to at most one pull a night.

## COROS writes

Every COROS mutation is a row in `coros_write_jobs`
(`packages/database/src/schema/schedule.ts`) and nothing writes to COROS
outside that queue. The kinds are in `packages/domain/src/jobs.ts`: a date
move, Plan Studio create/delete, coach create/update/delete, a program session
push, and `read_now`.

```mermaid
sequenceDiagram
  participant W as Web/PWA
  participant API as Worker
  participant DB as D1
  participant C as COROS Training Hub

  W->>API: POST /api/plan/workouts/:id/move (or a coach approve, a Send)
  API->>DB: override + intent + coros_write_jobs row (queued)
  API->>API: executeCloudJobs — in the request, else the hourly cron
  API->>DB: claimNextJob (device "cloud", per-user lock)
  API->>C: fresh read → write → read-after-write verify
  API->>DB: applyJobResult → job + workout state, audit event
```

- **Executor**: `executeCloudJobs` (`services/coros-write-cloud.ts`) claims
  jobs under the synthetic device id `CLOUD_DEVICE_ID = "cloud"`, holds the
  per-user `coros_write` lock (`services/locks.ts`) so writes serialize, runs
  the executors from `@rg/coros`, and settles each job through
  `applyJobResult` (`services/jobs.ts`).
- **When it runs**: the routes that queue a write drain it in the same
  request (`routes/plan.ts`, `routes/sessions.ts`, `routes/coach.ts`,
  `routes/studio.ts`, `routes/sync.ts`); anything left runs one job per
  account per hourly cron.
- **Writable** means a `coros` connection whose status is `connected`
  (`cloudPresence`, `services/sync-status.ts`). Without one, a move is still
  recorded and the workout shows `waiting_for_device` ("Waiting for COROS",
  `packages/domain/src/states.ts`) or `calendar_only`.
- The protocol itself — verify by read, content guards, retries, the state
  machine — is in [COROS_WRITE_PROTOCOL.md](COROS_WRITE_PROTOCOL.md).

Nothing can confirm that a change reached the watch: `verifyWatchSync` is
`false` (`packages/coros/src/client.ts`); the COROS phone app syncs the watch.

## Data-source authority

| Data | Authority |
|---|---|
| Imported plan workouts' existence, structure, targets and COROS dates; completed-activity metrics | **COROS** |
| Time of day, effective placement, app-authored sessions, garden, analytics, completion resolution | **Run Garden** |
| Calendar events | Run Garden's projection: Google Calendar is a view, and manual edits there are adopted back ([SYNC_AND_RECONCILIATION.md](SYNC_AND_RECONCILIATION.md)) |

## The three date concepts

`planned_workouts` keeps three dates and never collapses them
(`packages/database/src/schema/schedule.ts`):

| Field | Meaning | Written by |
|---|---|---|
| `originalPlanDate` | Where the plan first put the workout | Import, once |
| `lastVerifiedCorosDate` | Where COROS was last **verified** to have it | A schedule read, or a verified write result (`applyJobResult`) |
| `effectiveDate` + `effectiveTime` | Where Run Garden intends it; drives the calendar event | User moves, accepted upstream changes, accepted calendar edits |

`corosSyncState` (`packages/domain/src/states.ts`) describes how
`effectiveDate`, `lastVerifiedCorosDate` and the write job relate.

## Deploy

`.github/workflows/deploy.yml`, on every push to `main`: install, `pnpm -r
typecheck`, `pnpm test`, build the web app, apply D1 migrations remotely, then
`wrangler deploy` from `apps/worker`. One deploy ships the API, the crons, the
Durable Object and the PWA. The manual and staging commands are the scripts in
`apps/worker/package.json` (`deploy`, `deploy:staging`, `migrate:staging`);
see [DEPLOYMENT.md](DEPLOYMENT.md) and [STAGING.md](STAGING.md).
