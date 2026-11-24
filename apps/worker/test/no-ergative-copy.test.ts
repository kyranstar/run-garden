/**
 * A THING NEVER CHANGES ITSELF IN RUN GARDEN'S WORDS (the owner, 2026-11-23: "please can we remove all instances of
 * 'ergativity' as in 'the session moves to 4' it should be 'moved the session to 4' or 'the session will be moved to 4' or
 * something better … removed entirely from the app in all cases"). R1.7 took the "comes off" family to the passive; R1.8 took
 * the rest. This guard keeps them out: it reads every line of the string sources the athlete's and the model's words come
 * from — the web screens, the domain's and the scheduler's words, the worker, the saves reading and the saves extension —
 * comments, imports and log lines skipped, and flags each pattern family below unless an agent or a passive comes just
 * before it, or the line holds an allowed phrase (each with its reason).
 *
 * Out, by the coordinator's ruling on Tier C: the exercise library's body cues and the garden's own ecology and weather
 * (the meadow thickens, a plant dies back). They describe the body or nature, not something the app did.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { extractSystemText, SAY_WHO_CHANGES as SAVES_RULE, SAY_WHO_CHANGES_EXAMPLE as SAVES_EXAMPLE } from "@rg/saves";
import { SAY_WHO_CHANGES, SAY_WHO_CHANGES_EXAMPLE, SAY_WHO_CHANGES_LOOKING_BACK } from "../src/services/change-voice.js";
import { DIGEST_SYSTEM_PROMPT, READ_SYSTEM_PROMPT } from "../src/services/coach-reads.js";
import { WAKE_SYSTEM_PROMPT } from "../src/services/coach-wake.js";
import { SHARED_PROMPT } from "../src/services/design-prompt.js";
import { buildWeeklyReviewSystemPrompt } from "../src/services/llm.js";
import { buildEditSystemPrompt, buildGenerateSystemPrompt, buildMajorReviseSystemPrompt } from "../src/services/studio-llm.js";

const ROOT = join(__dirname, "..", "..", "..");

/** Where the words come from. */
const SOURCES = [
  "packages/ui/src",
  "packages/domain/src",
  "packages/scheduling/src",
  "packages/workout/src",
  "packages/saves/src",
  "packages/calendar/src",
  "packages/api-client/src",
  "apps/worker/src",
  "apps/saves-extension/src",
];

/** Files left out whole, each with its reason. */
const SKIPPED_FILES: Readonly<Record<string, string>> = {
  // The rule itself: its ✗ example and the phrases it bans, quoted to the model.
  "apps/worker/src/services/change-voice.ts": "the rule's own banned examples",
};

/** A past or third-person change verb a data value can be the subject of. */
const CHANGE_VERB =
  "(?:moved|changed|opened|closed|started|ended|goes|went|comes|came|grew|lands|landed|leaves|joins|joined|arrives|arrived|appears|appeared|stopped|stalled|expired|finished|began|resumes|slipped|syncs)";

