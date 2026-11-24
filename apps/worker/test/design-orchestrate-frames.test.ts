/**
 * A SET'S DESIGNER'S WORDS READ RIGHT IN EVERY FRAME (the R1.8 review, MINOR 2). A designer that gave no workout, or stopped
 * after its draft was reviewed, is said in a fragment that sits in one of four frames: "No workout on {day}: {why}.",
 * "the redo couldn't be designed: {why}", "{why} after a draft was reviewed: the reviewed version stands", and the trail's
 * own line. Each fragment, for each way a designer ends, reads as a sentence there: never "the design was too long before a
 * workout was reviewed", "the coach couldn't finish its design: the coach hit an error", or "stopped … stopped it".
 */
import { describe, expect, it } from "vitest";
import { designerStopLine, keptWhy, leftOutWhy, type DesignerEnd } from "../src/services/design-orchestrate.js";

const end = (status: string, error: string | null, more: Partial<DesignerEnd> = {}): DesignerEnd => ({ key: "thu", runId: "r", status, error, final: null, ...more });
const ERRORS = ["retries", "refusal", "internal", "bad_state", "no_key", "gateway_402", "kept_stopping", null, "rejected"] as const;
const CAPS = ["run_ceiling", "step_cap", "state_cap", "weekly_cap", "other_cap"] as const;
const twice = (s: string, w: string) => s.split(w).length > 2;

describe("a designer's words in their frames", () => {
  it("a stop at a limit, before and after a reviewed draft", () => {
    expect(leftOutWhy(end("stopped_cap", "state_cap"), undefined)).toBe("the coach stopped its design at its size limit before a workout was reviewed");
    expect(keptWhy(end("stopped_cap", "state_cap"))).toBe("the coach stopped its design at its size limit");
    expect(leftOutWhy(end("stopped_cap", "run_ceiling", { ceilingMicros: 1_500_000 }), undefined)).toBe(
      "the coach stopped its design at its spending limit ($1.50) before a workout was reviewed",
    );
  });

  it("a failure, left out and kept", () => {
    expect(leftOutWhy(end("failed", "internal"), undefined)).toBe("the coach couldn't finish its design: an error stopped it");
    expect(leftOutWhy(end("failed", null), undefined)).toBe("the coach couldn't finish its design: it held no workout");
    expect(keptWhy(end("failed", "retries"))).toBe("the coach couldn't finish its design (the AI service didn't answer)");
    expect(designerStopLine("internal")).toBe("The coach couldn't finish this workout's design: an error stopped it. The rest of the set is still being designed.");
  });

  it("no frame says the coach twice, or stopped twice, for any way a designer ends", () => {
    const lines = [
      ...ERRORS.flatMap((e) => [
        `No workout on Thu 14 May: ${leftOutWhy(end("failed", e), undefined)}.`,
        `${keptWhy(end("failed", e))} after a draft was reviewed: the reviewed version stands`,
        designerStopLine(e),
      ]),
      ...CAPS.flatMap((e) => [
        `No workout on Thu 14 May: ${leftOutWhy(end("stopped_cap", e), undefined)}.`,
        `${keptWhy(end("stopped_cap", e))} after a draft was reviewed: the reviewed version stands`,
      ]),
    ];
    for (const l of lines) {
      expect(twice(l, "the coach") || twice(l.toLowerCase(), "stopped"), l).toBe(false);
      expect(l, l).not.toMatch(/: the coach (?:hit|finished|kept)|was too long before|\(the coach/);
    }
  });
});
