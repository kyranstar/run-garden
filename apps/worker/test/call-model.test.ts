/**
 * EVERY CHAT CALL IS RESERVED BEFORE IT IS MADE AND COUNTED HOWEVER IT ENDS (call-model.ts). Before, the weekly review,
 * the Studio, the coach's reads, the wake and the playlists' tags read the week, called the model, and wrote their
 * `llm_usage` row only once an answer came back: a call that threw, timed out, stalled or broke off mid-stream was billed by
 * the provider and never counted, a transient retry's failed first attempt was never counted, and
 * `LLM_BUDGET.absoluteMaxMicros` was a figure on the Settings screen. Here:
 *  - a call that throws, is aborted, stalls or breaks off counts at the worst case it was reserved at;
 *  - a retry's first attempt counts too, and the retry is reserved on its own;
 *  - the absolute ceiling refuses a call of the athlete's lane whatever its lane's own cap — and no other lane's;
 *  - with no room, no request is made at all, and nothing is written;
 *  - an answer settles at what it cost, the mark gone; a gateway's error status (not billed) leaves nothing behind;
 *  - the callers: a weekly review whose call broke off, and a Studio plan whose first attempt dropped, are counted.
 * Synthetic data, test accounts, scripted gateway, no network.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@rg/database";
import { newId } from "@rg/domain";
import type { Env } from "../src/env.js";
import type { Db } from "../src/services/db.js";
import { athleteLane, callModel, chatCostMicros, OVER_BUDGET, worstCase, type CallModelSpec, type ChatMessage } from "../src/services/call-model.js";
import { DEV_BUDGET, devUsageSql, generateWeeklyReview, LLM_BUDGET, REPLAY_USAGE_KIND, RESERVATION_MARK, reserveWithin } from "../src/services/llm.js";
import { generatePlan } from "../src/services/studio-llm.js";
import { makeTestDb, makeTestUser } from "./helpers.js";

const env = { APP_URL: "https://app.test", FIXTURE_MODE: "0", AI_DEFAULT_ENABLED: "1", AI_GATEWAY_API_KEY: "test-key" } as Env;
const MODEL = "anthropic/claude-opus-5";
const MESSAGES: ChatMessage[] = [
  { role: "system", content: "You are a coach." },
  { role: "user", content: "How was my run?" },
];

let db: Db;
let userId: string;
beforeEach(async () => {
  db = makeTestDb();
  ({ userId } = await makeTestUser(db));
});

const rows = () => db.select().from(schema.llmUsage).where(eq(schema.llmUsage.userId, userId));

/** A scripted gateway: each call takes the next answer; `calls` counts the requests made. */
function gateway(answers: Array<(init: RequestInit) => Promise<Response> | Response>) {
  let calls = 0;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const answer = answers[Math.min(calls, answers.length - 1)]!;
    calls += 1;
    return answer(init ?? {});
  }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

const sse = (events: string[], end: "close" | "stall" | "break"): Response => {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(enc.encode(`data: ${e}\n\n`));
      if (end === "close") controller.close();
      if (end === "break") controller.error(new Error("connection reset"));
      // "stall": nothing more, ever.
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
};
const delta = (text: string) => JSON.stringify({ choices: [{ delta: { content: text } }] });
const answered = (content: string, usage = { prompt_tokens: 120, completion_tokens: 30 }) =>
  sse([delta(content), JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage })], "close");