/** The families, each written to be near-certain on its own. */
export const ERGATIVE_FAMILIES: ReadonlyArray<{ name: string; rx: RegExp }> = [
  // 1. A value from data, then a change verb: `${title} moved to ${day}`, `${n} came in`.
  { name: "a value changing itself", rx: new RegExp(String.raw`\$\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}[”"']?\s+(?:just\s+)?` + CHANGE_VERB + String.raw`\b`) },
  // 2. A name, then moved: "Walk moved to 4:00", "Sessions moved to Tue".
  { name: "a name moved", rx: /\b[A-Z][\w'’-]*(?:\s+(?!(?:was|were|is|are|been|be|being|had|has)\b)[a-z]+)?\s+moved\s+(?:to|from|up|back|here|away|later|earlier|over)\b/ },
  { name: "moves to a day", rx: /\bmoves\s+(?:to|from)\s+(?:\d|mon|tue|wed|thu|fri|sat|sun|today|tomorrow|next|completed)/i },
  // 3. Coming off, back, in or across; going to the watch; leaving the calendar; making room; by itself.
  { name: "comes off / back / in", rx: /\b(?:comes?|came|coming)\s+(?:off|back|up|forward|in|across|out)\b/i },
  { name: "goes to the watch", rx: /\b(?:go|goes|going|went)\s+(?:to (?:your|the) (?:watch|AI|coach|app|athlete)|on (?:nearer|once|after)|across|back on|back to the coach|in here|in this)\b/i },
  { name: "leaves your calendar", rx: /\b(?:leaves?|left)\s+your\s+(?:calendar|plan|watch)\b/i },
  { name: "makes room", rx: /\bmakes?\s+room\b/i },
  { name: "by itself", rx: /\b(?:updates?|changes?|moves?|comes?|goes|continues?|ends?|stops?|syncs?|resumes?)\s+(?:off\s+|across\s+|in the cloud\s+)?(?:by itself|on its own|on their own|itself)\b/i },
  // 4. A thing that changed, and nothing that changes.
  { name: "a thing changed", rx: /\b(?:it|this|that|nothing(?: else)?|session|workout|template|row|suggestion|plan|file|access|settings|proposal|design|draft|copy|answer|shares)\s+(?:has\s+|had\s+)?(?:changed|moved|grew)\b/i },
  { name: "nothing changes", rx: /\bnothing(?: else)?\s+changes\b/i },
  { name: "can't change", rx: /\b(?:can|can't|cannot|won't|couldn't|could)\s+(?:still\s+)?(?:change|go to|go on|go in)\b(?!\s+(?:it|its|the|this|that|these|those|what|your|them|a|an|their|how|any|anything)\b)/i },
  // 5. Time and events as the subject: "Its day has gone", "The check expired", "when the timer ends".
  { name: "time passing", rx: /\b(?:day|days|week|check|code|sign-in|pairing|connection|restore|design|draft|window|timer|stream|question|note|tab|it|this|time)\s+(?:has\s+|had\s+)?(?:expired|ran out|has gone|hasn't come|has passed|stalled|never started|did not finish|didn't finish|did not start|began|grew)\b/i },
  { name: "when it ends", rx: /\b(?:when|once|after|until|before)\s+(?:it|the timer|a timer|the stream|the restore|the run|the week)\s+(?:ends|finishes|syncs|clears|expires)\b/i },
  // 6. Things that appear, show or land by themselves.
  { name: "shows up here", rx: /\b(?<!to\s)(?:appears?|shows?|lands?|land|come in|comes in|came in|syncs in|flow)\s+(?:here|directly|in from|on your calendar)\b/i },
  { name: "sessions slipped", rx: /\b(?:sessions?|runs?|workouts?)\s+(?:slipped|have been landing|are landing)\b/i },
  { name: "went wrong", rx: /\bsomething went wrong\b/i },
  // 7. A literal that opens with a thing's verb: "Goes to your watch when you approve", "Comes off: …", "Came back".
  { name: "opens with a thing's verb", rx: /["'`>]\s*(?:Comes|Came|Goes|Lands|Leaves|Arrives|Joins|Joined|Expires|Expired)\b/ },
];

/** An agent, a passive or a state just before the match: "you came back", "Run Garden comes in", "is moved". */
const AGENT_BEFORE = /(?:^|\W)(?:i|i've|i'll|you|you've|you'll|we|garden|coach|coros|google|spotify|app|extension|reviewer|is|are|was|were|be|been|being|get|gets|got|had)\b\W*(?:\w+\W+)?$/i;

/** Phrases a line may hold, each with its reason (a match on such a line is not ergative copy). */
export const ALLOWED: ReadonlyArray<{ phrase: string; why: string }> = [
  { phrase: "Never write a session, plan, day, move or the watch as changing by itself", why: "the saves reading's copy of the rule, quoting what it bans" },
  { phrase: "(Not |Comes off: |Taken off: )", why: "R1.7's recheck of a card stored before R1.7 (design-approve's isDateLine), reading its old words" },
  { phrase: "arrived in the garden", why: "wildlife: an animal is the agent" },
  { phrase: "moved on for now", why: "wildlife: an animal is the agent" },
  { phrase: "arrives as soreness", why: "the body, not an app action (Tier C)" },
  { phrase: "comes the day after", why: "the order of dates, not a change" },
  { phrase: "how much the session moved aerobic", why: "transitive: the session moved the athlete's fitness" },
  { phrase: "want it changed", why: "a passive complement: the athlete wants it changed" },
  { phrase: "what comes next", why: "the order of things, not a change" },
];

interface Hit { file: string; line: number; family: string; text: string }

/** One source's lines with comments blanked (line, block and JSX comments; SQL `--` lines), imports and log lines skipped. */
function codeLines(source: string): string[] {
  let inBlock = false;
  return source.split("\n").map((raw) => {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end < 0) return "";
      line = line.slice(end + 2);
      inBlock = false;
    }
    // Block comments that open (and maybe close) on this line.
    for (;;) {
      const start = line.indexOf("/*");
      if (start < 0) break;
      const end = line.indexOf("*/", start + 2);
      if (end < 0) {
        line = line.slice(0, start);
        inBlock = true;
        break;
      }
      line = line.slice(0, start) + line.slice(end + 2);
    }
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("--") || t.startsWith("import ") || /^(?:console|log|logger)\.\w+\(/.test(t)) return "";
    // A trailing line comment (" // …"), never a URL's "://".
    return line.replace(/(^|\s)\/\/\s.*$/, "$1");
  });
}

/** The hits in one source's text. */
export function ergativeHits(file: string, source: string): Hit[] {
  const out: Hit[] = [];
  codeLines(source).forEach((text, i) => {
    if (!text.trim() || text.includes("✗") || ALLOWED.some((a) => text.includes(a.phrase))) return;
    for (const f of ERGATIVE_FAMILIES) {
      const rx = new RegExp(f.rx.source, f.rx.flags.includes("g") ? f.rx.flags : f.rx.flags + "g");
      for (const m of text.matchAll(rx)) {
        if (AGENT_BEFORE.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
        out.push({ file, line: i + 1, family: f.name, text: text.trim().slice(0, 160) });
      }
    }
  });
  return out;
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "dist" ? [] : files(path);
    return /\.(?:ts|tsx|js|mjs)$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

describe("the checker", () => {
  it("flags the known bad lines and passes their rewrites", () => {
    const sample = [
      'return `${title} moved to ${day}`;', // flagged: a value changing itself
      'return `Moved ${title} to ${day}`;',
      '"Comes off: " + dates.join(" · ")', // flagged
      '"It will be taken off your plan."',
      'goes: "Goes to your watch when you approve",', // flagged
      '"Run Garden sends it to your watch once COROS is connected."',
      'why: "This session changed just now. Try again." }', // flagged
      'why: "This session was changed just now. Try again." }',
      'past: "Its day has gone, so it stays as it is.",', // flagged
      'past: "Its day is past, so it stays as it is.",',
      '"Nothing changes until the athlete taps Approve."', // flagged
      '"Nothing is changed until the athlete taps Approve."',
      '"Something went wrong inside the coach."', // flagged
      '"The coach hit an error."',
      '<p className="muted">Completed sessions will appear here.</p>', // flagged
      '<p className="muted">Run Garden lists your completed sessions here.</p>',
      "<span>Move on when a timer ends</span>", // flagged
      "<span>Move on when a timer is done</span>",
      '"Couldn\'t change it. Try again."',
      "// the session moved to Tuesday",
      "/* the session moved to Tuesday */",
      'console.log("The session moved to Tuesday")',
    ].join("\n");
    const hits = ergativeHits("sample.ts", sample);
    expect([...new Set(hits.map((h) => h.line))]).toEqual([1, 3, 5, 7, 9, 11, 13, 15, 17]);
  });
});

describe("Run Garden's words", () => {
  it("say who makes a change, or use the passive (no-ergative-copy)", () => {
    const all = SOURCES.flatMap((d) => files(join(ROOT, d)));
    expect(all.length).toBeGreaterThan(500);
    const found = all
      .map((p) => relative(ROOT, p))
      .filter((rel) => !(rel in SKIPPED_FILES))
      .flatMap((rel) => ergativeHits(rel, readFileSync(join(ROOT, rel), "utf8")))
      .map((h) => `${h.file}:${h.line} [${h.family}] ${h.text}`);
    expect(found, `Say who does it, or use the passive (the owner's rule, 2026-11-23):\n${found.join("\n")}`).toEqual([]);
    // It reads about a thousand files: a loaded Mac takes longer than the default 5 s.
  }, 60_000);

  it("every prompt holds the same rule: the saves reading's copy is the worker's, word for word", () => {
    expect(SAVES_RULE).toBe(SAY_WHO_CHANGES);
    expect(SAVES_EXAMPLE).toBe(SAY_WHO_CHANGES_EXAMPLE);
  });

  it("every prompt that writes words the athlete reads holds the rule, with its ✗/✓ example", () => {
    const prompts: Record<string, [string, string]> = {
      "the coach, its designers and its reviewer (shared Tone)": [SHARED_PROMPT, SAY_WHO_CHANGES_EXAMPLE],
      "the wake": [WAKE_SYSTEM_PROMPT, SAY_WHO_CHANGES_EXAMPLE],
      "an effort's read": [READ_SYSTEM_PROMPT, SAY_WHO_CHANGES_LOOKING_BACK],
      "a history's digest": [DIGEST_SYSTEM_PROMPT, SAY_WHO_CHANGES_LOOKING_BACK],
      "the weekly review": [buildWeeklyReviewSystemPrompt("km"), SAY_WHO_CHANGES_LOOKING_BACK],
      "the Studio's plan": [buildGenerateSystemPrompt([]), SAY_WHO_CHANGES_EXAMPLE],
      "the Studio's revision": [buildMajorReviseSystemPrompt([]), SAY_WHO_CHANGES_EXAMPLE],
      "the Studio's edit": [buildEditSystemPrompt([]), SAY_WHO_CHANGES_EXAMPLE],
      "a saved post's reading": [extractSystemText(), SAY_WHO_CHANGES_EXAMPLE],
    };
    for (const [what, [text, example]] of Object.entries(prompts)) {
      expect(text, what).toContain(SAY_WHO_CHANGES);
      expect(text, what).toContain(example);
    }
  });
});
