/**
 * THE CARD'S LINES ARE THE TRUTH ABOUT DATES, AND A CHANGE NAMES WHO MAKES IT (R1.7; r1-7/BRIEF.md "Build" 2, and the
 * coordinator's copy rule of 23 Nov). On 23 Nov the coach couldn't see why TRE's 7 Dec was held back: it guessed at a leftover
 * skip, then told the owner 7 Dec was scheduled. The main block now says the card's computed lines and read_plans' heldBack
 * are the truth about a plan's dates, never to be contradicted or guessed past. Only the main coach answers the athlete about
 * the plan: the designer's and the reviewer's blocks say none of it.
 *
 * REBASED R1.8: the owner's rule — say who makes a change, never as if a thing moved itself — moved from the main block to the
 * shared prompt's Tone, in the words every prompt uses (`change-voice.ts`), with its ✗/✓ example: the designers' whys and
 * cues and the reviewer's notes reach the athlete too. The main block doesn't say it twice.
 */
import { describe, expect, it } from "vitest";
import { SAY_WHO_CHANGES, SAY_WHO_CHANGES_EXAMPLE } from "../src/services/change-voice.js";
import { roleBlock, SHARED_PROMPT } from "../src/services/design-prompt.js";

const main = roleBlock("main");
const others = [roleBlock("designer"), roleBlock("reviewer"), roleBlock("reviewer", undefined, "run"), SHARED_PROMPT].join("\n");

export const DATES_TRUTH_LINE =
  "A card's computed lines (Next, Not …, Taken off) and read_plans' heldBack are the truth about a plan's dates: never contradict them or guess past them; explain with the reason they give, or say you don't know.";

describe("the main coach's block", () => {
  it("holds the card's computed lines as the truth about dates", () => {
    expect(main).toContain(DATES_TRUTH_LINE);
    expect(others).not.toContain("heldBack");
  });
});

describe("the owner's copy rule, in the shared Tone", () => {
  const tone = SHARED_PROMPT.split("\n").find((l) => l.startsWith("Tone.")) ?? "";
  it("says who makes a change, with its example, where every role reads it", () => {
    expect(tone).toContain(`${SAY_WHO_CHANGES} ${SAY_WHO_CHANGES_EXAMPLE}`);
    expect(SAY_WHO_CHANGES).toContain("Say who makes a change.");
    expect(SAY_WHO_CHANGES_EXAMPLE).toMatch(/^✗ ".+" ✓ ".+"$/);
  });
  it("once: the main block doesn't repeat it", () => {
    expect(main).not.toContain("Say who makes a change");
    expect(SHARED_PROMPT.split("Say who makes a change").length).toBe(2);
  });
});
