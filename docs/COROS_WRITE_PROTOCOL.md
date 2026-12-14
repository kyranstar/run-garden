# COROS write protocol

The exact protocol for mutating the COROS schedule safely over an unofficial,
non-idempotent API. Sources: [COROS_INTEGRATION_FINDINGS.md](COROS_INTEGRATION_FINDINGS.md)
(decisions D4–D6, verified endpoint semantics) and the implementation: the
executors in `packages/coros/src/` (`write-executor.ts`, `create-executor.ts`,
`content-executor.ts`), run by the worker's write consumer
`executeCloudJobs` (`apps/worker/src/services/coros-write-cloud.ts`) over the
job queue in `apps/worker/src/services/jobs.ts`.

There is no desktop bridge: the worker holds the COROS session
(`apps/worker/src/services/coros-connection.ts`) and executes every job itself,
claiming it under the synthetic device id `CLOUD_DEVICE_ID = "cloud"`. Each
result is settled by `applyJobResult` exactly as a device report once was.

There are three mutations of a scheduled workout, and each has exactly one
executor:

| what changes | wire | executor |
|---|---|---|
| the DAY | `status: 2`, program resent byte-for-byte | `write-executor.ts` `executeMoveJob` |
| existence | `status: 1` / `status: 3` | `create-executor.ts` `createWorkout` / `deleteWorkout` |
| the CONTENT | `status: 2`, program rebuilt | `content-executor.ts` `updateWorkoutContent` |

## Ground rules

- **All writes serialize** through one queue: `executeCloudJobs` takes the
  per-user `coros_write` lock (`claimUserLock`, `services/locks.ts`) and runs
  claimed jobs one at a time. Reason: `maxIdInPlan` is a monotonic shared
  counter and read-then-write is racy.
- **Never hand-build payloads**: updates resend the *raw entity and program
  objects exactly as read*, with only `happenDay` (+ recomputed `dayNo`)
  changed; re-inserts clone the raw program byte-for-byte. This preserves
  `planId`, `programId` (`planProgramId`), `idInPlan`, structure, targets, and
  version fields.
- **Verification is a read, never trust**: the update response does not echo
  server state, so every write ends with a fresh `schedule/query` and a match
  on `idInPlan`. `lastVerifiedCorosDate` only moves on read-verified evidence.
- **One workout per call** (multi-entity payloads are rejected upstream).

## Preferred path: direct update (`status: 2`)

`executeMoveJob` steps:

1. **Fresh read** of a window covering both dates (±3 days).
2. Workout absent upstream → `upstream_changed` (`workout_not_found`); no write.
3. Already at the destination → `already_in_desired_state` (idempotent exit; no write).
4. Found at neither the expected original date nor the destination → it moved
   upstream → `upstream_changed`; no write. Refuse to overwrite a user's
   COROS-side change.
5. **Content guard**: the program's fingerprint must equal the job's
   `expectedContentFingerprint` (what the user approved) → else
   `upstream_changed` (`content_changed`); no write.
6. **Write**: `POST /training/schedule/update` with the full raw
   entity+program, `happenDay` → destination, `versionObjects[].status: 2`.
7. **Read-after-write verify**: destination date **and** unchanged program
   fingerprint → `verified` (`pathUsed: direct_update`, with observed
   date/fingerprint/version). A date-only match with changed content is
   `verification_failed`.

Network failure mid-write (state unknown): re-read once — destination seen →
`verified`; original seen → `write_failed` (clean, retryable); can't tell →
`ambiguous`.

## Content rewrite (`status: 2` at a recorded address)

`updateWorkoutContent` (`packages/coros/src/content-executor.ts`) — the verb
that lets the watch stop holding a workout the app has changed. Same endpoint
and same status code as the date move; the day is resent as read and the
PROGRAM is the new one, rebuilt from the session through `buildProgramFor` (the
dispatch `createWorkout` uses, so the content written is byte-for-byte what a
fresh create of the same session would write — run bodies to `buildRunProgram`,
lift AND mobility bodies to `buildStrengthProgram`).

An update WRITES OVER whatever sits at the address, and COROS **recycles a
plan's `idInPlan` slots**, so a recorded `planId:idInPlan` is a claim and never
an identity. Steps:

