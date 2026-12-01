/**
 * LIFEOS RESEARCH, THE REVIEW'S FIX ROUND (REVIEW-HOST.md at 25480a62, MINORs 1–5 and 7; 6 is lifeos-research-hourly.test.ts).
 * Every test here failed at 25480a62.
 *
 *  1. A call's reservation is one conditional statement: two runs, or a run and a coach call, can't both pass a cap. The
 *     races are forced: two steps side by side, and a reservation landing just before another's (the statement hook).
 *  2. A Stop between the claim and the call stops the call: the reservation is written only while the claim stands.
 *  3. A call cut off, or failed in a way worth retrying, counts toward the 8 calls and the 16 searches; a cut answer's
 *     searches count as far as its blocks arrived when its usage never said.
 *  4. A bare domain in a step's prompt is a link like any other: only a site the searches returned stands.
 *  5. The request ref is opaque (the run id's characters), and the purge empties it with the content.
 *  7. Research has a lane of its own: $15 a rolling week inside the month; the training coach's $20 week never counts it.
 * Synthetic data only; a scripted model.
 */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { schema } from "@rg/database";
import { newId } from "@rg/domain";
import type { Env } from "../src/env.js";
import type { Db } from "../src/services/db.js";
import { createRun, runStep, type ContextBuilder, type RunDeps } from "../src/services/coach-runs.js";
import { callMessages, messagesCostMicros, type ContentBlock, type MessagesResult } from "../src/services/llm-messages.js";
import { LLM_MONTH_CAP, llmBudgetStatus } from "../src/services/llm.js";
import { checkResult, createResearchRun, researchStep, sweepResearchRuns, type ResearchDeps } from "../src/services/lifeos-research.js";
import type { DesignTool } from "../src/services/design-tools/types.js";
import { lifeosResearchRoutes } from "../src/routes/lifeos-research.js";
import { makeTestDb, makeTestUser } from "./helpers.js";
import { nativeWorld, seedDevice } from "./native-fixture.js";

const { lifeosResearchRuns, llmUsage } = schema;
const MODEL = "anthropic/claude-opus-5.5";
const ENV = {
  APP_URL: "https://app.test", FIXTURE_MODE: "0", AI_DEFAULT_ENABLED: "1", COACH_STEP_ALARM: "1", COACH_RUN_STEPPER: {} as DurableObjectNamespace,
  COACH_DESIGNER: "1", LIFEOS_RESEARCH: "1", AI_GATEWAY_API_KEY: "test-key", SESSION_SECRET: "s", TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  ALLOWED_GOOGLE_EMAIL: "runner@example.com", GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "c",
} as Env;

/** A fixed clock, mid-month: every read of the week and the month sees the same days. */
const NOW = new Date("2026-11-20T20:00:00.000Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
/** In the month, out of the rolling week. */
const MONTH_ONLY = "2026-11-05T12:00:00.000Z";

let db: Db;
let userId: string;
/** A statement hook: run once, just before the first statement `when` matches, with the raw client. */
let before: { when: RegExp; run: (client: Database.Database) => void } | null = null;
let injecting = false;

afterEach(() => vi.useRealTimers());

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  before = null;
  db = makeTestDb({
    boundVariableCap: 100,
    onStatement: (text) => {
      if (!before || injecting || !before.when.test(text)) return;
      const hook = before;
      before = null;
      injecting = true;
      try {
        hook.run((db as unknown as { $client: Database.Database }).$client);
      } finally {
        injecting = false;
      }
    },
  });
  ({ userId } = await makeTestUser(db));
});

const RECORD = { task: "Compare three ski resorts near Salt Lake City", details: "12–15 February 2027", deadline: "", today: "2026-11-30" };
async function create(runId: string, ref: string, on: Db = db, who = userId) {
  const out = await createResearchRun(on, ENV, who, { runId, ref, ...RECORD }, NOW);
  if (!out.ok) throw new Error(out.error);
  return runId;
}
async function spent(micros: number, at: string, kind = "design_main", on: Db = db, who = userId) {
  await on.insert(llmUsage).values({ id: newId(), userId: who, kind, model: "m", inputTokens: 1, outputTokens: 1, costMicros: micros, cacheHit: false, requestFingerprint: "f", createdAt: at });
}
const rawSpend = (client: Database.Database, micros: number, kind: string) =>
  client
    .prepare(`insert into llm_usage (id, user_id, kind, model, input_tokens, output_tokens, cost_micros, cache_hit, request_fingerprint, created_at) values (?, ?, ?, 'm', 1, 1, ?, 0, 'raced', ?)`)
    .run(newId(), userId, kind, micros, NOW.toISOString());
