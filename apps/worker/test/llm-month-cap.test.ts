/**
 * ONE MONTHLY CAP OVER EVERY LANE (LifeOS build 2b-A, step 1; the owner's decision 8: one budget counted in two places).
 *
 * run-garden's model spend is held to LLM_MONTH_CAP in each UTC calendar month, every lane together — the athlete's, the
 * rehearsal lane's, the import's and LifeOS research — with the rolling-week cutoffs kept inside it:
 *  - `llmBudgetStatus` reads the month in its one statement: `cutoff` once the month is spent, whatever the week;
 *  - the rehearsal lane (`devBudgetStatus`) is `over` at the month too, and the import refuses a call the month can't pay;
 *  - a coach run's model call is made only when its worst case fits the month as well as the week, and a run whose call the
 *    month can't pay stops with the month's own line (`monthly_cap`);
 *  - LifeOS research is its own kind (`lifeos_research`), counted in the athlete's week, and a reservation of its left
 *    marked counts at its estimate once stale, as the import's does.
 * A row of last month counts for none of it. Synthetic data only; a fixed clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { schema } from "@rg/database";
import { newId } from "@rg/domain";
import type { Env } from "../src/env.js";
import type { Db } from "../src/services/db.js";
import { createRun, LINES, runStep, type ContextBuilder, type RunDeps } from "../src/services/coach-runs.js";
import {
  devBudgetStatus,
  LIFEOS_RESEARCH_USAGE_KIND,
  LLM_BUDGET,
  LLM_MONTH_CAP,
  llmBudgetStatus,
  monthStartIso,
  RESERVATION_MARK,
  REHEARSAL_USAGE_PREFIX,
} from "../src/services/llm.js";
import { IMPORT_KINDS, importSpend, reserveImport } from "../src/services/saves-budget.js";
import { messagesCostMicros, type MessagesResult } from "../src/services/llm-messages.js";
import type { DesignTool } from "../src/services/design-tools/types.js";
import { makeTestDb, makeTestUser } from "./helpers.js";

const NOW = new Date("2026-11-20T20:00:00.000Z");
const ENV = {
  APP_URL: "https://app.test",
  FIXTURE_MODE: "0",
  AI_DEFAULT_ENABLED: "1",
  COACH_DESIGNER: "1",
  AI_GATEWAY_API_KEY: "test-key",
  SESSION_SECRET: "s",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  ALLOWED_GOOGLE_EMAIL: "runner@example.com",
  GOOGLE_CLIENT_ID: "c",
  GOOGLE_CLIENT_SECRET: "c",
} as Env;

let db: Db;
let userId: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = makeTestDb({ boundVariableCap: 100 });
  ({ userId } = await makeTestUser(db));
});
afterEach(() => vi.useRealTimers());

async function usage(kind: string, micros: number, at: string, fingerprint: string | null = "f") {
  await db.insert(schema.llmUsage).values({
    id: newId(), userId, kind, model: "m", inputTokens: 1, outputTokens: 1, costMicros: micros, cacheHit: false, requestFingerprint: fingerprint, createdAt: at,
  });
}
/** Fifteen days ago: outside the rolling week, inside the month. */
const EARLY_IN_MONTH = "2026-11-05T12:00:00.000Z";
/** The month before's last minute. */
const LAST_MONTH = "2026-10-31T23:59:00.000Z";

