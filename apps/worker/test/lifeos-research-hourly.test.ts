/**
 * THE REVIEW'S MINOR 6 (REVIEW-HOST.md at 25480a62): research's retention sweep is the hourly pass's FIRST work, so an
 * invocation that dies early — on Workers Free, a CPU or subrequest ceiling kills it outright — has still expired what was
 * overdue and deleted what was due; and what it never reached, the next hour's sweep takes (its rules are times, never a
 * window, so nothing is skipped for good). The death is played here by the pass's first step never coming back. Failed at
 * 25480a62, where the sweep came after placement, courses and drafts. Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@rg/database";
import type { Env } from "../src/env.js";
import { makeTestDb, makeTestUser } from "./helpers.js";

vi.mock("../src/services/reconcile-daily.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/reconcile-daily.js")>()),
  // The hour's first step never comes back: the invocation dies here.
  closeStrandedSyncRuns: () => new Promise<number>(() => undefined),
}));

const { hourly } = await import("../src/index.js");

describe("the hourly pass dies early", () => {
  it("research's sweep has already run: the overdue run expired, the content due deleted; the next hour takes the rest", async () => {
    const db = makeTestDb();
    const { userId } = await makeTestUser(db);
    const now = Date.now();
    const at = (ms: number) => new Date(now + ms).toISOString();
    const base = { userId, ref: "todo", ceilingMicros: 6_000_000, input: "{}", messages: "[]", createdAt: at(-9 * 86_400_000) };
    await db.insert(schema.lifeosResearchRuns).values([
      { ...base, id: "run_overdue_000001", status: "active", updatedAt: at(-3_600_000), expiresAt: at(-1_800_000) },
      { ...base, id: "run_ended_00000001", status: "ready", result: "{}", updatedAt: at(-8 * 86_400_000), expiresAt: at(-8 * 86_400_000), finishedAt: at(-8 * 86_400_000) },
    ]);
    void hourly(db, { FIXTURE_MODE: "0", AI_DEFAULT_ENABLED: "1" } as Env);
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1));
    const rows = await db.select().from(schema.lifeosResearchRuns);
    expect(rows.find((r) => r.id === "run_overdue_000001")).toMatchObject({ status: "expired", stopReason: "expired" });
    expect(rows.find((r) => r.id === "run_ended_00000001")).toMatchObject({ input: null, result: null, ref: "" });
    // The run it expired now ends a week later; the next hour's sweep, eight days on, deletes it too.
    const { sweepResearchRuns } = await import("../src/services/lifeos-research.js");
    expect(await sweepResearchRuns(db, new Date(now + 8 * 86_400_000))).toMatchObject({ purged: 1 });
    const [overdue] = await db.select().from(schema.lifeosResearchRuns).where(eq(schema.lifeosResearchRuns.id, "run_overdue_000001"));
    expect(overdue).toMatchObject({ input: null, ref: "" });
  });
});
