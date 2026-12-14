/**
 * Migrations are hand-authored (drizzle-kit's journal stops at 0016 by
 * design), so nothing else checks their shape. These are the mistakes that
 * slip through a hand-numbered directory: a gap, two files claiming one
 * number, an empty file.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = fileURLToPath(new URL("../migrations", import.meta.url));
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

describe("migrations directory", () => {
  it("only holds NNNN_name.sql files", () => {
    for (const f of files) expect(f).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
  });

  it("has no duplicate numeric prefix", () => {
    const prefixes = files.map((f) => f.slice(0, 4));
    expect(prefixes.filter((p, i) => prefixes.indexOf(p) !== i)).toEqual([]);
  });

  it("is numbered contiguously from 0000", () => {
    const prefixes = files.map((f) => Number(f.slice(0, 4)));
    expect(prefixes).toEqual(prefixes.map((_, i) => i));
  });

  it("has no empty file", () => {
    for (const f of files) {
      expect(readFileSync(join(dir, f), "utf8").trim().length, f).toBeGreaterThan(0);
    }
  });
});

/**
 * The one-workout-system model (Phase 1 spec §6) ships additive: nothing
 * existing changes, so the deploy can go out ahead of any reader and roll
 * back by redeploying the previous Worker. Every statement either creates a
 * new table or index, or adds a column SQLite can add in place — nullable,
 * or NOT NULL with a constant default; never a PRIMARY KEY or UNIQUE column,
 * which would need a table rebuild.
 */
describe("Phase 1 migrations (0024–0028) are expand-only", () => {
  const phase1 = [
    "0024_programs.sql",
    "0025_planned_session_columns.sql",
    "0026_performed_sessions.sql",
    "0027_exercise_settings.sql",
    "0028_workout_documents_profile_objectives.sql",
  ];
  const statements = (f: string): string[] =>
    readFileSync(join(dir, f), "utf8")
      .split("--> statement-breakpoint")
      .map((s) =>
        s
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .trim(),
      )
      .filter((s) => s.length > 0);

  it("exist on disk", () => {
    for (const f of phase1) expect(files, f).toContain(f);
  });

  it("only create tables and indexes, or add columns", () => {
    for (const f of phase1) {
      for (const s of statements(f)) {
        expect(s, `${f}: ${s.slice(0, 60)}`).toMatch(
          /^(CREATE TABLE `\w+`|CREATE (UNIQUE )?INDEX `\w+` ON `\w+`|ALTER TABLE `\w+` ADD `\w+`)/,
        );
        expect(s, f).not.toMatch(/\b(DROP|RENAME|DELETE|UPDATE|INSERT)\b/i);
      }
    }
  });

  it("adds only columns SQLite can add without rebuilding the table", () => {
    for (const f of phase1) {
      for (const s of statements(f).filter((x) => x.startsWith("ALTER TABLE"))) {
        expect(s, f).not.toMatch(/PRIMARY KEY|UNIQUE/i);
        if (/NOT NULL/i.test(s)) expect(s, f).toMatch(/DEFAULT\s+('[^']*'|-?\d+)/i);
      }
    }
  });

  it("each statement is one statement (a breakpoint between every pair)", () => {
    for (const f of phase1) {
      for (const s of statements(f)) {
        expect(s.replace(/;\s*$/, ""), `${f}: ${s.slice(0, 60)}`).not.toContain(";");
      }
    }
  });
});

/**
 * Expand, then contract (card 8 of the Run Garden review, 2026-12-14). Migrations run BEFORE the new Worker deploys
 * (deploy.yml), so for a while — and for good, if the deploy fails — the OLD code runs on the NEW schema. A migration
 * that drops or renames a table or column breaks that old code. So from 0042 on, a migration only adds (expand); a
 * drop or rename ships later, in a file of its own whose first line is `-- contract: <why it is safe now>`, once no
 * deployed code reads what it removes. 0000–0041 predate the rule (0007 and 0014 drop) and are history.
 */
describe("migrations from 0042 on expand; a drop or rename is a marked contract step", () => {
  const FIRST_RULED = 42;
  const ruled = files.filter((f) => Number(f.slice(0, 4)) >= FIRST_RULED);
  const code = (f: string): string =>
    readFileSync(join(dir, f), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");

  it("no unmarked migration drops or renames", () => {
    for (const f of ruled) {
      const text = readFileSync(join(dir, f), "utf8");
      if (/^-- contract: \S/.test(text)) continue;
      expect(code(f), `${f} drops or renames: mark it "-- contract: <why>" on its first line and ship it after the code`).not.toMatch(
        /\b(DROP\s+(TABLE|COLUMN|VIEW)|RENAME\s+(TO|COLUMN))\b/i,
      );
    }
  });

  it("the rule's own check catches a drop (the pattern is not dead)", () => {
    expect("ALTER TABLE `x` DROP COLUMN `y`").toMatch(/\b(DROP\s+(TABLE|COLUMN|VIEW)|RENAME\s+(TO|COLUMN))\b/i);
    expect("ALTER TABLE `x` RENAME TO `z`").toMatch(/\b(DROP\s+(TABLE|COLUMN|VIEW)|RENAME\s+(TO|COLUMN))\b/i);
  });
});