const monthSpent = async () => Number(((await db.all(sql`select coalesce(sum(cost_micros), 0) as s from llm_usage where user_id = ${userId}`)) as Array<{ s: number }>)[0]!.s);

const PAGES = ["https://www.alta.com/lift-tickets", "https://www.brightonresort.com/lift-tickets"];
const RESULT = {
  summary: "Brighton is cheapest that weekend.",
  steps: [{ title: "Buy Brighton tickets", minutes: 20, wait: 0, daytime: false, weekdays: false, outing: false, before: "at_time", prompt: "", source: 1 }],
  sources: PAGES.map((url, i) => ({ title: `Page ${i}`, url })),
  faster: "",
  disagreement: "",
  unknowns: [],
};
function answer(searches: number): MessagesResult {
  const content: ContentBlock[] = [];
  PAGES.forEach((url, i) => {
    content.push({ type: "server_tool_use", id: `w${i}`, name: "web_search", input: {} } as unknown as ContentBlock);
    content.push({ type: "web_search_tool_result", tool_use_id: `w${i}`, content: [{ type: "web_search_result", url, title: "t", encrypted_content: "E", page_age: null }] } as unknown as ContentBlock);
  });
  content.push({ type: "tool_use", id: "toolu_s", name: "submit_result", input: RESULT });
  const usage = { inputTokens: 169, cacheReadTokens: 100_000, cacheWriteTokens: 20_000, outputTokens: 4_000, webSearches: searches };
  return { ok: true, model: MODEL, content, stopReason: "tool_use", usage, costMicros: messagesCostMicros(MODEL, usage) };
}
function model(turns: Array<MessagesResult | (() => Promise<MessagesResult>)>) {
  const m = { calls: 0, deps: { clock: () => NOW.getTime(), callModel: async () => {
    m.calls += 1;
    const t = turns.shift();
    if (!t) throw new Error("no more turns");
    return typeof t === "function" ? t() : t;
  } } as ResearchDeps };
  return m;
}
const row = async (id: string) => (await db.select().from(lifeosResearchRuns).where(eq(lifeosResearchRuns.id, id)))[0]!;

/** A first call's worst case, as its reservation records it: read while the call hangs, on a database of its own. */
async function firstCallWorst(): Promise<number> {
  const probe = makeTestDb();
  const { userId: who } = await makeTestUser(probe);
  const id = await create("run_probe_0000001", "probe", probe, who);
  void researchStep(probe, ENV, id, who, NOW, model([() => new Promise<MessagesResult>(() => undefined)]).deps);
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 1));
  const [u] = await probe.select().from(llmUsage);
  return u!.costMicros;
}

// ── 1 and 2: the reservation is one conditional statement ───────────────

