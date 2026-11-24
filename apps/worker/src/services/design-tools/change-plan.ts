/**
 * change_plan(planId, purpose?, brief?, onEnd?, objectiveIds?, pausedUntil?, easeNext?, days?, time?, everyWeeks?, from?, why) —
 * the main coach proposes ONE change to a plan's own words and ending (plans with a purpose, Stage 1): what the plan is for
 * (`purpose`), the longer account (`brief`), how it ends (`onEnd`: ask, continue or finish), the objectives it serves, a pause
 * (`pausedUntil`, its last day; null lifts it) and, for a course, whether its next session is eased.
 *
 * A COURSE'S SCHEDULE (R1.6): its days (`days`, by name), its time (`time`) and its rhythm (`everyWeeks`, 1 to 4, from the week
 * of `from`; else the same rhythm's own anchor; else, a new rhythm, `cadenceAnchor`'s week — fix round 2: this week while a
 * session of the plan is still to come in it, else the week of its latest done session, else the week of its next day). The
 * card says each ("Days Mon · Fri → Mon", "Time 19:30 → 07:30", "Every week → Every 2 weeks"), where the next two sessions fall
 * ("Next Evening practice Mon 23 Nov, then Mon 7 Dec": placement's preview, written nowhere, then the rhythm past its window)
 * and each placed session it takes off ("Taken off: Mon 30 Nov"). Approved, the plan is placed again in the same request. A
 * programme's days and rhythm are change_programme's, and a refusal says so.
 *
 * R1.7: the card also names each date of the rhythm a rule holds back, and the rule ("Not Mon 7 Dec: the week before your 10K
 * time trial is kept quiet", "Not Mon 7 Dec: Evening practice is paused until Thu 10 Dec": course-card.ts), at most two then "+N more", and
 * the answer tells the model each one with its reason code and those words (`heldBack`), so it never has to guess why a date
 * is missing. A course a race holds back takes its quiet days before a race here too (`quietDaysBeforeRace`, 0 to 21: "Quiet
 * before a race: 7 days → none"); one whose sessions carry no training load isn't held back by a race at all, and a refusal
 * says so. The card's computed lines are kept apart (`preview`) for the approve, which builds them again (m1).
 *
 * A SIBLING OF change_programme, NOT A KIND OF IT: change_programme edits an adaptive programme's days, goal and minutes
 * (the settings sheet's own fields, placed again); this edits what any plan says of itself, as `PATCH /api/plans/:id`
 * does, and writes no session. Its checks are that route's (`planPatchSchema`, `onEndAllowed`, a pause not already over),
 * said to the model in words before anything is stored, and it is applied at approval through the same function
 * (plan-registry.ts `applyPlanPatch`: one write, one `program_versions` row). It sits in a proposal beside a
 * `plan_structure`, so a new phase and the plan's updated brief are approved together.
 *
 * THE PLAN is found by its `programs` id, which is what read_plans gives a programme and a watch plan; a coach block's
 * id (its plan is the line's) and a Studio plan's id name their plan too — the answer says which plan it changed.
 *
 * STORED as one op of kind `plan_change` (proposal-kinds.ts `PlanChangeOp`) in the main run's proposal: only the fields it
 * changes (`change`), what they were (`base`, for the approve's stale check), the coach's `why`, and what the card
 * shows — the plan's name, a title ("Base block: new purpose and brief"), the plan's ending in one line, and a line per
 * field ("When it ends: Ask me → Continue"). One per plan: a second call for it replaces the first. Never reviewed: the
 * finish makes it the athlete's, approved with one tap. Nothing is written to the plan until then.
 *
 * REFUSED, each teachable, nothing written: a role other than the main coach's (`not_for_role`); no field given, or one
 * the plan would not take — a text too long, an ending its kind cannot have (`onEndAllowed`: a course or a programme
 * never asks), a pause already over, objectives that are not the athlete's or are done or dropped, easing a plan that is no course
 * (`invalid_input`); a plan that isn't the athlete's, or is archived (`not_your_plan`); fields it already has
 * (`no_change`); a proposal already with the athlete (`proposal_pending`) or closed; a restore under way.
 *
 * Statements: the athlete with the plan, the objectives named, the proposal and the restore marker (one read); a course's new
 * schedule, the preview's (PREVIEW_STATEMENTS); the proposal's guarded upsert.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { accountState, coachPlans, coachProposals, objectives, plannedWorkouts, programs } from "@rg/database";
import {
  addDays,
  cadenceAnchor,
  clipWords,
  courseConfigSchema,
  dayLabel,
  EVERY_WEEKS_MAX,
  isLocalDate,
  onEndAllowed,
  PLAN_ON_END,
  planOnEndSchema,
  PROGRAMME_EVERY_WEEK,
  startOfIsoWeek,
  withCadence,
  type PlanOnEnd,
  type ProgramKind,
} from "@rg/domain";
import { OPEN_PROPOSAL_STATUSES } from "../design-review.js";
import { clipProse } from "../design-prose.js";
import { LIVE_OBJECTIVE } from "../objective-changes.js";
import { BRIEF_MAX, isPlanKind, OBJECTIVES_MAX, PURPOSE_MAX } from "../plan-summaries.js";
import { PREVIEW_STATEMENTS, quietDaysOf } from "../program-slots.js";
import {
  isPlanChangeOp,
  PLAN_CHANGE_FIELDS,
  planChangeId,
  planFieldsOfRow,
  PREVIEW_FIELDS,
  SCHEDULE_FIELDS,
  type PlanChangeFields,
  type PlanChangeOp,
} from "../proposal-kinds.js";
import { capInWords, isErr, mainRunIdOf, parseAct, prose } from "./act-common.js";
import { coursePreview, raceNameSql } from "../course-card.js";
import { dayIndex, daysWords, everyWords } from "./change-programme.js";
import { designProposalId, upsertProposal } from "./propose.js";
import { parsedArray, parsedJson, plural, readAthlete, refuse, untrusted } from "./read-common.js";
import type { DesignTool, ToolOk } from "./types.js";

const WHY_MAX = 300;
/** A text's words on a card line: the card holds a line, not the brief. */
const LINE_TEXT_MAX = 100;