/** A request the gateway never answers until it is aborted. */
const hangs = (init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

const spec = (over: Partial<CallModelSpec> & Pick<CallModelSpec, "fetchImpl">): CallModelSpec => ({
  db,
  env,
  userId,
  kind: "coach_read",
  model: MODEL,
  maxTokens: 8_000,
  lane: athleteLane(),
  pricing: "strong",
  fingerprint: "read:a1",
  stream: true,
  timeoutMs: 60_000,
  attempts: 1,
  logAs: "test",
  ...over,
});

const WORST = worstCase({ model: MODEL, maxTokens: 8_000, pricing: "strong" }, MESSAGES);

async function spend(kind: string, costMicros: number): Promise<void> {
  await db.insert(schema.llmUsage).values({
    id: newId(), userId, kind, model: "m", inputTokens: 0, outputTokens: 0, costMicros, cacheHit: false, requestFingerprint: null,
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
  });
}

describe("a call that does not come back with an answer is still counted", () => {
  it("one that throws after its reservation counts at the worst case it was reserved at", async () => {
    const g = gateway([() => Promise.reject(new TypeError("network down"))]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl }), MESSAGES);
    expect(out).toEqual({ ok: false, reason: "llm_error" });
    expect(g.calls()).toBe(1);
    const [row] = await rows();
    expect(row).toMatchObject({ kind: "coach_read", costMicros: WORST.costMicros, outputTokens: 8_000, requestFingerprint: "read:a1" });
    expect(WORST.costMicros).toBe(chatCostMicros(MODEL, "strong", WORST.inputTokens, 8_000));
    expect(WORST.costMicros).toBeGreaterThan(8_000 * 25);
  });

  it("one aborted by its own timeout counts", async () => {
    const g = gateway([hangs]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl, timeoutMs: 50, attempts: 2 }), MESSAGES);
    expect(out).toEqual({ ok: false, reason: "llm_error" });
    expect(g.calls()).toBe(1); // our own timeout spent the patience: no retry
    expect((await rows()).map((r) => r.costMicros)).toEqual([WORST.costMicros]);
  });

  it("a stream that stalls partway counts", async () => {
    const g = gateway([() => sse([delta('{"glance": "half an ans')], "stall")]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl, timeoutMs: 1_200 }), MESSAGES);
    expect(out).toEqual({ ok: false, reason: "llm_error" });
    expect((await rows()).map((r) => r.costMicros)).toEqual([WORST.costMicros]);
  }, 10_000);

  it("a stream that breaks off partway counts", async () => {
    const g = gateway([() => sse([delta('{"glance": "half')], "break")]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl }), MESSAGES);
    expect(out).toEqual({ ok: false, reason: "llm_error" });
    expect((await rows()).map((r) => r.costMicros)).toEqual([WORST.costMicros]);
  });

  it("a retry's first attempt counts, and the retry is a call of its own: two rows", async () => {
    const g = gateway([() => Promise.reject(new TypeError("reset")), () => answered('{"ok": true}')]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl, attempts: 2 }), MESSAGES);
    expect(out).toMatchObject({ ok: true, content: '{"ok": true}', inputTokens: 120, outputTokens: 30 });
    expect(g.calls()).toBe(2);
    const costs = (await rows()).map((r) => r.costMicros).sort((a, b) => b - a);
    expect(costs).toEqual([WORST.costMicros, chatCostMicros(MODEL, "strong", 120, 30)]);
  }, 10_000);

  it("a gateway error status is not billed: nothing is left behind, and a retryable one is asked again", async () => {
    const g = gateway([() => new Response("overloaded", { status: 503 }), () => new Response("bad", { status: 400 })]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl, attempts: 2 }), MESSAGES);
    expect(out).toEqual({ ok: false, reason: "gateway_400" });
    expect(g.calls()).toBe(2);
    expect(await rows()).toEqual([]);
  }, 10_000);

  it("an answer settles at what it cost, its reservation's mark gone", async () => {
    const g = gateway([() => answered("fine")]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl }), MESSAGES);
    expect(out).toMatchObject({ ok: true, costMicros: chatCostMicros(MODEL, "strong", 120, 30) });
    const [row] = await rows();
    expect(row).toMatchObject({ inputTokens: 120, outputTokens: 30, costMicros: chatCostMicros(MODEL, "strong", 120, 30), requestFingerprint: "read:a1" });
    expect(row!.requestFingerprint).not.toContain(RESERVATION_MARK);
  });
});

describe("no room, no call", () => {
  it("at the week's cutoff: refused before any request, nothing written", async () => {
    await spend("coach_wake", LLM_BUDGET.cutoffMicros - WORST.costMicros + 1);
    const g = gateway([() => answered("never")]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl }), MESSAGES);
    expect(out).toEqual({ ok: false, reason: OVER_BUDGET });
    expect(g.calls()).toBe(0);
    expect(await rows()).toHaveLength(1); // the spend alone
  });

  it("the worst case is what is judged: a call that fits only at its realistic size is refused", async () => {
    await spend("coach_wake", LLM_BUDGET.cutoffMicros - 1_000);
    const g = gateway([() => answered("never")]);
    expect(await callModel(spec({ fetchImpl: g.fetchImpl }), MESSAGES)).toEqual({ ok: false, reason: OVER_BUDGET });
    expect(g.calls()).toBe(0);
  });

  it("a retry with no room left is never sent", async () => {
    // Room for exactly one worst case: the first attempt's failure counts at it, so its retry finds none.
    await spend("coach_wake", LLM_BUDGET.cutoffMicros - WORST.costMicros);
    const g = gateway([() => Promise.reject(new TypeError("reset")), () => answered("never")]);
    const out = await callModel(spec({ fetchImpl: g.fetchImpl, attempts: 2 }), MESSAGES);
    expect(out).toEqual({ ok: false, reason: OVER_BUDGET });
    expect(g.calls()).toBe(1);
  }, 10_000);
});

