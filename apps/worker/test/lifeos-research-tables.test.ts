/**
 * MIGRATION 0041 (LifeOS build 2b-A): `lifeos_research_runs`.
 *
 * What is pinned: the migration only creates (one table, two indexes) — no ALTER, no DROP, no row written — so it is safe
 * to apply to production before the code that uses it; it applies to a database at 0040 holding rows and changes none of
 * them; the columns are the review's (§3, host data); the registry holds a run as the account's own (`user`: exported,
 * restored, deleted with it); delete-all removes this account's runs only; the export's stamp is 0041. Synthetic data only.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { schema, SCHEMA_VERSION } from "@rg/database";
import { nowInstant } from "@rg/domain";
import { accountTable } from "../src/services/account-tables.js";
import { deleteAllUserData } from "../src/routes/misc.js";
import { makeTestDb, makeTestUser } from "./helpers.js";

const DIR = join(__dirname, "../../../packages/database/migrations");
const statementsOf = (text: string) =>
  text
    .split("--> statement-breakpoint")
    .map((s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim())
    .filter(Boolean);
function databaseUpTo(until: string): Database.Database {
  const db = new Database(":memory:");
  for (const file of readdirSync(DIR).filter((f) => f.endsWith(".sql") && f < until).sort()) for (const s of statementsOf(readFileSync(join(DIR, file), "utf8"))) db.exec(s);
  return db;
}
const tableRows = (db: Database.Database) =>
  Object.fromEntries(
    (db.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`).all() as Array<{ name: string }>).map((t) => [
      t.name,
      db.prepare(`select * from "${t.name}" order by rowid`).all(),
    ]),
  );

describe("migration 0041: additive only", () => {
  const statements = statementsOf(readFileSync(join(DIR, "0041_lifeos_research_runs.sql"), "utf8"));

  it("creates one table and two indexes and nothing else; the export's stamp follows it", () => {
    expect(statements.map((s) => s.split("(")[0]!.trim())).toEqual([
      "CREATE TABLE `lifeos_research_runs`",
      "CREATE INDEX `lifeos_research_runs_user_status_idx` ON `lifeos_research_runs`",
      "CREATE INDEX `lifeos_research_runs_ref_idx` ON `lifeos_research_runs`",
    ]);
    for (const s of statements) expect(s).not.toMatch(/\b(ALTER|DROP|RENAME|DELETE|UPDATE|INSERT|REPLACE)\b/i);
    expect(SCHEMA_VERSION).toBe("0041");
  });

  it("applies to a database at 0040 that holds rows, and changes none of them", () => {
    const db = databaseUpTo("0041");
    db.exec(`insert into users (id, email, name, google_sub, created_at) values ('u1', 'owner@example.test', null, null, '2026-11-30T00:00:00.000Z')`);
    db.exec(`insert into llm_usage (id, user_id, kind, model, input_tokens, output_tokens, cost_micros, created_at) values ('l1', 'u1', 'design_main', 'm', 1, 1, 5, '2026-11-30T00:00:00.000Z')`);
    const before = tableRows(db);
    for (const s of statements) db.exec(s);
    const after = tableRows(db);
    expect(Object.keys(after).filter((t) => !(t in before))).toEqual(["lifeos_research_runs"]);
    for (const [t, rows] of Object.entries(before)) expect([t, after[t]]).toEqual([t, rows]);
  });

  it("the columns are the review's: the run, its content, its IDs-only telemetry, its ceiling and expiry", () => {
    const db = databaseUpTo("0042");
    const cols = (db.prepare(`pragma table_info('lifeos_research_runs')`).all() as Array<{ name: string; notnull: number; dflt_value: string | null; pk: number }>).map((c) => [c.name, c.notnull, c.dflt_value, c.pk]);
    expect(cols).toEqual([
      ["id", 1, null, 1],
      ["user_id", 1, null, 0],
      ["ref", 1, null, 0],
      ["status", 1, null, 0],
      ["stop_reason", 0, null, 0],
      ["input", 0, null, 0],
      ["messages", 0, null, 0],
      ["seen", 0, null, 0],
      ["result", 0, null, 0],
      ["warnings", 1, "'[]'", 0],
      ["calls", 1, "0", 0],
      ["searches", 1, "0", 0],
      ["repairs", 1, "0", 0],
      ["retries", 1, "0", 0],
      ["takeovers", 1, "0", 0],
      ["cost_micros", 1, "0", 0],
      ["ceiling_micros", 1, null, 0],
      ["created_at", 1, null, 0],
      ["updated_at", 1, null, 0],
      ["expires_at", 1, null, 0],
      ["finished_at", 0, null, 0],
      ["picked_up_at", 0, null, 0],
      ["purged_at", 0, null, 0],
    ]);
  });
});

describe("the registry and delete-all", () => {
  it("holds a run as the account's own, and delete-all removes this account's runs and nobody else's", async () => {
    expect(accountTable("lifeos_research_runs").scope.kind).toBe("user");
    const db = makeTestDb();
    const { userId: me } = await makeTestUser(db);
    const { userId: other } = await makeTestUser(db);
    for (const [userId, id] of [[me, "run-1"], [other, "run-2"]] as const) {
      await db.insert(schema.lifeosResearchRuns).values({
        id, userId, ref: "todo", status: "ready", input: "{}", ceilingMicros: 6_000_000, createdAt: nowInstant(), updatedAt: nowInstant(), expiresAt: nowInstant(),
      });
    }
    await deleteAllUserData(db, me);
    expect((await db.select().from(schema.lifeosResearchRuns)).map((r) => r.id)).toEqual(["run-2"]);
  });
});
