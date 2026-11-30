import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * LifeOS research runs (migration 0041; LifeOS build 2b-A): one row per run the owner's phone asked for, keyed by the phone's
 * run id. The content columns (`input`, `messages`, `seen`, `result`) are JSON as plain text, deleted at pickup + 24 hours or
 * 7 days after the run ended (`purged_at`); the rest is IDs-only telemetry. Written only by services/lifeos-research.ts.
 */
export const lifeosResearchRuns = sqliteTable(
  "lifeos_research_runs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    ref: text("ref").notNull(),
    /** 'active' | 'stepping' (a step's claim) | 'ready' | 'stopped' | 'expired' | 'failed' */
    status: text("status").notNull(),
    stopReason: text("stop_reason"),
    input: text("input"),
    messages: text("messages"),
    seen: text("seen"),
    result: text("result"),
    warnings: text("warnings").notNull().default("[]"),
    calls: integer("calls").notNull().default(0),
    searches: integer("searches").notNull().default(0),
    repairs: integer("repairs").notNull().default(0),
    retries: integer("retries").notNull().default(0),
    takeovers: integer("takeovers").notNull().default(0),
    costMicros: integer("cost_micros").notNull().default(0),
    ceilingMicros: integer("ceiling_micros").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    expiresAt: text("expires_at").notNull(),
    finishedAt: text("finished_at"),
    pickedUpAt: text("picked_up_at"),
    purgedAt: text("purged_at"),
  },
  (t) => [index("lifeos_research_runs_user_status_idx").on(t.userId, t.status), index("lifeos_research_runs_ref_idx").on(t.userId, t.ref)],
);