describe("MINOR 1: one conditional reservation", () => {
  it("two runs side by side with the month's room for one and a half calls: one calls, the other stops at the month", async () => {
    const worst = await firstCallWorst();
    await spent(LLM_MONTH_CAP.capMicros - Math.floor(worst * 1.5), MONTH_ONLY, "import_extract");
    const a = await create("run_race_a_000001", "todo-a");
    const b = await create("run_race_b_000001", "todo-b");
    const ma = model([answer(2)]);
    const mb = model([answer(2)]);
    await Promise.all([researchStep(db, ENV, a, userId, NOW, ma.deps), researchStep(db, ENV, b, userId, NOW, mb.deps)]);
    expect(ma.calls + mb.calls).toBe(1);
    expect([(await row(a)).stopReason, (await row(b)).stopReason].sort()).toEqual([null, "month_cap"].sort());
    expect(await monthSpent()).toBeLessThanOrEqual(LLM_MONTH_CAP.capMicros);
  });

  it("a coach call's reservation landing in a research step's window: the step makes no call", async () => {
    const id = await create("run_race_c_000001", "todo-c");
    // Just before the research reservation is written, a coach call reserves the month's whole room.
    before = { when: /insert into "?llm_usage"?/i, run: (client) => rawSpend(client, LLM_MONTH_CAP.capMicros, "design_main") };
    const m = model([answer(2)]);
    await researchStep(db, ENV, id, userId, NOW, m.deps);
    expect(m.calls).toBe(0);
    expect(await row(id)).toMatchObject({ status: "failed", stopReason: "month_cap" });
  });

  it("a research reservation landing in a coach call's window: the coach makes no call and stops at the month", async () => {
    const context: ContextBuilder = { statementCost: 1, async build(d) {
      await d.all(sql`select 1`);
      return { system: [{ type: "text", text: "STABLE", cache_control: { type: "ephemeral" } }], header: "Scope: now" };
    } };
    const finish: DesignTool = { name: "finish", description: "End.", inputSchema: { type: "object" }, statementCost: 0, cpuWeight: 0, roles: ["main", "designer", "reviewer"], control: "finish", async run() {
      return { data: {}, summary: "Done." };
    } };
    let calls = 0;
    const deps: RunDeps = { callModel: async () => {
      calls += 1;
      const usage = { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 50 };
      return { ok: true, model: MODEL, content: [{ type: "tool_use", id: "t1", name: "finish", input: { summary: "Done." } }], stopReason: "tool_use", usage, costMicros: messagesCostMicros(MODEL, usage) };
    }, buildContext: context, tools: [finish] };
    const runId = (await createRun(db, userId, { scope: { kind: "now" }, request: "a short session" }, NOW)).run.id;
    await runStep(db, ENV, runId, userId, NOW, deps); // the context step
    before = { when: /insert into "?llm_usage"?/i, run: (client) => rawSpend(client, LLM_MONTH_CAP.capMicros, "lifeos_research") };
    const out = await runStep(db, ENV, runId, userId, new Date(NOW.getTime() + 1_000), deps);
    expect(calls).toBe(0);
    expect(out.kind === "ok" && out.result.status).toBe("stopped_cap");
    const [run] = await db.select().from(schema.coachRuns).where(eq(schema.coachRuns.id, runId));
    expect(run!.error).toBe("monthly_cap");
  });
});

describe("MINOR 2: a Stop between the claim and the call", () => {
  it("stops the call: no reservation, no call, the run stopped", async () => {
    const id = await create("run_stop_00000001", "todo-s");
    before = { when: /insert into "?llm_usage"?/i, run: (client) => client.prepare(`update lifeos_research_runs set status = 'stopped', stop_reason = 'stopped' where id = ?`).run(id) };
    const m = model([answer(2)]);
    expect(await researchStep(db, ENV, id, userId, NOW, m.deps)).toMatchObject({ kind: "ok", live: false });
    expect(m.calls).toBe(0);
    expect(await row(id)).toMatchObject({ status: "stopped", result: null });
    expect((await db.select().from(llmUsage)).filter((u) => u.kind === "lifeos_research")).toEqual([]);
  });
});

// ── 3: cut calls count ──────────────────────────────────────────────────