1. **Build first.** Session schema + exercise catalog are validated before any
   wire call; a session the builders refuse costs zero requests.
2. **Re-prove ownership** from a plan-wide sweep, on the recorded day, by
   [whichever of the two proofs](#two-ownership-proofs) the target carries — and
   refuse every ambiguity: two matching placements, a link key resolving to both
   our program and one we did not write, or a write address (planId / idInPlan /
   planProgramId) shared with another entity of the plan.
3. **Write to the PROVEN address**, not the recorded one (a live account was
   observed renumbering on create); the result reports the address it used so
   the caller can heal its record.
4. **Calculate-then-write**, and if the post-calculate program already equals
   what the address holds, send nothing (`already_current`) — the call is safe
   on every apply.
5. **Read-after-write**: the placement still on the same day AND a program
   fingerprint equal to what was put on the wire. A stamp match alone is not
   verification; the failure this verb exists for was a workout whose name was
   right and whose content was months stale. (Stamp-proven targets re-locate by
   the NEW stamp; import-proven ones re-locate by the address, because the
   fingerprint that identified them beforehand is precisely what the write
   replaced.)

Refusals, none of which send a byte: `stamp_mismatch` (the address holds
something not provably ours), `not_found` (gone from COROS), `moved` (our stamp
is on another day — `serverHappenDay` says where), `ambiguous`,
`no_target_plan`, `out_of_span`. Server/network outcomes: `rejected` (clean
refusal, workout untouched), `error` (nothing landed, retryable),
`verification_failed` / `not_visible` (wrote or may have, cannot prove the
desired state).

`fallback: "recreate"` converges anyway via **delete-then-create** through the
two already-guarded executors, and only from the two states where that is
honest: a cleanly rejected in-place write, or a provably absent workout. Never
on drift, never on ambiguity, never after a write whose outcome is unknown. The
order is delete-then-create (not insert-before-delete) because an unchanged
title means the new workout carries the same stamp, and `createWorkout`
correctly refuses a second placement under one stamp — so a create that fails
after the delete leaves the workout OFF the watch, which is why the knob is
opt-in and the result reports `pathUsed: "delete_and_create"`.

`wireFingerprint` is the fingerprint of the program actually written (after
`/program/calculate`). Callers must stamp it: an app-side fingerprint of an
eased session describes a program that was never written, and the move path's
content guard reads that as `content_changed`.

### Two ownership proofs

The stamp proves **authorship** — only this app emits that exact program name —
and so it exists only for workouts this app CREATED. The athlete's plan is
mostly **imported**: COROS authored those workouts and the coach only eases
them, so none of them carries a stamp and every convergence used to refuse them
`no_recorded_stamp`. The app could rewrite the sessions it invented and none of
the ones the athlete actually follows.

| | stamp-proven | import-proven |
|---|---|---|
| target field | `name` | `importedProgramId` + `importedFingerprint` |
| locates by | the stamp, plan-wide | the recorded `idInPlan` |
| identity | the program name we wrote | COROS's own `program.id` |
| content check | none | recorded `corosProgramFingerprint` must match |
| day | must match | must match |
| leaves behind | a new stamp (`${title} — ${date}`) | the plain session title |
| `fallback: "recreate"` | allowed | **refused outright** |

Both are re-read from a fresh plan-wide sweep before a byte is written, and both
refuse in the same vocabulary. The import proof is as safe as the stamp for the
danger the stamp exists to stop: a recycled `idInPlan` holds a different program
OBJECT, so it carries a different server-issued `program.id`, which nothing the
athlete can do in the COROS app forges. It is stricter in one direction — a
stamp match says nothing about content, while a fingerprint mismatch here
refuses rather than clobbers — and it deliberately leaves **no stamp**, because
the app does not claim authorship of a workout COROS wrote and a stamp would
rename the session inside the athlete's own plan.

`planProgramId` is **not** part of the import proof.
`planned_workouts.source_program_id` answers two different questions depending
on provenance: an import stores COROS's `program.id` (18 digits), a create
stores `planProgramId ?? idInPlan` (the delete triple's third element — "42" on
the live account). The write is addressed at the placement the proof LOCATED
anyway, never at a remembered number, and the shared-address danger is caught by
`writeAddressClash` reading the located entity.

An imported session is only ever rewritten when it carries an **open `content`
intent** — an edit the athlete approved. It is never unpushed: a delete would
make it absent upstream, and import rule 8 then archives the athlete's own
approved session out of the app two reads later, turning a divergence into a
deletion.

## Fallback: remove-and-add (insert-before-delete)

Used only when the server cleanly rejects the direct update. Ordering is
deliberate: a mid-operation failure leaves a **visible, recoverable duplicate**
rather than a lost workout (decision D5).

1. **Re-read**: fresh `maxIdInPlan` and raw objects; re-verify the original's
   date and existence (failure here is a clean `write_failed`).
2. **Insert** a clone at the destination with `idInPlan = maxIdInPlan + 1`
   (`status: 1`), `happenDay`/`dayNo` recomputed, program cloned raw.
3. **Verify the clone** by reading. Clone at the wrong date → try to remove it:
   removed → `rolled_back`; removal fails → `verification_failed`
   (`duplicate_left`). No clone visible after an exception → `ambiguous`;
   after a clean rejection → `write_failed`.
4. **Delete the original** (`status: 3`). Any failure → `verification_failed`
   (`duplicate_left`) — surfaced, never silently ignored.
5. **Final verify**: original gone and clone present at the destination →
   `verified` with `pathUsed: remove_and_add` and the job marked
   **`degraded: true`** (the workout's COROS identity changed:
   new `idInPlan`; Run Garden re-links via the read-back ids).

## Idempotency & retries

- **Operation id**: the job id is the idempotency key; results for jobs already
  terminal (`verified`/`failed`/`superseded`/`cancelled`/`restored`) are
  ignored.
- **Expected version/fingerprint**: jobs carry `expectedSourceVersion` and
  `expectedContentFingerprint`; the executor re-reads immediately before any
  write and refuses on mismatch (`upstream_changed`).
- **Re-read before write, always** — including before each retry: step 3's
  idempotent exit makes a retry of an ambiguous-but-actually-successful write
  a no-op instead of a duplicate.
- **Ambiguous → read-before-retry**: `ambiguous`/`write_failed` outcomes
  requeue (`max_attempts`, default **5**; a claim older than 10 min,
  `CLAIM_TIMEOUT_MS`, returns to the queue); the next attempt starts from a
  fresh read. After the last attempt the job fails and the workout shows
  `sync_issue`, which the user can retry.
- Newer moves for the same workout **supersede** pending jobs.

## Job state machine (worker side)

For the move kind (`move_scheduled_workout`), in `applyJobResult`
(`apps/worker/src/services/jobs.ts`). The Plan Studio kinds settle through
`applyStudioJobResult` (`services/studio-push.ts`), and `read_now` / `backfill`
only mark their own row.

```
queued → claimed → (executor runs) →
  verified            (outcome verified | already_in_desired_state)
  superseded + a new  (outcome upstream_changed | verification_failed, the
    queued job          user's move intent still open, attempts left)
  queued again        (outcome ambiguous | write_failed, attempts left)
  failed              (any other refusal, rolled_back, unsupported, or
                       attempts exhausted)
superseded / cancelled from the outside at any pre-terminal point
```

Effect on the workout:

| Outcome | Job → | `corosSyncState` → | `lastVerifiedCorosDate` |
|---|---|---|---|
| `verified` / `already_in_desired_state` | verified | `synced` | observed date (+ observed version/fingerprint adopted; a `remove_and_add` re-addresses the row) |
| `upstream_changed` / `verification_failed`, open move intent, attempts left | superseded; a new job re-derived from the observed date | `syncing` | observed date if reported |
| same, no open intent or attempts exhausted | failed | `sync_issue` | observed date if reported |
| `ambiguous` / `write_failed` (attempts left) | queued | `syncing` | unchanged |
| same, attempts exhausted | failed | `sync_issue` | unchanged |
| `rolled_back` / `unsupported` | failed | `sync_issue` | unchanged |

When a re-derived move overrides a date COROS had moved to, the user gets a
`kept_local_change` sync note with an undo. `needs_attention` is a legacy state
that nothing produces any more (`packages/domain/src/states.ts`).

Rule 4 of [SYNC_AND_RECONCILIATION.md](SYNC_AND_RECONCILIATION.md) provides a
second verification channel: if a routine schedule read observes the
destination date while a job is pending, the job is marked verified from the
read alone.

## Live write verification

The first live writes were proved by reversible spikes run from the desktop
bridge, which has since been removed along with its scripts (`pnpm
coros:spike*`, `services/coros-bridge/src/spike*.ts`). The create spike's
sanitized report is `docs/reports/coros-create-spike-2026-08-02.json`; the
move executor's fallback has since run in production (see
`followNewPlacement` in `apps/worker/src/services/jobs.ts`).