describe("the month", () => {
  it("starts at UTC midnight on the first", () => {
    expect(monthStartIso(NOW)).toBe("2026-11-01T00:00:00.000Z");
    expect(monthStartIso(new Date("2026-12-31T23:59:59.999Z"))).toBe("2026-12-01T00:00:00.000Z");
    expect(monthStartIso(new Date("2027-01-01T00:00:00.000Z"))).toBe("2027-01-01T00:00:00.000Z");
    // The coordinator's split (2026-11-30): $60 here, $25 the LifeOS worker, $5 fixed — $90.
    expect(LLM_MONTH_CAP.capMicros).toBe(60_000_000);
  });

  it("the athlete's figure is cut off once the month is spent across every lane, though the week is quiet — not a micro-dollar before", async () => {
    const cap = LLM_MONTH_CAP.capMicros;
    await usage("design_main", 20_000_000, EARLY_IN_MONTH);
    await usage(`${REHEARSAL_USAGE_PREFIX}design_main`, 15_000_000, EARLY_IN_MONTH);
    await usage(IMPORT_KINDS.extract, 5_000_000, EARLY_IN_MONTH);
    await usage(LIFEOS_RESEARCH_USAGE_KIND, cap - 40_000_001, EARLY_IN_MONTH);
    await usage("design_main", 90_000_000, LAST_MONTH);
    // At the cap less one micro-dollar: not cut off.
    let status = await llmBudgetStatus(db, userId);
    expect(status).toMatchObject({ spentMicros: 0, monthSpentMicros: cap - 1, monthCapMicros: cap, cutoff: false });
    expect(await devBudgetStatus(db, userId)).toMatchObject({ spentMicros: 0, monthSpentMicros: cap - 1, over: false });
    // At the cap exactly: cut off, and the rehearsal lane stops at the month too.
    await usage("weekly_review", 1, EARLY_IN_MONTH);
    status = await llmBudgetStatus(db, userId);
    expect(status).toMatchObject({ spentMicros: 0, monthSpentMicros: cap, cutoff: true, warn: false });
    expect(await devBudgetStatus(db, userId)).toMatchObject({ spentMicros: 0, monthSpentMicros: cap, over: true });
  });

  it("the week's own cutoff still stands inside the month", async () => {
    await usage("design_main", LLM_BUDGET.cutoffMicros, new Date(NOW.getTime() - 3_600_000).toISOString());
    expect(await llmBudgetStatus(db, userId)).toMatchObject({ spentMicros: LLM_BUDGET.cutoffMicros, monthSpentMicros: LLM_BUDGET.cutoffMicros, cutoff: true });
  });

  it("research is its own kind, in its own lane and the month, never the athlete's week; its stale reservation counts at its estimate", async () => {
    const hourAgo = new Date(NOW.getTime() - 3_600_000).toISOString();
    await usage(LIFEOS_RESEARCH_USAGE_KIND, 2_500_000, hourAgo, `lifeos_research:r1:1${RESERVATION_MARK}300000`);
    // Fresh, a reservation counts at its worst case; fifteen minutes on, at its estimate.
    const fresh = new Date(NOW.getTime() - 60_000).toISOString();
    await usage(LIFEOS_RESEARCH_USAGE_KIND, 2_500_000, fresh, `lifeos_research:r2:1${RESERVATION_MARK}300000`);
    expect(await llmBudgetStatus(db, userId)).toMatchObject({ spentMicros: 0, monthSpentMicros: 2_800_000 });
  });

  it("the import takes a call whose worst case lands exactly on the month's cap, and refuses one a micro-dollar over", async () => {
    const cap = LLM_MONTH_CAP.capMicros;
    await usage("design_main", cap - 500_000, EARLY_IN_MONTH);
    expect(await importSpend(db, userId, NOW)).toMatchObject({ spentMicros: 0, monthSpentMicros: cap - 500_000, monthCapMicros: cap });
    expect(await reserveImport(db, userId, IMPORT_KINDS.filter, "m", 500_001, 100_000, NOW)).toEqual({ ok: false, reason: "budget_paused" });
    const ok = await reserveImport(db, userId, IMPORT_KINDS.filter, "m", 500_000, 100_000, NOW);
    expect(ok.ok).toBe(true);
    // Now the month is spent to the cap: nothing more, however small.
    expect(await reserveImport(db, userId, IMPORT_KINDS.filter, "m", 1, 1, NOW)).toEqual({ ok: false, reason: "budget_paused" });
  });
});

// ── A coach run's call against the month ────────────────────────────────

const context: ContextBuilder = {
  statementCost: 1,
  async build(d) {
    await d.all(sql`select 1`);
    return { system: [{ type: "text", text: "STABLE", cache_control: { type: "ephemeral" } }], header: "Scope: now" };
  },
};
const finish: DesignTool = {
  name: "finish",
  description: "End the run.",
  inputSchema: { type: "object" },
  statementCost: 0,
  cpuWeight: 0,
  roles: ["main", "designer", "reviewer"],
  control: "finish",
  async run(_ctx, input: { summary: string }) {
    return { data: {}, summary: input.summary };
  },
};
function finishTurn(): MessagesResult {
  const usage = { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 50 };
  return {
    ok: true,
    model: "anthropic/claude-opus-5.5",
    content: [{ type: "tool_use", id: "toolu_1", name: "finish", input: { summary: "Done." } }],
    stopReason: "tool_use",
    usage,
    costMicros: messagesCostMicros("anthropic/claude-opus-5.5", usage),
  };
}

describe("a coach run's call", () => {
  it("is made only when its worst case fits the month; otherwise the run stops with the month's own line", async () => {
    let calls = 0;
    const deps: RunDeps = { callModel: async () => (calls++, finishTurn()), buildContext: context, tools: [finish] };
    const runId = (await createRun(db, userId, { scope: { kind: "now" }, request: "a short session" }, NOW)).run.id;
    await runStep(db, ENV, runId, userId, NOW, deps); // the context step
    // The month nearly spent, the week empty: the worst case of the next call can't fit.
    await usage("design_main", LLM_MONTH_CAP.capMicros - 100_000, EARLY_IN_MONTH);
    const out = await runStep(db, ENV, runId, userId, new Date(NOW.getTime() + 1_000), deps);
    expect(calls).toBe(0);
    expect(out.kind === "ok" && out.result.status).toBe("stopped_cap");
    const [run] = await db.select().from(schema.coachRuns).where(eq(schema.coachRuns.id, runId));
    expect(run).toMatchObject({ status: "stopped_cap", error: "monthly_cap" });
    const lines = await db.select().from(schema.coachRunEvents).where(eq(schema.coachRunEvents.runId, runId));
    expect(lines.map((l) => l.summary)).toContain(LINES.monthlyCap);
  });

  it("a month with room leaves the coach as it was", async () => {
    let calls = 0;
    const deps: RunDeps = { callModel: async () => (calls++, finishTurn()), buildContext: context, tools: [finish] };
    const runId = (await createRun(db, userId, { scope: { kind: "now" }, request: "a short session" }, NOW)).run.id;
    await usage("design_main", 10_000_000, EARLY_IN_MONTH);
    await runStep(db, ENV, runId, userId, NOW, deps);
    const out = await runStep(db, ENV, runId, userId, new Date(NOW.getTime() + 1_000), deps);
    expect(calls).toBe(1);
    expect(out.kind === "ok" && out.result.status).toBe("finished");
  });
});
