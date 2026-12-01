import { and, eq, gte, sql } from "drizzle-orm";
import { llmUsage } from "@rg/database";
import { newId } from "@rg/domain";
import type { Db } from "./db.js";
import { IMPORT_USAGE_PREFIX, importUsageSql, LLM_MONTH_CAP, monthSpentSql, RESERVATION_MARK, reserveWithin, weekCostSql } from "./llm.js";

/**
 * THE IMPORT'S BUDGET, kept apart from the coach's. The saved-posts import's model calls (filter, extract, match) are
 * rows in `llm_usage` under `import_*` kinds; llm.ts leaves that prefix out of the athlete's week (`ownerUsageSql`), and
 * this file counts only it, over 30 days, against a $5 cap — inside the month's cap over every lane (llm.ts `LLM_MONTH_CAP`).
 * A call is reserved at its worst case before it is made and settled to what it cost after (a reservation left unsettled for
 * 15 minutes counts at its estimate: `weekCostSql`).
 */
export const IMPORT_KINDS = {
  filter: `${IMPORT_USAGE_PREFIX}filter`,
  extract: `${IMPORT_USAGE_PREFIX}extract`,
  match: `${IMPORT_USAGE_PREFIX}match`,
} as const;
export type ImportKind = (typeof IMPORT_KINDS)[keyof typeof IMPORT_KINDS];

export const IMPORT_BUDGET_MICROS = 5_000_000;
export const IMPORT_WINDOW_DAYS = 30;

/** The import's spend in the rolling window, and the month's over every lane. ONE statement. */
export async function importSpend(
  db: Db,
  userId: string,
  now: Date,
): Promise<{ spentMicros: number; capMicros: number; monthSpentMicros: number; monthCapMicros: number }> {
  const since = new Date(now.getTime() - IMPORT_WINDOW_DAYS * 86_400_000).toISOString();
  const [row] = await db
    .select({ spent: sql<number | null>`sum(${weekCostSql(now)})`, month: sql<number | null>`${monthSpentSql(userId, now)}` })
    .from(llmUsage)
    .where(and(eq(llmUsage.userId, userId), gte(llmUsage.createdAt, since), importUsageSql()));
  return {
    spentMicros: Math.round(Number(row?.spent ?? 0)),
    capMicros: IMPORT_BUDGET_MICROS,
    monthSpentMicros: Math.round(Number(row?.month ?? 0)),
    monthCapMicros: LLM_MONTH_CAP.capMicros,
  };
}

/**
 * Put a call on the record at its worst case before it is made; refuse when that would pass the cap. `worstMicros` is
 * what the row holds (and what the cap check counts) while the call runs; `estimateMicros` is what a typical call costs,
 * written in the fingerprint: a reservation orphaned by a crash counts at that once stale (`weekCostSql`), not at the
 * worst case.
 */
export async function reserveImport(
  db: Db,
  userId: string,
  kind: ImportKind,
  model: string,
  worstMicros: number,
  estimateMicros: number,
  now: Date,
): Promise<{ ok: true; usageId: string } | { ok: false; reason: "budget_paused" }> {
  // One conditional statement (the review's MINOR 1): the import's 30 days and the month judged by the write itself.
  const usageId = newId();
  const reserved = await reserveWithin(
    db,
    {
      id: usageId,
      userId,
      kind,
      model,
      inputTokens: 0,
      outputTokens: 0,
      costMicros: worstMicros,
      requestFingerprint: `${kind}${RESERVATION_MARK}${Math.min(estimateMicros, worstMicros)}`,
      createdAt: now.toISOString(),
    },
    { lane: importUsageSql(), capMicros: IMPORT_BUDGET_MICROS, windowDays: IMPORT_WINDOW_DAYS },
    now,
  );
  return reserved ? { ok: true, usageId } : { ok: false, reason: "budget_paused" };
}

/** Replace a reservation with what the call cost (its fingerprint mark goes); `null` — the call never happened — zeroes it. */
export async function settleImport(
  db: Db,
  usageId: string,
  actual: { model: string; inputTokens: number; outputTokens: number; costMicros: number } | null,
): Promise<void> {
  await db
    .update(llmUsage)
    .set({
      ...(actual
        ? { model: actual.model, inputTokens: actual.inputTokens, outputTokens: actual.outputTokens, costMicros: actual.costMicros }
        : { inputTokens: 0, outputTokens: 0, costMicros: 0 }),
      requestFingerprint: null,
    })
    .where(eq(llmUsage.id, usageId));
}
