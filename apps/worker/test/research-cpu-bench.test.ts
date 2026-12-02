/**
 * LIFEOS RESEARCH'S STEP WITHIN THE WORKERS FREE PLAN'S CPU (LifeOS build 2b-A, step 0's gate kept as a test). A request
 * has 10 ms of CPU; a step that goes over dies mid-way and is taken back and billed again. Waiting on the model's stream or
 * on D1 is not CPU; the Worker's JavaScript is — the answer's parse, the conversation kept as text, D1's wire both ways.
 *
 * THE ANSWER is shaped as a real recorded one (2026-11-30: Opus 5.5, `web_search_20260209`, eight searches, 308 KB of
 * event stream in 398 reads): a thinking block, the code that runs the searches (one input piece), eight searches of ten
 * pages each (~2.2 KB of encrypted content a page), seven code results (1–26 KB), the thinking between them, and
 * `submit_result` in ~350 pieces — synthetic values, the recorded sizes, one event a read and a large event in 16 KB reads.
 * Measured through the real step (`researchStep` and `sendMessagesBody`'s reader, D1 as better-sqlite3 with its wire —
 * the parameters stringified and the rows parsed — inside the timing, as design-cpu-bench.test.ts does):
 *  - r1: the first step: the record's call, its answer read, the result checked and written (`ready`);
 *  - r2: the largest step a run can take: a history of two such turns (16 searches' worth, ~490 KB) sent, and an answer
 *    of eight more searches, paused, appended and written (~740 KB);
 *  - r3: r1 through the run stepper's alarm;
 *  - r4 (build 2b-B1): r2's history, and an answer of eight more searches and every page a call may open (three, since the
 *    re-check of 2026-12-02), each at its cap (12,000 tokens, ~48 KB of text, whole in one event), paused, appended and
 *    written (~880 KB). No real step is larger: a call that can still add eight searches and three pages has at most eight
 *    searches and three pages behind it (~390 KB against the ~490 KB sent here). With six pages a call (~1.03 MB written)
 *    this shape measured 6.2, 6.5, 6.8 and 7.2 ms at p50, over the 6 ms budget each time the assertions ran; a page at its
 *    cap in the answer was about 0.45 ms of it. That is why a call opens three;
 *  - r5 (2b-B1's fix round, the review's MAJOR 1): r2's history, and an answer of eight more searches and then a fetched
 *    file, 2 MB of base64 whole in one event. The reader stops at its limit (512 KB) and the run ends (`fetched_file`):
 *    before the fix the reader alone took ~14 ms scaled for such an event, and the step died.
 * Times are scaled to the reference machine; a shape's scaled p50 must stay under GO_LIVE_BUDGET_MS and its p95 under
 * 10 ms. On CI, on a runner far from the reference or loaded past its cores, the timing assertions skip with the reason.
 */
import type Database from "better-sqlite3";
import { availableParallelism, loadavg } from "node:os";
import { performance } from "node:perf_hooks";
import { describe, expect, it, type TestContext } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@rg/database";
import { Rng } from "@rg/session-engine";
import type { Env } from "../src/env.js";
import type { Db } from "../src/services/db.js";
import { sendMessagesBody } from "../src/services/llm-messages.js";
import { createResearchRun, RESEARCH_KIND, RESEARCH_LIMITS, RESEARCH_MODEL, researchStep, type ResearchDeps } from "../src/services/lifeos-research.js";
import { CoachRunStepper } from "../src/services/coach-run-stepper.js";
import { makeTestDb, makeTestUser } from "./helpers.js";

const ON_CI = process.env.CI === "true";
const REFERENCE_CALIBRATION_MS = 6.2;
const MAX_RUNNER_RATIO = 1.5;
const WORKERS_CPU_LIMIT_MS = 10;
const GO_LIVE_BUDGET_MS = 6;
const RUNS = 15;
const WARMUP = 3;

const ENV = {
  APP_URL: "https://app.test", FIXTURE_MODE: "0", AI_DEFAULT_ENABLED: "1", COACH_STEP_ALARM: "1", COACH_RUN_STEPPER: {} as DurableObjectNamespace,
  LIFEOS_RESEARCH: "1", AI_GATEWAY_API_KEY: "k", SESSION_SECRET: "s", TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  ALLOWED_GOOGLE_EMAIL: "runner@example.com", GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "c",
} as Env;