const input = z
  .object({
    planId: z.string().min(1).max(200),
    purpose: z.string().trim().min(1).max(PURPOSE_MAX).nullable().optional(),
    brief: z.string().trim().min(1).max(BRIEF_MAX).nullable().optional(),
    onEnd: planOnEndSchema.optional(),
    objectiveIds: z.array(z.string().min(1).max(200)).max(OBJECTIVES_MAX).optional(),
    pausedUntil: z.string().refine(isLocalDate, { message: "must be a YYYY-MM-DD calendar date" }).nullable().optional(),
    easeNext: z.boolean().optional(),
    days: z.array(z.string().max(20)).max(7).optional(),
    time: z.string().max(10).optional(),
    everyWeeks: z.number().int().optional(),
    from: z.string().max(20).optional(),
    quietDaysBeforeRace: z.number().int().optional(),
    why: prose(WHY_MAX),
  })
  .strict();

/** The tool's own words for its fields: the plan's, with a course's days by name and its rhythm's start as `from`. */
const GIVEN_KEYS = ["purpose", "brief", "onEnd", "objectiveIds", "pausedUntil", "easeNext", "days", "time", "everyWeeks", "from", "quietDaysBeforeRace"] as const;
/** The words of a course's schedule the tool takes. */
const SCHEDULE_KEYS = ["days", "time", "everyWeeks", "from"] as const;

/** A course's schedule in one line, as the plan page says it: "Mon · every 2 weeks · 19:30", "Mon · Fri · 19:30". */
export const scheduleWords = (s: { weekdays: readonly number[]; time: string | null; everyWeeks: number }): string =>
  [daysWords(s.weekdays), ...(s.everyWeeks > 1 ? [`every ${s.everyWeeks} weeks`] : []), ...(s.time ? [s.time] : [])].join(" · ");

/** A course's quiet days before a race, as the card says them: "none", "1 day", "7 days". */
export const quietWords = (n: number | null): string => (n === null || n === 0 ? "none" : n === 1 ? "1 day" : `${n} days`);
/** The most quiet days a course keeps before a race (its settings' own limit). */
const QUIET_DAYS_MAX = 21;

