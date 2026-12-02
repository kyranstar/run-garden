/**
 * THE RESEARCH EVAL BRIEFS (LifeOS build 2b-B1; apps/worker/evals/lifeos-research-pages.json). Two synthetic requests whose
 * answer is on a page and not in a search snippet: one for development, one held out. They are run against the real model
 * and the real web by the coordinator, never here; this pins only that they can be run as they stand — each is a request
 * the create route takes, with no link in its words (so its run is given the fetch tool), and the held-out one shares no
 * family with development.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { researchCreateSchema, wordsHoldLink } from "../src/services/lifeos-research.js";

interface Brief {
  id: string;
  split: "development" | "held_out";
  family: string;
  input: { task: string; details: string; deadline: string; today: string };
  onThePage: string;
  expect: { opens: number; perPick: string[]; book: string; unknowns: string; critical: string[] };
}
const set = JSON.parse(readFileSync(new URL("../evals/lifeos-research-pages.json", import.meta.url), "utf8")) as { task: string; version: number; about: string; cases: Brief[] };

describe("the research eval briefs", () => {
  it("one for development and one held out, in families of their own", () => {
    expect(set.task).toBe("lifeos_research_pages");
    expect(set.cases.map((c) => c.split).sort()).toEqual(["development", "held_out"]);
    expect(new Set(set.cases.map((c) => c.id)).size).toBe(set.cases.length);
    const families = (split: string) => set.cases.filter((c) => c.split === split).map((c) => c.family);
    expect(families("held_out").filter((f) => families("development").includes(f))).toEqual([]);
  });

  it("each is a request the create route takes, with no link in its words, and says what a result must hold", () => {
    for (const c of set.cases) {
      expect(researchCreateSchema.safeParse({ runId: `eval-${c.id}`, ref: c.id, ...c.input }).success, c.id).toBe(true);
      expect(wordsHoldLink(JSON.stringify(c.input)), c.id).toBe(false);
      expect(c.input.today <= c.input.deadline, c.id).toBe(true);
      expect(c.onThePage.length, c.id).toBeGreaterThan(40);
      expect(c.expect.opens, c.id).toBeGreaterThanOrEqual(2);
      expect(c.expect.perPick.length, c.id).toBeGreaterThanOrEqual(4);
      expect(c.expect.critical.length, c.id).toBeGreaterThanOrEqual(2);
      expect(`${c.expect.book}${c.expect.unknowns}`.length, c.id).toBeGreaterThan(80);
    }
  });
});