describe("the absolute ceiling (LLM_BUDGET.absoluteMaxMicros) is a check", () => {
  it("refuses a call of the athlete's lane past it, whatever cap its lane names", async () => {
    await spend("coach_wake", LLM_BUDGET.absoluteMaxMicros - WORST.costMicros + 1);
    const g = gateway([() => answered("never")]);
    // A lane that would let it through on its own ($30, under the month's $60): the ceiling still refuses.
    const out = await callModel(spec({ fetchImpl: g.fetchImpl, lane: athleteLane(30_000_000) }), MESSAGES);
    expect(out).toEqual({ ok: false, reason: OVER_BUDGET });
    expect(g.calls()).toBe(0);
    expect(LLM_BUDGET.absoluteMaxMicros).toBe(25_000_000);
  });

  it("…and so does every reservation of the athlete's (a coach run's step reserves through reserveWithin)", async () => {
    await spend("coach_wake", LLM_BUDGET.absoluteMaxMicros - 100);
    const at = new Date(Date.now());
    const row = { id: newId(), userId, kind: "design_main", model: MODEL, inputTokens: 0, outputTokens: 0, costMicros: 101, requestFingerprint: "x", createdAt: at.toISOString() };
    expect(await reserveWithin(db, row, { lane: athleteLane(30_000_000).sql, capMicros: 30_000_000 }, at)).toBe(false);
    expect(await reserveWithin(db, { ...row, costMicros: 100 }, { lane: athleteLane(30_000_000).sql, capMicros: 30_000_000 }, at)).toBe(true);
  });

  it("is the athlete's week only: the rehearsal lane is judged by its own cap", async () => {
    await spend("coach_wake", LLM_BUDGET.absoluteMaxMicros);
    const at = new Date(Date.now());
    const row = { id: newId(), userId, kind: REPLAY_USAGE_KIND, model: MODEL, inputTokens: 0, outputTokens: 0, costMicros: 1_000, requestFingerprint: "x", createdAt: at.toISOString() };
    expect(await reserveWithin(db, row, { lane: devUsageSql(), capMicros: DEV_BUDGET.capMicros }, at)).toBe(true);
  });
});

describe("the callers count what they used to lose", () => {
  it("a weekly review whose call breaks off is counted, and the review is stored without words", async () => {
    const g = gateway([() => Promise.reject(new TypeError("connection reset"))]);
    const res = await generateWeeklyReview(db, env, userId, { weekStart: "2026-12-07", facts: { workoutsCompleted: 3 }, units: "km" }, true, g.fetchImpl);
    expect(res).toEqual({ narrative: null, cached: false, reason: "llm_error" });
    const [row] = await rows();
    expect(row).toMatchObject({ kind: "weekly_review", outputTokens: 2000 });
    expect(row!.costMicros).toBe(row!.inputTokens + 2000 * 5);
  });

  it("a Studio plan whose first attempt dropped counts that attempt too", async () => {
    const plan = { name: "P", brief: {}, weeks: [] };
    const g = gateway([() => Promise.reject(new TypeError("reset")), () => answered(JSON.stringify(plan))]);
    const brief = { goal: "strength", experience: "intermediate", durationWeeks: 1, sessionsPerWeek: 1, preferredDays: [1], sessionMinutes: 45, equipment: [] };
    await generatePlan(env, db, userId, brief as never, [], g.fetchImpl);
    // The dropped attempt, its in-place retry, and (the plan being no plan) the feedback retry: every request counted.
    expect(g.calls()).toBe(3);
    const counted = await rows();
    expect(counted.map((r) => r.kind)).toEqual(["studio_generate", "studio_generate", "studio_generate"]);
    expect(counted.filter((r) => r.outputTokens === 64_000)).toHaveLength(1); // the dropped one, at its ceiling
  }, 10_000);
});