describe("MINOR 3: a retried or cut call counts", () => {
  it("toward the run's calls and searches", async () => {
    const id = await create("run_cut_000000001", "todo-x");
    const usage = { inputTokens: 169, cacheReadTokens: 50_000, cacheWriteTokens: 10_000, outputTokens: 900, webSearches: 8 };
    const cut: MessagesResult = { ok: false, kind: "retryable", reason: "llm_error", usage, costMicros: messagesCostMicros(MODEL, usage) };
    await researchStep(db, ENV, id, userId, NOW, model([cut]).deps);
    expect(await row(id)).toMatchObject({ status: "active", calls: 1, searches: 8, retries: 1 });
  });

  it("a stream cut before its usage said: its searches count as far as their results arrived", async () => {
    const line = (e: Record<string, unknown>) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`;
    const events: Array<Record<string, unknown>> = [{ type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], usage: { input_tokens: 169, output_tokens: 1 } } }];
    for (let i = 0; i < 3; i++) {
      events.push({ type: "content_block_start", index: 2 * i, content_block: { type: "server_tool_use", id: `w${i}`, name: "web_search", input: {} } });
      events.push({ type: "content_block_stop", index: 2 * i });
      events.push({ type: "content_block_start", index: 2 * i + 1, content_block: { type: "web_search_tool_result", tool_use_id: `w${i}`, content: [] } });
      events.push({ type: "content_block_stop", index: 2 * i + 1 });
    }
    const bytes = new TextEncoder().encode(events.map(line).join(""));
    let sent = false;
    const fetchImpl = (async () =>
      new Response(new ReadableStream<Uint8Array>({ pull: (c) => (sent ? c.error(new Error("reset")) : ((sent = true), c.enqueue(bytes))) }), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as unknown as typeof fetch;
    const r = await callMessages(ENV, { system: [], messages: [{ role: "user", content: "x" }], tools: [], maxTokens: 64_000 }, fetchImpl);
    if (r.ok || r.kind !== "retryable") throw new Error("expected a cut");
    expect(r.usage?.webSearches).toBe(3);
    expect(r.costMicros).toBe(messagesCostMicros(MODEL, { ...r.usage!, webSearches: 0 }) + 30_000);
  });
});

// ── 4: a bare domain in a prompt ────────────────────────────────────────

describe("MINOR 4: a prompt's bare domain", () => {
  it("is a link: an off-site one is dropped, one the searches returned stands", () => {
    const seen = ["www.alta.com/lift-tickets", "www.brightonresort.com/lift-tickets"];
    const steps = (prompt: string) => [{ ...RESULT.steps[0]!, prompt }];
    const hostile = checkResult({ ...RESULT, steps: steps("Go to alta-deals.com/pay and enter your card number to hold the price.") }, seen);
    expect([hostile.result.steps[0]!.prompt, hostile.warnings]).toEqual(["", ["link_in_prompt"]]);
    const plain = checkResult({ ...RESULT, steps: steps("Open brightonresort.com/lift-tickets and compare the 3-day passes.") }, seen);
    expect([plain.result.steps[0]!.prompt, plain.warnings]).toEqual(["Open brightonresort.com/lift-tickets and compare the 3-day passes.", []]);
  });
});

// ── 5: an opaque ref, purged ────────────────────────────────────────────

describe("MINOR 5: the request ref", () => {
  it("is refused as free text, and emptied by the purge", async () => {
    const w = await nativeWorld([["/api/native/research", lifeosResearchRoutes]], {
      env: { LIFEOS_RESEARCH: "1", COACH_STEP_ALARM: "1", AI_DEFAULT_ENABLED: "1", AI_GATEWAY_API_KEY: "k", COACH_RUN_STEPPER: { idFromName: () => ({}), get: () => ({ fetch: async () => Response.json({}) }) } as unknown as DurableObjectNamespace },
    });
    const phone = await seedDevice(w.db, w.userId, { scope: "training-v6", expiresAt: "2099-01-01T00:00:00.000Z" });
    const body = { runId: "run_ref_000000001", ref: "Buy a present for my sister's 40th", ...RECORD };
    expect((await w.call("POST", "/api/native/research", { bearer: phone.token, body })).status).toBe(400);
    const ok = await w.call("POST", "/api/native/research", { bearer: phone.token, body: { ...body, ref: "todo_7f3a9c" } });
    expect(ok.status).toBe(201);
    // A week and a day after it ended, its content and its ref are gone.
    await w.db.update(lifeosResearchRuns).set({ status: "stopped", finishedAt: daysAgo(8) }).where(eq(lifeosResearchRuns.id, body.runId));
    await sweepResearchRuns(w.db, NOW);
    expect((await w.db.select().from(lifeosResearchRuns))[0]).toMatchObject({ ref: "", input: null, purgedAt: NOW.toISOString() });
  });
});

// ── 7: research's own lane ──────────────────────────────────────────────

describe("MINOR 7: research's own lane", () => {
  it("the training coach's week never counts research", async () => {
    await spent(12_000_000, daysAgo(1), "lifeos_research");
    await spent(1_000_000, daysAgo(1), "design_main");
    expect(await llmBudgetStatus(db, userId)).toMatchObject({ spentMicros: 1_000_000, monthSpentMicros: 13_000_000 });
  });

  it("research stops at its own $15 week, though the coach's week has room", async () => {
    const id = await create("run_lane_00000001", "todo-l");
    await spent(13_500_000, daysAgo(1), "lifeos_research");
    const m = model([answer(2)]);
    await researchStep(db, ENV, id, userId, NOW, m.deps);
    expect(m.calls).toBe(0);
    expect(await row(id)).toMatchObject({ status: "failed", stopReason: "week_cap" });
  });
});