// ── The answer, shaped as the recorded one ──────────────────────────────

const ENCRYPTED = "EqQNCioIFhgCIiQ0ZmIyMzAyZC02OGYwLTQ0NzItOGJkOC1hOWI4NzhmNzY4ZWYSDKs3CMN05PNJgFUy".repeat(28).slice(0, 2_200);
const RESULT = {
  summary: "Alta and Brighton fit the dates; Park City costs the most.",
  steps: Array.from({ length: 6 }, (_, i) => ({ title: `Step ${i + 1} of the plan`, minutes: 30, wait: 0, daytime: false, weekdays: false, outing: false, before: "at_time", prompt: "p".repeat(400), source: i % 3 })),
  sources: Array.from({ length: 6 }, (_, i) => ({ title: `Page ${i}`, url: `https://example${i}.org/page-${i}` })),
  faster: "",
  disagreement: "Two pages give different prices for the holiday weekend.",
  unknowns: ["Holiday prices aren't published yet."],
  comparison: { options: ["Alta", "Brighton", "Park City"], rows: Array.from({ length: 8 }, (_, i) => ({ factor: `Factor ${i}`, values: ["$199", "$149", "$289"] })), pick: "Brighton", why: "It's cheapest." },
};

/** A page at its cap (12,000 tokens, ~48 KB of text), as `web_fetch` answers with one: plain text, whole in one event. */
const PAGE_TEXT = "Wheel for beginners \u2014 six Tuesdays from 12 January 2027, 18:30 to 20:30.\n\"Book online\": 135 pounds, places left.\n".repeat(480).slice(0, 48_000);

