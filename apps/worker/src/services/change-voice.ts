/**
 * THE OWNER'S COPY RULE, FOR THE MODEL (2026-11-23: "remove all instances of 'ergativity' … 'the session moves to 4' should
 * be 'moved the session to 4' or 'the session will be moved to 4'"). Every prompt that writes words the athlete reads holds
 * these same sentences, so the coach, the designers, the reviewer, the wake, the reads, the weekly review and the Studio say
 * who makes a change. The saves reading's prompt holds the same rule (`@rg/saves`' `SAY_WHO_CHANGES`, pinned equal by
 * `prompt-change-voice.test.ts`). The ✗ example names no course: a worker-source test forbids a course's name here.
 */

/** The rule itself, the same in every prompt. */
export const SAY_WHO_CHANGES =
  'Say who makes a change. Never write a session, plan, day, move or the watch as changing by itself ("Tuesday\'s run moves to Wednesday", "Fridays come off", "it goes to your watch"). Name who does it ("I\'ll move…", "you skipped…", "Run Garden sends it…"), or use the passive ("Fridays will be taken off").';

/** The example for a coach that speaks as "I". Nothing is applied before the athlete approves, so it says "I'll". */
export const SAY_WHO_CHANGES_EXAMPLE =
  '✗ "Your long run moves to Sunday and Friday\'s strength comes off." ✓ "I\'ll move your long run to Sunday and take Friday\'s strength off."';

/** The example for words about what happened: the weekly review and the reads. */
export const SAY_WHO_CHANGES_LOOKING_BACK =
  '✗ "Two sessions slipped last week." ✓ "Two planned sessions weren\'t done last week."';
