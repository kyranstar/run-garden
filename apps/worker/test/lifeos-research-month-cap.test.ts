/**
 * LIFEOS RESEARCH'S OWN CALENDAR MONTH (build 2b-A part 2): research spends at most $25 in a UTC calendar month, inside the $60
 * month over every lane, so the training coach always keeps at least $35 of it. Judged with the call's worst case, in the
 * same one conditional reservation as research's week and the month (`reserveWithin`), and at create (`spend_cap`).
 * Synthetic data only; a scripted model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@rg/database";
import { newId } from "@rg/domain";
import type { Env } from "../src/env.js";
import type { Db } from "../src/services/db.js";
import { messagesCostMicros, type ContentBlock, type MessagesResult } from "../src/services/llm-messages.js";
import { LLM_MONTH_CAP, RESEARCH_MONTH_CAP, llmBudgetStatus } from "../src/services/llm.js";
import { createResearchRun, researchStep, type ResearchDeps } from "../src/services/lifeos-research.js";
import { makeTestDb, makeTestUser } from "./helpers.js";

const { lifeosResearchRuns, llmUsage } = schema;
const MODEL = "anthropic/claude-opus-5.5";
const ENV = {
  APP_URL: "https://app.test", FIXTURE_MODE: "0", AI_DEFAULT_ENABLED: "1", COACH_STEP_ALARM: "1", COACH_RUN_STEPPER: {} as DurableObjectNamespace,
  COACH_DESIGNER: "1", LIFEOS_RESEARCH: "1", AI_GATEWAY_API_KEY: "test-key", SESSION_SECRET: "s", TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  ALLOWED_GOOGLE_EMAIL: "runner@example.com", GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "c",
} as Env;

/** Mid-month: the 5th is in the month and out of the rolling week. */
const NOW = new Date("2026-11-20T20:00:00.000Z");
const MONTH_ONLY = "2026-11-05T12:00:00.000Z";
const LAST_MONTH = "2026-10-30T12:00:00.000Z";

let db: Db;
let userId: string;
afterEach(() => vi.useRealTimers());
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = makeTestDb();
  ({ userId } = await makeTestUser(db));
});

const RECORD = { task: "Compare three ski resorts near Salt Lake City", details: "12–15 February 2027", deadline: "", today: "2026-11-20" };
async function create(runId: string, ref: string, on: Db = db, who = userId) {
  return createResearchRun(on, ENV, who, { runId, ref, ...RECORD }, NOW);
}
async function spent(micros: number, at: string, kind = "lifeos_research") {
  await db.insert(llmUsage).values({ id: newId(), userId, kind, model: "m", inputTokens: 1, outputTokens: 1, costMicros: micros, cacheHit: false, requestFingerprint: "f", createdAt: at });
}
const PAGE = "https://www.brightonresort.com/lift-tickets";
function answer(): MessagesResult {
  const content: ContentBlock[] = [
    { type: "server_tool_use", id: "w0", name: "web_search", input: {} } as unknown as ContentBlock,
    { type: "web_search_tool_result", tool_use_id: "w0", content: [{ type: "web_search_result", url: PAGE, title: "t", encrypted_content: "E", page_age: null }] } as unknown as ContentBlock,
    { type: "tool_use", id: "toolu_s", name: "submit_result", input: {
      summary: "Brighton is cheapest that weekend.", steps: [], sources: [{ title: "Brighton", url: PAGE }], faster: "", disagreement: "", unknowns: [],
    } },
  ];
  const usage = { inputTokens: 169, cacheReadTokens: 100_000, cacheWriteTokens: 20_000, outputTokens: 4_000, webSearches: 1 };
  return { ok: true, model: MODEL, content, stopReason: "tool_use", usage, costMicros: messagesCostMicros(MODEL, usage) };
}
function model() {
  const m = { calls: 0, deps: { clock: () => NOW.getTime(), callModel: async () => {
    m.calls += 1;
    return answer();
  } } as ResearchDeps };
  return m;
}
const row = async (id: string) => (await db.select().from(lifeosResearchRuns).where(eq(lifeosResearchRuns.id, id)))[0]!;

/** A first call's worst case, as its reservation records it: read while the call hangs, on a database of its own. */
async function firstCallWorst(): Promise<number> {
  const probe = makeTestDb();
  const { userId: who } = await makeTestUser(probe);
  const made = await create("run_probe_0000001", "probe", probe, who);
  if (!made.ok) throw new Error(made.error);
  void researchStep(probe, ENV, "run_probe_0000001", who, NOW, { clock: () => NOW.getTime(), callModel: () => new Promise<MessagesResult>(() => undefined) } as ResearchDeps);
  for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 1));
  const [u] = await probe.select().from(llmUsage);
  return u!.costMicros;
}

describe("research's own calendar month", () => {
  it("is $25, so the training coach keeps at least $35 of the $60 month", () => {
    expect(RESEARCH_MONTH_CAP.capMicros).toBe(25_000_000);
    expect(LLM_MONTH_CAP.capMicros - RESEARCH_MONTH_CAP.capMicros).toBeGreaterThanOrEqual(35_000_000);
  });

  it("a step stops at research's month though its rolling week and the whole month have room", async () => {
    const worst = await firstCallWorst();
    const made = await create("run_month_000001", "todo-m");
    expect(made.ok).toBe(true);
    // Earlier this month, out of the rolling week: research's week is empty, the $60 month far from full.
    await spent(RESEARCH_MONTH_CAP.capMicros - worst + 1, MONTH_ONLY);
    const m = model();
    await researchStep(db, ENV, "run_month_000001", userId, NOW, m.deps);
    expect(m.calls).toBe(0);
    expect(await row("run_month_000001")).toMatchObject({ status: "failed", stopReason: "month_cap" });
  });

  it("a call whose worst case lands exactly on research's month is made", async () => {
    const worst = await firstCallWorst();
    await create("run_month_000002", "todo-n");
    await spent(RESEARCH_MONTH_CAP.capMicros - worst, MONTH_ONLY);
    const m = model();
    await researchStep(db, ENV, "run_month_000002", userId, NOW, m.deps);
    expect(m.calls).toBe(1);
    expect((await row("run_month_000002")).status).toBe("ready");
  });

  it("only research counts, and only this month: the coach's spend and last month's research leave room", async () => {
    await spent(30_000_000, MONTH_ONLY, "design_main");
    await spent(24_000_000, LAST_MONTH);
    const m = model();
    await create("run_month_000003", "todo-o");
    await researchStep(db, ENV, "run_month_000003", userId, NOW, m.deps);
    expect(m.calls).toBe(1);
  });

  it("a new run is refused at create once research's month can't pay a first call", async () => {
    await spent(RESEARCH_MONTH_CAP.capMicros - 100_000, MONTH_ONLY);
    expect(await create("run_month_000004", "todo-p")).toEqual({ ok: false, error: "spend_cap" });
  });

  it("with research at its month, the training coach still has its $35", async () => {
    await spent(RESEARCH_MONTH_CAP.capMicros, MONTH_ONLY);
    const status = await llmBudgetStatus(db, userId);
    expect(status.cutoff).toBe(false);
    expect(status.monthCapMicros - status.monthSpentMicros).toBeGreaterThanOrEqual(35_000_000);
  });
});