/** The endings as the card says them. */
export const ONEND_WORDS: Record<PlanOnEnd, string> = { ask: "Ask me", continue: "Continue", finish: "Finish" };
/** A plan of a kind, as a refusal says it. */
const KIND_WORDS: Record<string, string> = { adaptive: "a programme", course: "a course", coach: "a plan", coros_import: "a watch plan", studio: "a Studio plan" };

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const changedKeys = (from: PlanChangeFields, to: PlanChangeFields): (keyof PlanChangeFields)[] => PLAN_CHANGE_FIELDS.filter((k) => !sameValue(from[k], to[k]));

/** What the card says changes, a line each, in the plan sheet's order — each in plain words, a text clipped to a line. */
export function planSettingLines(from: PlanChangeFields, to: PlanChangeFields): string[] {
  const out: string[] = [];
  for (const k of changedKeys(from, to)) {
    switch (k) {
      case "purpose":
        out.push(to.purpose === null ? "Purpose cleared" : `Purpose: ${clipWords(to.purpose, LINE_TEXT_MAX)}`);
        break;
      case "brief":
        out.push(to.brief === null ? "Brief cleared" : `Brief: ${clipWords(to.brief, LINE_TEXT_MAX)}`);
        break;
      case "onEnd":
        out.push(`At its end: ${ONEND_WORDS[from.onEnd]} → ${ONEND_WORDS[to.onEnd]}`);
        break;
      case "pausedUntil":
        out.push(to.pausedUntil === null ? "Pause lifted" : `Paused until ${dayLabel(to.pausedUntil)}`);
        break;
      case "objectiveIds":
        out.push(`Objectives ${from.objectiveIds.length} → ${plural(to.objectiveIds.length, "objective")}`);
        break;
      case "easeNext":
        out.push(to.easeNext ? "Next session eased" : "Next session not eased");
        break;
      case "weekdays":
        out.push(`Days ${daysWords(from.weekdays)} → ${daysWords(to.weekdays)}`);
        break;
      case "time":
        out.push(`Time ${from.time ?? "none"} → ${to.time ?? "none"}`);
        break;
      case "everyWeeks":
        out.push(`${everyWords(from.everyWeeks)} → ${everyWords(to.everyWeeks)}`);
        break;
      case "cadenceFrom":
        // A new rhythm's start is the "Next" line's to show; the same rhythm moved on a week says so here.
        if (from.everyWeeks === to.everyWeeks && to.cadenceFrom !== null) out.push(`${everyWords(to.everyWeeks)}, counted from ${dayLabel(to.cadenceFrom)}`);
        break;
      case "quietDaysBeforeRace":
        out.push(`Quiet before a race: ${quietWords(from.quietDaysBeforeRace)} → ${quietWords(to.quietDaysBeforeRace)}`);
        break;
    }
  }
  return out;
}

/** The card's title: "Base block: new purpose", "… new purpose and brief", "… new purpose, ending and pause", "… new
 * settings" (four or more); a course's "Evening practice: new days and rhythm". */
export function planChangeTitle(name: string, changed: readonly (keyof PlanChangeFields)[]): string {
  const WORD: Record<keyof PlanChangeFields, string> = {
    purpose: "purpose", brief: "brief", onEnd: "ending", pausedUntil: "pause", objectiveIds: "objectives", easeNext: "easing",
    weekdays: "days", time: "time", everyWeeks: "rhythm", cadenceFrom: "rhythm", quietDaysBeforeRace: "quiet days",
  };
  const named = [...new Set(PLAN_CHANGE_FIELDS.filter((k) => changed.includes(k)).map((k) => WORD[k]))];
  const what = named.length <= 3 ? `${named.slice(0, -1).join(", ")}${named.length > 1 ? " and " : ""}${named.at(-1)}` : "settings";
  return `${name}: new ${what}`;
}

/** The plan after the change, in one line: "Ending: Continue · paused until Wed 21 Oct"; a course whose schedule changes says
 * it first: "Mon · every 2 weeks · 19:30 · Ending: Continue". */
export const planChangeSummary = (c: PlanChangeFields, o: { schedule?: boolean } = {}): string =>
  `${o.schedule ? `${scheduleWords(c)} · ` : ""}Ending: ${ONEND_WORDS[c.onEnd]}${c.pausedUntil ? ` · paused until ${dayLabel(c.pausedUntil)}` : ""}`;