function stream(round: number, submit: boolean, pages = 0, fileChars = 0): Uint8Array[] {
  const events: Array<Record<string, unknown>> = [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], usage: { input_tokens: 169, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } },
  ];
  let index = 0;
  const block = (start: Record<string, unknown>, deltas: Array<Record<string, unknown>> = []) => {
    const i = index++;
    events.push({ type: "content_block_start", index: i, content_block: start });
    for (const d of deltas) events.push({ type: "content_block_delta", index: i, delta: d });
    events.push({ type: "content_block_stop", index: i });
  };
  const thinking = () => block({ type: "thinking", thinking: "" }, [{ type: "thinking_delta", thinking: "t".repeat(300) }, { type: "thinking_delta", thinking: "t".repeat(300) }, { type: "signature_delta", signature: "S".repeat(700) }]);
  thinking();
  block({ type: "server_tool_use", id: `srvtoolu_c${round}`, name: "code_execution", input: {} }, [{ type: "input_json_delta", partial_json: JSON.stringify({ code: "q".repeat(780) }) }]);
  for (let s = 0; s < 8; s++) {
    const id = `srvtoolu_w${round}_${s}`;
    block({ type: "server_tool_use", id, name: "web_search", input: {} });
    block({ type: "web_search_tool_result", tool_use_id: id, content: Array.from({ length: 10 }, (_, k) => ({ type: "web_search_result", url: `https://example${k % 6}.org/page-${k % 6}?r=${round}-${s}`, title: "A resort's lift tickets and rates for the season", encrypted_content: ENCRYPTED, page_age: "104 days ago" })) });
  }
  for (const size of [1_156, 26_106, 452, 2_020, 8_432, 12_091, 4_497]) {
    thinking();
    block({ type: "code_execution_tool_result", tool_use_id: `srvtoolu_c${round}`, content: { type: "encrypted_code_execution_result", encrypted_stdout: "E".repeat(size - 120), stderr: "", return_code: 0, content: [] } });
  }
  for (let p = 0; p < pages; p++) {
    const id = `srvtoolu_f${round}_${p}`;
    const url = `https://example${p}.org/page-${p}?r=${round}-0`;
    block({ type: "server_tool_use", id, name: "web_fetch", input: {} }, [{ type: "input_json_delta", partial_json: JSON.stringify({ url }) }]);
    block({ type: "web_fetch_tool_result", tool_use_id: id, content: { type: "web_fetch_result", url, retrieved_at: "2026-12-02T07:13:00.000000+00:00", content: { type: "document", title: "A studio's classes", source: { type: "text", media_type: "text/plain", data: PAGE_TEXT } } } });
    thinking();
  }
  if (fileChars > 0) {
    const id = `srvtoolu_pdf${round}`;
    const url = `https://example0.org/brochure-${round}.pdf`;
    block({ type: "server_tool_use", id, name: "web_fetch", input: {} }, [{ type: "input_json_delta", partial_json: JSON.stringify({ url }) }]);
    block({ type: "web_fetch_tool_result", tool_use_id: id, content: { type: "web_fetch_result", url, retrieved_at: "2026-12-02T07:13:00.000000+00:00", content: { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQK".repeat(Math.ceil(fileChars / 12)).slice(0, fileChars) } } } });
  }
  if (submit) {
    const input = JSON.stringify({ ...RESULT, sources: RESULT.sources.map((s, i) => ({ ...s, url: `https://example${i}.org/page-${i}?r=${round}-0` })) });
    const pieces: Array<Record<string, unknown>> = [{ type: "input_json_delta", partial_json: "" }];
    for (let i = 0; i < input.length; i += 15) pieces.push({ type: "input_json_delta", partial_json: input.slice(i, i + 15) });
    block({ type: "tool_use", id: `toolu_${round}`, name: "submit_result", input: {} }, pieces);
  }
  events.push({ type: "message_delta", delta: { stop_reason: submit ? "tool_use" : "pause_turn" }, usage: { output_tokens: 5_508, cache_read_input_tokens: 123_396, cache_creation_input_tokens: 30_551, server_tool_use: { web_search_requests: 8, web_fetch_requests: pages } } });
  events.push({ type: "message_stop" });
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const e of events) {
    const text = encoder.encode(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`);
    for (let at = 0; at < text.length; at += 16_384) chunks.push(text.subarray(at, at + 16_384));
  }
  return chunks;
}
const fetchOf = (chunks: Uint8Array[]) =>
  (async () => {
    let i = 0;
    return new Response(new ReadableStream<Uint8Array>({ pull: (c) => (i < chunks.length ? c.enqueue(chunks[i++]!) : c.close()) }), { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
const depsOf = (chunks: Uint8Array[]): ResearchDeps => ({ callModel: (env, req) => sendMessagesBody(env, RESEARCH_MODEL, req.body, req.maxTokens, fetchOf(chunks)) });

// ── Timing ──────────────────────────────────────────────────────────────

function calibrationLoop(): number {
  const rng = Rng.create("calibration");
  const items = Array.from({ length: 20_000 }, (_, i) => ({ id: `x${i}`, score: rng(), tags: [i % 7, i % 11] }));
  items.sort((a, b) => b.score - a.score);
  let total = 0;
  for (const it of items) total += it.tags[0]! * it.score + (it.id.length > 4 ? 1 : 0);
  return total + JSON.stringify(items.slice(0, 2000)).length;
}
const pct = (xs: readonly number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]!;
function calibrate(): number {
  const out: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t = performance.now();
    calibrationLoop();
    out.push(performance.now() - t);
  }
  return pct(out, 50);
}

/** SQLite's own time (not the Worker's), and D1's wire (the Worker's): as design-cpu-bench.test.ts's `d1Clock`. */
function d1Clock(db: Db) {
  const client = (db as unknown as { $client: Database.Database }).$client;
  let sqliteMs = 0;
  const prepare = client.prepare.bind(client);
  (client as unknown as { prepare: (src: string) => unknown }).prepare = (src: string) => {
    const t0 = performance.now();
    const stmt = prepare(src) as unknown as Record<string, unknown>;
    sqliteMs += performance.now() - t0;
    for (const method of ["all", "get", "run", "values"]) {
      const f = stmt[method];
      if (typeof f !== "function") continue;
      const bound = (f as (...a: unknown[]) => unknown).bind(stmt);
      stmt[method] = (...a: unknown[]) => {
        JSON.stringify(a);
        const t2 = performance.now();
        const out = bound(...a);
        const text = out === undefined ? "null" : JSON.stringify(out);
        sqliteMs += performance.now() - t2;
        JSON.parse(text);
        return out;
      };
    }
    return stmt;
  };
  return { reset: () => void (sqliteMs = 0), sqlite: () => sqliteMs };
}

interface Shape {
  label: string;
  js: number[];
}
const shapes = new Map<string, Shape>();
let calibration = REFERENCE_CALIBRATION_MS;
let calibrationBefore = 0;
let calibrationAfter = 0;
let load = 0;
const sizes: string[] = [];

/** A world for one timed run: a database with the run as `setup` leaves it, its clock. */
async function world(setup: (db: Db, userId: string) => Promise<string>) {
  const db = makeTestDb();
  const { userId } = await makeTestUser(db);
  const runId = await setup(db, userId);
  return { db, userId, runId, clock: d1Clock(db) };
}

async function measure(id: string, label: string, setup: (db: Db, userId: string) => Promise<string>, run: (w: Awaited<ReturnType<typeof world>>) => Promise<void>) {
  const js: number[] = [];
  for (let i = 0; i < WARMUP + RUNS; i++) {
    const w = await world(setup);
    w.clock.reset();
    const t = performance.now();
    await run(w);
    const total = performance.now() - t;
    if (i >= WARMUP) js.push(total - w.clock.sqlite());
  }
  shapes.set(id, { label, js });
}

const RECORD = { runId: "run_bench_00000001", ref: "todo-1", task: "Compare three ski resorts near Salt Lake City", details: "12–15 February 2027", deadline: "", today: "2026-11-30" };
const fresh = async (db: Db, userId: string) => {
  const out = await createResearchRun(db, ENV, userId, RECORD, new Date());
  if (!out.ok) throw new Error(out.error);
  return out.run.id;
};
/** A run whose history already holds two answers of eight searches each — its largest before a last call. */
const largest = async (db: Db, userId: string) => {
  const id = await fresh(db, userId);
  const turn = async (round: number) => {
    const r = await sendMessagesBody(ENV, RESEARCH_MODEL, "{}", 64_000, fetchOf(stream(round, false)));
    if (!r.ok) throw new Error(r.reason);
    return JSON.stringify({ role: "assistant", content: r.content });
  };
  const [row] = await db.select({ messages: schema.lifeosResearchRuns.messages }).from(schema.lifeosResearchRuns).where(eq(schema.lifeosResearchRuns.id, id));
  const messages = `${row!.messages!.slice(0, -1)},${await turn(1)},{"role":"user","content":"Call submit_result now."},${await turn(2)}]`;
  await db.update(schema.lifeosResearchRuns).set({ messages, searches: 8, calls: 2 }).where(eq(schema.lifeosResearchRuns.id, id));
  return id;
};

class FakeStorage {
  readonly data = new Map<string, unknown>();
  alarm: number | null = null;
  async get<T>(k: string) {
    return this.data.get(k) as T | undefined;
  }
  async put(k: string, v: unknown) {
    this.data.set(k, v);
  }
  async deleteAll() {
    this.data.clear();
  }
  async getAlarm() {
    return this.alarm;
  }
  async setAlarm(at: number) {
    this.alarm = at;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
}

it("measures the research step", async () => {
  load = loadavg()[0]!;
  calibrationBefore = calibrate();
  const answer1 = stream(0, true);
  const answer3 = stream(3, false);
  sizes.push(`answer ${answer1.reduce((n, c) => n + c.length, 0)} B in ${answer1.length} reads; paused answer ${answer3.reduce((n, c) => n + c.length, 0)} B`);
  await measure("r1", "r1. the first step: the record's call, 8 searches, the result checked and written", fresh, async (w) => {
    const out = await researchStep(w.db, ENV, w.runId, w.userId, new Date(), depsOf(answer1));
    if (out.kind !== "ok" || out.live) throw new Error(`r1: ${JSON.stringify(out)}`);
  });
  await measure("r2", "r2. the largest step: ~490 KB sent, 8 more searches paused and appended", largest, async (w) => {
    const out = await researchStep(w.db, ENV, w.runId, w.userId, new Date(), depsOf(answer3));
    if (out.kind !== "ok" || !out.live) throw new Error(`r2: ${JSON.stringify(out)}`);
  });
  {
    const w = await world(largest);
    const [row] = await w.db.select({ messages: schema.lifeosResearchRuns.messages }).from(schema.lifeosResearchRuns).where(eq(schema.lifeosResearchRuns.id, w.runId));
    sizes.push(`largest history ${row!.messages!.length} chars`);
  }
  await measure("r3", "r3. r1 through the run stepper's alarm", fresh, async (w) => {
    const storage = new FakeStorage();
    const object = new CoachRunStepper({ storage } as unknown as DurableObjectState, ENV, { db: w.db, researchDeps: () => depsOf(answer1) });
    await object.fetch(new Request("https://coach-run-stepper/arm", { method: "POST", body: JSON.stringify({ runId: w.runId, userId: w.userId, kind: RESEARCH_KIND, leaseMs: RESEARCH_LIMITS.leaseMs }) }));
    storage.alarm = null;
    await object.alarm({ isRetry: false, retryCount: 0 } as AlarmInvocationInfo);
  });
  // Build 2b-B1: the same largest history, and an answer that also opened a call's pages at their cap (three: ~145 KB more).
  const answer4 = stream(4, false, RESEARCH_LIMITS.fetchesPerCall);
  sizes.push(`paused answer with ${RESEARCH_LIMITS.fetchesPerCall} pages ${answer4.reduce((n, c) => n + c.length, 0)} B`);
  await measure("r4", "r4. the largest step with pages: ~490 KB sent, 8 more searches and a call's pages at their cap appended", largest, async (w) => {
    const out = await researchStep(w.db, ENV, w.runId, w.userId, new Date(), depsOf(answer4));
    if (out.kind !== "ok" || !out.live) throw new Error(`r4: ${JSON.stringify(out)}`);
  });
  // The fix round: the same largest history, and an answer whose last event is a 2 MB file.
  const answer5 = stream(5, false, 0, 2_000_000);
  sizes.push(`paused answer with a 2 MB file ${answer5.reduce((n, c) => n + c.length, 0)} B in ${answer5.length} reads`);
  await measure("r5", "r5. a 2 MB fetched file: ~490 KB sent, 8 more searches, the read stopped at 512 KB and the run ended", largest, async (w) => {
    const out = await researchStep(w.db, ENV, w.runId, w.userId, new Date(), depsOf(answer5));
    if (out.kind !== "ok" || out.live) throw new Error(`r5: ${JSON.stringify(out)}`);
  });
  calibrationAfter = calibrate();
  calibration = (calibrationBefore + calibrationAfter) / 2;
  load = Math.max(load, loadavg()[0]!);
  const scale = REFERENCE_CALIBRATION_MS / calibration;
  console.log(
    [
      `[research CPU] ${RUNS} runs a shape; calibration ${calibrationBefore.toFixed(1)}/${calibrationAfter.toFixed(1)} ms vs ${REFERENCE_CALIBRATION_MS} (×${scale.toFixed(2)}); load ${load.toFixed(2)} on ${availableParallelism()} cores`,
      ...sizes.map((s) => `[research CPU]   ${s}`),
      ...[...shapes.values()].map((s) => `[research CPU] ${s.label.padEnd(84)} p50 ${pct(s.js, 50).toFixed(2)} p95 ${pct(s.js, 95).toFixed(2)} | scaled p50 ${(pct(s.js, 50) * scale).toFixed(2)} p95 ${(pct(s.js, 95) * scale).toFixed(2)}`),
    ].join("\n"),
  );
}, 600_000);

function unscalable(): string | null {
  if (ON_CI) return "on CI: timings printed, not asserted";
  const ratio = calibration / REFERENCE_CALIBRATION_MS;
  const drift = Math.max(calibrationBefore, calibrationAfter) / Math.min(calibrationBefore, calibrationAfter);
  if (ratio > MAX_RUNNER_RATIO || ratio < 1 / MAX_RUNNER_RATIO || drift > MAX_RUNNER_RATIO) return `runner at ${ratio.toFixed(2)}× the reference machine: a timing here would measure the runner`;
  if (load > availableParallelism()) return `runner loaded (${load.toFixed(1)} on ${availableParallelism()} cores): a timing here would measure the load`;
  return null;
}

describe("the research step within the Workers free plan's CPU", () => {
  for (const id of ["r1", "r2", "r3", "r4", "r5"]) {
    it(`${id}: under ${GO_LIVE_BUDGET_MS} ms scaled at p50, and under ${WORKERS_CPU_LIMIT_MS} ms at p95`, (ctx: TestContext) => {
      const why = unscalable();
      if (why) ctx.skip(why);
      const s = shapes.get(id)!;
      const scale = REFERENCE_CALIBRATION_MS / calibration;
      expect(pct(s.js, 50) * scale, `${s.label}: scaled p50`).toBeLessThan(GO_LIVE_BUDGET_MS);
      expect(pct(s.js, 95) * scale, `${s.label}: scaled p95`).toBeLessThan(WORKERS_CPU_LIMIT_MS);
    });
  }
});