What the create spike learned is no longer spike code: it is the five
invariants at the top of `packages/coros/src/create-executor.ts`, and every
create and delete the worker makes — Plan Studio, coach, program pushes — runs
through that executor. The sections below record the findings.

Live checks today are owner-gated worker routes that write one stamped test
workout through the production create executor, read it back and delete it:
`POST /api/coros/spike/run-wire` and `POST /api/coros/spike/unmapped-moves`
(`apps/worker/src/routes/coros.ts`). Each is a 404 unless the body carries its
exact confirmation phrase and COROS writes are on for the account, and never
runs in fixture mode. The unmapped-moves results are in
`docs/reports/2026-10-04-coros-spikes.md`.

The original create spike's plan, for the record: it was additive only
([research §(c)](research/plan-write-capability.md)) — a strength program, a
minimal run program and a bike probe created 21–23 days out, then removed and
the schedule verified back at baseline; a `POST /training/plan/add` probe was
opt-in only, because a plan created by mistake has no known delete endpoint.

### Plans, not "the schedule"

`/training/schedule/query` **merges every plan on the account into one
response**. A live account carried two: a COROS-authored template plan holding
the athlete's 27 real workouts (ids up to 48), and the account's own — initially
empty — plan container, which is what the response's top-level `id`, `name` and
`maxIdInPlan` describe and where creates land. Their `idInPlan` values overlap
freely, because the counter is per plan.