/** The fields named, as a refusal's "that purpose and that ending". */
function namedWords(keys: readonly (keyof PlanChangeFields)[]): string {
  const WORD: Record<keyof PlanChangeFields, string> = {
    purpose: "that purpose", brief: "that brief", onEnd: "that ending", pausedUntil: "that pause", objectiveIds: "those objectives", easeNext: "that easing",
    weekdays: "those days", time: "that time", everyWeeks: "that rhythm", cadenceFrom: "that rhythm", quietDaysBeforeRace: "those quiet days",
  };
  const words = [...new Set(PLAN_CHANGE_FIELDS.filter((k) => keys.includes(k)).map((k) => WORD[k]))];
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** The card's "Next" and "Taken off" lines live with its held-back lines (R1.7: course-card.ts); named here too, as before. */
export { comesOffLine, courseNextLine } from "../course-card.js";

/** What a course's card tells the model of its held-back dates (R1.7): each date, its reason code and the card's words. */
type HeldBackTold = Pick<Awaited<ReturnType<typeof coursePreview>>, "heldBack" | "heldBackMore">;

/** What a stored change answers. */
function storedAnswer(proposalId: string, op: PlanChangeOp, o: { replaced?: boolean; held?: HeldBackTold | null } = {}): ToolOk {
  const held = o.held && o.held.heldBack.length > 0 ? o.held : null;
  return {
    data: {
      stored: true,
      proposalId,
      opId: op.id,
      ...(o.replaced ? { replaced: true } : {}),
      planId: op.planId,
      title: untrusted(op.title),
      summary: op.summary,
      // The card's lines and a held-back date's words hold a race's name, the athlete's or a watch's words (R1.7 review,
      // MINOR 2): marked, as read_plans marks them.
      lines: op.lines.map((l) => untrusted(l)),
      ...(held ? { heldBack: held.heldBack.map((h) => ({ ...h, line: untrusted(h.line) })), ...(held.heldBackMore ? { heldBackMore: held.heldBackMore } : {}) } : {}),
      why: untrusted(op.why),
      issues: op.issues,
      next: "It is sent to the athlete as one card — Approve or Not now — never reviewed; nothing is changed until they approve. A second change_plan for this plan replaces it. Call finish when the rest is done.",
    },
    summary: `Plan: ${op.title}`,
    receipt: { proposalId, opId: op.id, planId: op.planId },
  };
}

/** The plan as the read gives it. */
interface PlanRow {
  id: string;
  name: string;
  kind: string;
  status: string;
  disciplines: unknown;
  purpose: string | null;
  brief: string | null;
  onEnd: string | null;
  pausedUntil: string | null;
  objectiveIds: unknown;
  config: unknown;
  archivedAt: string | null;
  /** The day of its latest done session of its own (`courseSessionsDone`'s), or null: where a new rhythm counts from. */
  lastDone: string | null;
  /** The days its own sessions still to come sit on, about this week (fix round 2): whether this week holds one. */
  toCome: unknown;
}

const idList = (xs: readonly string[]) => (xs.length ? sql.join(xs.map((x) => sql`${x}`), sql`, `) : sql`null`);

export const changePlan: DesignTool = {
  name: "change_plan",
  description:
    "The main coach: one change to a plan's purpose, brief, ending, objectives or pause — or a course's days, time, rhythm (every 1 to 4 weeks) or quiet days before a race — (read_plans), as one card. A second call for it replaces it.",
  inputSchema: {
    type: "object",
    properties: {
      planId: { type: "string" },
      purpose: { type: ["string", "null"], description: `At most ${PURPOSE_MAX} characters; null clears.` },
      brief: { type: ["string", "null"], description: `At most ${BRIEF_MAX} characters; null clears.` },
      onEnd: { enum: [...PLAN_ON_END], description: "A course or programme never asks." },
      objectiveIds: { type: "array", items: { type: "string" } },
      pausedUntil: { type: ["string", "null"], description: "Last day, YYYY-MM-DD, today or later; null lifts." },
      easeNext: { type: "boolean", description: "A course's." },
      days: { type: "array", items: { type: "string" }, description: 'A course\'s days from now on: ["Mon", "Thu"].' },
      time: { type: "string", description: 'A course\'s time from now on, 24-hour "HH:MM".' },
      everyWeeks: { type: "integer", description: `A course's rhythm: its days every 1 to ${EVERY_WEEKS_MAX} weeks.` },
      from: {
        type: "string",
        description:
          "YYYY-MM-DD in the rhythm's first week. Left out, the rhythm is counted from this week while a session of the plan is still ahead in it, else from the week of the last one done, else from the week of its next day. Pass it when the athlete names a start, or wants a session already on the calendar to stay.",
      },
      quietDaysBeforeRace: { type: "integer", description: `Days before a race kept clear of a course's sessions, 0 to ${QUIET_DAYS_MAX} (0: race day alone); only for a course whose read_plans settings list it.` },
      why: { type: "string", description: `Why, in one plain line the athlete reads on the card: ${capInWords(WHY_MAX)}.` },
    },
    required: ["planId", "why"],
    additionalProperties: false,
  },
  statementCost: 1 + PREVIEW_STATEMENTS + 1,
  cpuWeight: 0.3,
  roles: ["main"],
  async run(ctx, raw) {
    const parsed = parseAct(input, raw, "planId, the fields to change (purpose, brief, onEnd, objectiveIds, pausedUntil, easeNext, or a course's days, time, everyWeeks, from and quietDaysBeforeRace) and why");
    if (isErr(parsed)) return parsed;
    const mainRunId = mainRunIdOf(ctx);
    if (ctx.run.role !== "main" || !mainRunId) return refuse("not_for_role", "Only the main coach changes a plan.", "Say in your finish line what you would change.");
    const givenKeys = GIVEN_KEYS.filter((k) => parsed[k] !== undefined);
    if (givenKeys.length === 0) return refuse("invalid_input", "No field to change.", "Name what to change: purpose, brief, onEnd, objectiveIds, pausedUntil, easeNext, or a course's days, time, everyWeeks or quietDaysBeforeRace.");
    const scheduleGiven = SCHEDULE_KEYS.filter((k) => parsed[k] !== undefined);
    // A course's schedule in its own words, said before anything is read.
    const badSchedule: string[] = [];
    const days = (parsed.days ?? []).map((d) => ({ d, i: dayIndex(d) }));
    for (const { d, i } of days) if (i === null) badSchedule.push(`days: ${JSON.stringify(d)} isn't a day (Mon … Sun)`);
    if (new Set(days.map((x) => x.i)).size < days.length) badSchedule.push("days: a day is named twice");
    if (parsed.days !== undefined && days.length === 0) badSchedule.push("days: at least one");
    if (parsed.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(parsed.time)) badSchedule.push(`time: ${JSON.stringify(parsed.time)} isn't a 24-hour "HH:MM" time`);
    if (parsed.everyWeeks !== undefined && (parsed.everyWeeks < 1 || parsed.everyWeeks > EVERY_WEEKS_MAX)) badSchedule.push(`everyWeeks: every 1 to ${EVERY_WEEKS_MAX} weeks`);
    if (parsed.from !== undefined && !isLocalDate(parsed.from)) badSchedule.push(`from: ${JSON.stringify(parsed.from)} isn't a YYYY-MM-DD date`);
    if (parsed.quietDaysBeforeRace !== undefined && (parsed.quietDaysBeforeRace < 0 || parsed.quietDaysBeforeRace > QUIET_DAYS_MAX)) badSchedule.push(`quietDaysBeforeRace: 0 to ${QUIET_DAYS_MAX} days`);
    if (badSchedule.length > 0) return refuse("invalid_input", badSchedule.join("; "), "Call it again with a schedule a course takes.");

    const proposalId = designProposalId(mainRunId);
    const wantedIds = parsed.objectiveIds ?? [];
    // The athlete's day is read in the same statement, so the sessions to come are read about it: a day either side.
    const utcDay = ctx.now.toISOString().slice(0, 10);
    const { athlete, extra } = await readAthlete(ctx.db, ctx.userId, ctx.now, {
      plan: sql`(select json_object('id', pr.id, 'name', pr.name, 'kind', pr.kind, 'status', pr.status, 'disciplines', json(pr.disciplines), 'purpose', pr.purpose, 'brief', pr.brief,
          'onEnd', pr.on_end, 'pausedUntil', pr.paused_until, 'objectiveIds', json(case when json_valid(pr.objective_ids) then pr.objective_ids end),
          'config', json(pr.config), 'archivedAt', pr.archived_at,
          'lastDone', (select max(d.effective_date) from ${plannedWorkouts} d where d.user_id = pr.user_id and d.plan_id = pr.id and d.course_session is not null and d.completion_state = 'completed'),
          'toCome', json((select json_group_array(d.effective_date) from ${plannedWorkouts} d where d.user_id = pr.user_id and d.plan_id = pr.id
            and (d.origin = 'program' or d.course_session is not null) and d.archived_at is null and d.completion_state = 'scheduled'
            and d.effective_date between ${addDays(utcDay, -1)} and ${addDays(utcDay, 7)})))
        from ${programs} pr where pr.user_id = ${ctx.userId} and (pr.id = ${parsed.planId}
          or (json_valid(pr.source) and json_extract(pr.source, '$.studioPlanId') = ${parsed.planId})
          or pr.id = (select cp.program_id from ${coachPlans} cp where cp.id = ${parsed.planId} and cp.user_id = ${ctx.userId}))
        order by (pr.id = ${parsed.planId}) desc limit 1)`,
      ownObjectives: sql`(select json_group_array(json_array(o.id, o.status)) from ${objectives} o where o.user_id = ${ctx.userId} and o.id in (${idList(wantedIds)}))`,
      propOps: sql`(select ${coachProposals.ops} from ${coachProposals} where ${coachProposals.id} = ${proposalId} and ${coachProposals.userId} = ${ctx.userId})`,
      propStatus: sql`(select ${coachProposals.status} from ${coachProposals} where ${coachProposals.id} = ${proposalId} and ${coachProposals.userId} = ${ctx.userId})`,
      restoring: sql`(select ${accountState.restoreId} from ${accountState} where ${accountState.userId} = ${ctx.userId})`,
      // R1.7: the race's name, for a held-back line (course-card.ts), in the same statement.
      raceName: raceNameSql(ctx.userId),
    });
    const plan = parsedJson(extra.plan) as PlanRow | null;
    if (!plan || plan.archivedAt !== null || !isPlanKind(plan.kind)) {
      return refuse("not_your_plan", `${JSON.stringify(parsed.planId)} isn't one of the athlete's plans.`, "Use a plan id from read_plans (a block's id names its plan too).");
    }

    const opsText = typeof extra.propOps === "string" ? extra.propOps : null;
    const all = ((opsText ? parsedJson(opsText) : null) as unknown[] | null) ?? [];
    const opId = planChangeId(plan.id);
    const replacedOp = all.find((o) => isPlanChangeOp(o) && o.id === opId) as PlanChangeOp | undefined;
    // A replay of this very call: what it stored, or that a later one replaced it.
    if (ctx.toolUseId && replacedOp) {
      if (replacedOp.toolUseId === ctx.toolUseId) return storedAnswer(proposalId, replacedOp);
      if (replacedOp.replaces?.includes(ctx.toolUseId)) return { data: { stored: true, proposalId, superseded: true, note: "a later change to this plan replaced this one" }, summary: "An earlier plan change, already replaced" };
    }

    // The plan's own rules, said in its words, before anything is stored (the route's: `applyPlanPatch`).
    const kind = plan.kind as ProgramKind;
    const wrong: string[] = [];
    let fix = "Call it again with fields the plan takes.";
    if (parsed.onEnd !== undefined && !onEndAllowed(kind, parsed.onEnd)) {
      const allowed = PLAN_ON_END.filter((e) => onEndAllowed(kind, e));
      wrong.push(`onEnd: ${KIND_WORDS[kind] ?? "this plan"} cannot end by "${parsed.onEnd}"`);
      fix = `Call it again with onEnd ${allowed.map((e) => JSON.stringify(e)).join(" or ")}, or leave onEnd out.`;
    }
    if (typeof parsed.pausedUntil === "string" && parsed.pausedUntil < athlete.today) wrong.push(`pausedUntil: a pause cannot end before today (${athlete.today})`);
    if (parsed.easeNext !== undefined && kind !== "course") wrong.push("easeNext: only a course can ease its next session");
    if (scheduleGiven.length > 0 && kind !== "course") {
      wrong.push(
        kind === "adaptive"
          ? `${scheduleGiven.join(", ")}: ${plan.name} is a programme — ${PROGRAMME_EVERY_WEEK} Its days are change_programme's (programmeId ${JSON.stringify(plan.id)})`
          : `${scheduleGiven.join(", ")}: only a course's days, time and rhythm change here; ${KIND_WORDS[kind] ?? "this plan"}'s sessions are moved with adjust_plan`,
      );
      if (kind === "adaptive") fix = "Change its days with change_programme, and leave days, time, everyWeeks and from out here.";
    }
    if (parsed.quietDaysBeforeRace !== undefined && kind !== "course") wrong.push("quietDaysBeforeRace: quiet days before a race are set on a course alone");
    // R1.7: a course whose sessions carry no training load isn't held back by a race: its quiet days are none, whatever is asked.
    const stored = kind === "course" ? courseConfigSchema.safeParse(parsedJson(plan.config) ?? plan.config) : null;
    if (parsed.quietDaysBeforeRace !== undefined && stored?.success && quietDaysOf(stored.data) === null) {
      wrong.push(`quietDaysBeforeRace: ${plan.name} isn't held back before a race: its sessions carry no training load`);
      fix = "Leave quietDaysBeforeRace out. To keep it off race week, pause it (pausedUntil).";
    }
    const own = new Map(parsedArray(extra.ownObjectives).flatMap((x) => (Array.isArray(x) && typeof x[0] === "string" ? [[x[0], String(x[1])] as const] : [])));
    for (const id of wantedIds) {
      const status = own.get(id);
      if (status === undefined) wrong.push(`objectiveIds: ${JSON.stringify(id)} is none of the athlete's objectives`);
      // Done or dropped: a plan serves it no more (read_plans leaves it out), so it isn't linked anew.
      else if (!(LIVE_OBJECTIVE as readonly string[]).includes(status)) wrong.push(`objectiveIds: ${JSON.stringify(id)} is ${status}, so a plan can't serve it`);
    }
    if (wrong.length > 0) return refuse("invalid_input", wrong.join("; "), fix);

    const status = typeof extra.propStatus === "string" ? extra.propStatus : null;
    if (status === "pending") return refuse("proposal_pending", "Your proposal is already with the athlete.", "Call finish.");
    if (status !== null && !(OPEN_PROPOSAL_STATUSES as readonly string[]).includes(status)) {
      return refuse("proposal_closed", `This design's proposal is already ${status}.`, "Finish: say what you would change, and the athlete can ask again.");
    }
    if (typeof extra.restoring === "string" && extra.restoring.length > 0) {
      return refuse("restoring", "The athlete's account is being restored right now.", "Finish, and say the change can be asked for again once the restore is done.");
    }

    const from = planFieldsOfRow({ ...plan, objectiveIds: parsedArray(plan.objectiveIds) });
    const weekdays = parsed.days ? days.map((x) => x.i!).sort((a, b) => a - b) : from.weekdays;
    const everyWeeks = parsed.everyWeeks ?? from.everyWeeks;
    if (parsed.from !== undefined && everyWeeks === 1) {
      return refuse("invalid_input", "from: every week counts from no day", "Give everyWeeks 2 to 4 with from, or leave from out.");
    }
    // A rhythm counts from the week `from` names; else the same rhythm keeps the anchor it has; else (fix round 2) a new one
    // counts from this week while a session of the plan is still to come in it, else the week of its latest done session, else
    // the week of its next day.
    const sunday = addDays(startOfIsoWeek(athlete.today), 6);
    const toCome = parsedArray(plan.toCome).some((d) => typeof d === "string" && d >= athlete.today && d <= sunday);
    const cadenceFrom =
      everyWeeks === 1
        ? null
        : parsed.from !== undefined
          ? startOfIsoWeek(parsed.from)
          : everyWeeks === from.everyWeeks && from.cadenceFrom !== null
            ? from.cadenceFrom
            : cadenceAnchor({ today: athlete.today, days: weekdays, toCome, lastDone: plan.lastDone });
    const wanted: PlanChangeFields = {
      purpose: parsed.purpose === undefined ? from.purpose : parsed.purpose,
      brief: parsed.brief === undefined ? from.brief : parsed.brief,
      onEnd: parsed.onEnd ?? from.onEnd,
      pausedUntil: parsed.pausedUntil === undefined ? from.pausedUntil : parsed.pausedUntil,
      objectiveIds: parsed.objectiveIds ?? from.objectiveIds,
      easeNext: parsed.easeNext ?? from.easeNext,
      weekdays,
      time: parsed.time ?? from.time,
      everyWeeks,
      cadenceFrom,
      quietDaysBeforeRace: parsed.quietDaysBeforeRace ?? from.quietDaysBeforeRace,
    };
    const changed = changedKeys(from, wanted);
    const given = PLAN_CHANGE_FIELDS.filter(
      (k) => (givenKeys as readonly string[]).includes(k) || (k === "weekdays" && parsed.days !== undefined) || (k === "cadenceFrom" && parsed.from !== undefined),
    );
    if (changed.length === 0) return refuse("no_change", `${plan.name} already has ${namedWords(given)}.`, "Change something it doesn't have.");
    const change = Object.fromEntries(changed.map((k) => [k, wanted[k]])) as Partial<PlanChangeFields>;
    const base = Object.fromEntries(changed.map((k) => [k, from[k]])) as Partial<PlanChangeFields>;

    // A course's new schedule or quiet days: where its sessions would fall, by placement's own rules, written nowhere — and,
    // R1.7, the dates its rhythm would use that a rule holds back, and why.
    const movesSchedule = changed.some((k) => (SCHEDULE_FIELDS as readonly string[]).includes(k));
    const movesDates = changed.some((k) => (PREVIEW_FIELDS as readonly string[]).includes(k));
    let nextLines: string[] = [];
    let held: HeldBackTold | null = null;
    if (movesDates && stored?.success) {
      const next = courseConfigSchema.safeParse(
        withCadence({ ...stored.data, weekdays, time: wanted.time ?? stored.data.time, quietDaysBeforeRace: wanted.quietDaysBeforeRace ?? stored.data.quietDaysBeforeRace }, everyWeeks, cadenceFrom),
      );
      if (next.success) {
        const disciplines = (Array.isArray(plan.disciplines) ? plan.disciplines : (parsedJson(plan.disciplines) ?? [])) as string[];
        const preview = await coursePreview(
          ctx.db,
          ctx.userId,
          { id: plan.id, name: plan.name, status: plan.status, disciplines, pausedUntil: wanted.pausedUntil },
          next.data,
          { today: athlete.today, prefs: athlete.prefs, now: ctx.now.toISOString(), raceName: typeof extra.raceName === "string" ? extra.raceName : null },
        );
        nextLines = preview.lines;
        held = preview;
      }
    }

    const at = ctx.now.toISOString();
    const toolUseId = ctx.toolUseId ?? `call-${at}`;
    const op: PlanChangeOp = {
      kind: "plan_change",
      id: opId,
      planId: plan.id,
      change,
      base,
      why: clipProse(parsed.why, WHY_MAX),
      issues: [],
      title: planChangeTitle(plan.name, changed),
      summary: planChangeSummary(wanted, { schedule: movesSchedule }),
      lines: [...planSettingLines(from, wanted), ...nextLines],
      ...(movesDates ? { preview: nextLines } : {}),
      date: athlete.today,
      toolUseId,
      ...(replacedOp ? { replaces: [...(replacedOp.replaces ?? []), replacedOp.toolUseId] } : {}),
      at,
    };
    const ops = replacedOp ? all.map((o) => (o === replacedOp ? op : o)) : [...all, op];
    if (!(await upsertProposal(ctx, proposalId, ops, opsText, at))) {
      return refuse("proposal_changed", "The proposal was changed while the change was being stored.", "Call change_plan again with the same fields.");
    }
    return storedAnswer(proposalId, op, { replaced: !!replacedOp, held });
  },
};
