/**
 * `/api/native/research` (LifeOS build 2b-A, step 5): the phone's create, read, stop and pickup, for a `training-v6` device.
 *
 * Pinned — the contract the phone's builder (steps 6–7) codes against:
 *  - create takes exactly the scrubbed record and the phone's two ids (a key more is 403 at the gate: nothing else of the
 *    phone's can ride along), answers 201 with the run, 200 with the same run for its id again, and arms the run's own
 *    object (`lifeos_research:<id>`, the research kind, a lease past the window); bad values are 400;
 *  - 409s: `run_conflict`, `request_busy` {runId}, `too_many_runs`, `spend_cap`, `ai_off`; 404 `not_found` for a run that
 *    isn't the account's; 409 `not_finished` for a pickup of a live run;
 *  - Stop answers the run stopped and tells its object to forget it; a second Stop and a second pickup are the first;
 *  - a v5 phone is 403 `out_of_scope`; with the switch off, for the QA account's phone, or with no model key, 404
 *    `research_off`; creating spends nothing.
 * Synthetic data only; no model, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@rg/database";
import { newId, nowInstant } from "@rg/domain";
import { QA_EMAIL } from "../src/auth/qa-identity.js";
import { lifeosResearchRoutes } from "../src/routes/lifeos-research.js";
import { RESEARCH_LIMITS } from "../src/services/lifeos-research.js";
import type { Env } from "../src/env.js";
import { nativeWorld, seedDevice, type NativeWorld } from "./native-fixture.js";

const NOW = "2026-11-30T20:00:00.000Z";
let w: NativeWorld;
let v6: { token: string; id: string };
let v5: { token: string; id: string };
let words: Array<{ name: string; op: string; body: Record<string, unknown> }>;

const stepper = {
  idFromName: (name: string) => ({ name }),
  get: (id: { name: string }) => ({
    fetch: async (url: string, init: RequestInit) => {
      words.push({ name: id.name, op: new URL(url).pathname.slice(1), body: JSON.parse(String(init.body)) });
      return Response.json({ armed: true, working: false, nextAt: null });
    },
  }),
} as unknown as DurableObjectNamespace;
const ON: Partial<Env> = { LIFEOS_RESEARCH: "1", COACH_STEP_ALARM: "1", COACH_RUN_STEPPER: stepper, AI_DEFAULT_ENABLED: "1", AI_GATEWAY_API_KEY: "test-key" };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal("fetch", (async () => {
    throw new Error("no model call from a route");
  }) as typeof fetch);
  words = [];
  w = await nativeWorld([["/api/native/research", lifeosResearchRoutes]], { env: ON });
  v6 = await seedDevice(w.db, w.userId, { scope: "training-v6", lastUsedAt: nowInstant(), expiresAt: "2099-01-01T00:00:00.000Z" });
  v5 = await seedDevice(w.db, w.userId, { scope: "training-v5", lastUsedAt: nowInstant(), expiresAt: "2099-01-01T00:00:00.000Z" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const BODY = {
  runId: "run_0123456789abcdef",
  ref: "todo-1",
  task: "Compare three ski resorts near Salt Lake City",
  details: "12–15 February 2027",
  deadline: "",
  today: "2026-11-30",
};
const create = (body: unknown = BODY, bearer = v6.token) => w.call("POST", "/api/native/research", { bearer, body });

describe("create", () => {
  it("201 with the run, its object armed; the same id again is 200 and the same run; nothing spent", async () => {
    const a = await create();
    expect(a.status).toBe(201);
    expect(a.json).toEqual({
      run: {
        id: BODY.runId,
        ref: "todo-1",
        status: "active",
        stopReason: null,
        createdAt: NOW,
        expiresAt: "2026-11-30T20:30:00.000Z",
        finishedAt: null,
        pickedUpAt: null,
        costUsd: 0,
        calls: 0,
        searches: 0,
        warnings: [],
        result: null,
        purged: false,
      },
    });
    expect(words).toEqual([{ name: `lifeos_research:${BODY.runId}`, op: "arm", body: { runId: BODY.runId, userId: w.userId, kind: "lifeos_research", stepping: false, leaseMs: RESEARCH_LIMITS.leaseMs } }]);
    const again = await create();
    expect([again.status, again.json]).toEqual([200, a.json]);
    expect(await w.db.select().from(schema.lifeosResearchRuns)).toHaveLength(1);
    expect(await w.db.select().from(schema.llmUsage)).toEqual([]);
  });

  it("takes exactly the scrubbed record: a key more is refused at the gate, and nothing is made", async () => {
    for (const extra of [{ package: "the coach package" }, { journal: "MARKER-7731" }, { frame: {} }]) {
      const r = await create({ ...BODY, ...extra });
      expect([r.status, r.json.error]).toEqual([403, "out_of_scope"]);
    }
    const { today: _today, ...missing } = BODY;
    expect((await create(missing)).status).toBe(403);
    expect((await create({ ...BODY, task: 5 })).status).toBe(403);
    expect(await w.db.select().from(schema.lifeosResearchRuns)).toEqual([]);
  });

  it("400 for values out of shape", async () => {
    for (const bad of [{ runId: "short" }, { runId: "has space in it!" }, { ref: "" }, { task: " " }, { deadline: "next week" }, { today: "30/11/2026" }, { details: "x".repeat(4_001) }]) {
      const r = await create({ ...BODY, ...bad });
      expect([JSON.stringify(bad), r.status, r.json.error]).toEqual([JSON.stringify(bad), 400, "bad_request"]);
    }
  });

  it("409s: the same id with other words, a live run of the request, two live runs, the caps, AI off", async () => {
    await create();
    expect((await create({ ...BODY, details: "other words" })).json).toEqual({ error: "run_conflict" });
    expect((await create({ ...BODY, runId: "run_second_00000001" })).json).toEqual({ error: "request_busy", runId: BODY.runId });
    expect((await create({ ...BODY, runId: "run_second_00000001", ref: "todo-2" })).status).toBe(201);
    const third = await create({ ...BODY, runId: "run_third_000000001", ref: "todo-3" });
    expect([third.status, third.json]).toEqual([409, { error: "too_many_runs" }]);
    await w.db.delete(schema.lifeosResearchRuns);
    await w.db.insert(schema.llmUsage).values({ id: newId(), userId: w.userId, kind: "design_main", model: "m", inputTokens: 1, outputTokens: 1, costMicros: 59_000_000, cacheHit: false, createdAt: "2026-11-30T19:00:00.000Z" });
    expect((await create()).json).toEqual({ error: "spend_cap" });
    await w.db.delete(schema.llmUsage);
    const [p] = await w.db.select().from(schema.userPreferences).where(eq(schema.userPreferences.userId, w.userId));
    await w.db.update(schema.userPreferences).set({ prefs: { ...(p!.prefs as Record<string, unknown>), aiEnabled: false } }).where(eq(schema.userPreferences.userId, w.userId));
    expect((await create()).json).toEqual({ error: "ai_off" });
  });
});

describe("read, stop, pickup", () => {
  it("read answers the run and arms its object while it is live; another account's run is 404", async () => {
    await create();
    words = [];
    const r = await w.call("GET", `/api/native/research/${BODY.runId}`, { bearer: v6.token });
    expect([r.status, r.json.run.status]).toEqual([200, "active"]);
    expect(words.map((x) => [x.name, x.op])).toEqual([[`lifeos_research:${BODY.runId}`, "arm"]]);
    expect((await w.call("GET", "/api/native/research/run_nobody_000000001", { bearer: v6.token })).json).toEqual({ error: "not_found" });
    expect((await w.call("GET", `/api/native/research/${BODY.runId}?x=1`, { bearer: v6.token })).status).toBe(403);
  });

  it("Stop answers the run stopped and tells its object to forget it; a second Stop is the first", async () => {
    await create();
    words = [];
    const s = await w.call("POST", `/api/native/research/${BODY.runId}/stop`, { bearer: v6.token, body: {} });
    expect([s.status, s.json.run.status, s.json.run.stopReason]).toEqual([200, "stopped", "stopped"]);
    expect(words.map((x) => [x.name, x.op])).toEqual([[`lifeos_research:${BODY.runId}`, "forget"]]);
    const again = await w.call("POST", `/api/native/research/${BODY.runId}/stop`, { bearer: v6.token, body: {} });
    expect(again.json).toEqual(s.json);
    expect((await w.call("POST", "/api/native/research/run_nobody_000000001/stop", { bearer: v6.token, body: {} })).status).toBe(404);
  });

  it("pickup: 409 while live; once over, its time, and a second pickup is the first", async () => {
    await create();
    const live = await w.call("POST", `/api/native/research/${BODY.runId}/acknowledge`, { bearer: v6.token, body: {} });
    expect([live.status, live.json]).toEqual([409, { error: "not_finished" }]);
    await w.call("POST", `/api/native/research/${BODY.runId}/stop`, { bearer: v6.token, body: {} });
    const first = await w.call("POST", `/api/native/research/${BODY.runId}/acknowledge`, { bearer: v6.token, body: {} });
    vi.setSystemTime(new Date(Date.parse(NOW) + 60_000));
    const second = await w.call("POST", `/api/native/research/${BODY.runId}/acknowledge`, { bearer: v6.token, body: {} });
    expect([first.status, first.json.run.pickedUpAt]).toEqual([200, NOW]);
    expect(second.json).toEqual(first.json);
  });
});

describe("who reaches it", () => {
  it("a v5 phone is out of scope on every route", async () => {
    for (const [method, path, body] of [
      ["POST", "/api/native/research", BODY],
      ["GET", `/api/native/research/${BODY.runId}`, undefined],
      ["POST", `/api/native/research/${BODY.runId}/stop`, {}],
      ["POST", `/api/native/research/${BODY.runId}/acknowledge`, {}],
    ] as const) {
      const r = await w.call(method, path, { bearer: v5.token, ...(body ? { body } : {}) });
      expect([path, r.status, r.json.error]).toEqual([path, 403, "out_of_scope"]);
    }
  });

  it("404 research_off with the switch off, without the step alarm, with AI off for the Worker, or with no model key", async () => {
    for (const env of [{ LIFEOS_RESEARCH: undefined }, { COACH_STEP_ALARM: undefined }, { AI_DEFAULT_ENABLED: "0" }, { AI_GATEWAY_API_KEY: undefined }] as Array<Partial<Env>>) {
      const r = await w.call("POST", "/api/native/research", { bearer: v6.token, body: BODY, env });
      expect([JSON.stringify(env), r.status, r.json.error]).toEqual([JSON.stringify(env), 404, "research_off"]);
    }
    expect(await w.db.select().from(schema.lifeosResearchRuns)).toEqual([]);
  });

  it("the QA account's phone has no research", async () => {
    const [qa] = await w.db.insert(schema.users).values({ id: `qa-${newId()}`, email: QA_EMAIL, name: null, googleSub: null, createdAt: nowInstant() }).returning();
    const phone = await seedDevice(w.db, qa!.id, { scope: "training-v6", lastUsedAt: nowInstant(), expiresAt: "2099-01-01T00:00:00.000Z" });
    const r = await w.call("POST", "/api/native/research", { bearer: phone.token, body: BODY });
    expect([r.status, r.json.error]).toEqual([404, "research_off"]);
    expect(await w.db.select().from(schema.lifeosResearchRuns)).toEqual([]);
  });
});