Reasoning over the merged view produced every anomaly of the first two live
runs: a bogus "slot occupied" (another plan's id), an "accepted but not visible"
create (searching the merged view for something filed in the container), and a
stray sweep that found nothing.

**So every read-derived decision is scoped to the target plan**: derivation,
occupancy, recovery, ownership, cleanup and the ambiguity guard all operate on
rows whose `planId` matches exactly. A row of unknown provenance is never
assumed to be ours. Dry-run and inspect print a per-plan breakdown so a
multi-plan account is legible at a glance.

### Choosing `idInPlan`: observe, do not trust the counter

The first live run found a COROS-authored template plan reporting
**`maxIdInPlan: 0`** on the wire while its entities carried ids up to **45** —
so `maxIdInPlan + 1` pointed at a real workout and the spike correctly refused
to write. The counter is not maintained on every plan.

The spike therefore derives its id as
**`max(counter, highest observed idInPlan) + 1`**, where "observed" comes from a
sweep of `today-180 … today+240` in disjoint ≤90-day windows (the endpoint
`5011`s past 90). The sweep is repeated fresh **before every insert**, so the
second and third workouts see the first one and step past it even when the
counter never moves. The occupancy check stays as the final gate: an entity in
the derived slot can now only mean a genuine race, and it aborts.

If the server rejects a correctly-derived id, that is recorded as an
**informative result** (code + derivation in the report) and the spike does
**not** retry with other ids — guessing at a shared counter is exactly how a
write clobbers someone's workout.

Also observed live: `idInPlan` identifies the **program-in-plan, not the
entity** — several entities may share one (ids 2, 8 and 38 each appeared twice).

### Recovery: by stamp, never by id

The second live run created all three workouts successfully (`0000`, all three
materialized) — and then **could not find them**, because the server **stored
them under a different `idInPlan` than the one claimed**. Nothing got registered
for cleanup, so three workouts were left on the account.

So the spike never uses an id as a recovery key. It stamps every program it
creates with `RG SPIKE — SAFE TO DELETE …` and finds its own work by
**(stamp, date)** within the target plan, then deletes using the ids the
*server* reported. Claimed and server-assigned ids are both recorded
(`idInPlan`, `serverIdInPlan`).

The inspect dump settled which half of the stamp survives: **program** names
come back verbatim, entity names do not. Ownership therefore rests on the
program alone, resolved by the entity's own link key (`planProgramId ?? idInPlan`)
inside its plan. A link key must resolve **unanimously** — if a stamped and an
unstamped program share it, the entity's real workout is genuinely ambiguous,
nothing is claimed, and the situation is reported as an `AMBIGUOUS STAMP`
rather than acted on.

A delete is addressed by `(planId, idInPlan, planProgramId)` — not by date and
not by stamp. So if **any** other entity of the same plan shares that address,
the spike **does not send the delete**; it reports the leftover for manual
removal instead. That check is deliberately stamp-independent: it is the last
line for when classification itself is wrong. Every delete is followed by a read that checks both that our
stamp is gone *and* that the unstamped count is unchanged.

Two rules make the stamp safe to act on, both of them learned from a
demonstrated attack rather than from reasoning:

- **The delete address is checked plan-wide, not window-wide.** A `status: 3`
  delete is plan-scoped, so a colliding real workout 120 days out is exactly as
  destroyable as one next week — and invisible to a ±30 day read. The clash
  check and the "did we destroy anything" count both run over the full
  observation span.
- **The program name only proves ownership when the entity says nothing about
  itself.** A named real workout whose own program is simply absent from the
  response would otherwise be attributed to a stamped program that happens to
  share its `idInPlan`.

### Ownership: the rule that makes deletion safe

`idInPlan` is a plan-scoped counter, **not** an identity — it can collide with
a pre-existing workout (e.g. a stale entity numbered above the active plan's
`maxIdInPlan`). So the spike never treats "the entity at my `idInPlan`" as its
own:

- every program and entity it creates is **named** `RG SPIKE — SAFE TO DELETE …`;
- a workout is registered for deletion **only** when that name is present on
  the entity or its program;
- the name is **re-checked by a read immediately before every delete**, in case
  the slot was reassigned in between;
- a foreign workout in the target slot — found either before the write or on
  the read-after-write — means **no write, no delete, and the run aborts** with
  the reason in the report and on the console.

Every write is preceded by `program/calculate` (calculate-then-add) and followed
by a read-after-write that asserts **structural fields only**
(`exerciseType`/`targetType`/`sets`/`intensityType`) — `duration`, `distance`
and `trainingLoad` are server-recomputed and never allowed to fail the spike.
Server ids (`plan`/`entity`/`program`) are recovered from that read, not the
write response.

**Cleanup is the point**: every created entity is registered for removal the
moment a read proves it is ours — including after a *rejected* write that
materialized anyway — then **drained** (a loop that keeps sweeping until every
registered entity is verified gone, so an entity registered *while* cleanup is
running is still removed), each removal verified by a read, and finally the
whole window is compared against the baseline. The spike prints a
`RESTORATION PASS/FAIL` line and names anything it could not remove.

An unexpected error and Ctrl-C both take the same path: **abort** (stop issuing
new writes — checked before every write, so an interrupt can never start one),
let the in-flight step settle so whatever it created gets registered, drain,
then run the restoration read and print the leftovers **before** exiting. The
sanitized report (`docs/reports/coros-create-spike-<date>.json`) is written on
every path, with `baselineRestored`, `leftovers[]`, `orphanPlanIds[]` and
`abortReason` at the top level.

COROS writes are off until the user turns them on: `corosWritesEnabled`
defaults to `false` (`packages/domain/src/preferences.ts`).

## Watch-sync truthfulness

There is **no server-side push to the watch** and no way to verify watch
delivery (`verifyWatchSync` is permanently `false`; the domain even models it:
`WatchSyncState = "calendar_verified_watch_unverified" | "unknown"`). Schedule
changes reach the watch when the COROS **phone app** next syncs.

The session sheet's watch line (`watchLine`,
`packages/ui/src/components/session-sheet.tsx`) does say "On your watch" once a
push is verified: that means COROS's calendar holds the verified copy, not that
the device has received it. The earlier rule that the product says only
"COROS calendar updated · Open COROS to sync your watch" is no longer what the
code shows.
