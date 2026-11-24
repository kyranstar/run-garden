/**
 * propose_plan(change, why) — the main coach proposes ONE change to the shape of the athlete's plans (§8 §5, stream W):
 * a new block (`createPlan`), more weeks for one (`extendPlan`), a week filled in (`firmUp`) or reworked
 * (`reshapeWeek`), a wind-down (`windDown`) or its end (`retirePlan`). Not a new authority: each is the thread coach's
 * own `CoachOp`, parsed by its schema (`coachOpSchema`), judged by its own guardrails (`validateOps` over
 * `guardrailCtx`, coach-wake.ts) and applied at approval by its own appliers, chunk by chunk (design-approve.ts). A
 * plan's sessions are the thread coach's session specs, never reviewed documents (the design's §2.4: cost).
 *
 * STORED as one op of kind `plan_structure` (proposal-kinds.ts `PlanStructureOp`) in the main run's proposal: the op,
 * the coach's `why`, the guardrails' advisories (`issues`) and what the card shows — its title, one line, the manifest's
 * lines (@rg/domain `describeOps`, at most PLAN_LINES_MAX, then "and N more"). A proposal holds one: a second call
 * replaces the first (a whole plan is one intention, approved with one tap). Never reviewed: the finish makes it the
 * athlete's.
 *
 * A NEW BLOCK SAYS WHICH PLAN IT BELONGS TO (plans with a purpose §3.2): `continuesPlanId`, a plan of this account's that
 * is active and the coach's (`programs.id`, as read_plans gives it), or `newPlan` — its name, purpose (200 characters),
 * brief (1,000) and ending, which comes from the plan's sport (`defaultOnEnd`) when it isn't given. Dates decide
 * nothing. The apply links the block, and makes the plan, in one batch (coach-apply.ts `structuralStep`). In a run for a
 * plan (a plan's draft, §4.2: `ctx.run.planId`), a new block that names neither continues that plan.
 *
 * REFUSED, each teachable, nothing written:
 *  - a new block naming neither a plan to continue nor a new plan, or both (`plan_unnamed`); a plan to continue that isn't
 *    this account's, is stopped, or isn't a coach plan (`plan_not_continuable`); a purpose, brief or ending the plan can't
 *    have (`invalid_input`);
 *  - a role other than the main coach's (`not_for_role`); a kind that isn't a plan's shape (`not_a_plan_change`: one
 *    session is adjust_plan's); a change its schema refuses (`invalid_input`);
 *  - more than MAX_PLAN_SESSIONS sessions (`too_many_sessions`) or sessions over more than MAX_FIRM_WEEKS weeks
 *    (`too_many_weeks`): fill in one or two weeks and leave the rest as shape weeks;
 *  - a week that doesn't start on a Monday, a session outside its week, a plan that ends before it starts
 *    (`bad_dates`);
 *  - a plan that isn't a block of the coach's still running (`not_your_block`, `not_running`: read_plans says which) — a
 *    block has ended by its status, or once its last day is past (training lines §3.5); the refusal names the phase
 *    its line goes on in (for an extend or a wind-down, the line's last phase), or the day a next phase continues the
 *    line from — never for a block the athlete stopped (`endedRefusal`);
 *  - any fatal finding of the thread coach's guardrails (`plan_refused`, each in its own words) — a past date, a
 *    session that isn't there, a watch plan's structure;
 *  - a lift or mobility session's move an active condition's rules keep out, judged as a document's moves are
 *    (`plan_refused`, in the rules' words; plan-checks.ts `planConditionFindings`, 2026-10-18 decision guidance);
 *  - a proposal already with the athlete (`proposal_pending`) or closed, a restore under way.
 *
 * A RUN THE WATCH WON'T TAKE — a distance block (`watchPushable`) — is an advisory too (`plan_off_watch`, plan-checks.ts
 * `planOffWatchNote`): "Sun 24 May · Long run stays in the app — the watch takes timed sessions".
 *
 * A NEW BLOCK OVER A RUNNING ONE of the same discipline is an advisory (`plan_overlap`, review-1: two approved blocks
 * over one span stack): "Overlaps your 10K build (19 Oct – 15 Nov)", shown on the card as the guardrails' are.
 *
 * THE CEILING. The first plan stored in an auto run raises the run's spending ceiling to a set's, once (the loop's
 * `SetHooks.raisePlan`; as plan_set does, without making the run a set's).
 *
 * Statements: the athlete with the proposal, the restore marker, the plan it names and its discipline's blocks (one
 * read); the thread coach's guardrail context (`guardrailCtx`: the plan's rows, four weeks of activities, the rows'
 * matches — one read per IN_ARRAY_CHUNK rows of the window it reads, GUARDRAIL_MATCH_CHUNKS at most counted — the
 * coach's plans and memory);
 * the athlete's COROS catalog when a session names exercises (their watch identity, as the wake resolves them); and the
 * proposal's guarded upsert. A window holding more than GUARDRAIL_MATCH_CHUNKS × IN_ARRAY_CHUNK planned rows breaks the
 * count; a real athlete's is far below it.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { accountState, athleteProfiles, coachPlans, coachProposals, programs } from "@rg/database";
import { addDays, coachOpSchema, dayLabel, daysBetween, defaultOnEnd, describeOps, isoWeekday, LINE_GAP_DAYS, linesOf, onEndAllowed, planEnded, validateOps, type CoachOp, type LineBlock, type OpLine } from "@rg/domain";
import { accountLibraryFrom, personalMovesSql } from "../account-library.js";
import { DISCIPLINE_WORD } from "../plan-summaries.js";
import { guardrailCtx } from "../coach-wake.js";
import { buildExerciseIndex, exerciseNameMap, resolveOpsExercises } from "../exercise-catalog.js";
import { OPEN_PROPOSAL_STATUSES } from "../design-review.js";
import { clipProse } from "../design-prose.js";
import {
  isPlanStructureOp,
  PLAN_LINES_MAX,
  PLAN_STRUCTURE_ID,
  PLAN_STRUCTURE_KINDS,
  type PlanStructureChange,
  type PlanStructureOp,
} from "../proposal-kinds.js";
import { capInWords, isErr, mainRunIdOf, parseAct, prose } from "./act-common.js";
import { designProposalId, upsertProposal } from "./propose.js";
import { planConditionFindings, planOffWatchNote, planSoreFindings, type PlanSession } from "./plan-checks.js";
import { soreAnswersSql, soreAreasOf } from "./record-answer.js";
import { parsedArray, parsedJson, readAthlete, refuse, untrusted } from "./read-common.js";
import { CONTINUE_LINE, STOPPED } from "./read-plans.js";
import { lastPhaseOf, lineBlockOf, LOOSE_PLAN_ID_PREFIX } from "../coach-plans.js";
import type { DesignTool, ToolErr, ToolOk } from "./types.js";

const WHY_MAX = 300;
/** The most sessions one plan change writes (§8 §5): two weeks of up to twelve — 40 until the decision guidance's fix
 * round (2026-10-18, I1), which cut what the condition check and the apply may have to judge and write. */
export const MAX_PLAN_SESSIONS = 24;
/** The most weeks one plan change fills in: the rest are shape weeks, firmed up as they come (§8 §2.4). */
export const MAX_FIRM_WEEKS = 2;
/** The condition findings a refusal names before "and N more". */
const CONDITION_FINDINGS_SHOWN = 4;
/** The guardrail context's match reads counted (`guardrailCtx` reads one per IN_ARRAY_CHUNK planned rows of its window). */
export const GUARDRAIL_MATCH_CHUNKS = 5;
/** `guardrailCtx` beside its match reads: the planned rows, the activities, the coach's plans, the memory. */
const GUARDRAIL_READS = 4;

/**
 * The change as the model is shown it: compact — the cached prefix carries it on every call — its fields named, its
 * shapes said in words; the thread coach's own schema (`coachOpSchema`) checks it whole, and says what is wrong.
 */
const DATED = {
  type: "array",
  items: {
    type: "object",
    properties: {
      date: { type: "string" },
      session: {
        type: "object",
        description:
          "{ category: easy|long|quality|recovery|race|rest|strength|yoga (mobility), title, durationMinutes, and one body at most: run { blocks: [{ kind: duration|distance, value: minutes|metres, intensity?: easy|steady|threshold|interval|rest }] }, or lift / mobility { rounds?, exercises: [{ name, sets, reps? or holdSeconds?, perSide?, note? }] } }. A block's intensity is one of those five: tempo is threshold, recovery is easy; strides, hills and race pace have none (a block without one is run by feel). Only a session of duration blocks is sent to the watch.",
      },
    },
    required: ["date", "session"],
  },
};
const CHANGE_SCHEMA = {
  type: "object",
  description:
    "createPlan { discipline: run|lift, name, continuesPlanId (a planId from read_plans) or newPlan { name, purpose, brief?, onEnd? }, startDate, endDate, raceDate?, firmSessions, shapeWeeks }; extendPlan { planId, shapeWeeks }; firmUp or reshapeWeek { planId, weekStart, sessions } (a week filled in, or its sessions replaced); windDown { planId, sessions } (easier sessions in place of what is planned in their weeks); retirePlan { planId } (its sessions still to come are taken off).",
  properties: {
    kind: { enum: [...PLAN_STRUCTURE_KINDS] },
    planId: { type: "string" },
    discipline: { enum: ["run", "lift"] },
    name: { type: "string" },
    continuesPlanId: { type: "string" },
    newPlan: {
      type: "object",
      properties: { name: { type: "string" }, purpose: { type: "string" }, brief: { type: "string" }, onEnd: { type: "string" } },
      required: ["name", "purpose"],
    },
    startDate: { type: "string" },
    endDate: { type: "string" },
    raceDate: { type: "string" },
    weekStart: { type: "string", description: "A Monday." },
    firmSessions: DATED,
    sessions: DATED,
    shapeWeeks: {
      type: "array",
      items: {
        type: "object",
        properties: { weekStart: { type: "string", description: "A Monday." }, volumeTarget: { type: "string" }, keySessions: { type: "array", items: { type: "string" } } },
        required: ["weekStart", "volumeTarget", "keySessions"],
      },
    },
  },
  required: ["kind"],
};

const input = z.object({ change: z.record(z.string(), z.unknown()), why: prose(WHY_MAX) }).strict();

/** The sessions a change writes. */
export function sessionsOf(op: PlanStructureChange): Array<{ date: string }> {
  switch (op.kind) {
    case "createPlan":
      return op.firmSessions;
    case "firmUp":
    case "reshapeWeek":
    case "windDown":
      return op.sessions;
    default:
      return [];
  }
}

/** A day's Monday. */
export const mondayOf = (date: string): string => addDays(date, 1 - isoWeekday(date));

/** The first day a change puts work on — a new block's start, a new week's Monday — or `today` for one that writes
 * none (a retirement). */
export function firstDateOf(op: PlanStructureChange, today: string): string {
  const dates = sessionsOf(op).map((s) => s.date).sort();
  if (op.kind === "createPlan") return [op.startDate, ...dates].sort()[0]!;
  if (op.kind === "extendPlan") return op.shapeWeeks.map((w) => w.weekStart).sort()[0] ?? today;
  if (op.kind === "firmUp" || op.kind === "reshapeWeek") return [op.weekStart, ...dates].sort()[0]!;
  return dates[0] ?? today;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "19 Oct": a day by its date and month (`dayLabel` without its weekday). */
const dayMonth = (date: string): string => dayLabel(date).replace(/^[A-Z][a-z]{2} /, "");

/** The plan change's card: its title and one line, in plain words (`name`: the plan's, for a change to one). */
export function planCardWords(op: PlanStructureChange, name: string | null): { title: string; summary: string } {
  const plan = name ?? "your plan";
  const sessions = sessionsOf(op).length;
  switch (op.kind) {
    case "createPlan": {
      const weeks = Math.max(1, Math.ceil((daysBetween(op.startDate, op.endDate) + 1) / 7));
      const parts = [plural(weeks, "week"), sessions > 0 ? `${plural(sessions, "session")} to start` : "shape weeks only", op.raceDate ? `race ${dayLabel(op.raceDate)}` : null];
      return { title: op.name, summary: parts.filter(Boolean).join(" · ") };
    }
    case "extendPlan": {
      const end = addDays(op.shapeWeeks.map((w) => w.weekStart).sort().at(-1)!, 6);
      return { title: `Extend ${plan}`, summary: `${plural(op.shapeWeeks.length, "more week")} · to ${dayLabel(end)}` };
    }
    case "firmUp":
      return { title: `${plan}: week of ${dayLabel(op.weekStart)}`, summary: plural(sessions, "session") };
    case "reshapeWeek":
      return { title: `Rework ${plan}: week of ${dayLabel(op.weekStart)}`, summary: `${plural(sessions, "session")} in place of what's there` };
    case "windDown": {
      const first = sessionsOf(op).map((s) => s.date).sort()[0];
      return { title: `Wind down ${plan}`, summary: `${plural(sessions, "easier session")}${first ? ` · from ${dayLabel(first)}` : ""}` };
    }
    case "retirePlan":
      return { title: `Retire ${plan}`, summary: "Its sessions still to come will be taken off" };
  }
}

/** One manifest line in words: "Mon 18 May · Easy run · 40 min", "Week of Mon 25 May — about 35 km — sketched: …" — its
 * day said once (a line that names it already goes without the prefix). */
export function lineWords(l: OpLine): string {
  const day = l.date ? dayLabel(l.date) : null;
  return `${day && !l.summary.includes(day) ? `${day} · ` : ""}${l.summary}${l.change ? ` — ${l.change}` : ""}`;
}

/** The manifest's lines for a change (the thread coach's own `describeOps`), at most PLAN_LINES_MAX, then "and N more".
 * `planNames`: the plan a new block continues, by its id, so its line says whose it is. */
export function planLines(op: PlanStructureChange, planNames?: ReadonlyMap<string, string>): string[] {
  const all = describeOps([op as CoachOp], undefined, planNames).map(lineWords);
  return all.length <= PLAN_LINES_MAX ? all : [...all.slice(0, PLAN_LINES_MAX), `and ${all.length - PLAN_LINES_MAX} more`];
}

/** Why a change's dates don't hold together, in words; null when they do (the guardrails judge the rest). */
function badDates(op: PlanStructureChange): string | null {
  const weeks = [
    ...(op.kind === "createPlan" || op.kind === "extendPlan" ? op.shapeWeeks.map((w) => w.weekStart) : []),
    ...(op.kind === "firmUp" || op.kind === "reshapeWeek" ? [op.weekStart] : []),
  ];
  const notMonday = weeks.find((w) => isoWeekday(w) !== 1);
  if (notMonday) return `${notMonday} is a ${dayLabel(notMonday).slice(0, 3)}: a week's first day is its Monday (${mondayOf(notMonday)}).`;
  if (op.kind === "createPlan" && op.endDate < op.startDate) return `The plan's end (${op.endDate}) is before its start (${op.startDate}).`;
  if (op.kind === "firmUp" || op.kind === "reshapeWeek") {
    const out = op.sessions.find((s) => s.date < op.weekStart || s.date > addDays(op.weekStart, 6));
    if (out) return `${out.date} is outside the week of ${op.weekStart}.`;
  }
  return null;
}

const KINDS_WORDS = "createPlan, extendPlan, windDown, retirePlan, firmUp or reshapeWeek";

/** What a stored plan change answers. */
function storedAnswer(proposalId: string, op: PlanStructureOp, o: { replaced?: boolean } = {}): ToolOk {
  return {
    data: {
      stored: true,
      proposalId,
      opId: op.id,
      ...(o.replaced ? { replaced: true } : {}),
      change: op.op.kind,
      title: untrusted(op.title),
      summary: untrusted(op.summary),
      lines: op.lines.map(untrusted),
      ...(op.op.kind === "createPlan" && op.op.newPlan
        ? {
            newPlan: {
              name: untrusted(op.op.newPlan.name),
              purpose: untrusted(op.op.newPlan.purpose),
              ...(op.op.newPlan.brief ? { brief: untrusted(op.op.newPlan.brief) } : {}),
              onEnd: op.op.newPlan.onEnd,
            },
          }
        : {}),
      why: untrusted(op.why),
      issues: op.issues,
      next: "It is sent to the athlete as one card — Approve plan or Not now — never reviewed. A second propose_plan replaces it. Call finish when the rest is done.",
    },
    summary: `Plan: ${op.title}`,
    receipt: { proposalId, opId: op.id, change: op.op.kind },
  };
}

/** The plan a change names, as the read gives it. */
interface PlanRow {
  id: string;
  name: string;
  status: string;
  discipline: string;
  start: string;
  end: string;
}

/**
 * Why a block that has ended can't change, and what to do instead (training lines §3.3, §3.5, §3.7) — by its status, or
 * by its last day once that is past (the hourly sweep flips the status later):
 *  - one the athlete stopped (retired) stays stopped: a new plan only if they ask;
 *  - else its line goes on: an extend or a wind-down is its END's — the line's last phase — and a week's change (or a
 *    retirement) the phase now running or next;
 *  - or a next phase continues it, from the day after the line's last phase ends (today at the earliest); it joins the
 *    plan it names (`continuesPlanId`), however long after: dates decide nothing (plans with a purpose §3.2). A line that
 *    ended more than LINE_GAP_DAYS (8) before that day is simply told to propose a new plan or name the one it continues.
 * `phases`: the athlete's blocks of its discipline.
 */
function endedRefusal(plan: PlanRow, kind: PlanStructureChange["kind"], phases: LineBlock[], today: string): ToolErr {
  if (plan.status === "retired") {
    return refuse("not_running", STOPPED.why, STOPPED.fix);
  }
  const when = plan.status === "active" || plan.status === "draft" ? `'s last day was ${plan.end}` : ` is over (${plan.status})`;
  const line = linesOf(phases, today).find((l) => l.phases.some((p) => p.id === plan.id));
  if (!line) return refuse("not_running", `That block${when}.`, `${CONTINUE_LINE} read_plans lists the lines.`);
  const after = addDays(line.endDate, 1);
  const start = after < today ? today : after;
  const continueIt = `to continue the line past its end, propose its next phase (createPlan) starting ${start}; name its plan (continuesPlanId) and it joins the line.`;
  if (!line.ended && (kind === "extendPlan" || kind === "windDown")) {
    const last = lastPhaseOf(line);
    return refuse("not_running", `That block${when}; its line's last phase is ${JSON.stringify(last.name)} (${last.id}).`, `Extend or wind down that phase instead — or, ${continueIt}`);
  }
  const goesOn = line.ended ? undefined : line.phases.find((p) => p.id === line.currentPhaseId && p.id !== plan.id);
  if (goesOn) {
    return refuse("not_running", `That block${when}; its line goes on in ${JSON.stringify(goesOn.name)} (${goesOn.id}).`, `Change that phase instead — or, ${continueIt}`);
  }
  if (start > addDays(line.endDate, LINE_GAP_DAYS)) {
    return refuse("not_running", `That block${when}, and its line's last day was ${line.endDate}.`, `Propose what comes next with createPlan, starting ${today} or later: a new plan (newPlan), or the plan it continues, named (continuesPlanId).`);
  }
  return refuse("not_running", `That block${when}.`, `To continue its line, propose its next phase (createPlan) starting ${start}; name its plan (continuesPlanId) and it joins the line.`);
}

export const proposePlan: DesignTool = {
  name: "propose_plan",
  description:
    "The main coach: one change to the shape of the athlete's plans, in your proposal — createPlan, extendPlan, firmUp, reshapeWeek, windDown or retirePlan (a block of yours: read_plans). Checked by the plan guardrails; approved as one card. A second call replaces it.",
  inputSchema: {
    type: "object",
    properties: {
      change: CHANGE_SCHEMA,
      why: { type: "string", description: `Why, in one plain line the athlete reads on the card: ${capInWords(WHY_MAX)}.` },
    },
    required: ["change", "why"],
    additionalProperties: false,
  },
  statementCost: 1 + GUARDRAIL_READS + GUARDRAIL_MATCH_CHUNKS + 1 + 1,
  // 3 until the condition rules' check (2026-10-18, decision guidance). Its fix round's bench shape — 24 varied lift and
  // mobility sessions, the profile on, the check running, a real account's ~390-row COROS catalog — measured 3.01–3.43
  // scaled at load ~3.9 with the catalog's keys kept and each name resolved once a call (4.46–4.76 before); declared at
  // the most a tool may (MAX_TOOL_CPU_WEIGHT) for the margin.
  cpuWeight: 4,
  roles: ["main"],
  async run(ctx, raw) {
    const parsed = parseAct(input, raw, `change ({ kind: ${KINDS_WORDS}, … }) and why`);
    if (isErr(parsed)) return parsed;
    const mainRunId = mainRunIdOf(ctx);
    if (ctx.run.role !== "main" || !mainRunId) return refuse("not_for_role", "Only the main coach changes a plan's shape.", "Say in your finish line what you would change.");
    const kind = parsed.change.kind;
    if (typeof kind !== "string" || !(PLAN_STRUCTURE_KINDS as readonly string[]).includes(kind)) {
      return refuse(
        "not_a_plan_change",
        `change.kind ${JSON.stringify(kind ?? null)} isn't a change to a plan's shape (${KINDS_WORDS}).`,
        "One session — a skip, a move, an ease — is adjust_plan's; one workout is propose_workout's.",
      );
    }
    const schema = coachOpSchema.safeParse(parsed.change);
    if (!schema.success) {
      const issues = schema.error.issues.slice(0, 4).map((i) => `${["change", ...i.path].join(".")}: ${i.message}`);
      return refuse("invalid_input", issues.join("; "), `Call it again with a ${kind} the schema takes.`);
    }
    const op = schema.data as PlanStructureChange;
    const why = clipProse(parsed.why, WHY_MAX);
    const sessions = sessionsOf(op);
    if (sessions.length > MAX_PLAN_SESSIONS) {
      return refuse("too_many_sessions", `It writes ${sessions.length} sessions; one plan change writes at most ${MAX_PLAN_SESSIONS}.`, "Fill in one or two weeks and leave the rest as shape weeks: they are filled in as they come.");
    }
    const weeks = new Set(sessions.map((s) => mondayOf(s.date)));
    if (weeks.size > MAX_FIRM_WEEKS) {
      return refuse("too_many_weeks", `Its sessions fill ${weeks.size} weeks; one plan change fills in at most ${MAX_FIRM_WEEKS}.`, "Keep sessions for the first one or two weeks and sketch the rest as shape weeks.");
    }
    const dates = badDates(op);
    if (dates) return refuse("bad_dates", dates, "Fix the dates and call it again.");
    // A new block belongs to a plan, and says which (plans with a purpose §3.2): dates decide nothing. In a run for a plan
    // (a plan's draft, §4.2) a block that names neither continues that plan.
    if (op.kind === "createPlan") {
      if (!op.continuesPlanId && !op.newPlan && ctx.run.planId) op.continuesPlanId = ctx.run.planId;
      if (!!op.continuesPlanId === !!op.newPlan) {
        return refuse(
          "plan_unnamed",
          op.continuesPlanId ? "The block names both a plan it continues and a new plan." : "The block doesn't say which plan it belongs to.",
          "Name the plan it continues (continuesPlanId: a planId from read_plans), or give a new plan's name and purpose (newPlan) — one of the two. Two plans of one sport can have different purposes.",
        );
      }
      if (op.newPlan) {
        if (op.newPlan.onEnd && !onEndAllowed("coach", op.newPlan.onEnd)) {
          return refuse("invalid_input", `A plan you write can't end by ${JSON.stringify(op.newPlan.onEnd)}.`, "Leave onEnd out, or use ask, continue or finish.");
        }
        // Said as it will be kept: the ending the plan's sport defaults to when none is given.
        op.newPlan.onEnd ??= defaultOnEnd("coach", [DISCIPLINE_WORD[op.discipline]]);
      }
    }

    const proposalId = designProposalId(mainRunId);
    const planId = "planId" in op ? op.planId : null;
    const { athlete, extra } = await readAthlete(ctx.db, ctx.userId, ctx.now, {
      propOps: sql`(select ${coachProposals.ops} from ${coachProposals} where ${coachProposals.id} = ${proposalId} and ${coachProposals.userId} = ${ctx.userId})`,
      propStatus: sql`(select ${coachProposals.status} from ${coachProposals} where ${coachProposals.id} = ${proposalId} and ${coachProposals.userId} = ${ctx.userId})`,
      restoring: sql`(select ${accountState.restoreId} from ${accountState} where ${accountState.userId} = ${ctx.userId})`,
      plan: planId
        ? sql`(select json_object('id', ${coachPlans.id}, 'name', ${coachPlans.name}, 'status', ${coachPlans.status}, 'discipline', ${coachPlans.discipline},
              'start', ${coachPlans.startDate}, 'end', ${coachPlans.endDate})
            from ${coachPlans} where ${coachPlans.id} = ${planId} and ${coachPlans.userId} = ${ctx.userId})`
        : sql`null`,
      // The athlete's blocks of the named plan's discipline (never a bucket of one-offs): its training line, should it
      // have ended.
      phases: planId
        ? sql`(select json_group_array(json_object('id', b.id, 'discipline', b.discipline, 'status', b.status, 'name', b.name,
              'startDate', b.start_date, 'endDate', b.end_date, 'raceDate', b.race_date, 'programId', b.program_id))
            from ${coachPlans} b where b.user_id = ${ctx.userId} and substr(b.id, 1, ${LOOSE_PLAN_ID_PREFIX.length}) <> ${LOOSE_PLAN_ID_PREFIX}
              and b.discipline = (select c.discipline from ${coachPlans} c where c.id = ${planId} and c.user_id = ${ctx.userId}))`
        : sql`null`,
      // The plan a new block says it continues: this account's registry row, for the check and its name.
      continues:
        op.kind === "createPlan" && op.continuesPlanId
          ? sql`(select json_object('name', ${programs.name}, 'kind', ${programs.kind}, 'status', ${programs.status})
              from ${programs} where ${programs.id} = ${op.continuesPlanId} and ${programs.userId} = ${ctx.userId} and ${programs.archivedAt} is null)`
          : sql`null`,
      // A new block's running blocks of its discipline over its span (never a loose bucket of one-offs).
      overlaps:
        op.kind === "createPlan"
          ? sql`(select json_group_array(json_object('name', ${coachPlans.name}, 'start', ${coachPlans.startDate}, 'end', ${coachPlans.endDate}))
              from ${coachPlans} where ${coachPlans.userId} = ${ctx.userId} and ${coachPlans.status} = 'active' and ${coachPlans.discipline} = ${op.discipline}
                and substr(${coachPlans.id}, 1, ${LOOSE_PLAN_ID_PREFIX.length}) <> ${LOOSE_PLAN_ID_PREFIX}
                and ${coachPlans.startDate} <= ${op.endDate} and ${coachPlans.endDate} >= ${op.startDate})`
          : sql`null`,
      // The account's personal moves (its library), for the condition check of the sessions' moves.
      planLibrary: personalMovesSql(ctx.userId),
      // Today's soreness and the focus areas it may name (the safety review of S1, I2): a session today or tomorrow is
      // held to the sore-area check.
      sore: soreAnswersSql(ctx.userId, ctx.now),
      focus: sql`(select ${athleteProfiles.focusAreas} from ${athleteProfiles} where ${athleteProfiles.userId} = ${ctx.userId})`,
    });
    const opsText = typeof extra.propOps === "string" ? extra.propOps : null;
    const all = ((opsText ? parsedJson(opsText) : null) as unknown[] | null) ?? [];
    const held = all.find(isPlanStructureOp);
    // A replay of this very call: what it stored, or that a later one replaced it.
    if (ctx.toolUseId && held) {
      if (held.toolUseId === ctx.toolUseId) return storedAnswer(proposalId, held);
      if (held.replaces?.includes(ctx.toolUseId)) return { data: { stored: true, proposalId, superseded: true, note: "a later plan change replaced this one" }, summary: "An earlier plan change, already replaced" };
    }
    const status = typeof extra.propStatus === "string" ? extra.propStatus : null;
    if (status === "pending") return refuse("proposal_pending", "Your proposal is already with the athlete.", "Call finish.");
    if (status !== null && !(OPEN_PROPOSAL_STATUSES as readonly string[]).includes(status)) {
      return refuse("proposal_closed", `This design's proposal is already ${status}.`, "Finish: say what you would change, and the athlete can ask again.");
    }
    if (typeof extra.restoring === "string" && extra.restoring.length > 0) {
      return refuse("restoring", "The athlete's account is being restored right now.", "Finish, and say the plan can be asked for again once the restore is done.");
    }
    const plan = (parsedJson(extra.plan) as PlanRow | null) ?? null;
    const continued = (parsedJson(extra.continues) as { name?: unknown; kind?: unknown; status?: unknown } | null) ?? null;
    if (op.kind === "createPlan" && op.continuesPlanId) {
      if (!continued || continued.kind !== "coach" || continued.status !== "active" || typeof continued.name !== "string") {
        return refuse(
          "plan_not_continuable",
          `${JSON.stringify(op.continuesPlanId)} isn't a plan of the athlete's that is still running and yours to continue.`,
          "Use a planId from read_plans of a coach plan that isn't stopped — or give the block a new plan (newPlan).",
        );
      }
    }
    if (planId !== null) {
      if (!plan || plan.id.startsWith("adhoc-")) {
        return refuse("not_your_block", `${JSON.stringify(planId)} isn't a block of yours: only a plan you wrote can change its shape.`, "Use a plan id read_plans marks coachMayChange — or adjust_plan for one of its sessions.");
      }
      // Ended by its status, or by its last day once that is past (training lines §3.5): a next phase continues its line.
      if ((plan.status !== "active" && plan.status !== "draft") || planEnded(plan.end, athlete.today)) {
        const phases = (parsedArray(extra.phases) as Array<Parameters<typeof lineBlockOf>[0]>).map(lineBlockOf);
        return endedRefusal(plan, op.kind, phases, athlete.today);
      }
    }

    // The thread coach's own guardrails, against the athlete's today: fatal findings refuse, advisories ride along.
    const gctx = await guardrailCtx(ctx.db, ctx.userId, athlete.prefs, athlete.today);
    const verdict = validateOps([op as CoachOp], gctx);
    if (verdict.fatal.length > 0) {
      return refuse(
        "plan_refused",
        `The plan checks refuse it: ${verdict.fatal.map((f) => f.detail).join("; ")}.`,
        "Fix what they name — a date still to come, a session on the plan, a block of yours — and call it again.",
      );
    }
    // The athlete's COROS catalog, read once when a session names exercises: the watch identity the wake gives them, and
    // (fix round M3) a second way to the library for the condition check.
    const namesMoves = sessions.some((s) => "session" in s && ((s as { session: { lift?: unknown; mobility?: unknown } }).session.lift || (s as { session: { mobility?: unknown } }).session.mobility));
    const catalogNames = namesMoves ? await exerciseNameMap(ctx.db) : null;
    const catalog = catalogNames ? { index: buildExerciseIndex(catalogNames), names: catalogNames } : null;
    // A condition's rules hold at every write path (§2.7; 2026-10-18, decision guidance): a lift or mobility session's
    // moves are judged as a document's are, and a hit — or a move that can't be checked — is fatal.
    const planLibrary = (await accountLibraryFrom(ctx.db, ctx.userId, extra.planLibrary)).all;
    const conditions = planConditionFindings(sessions as PlanSession[], {
      profiles: athlete.profiles,
      readings: Object.fromEntries(Object.entries(athlete.readings).map(([id, r]) => [id, { pre: r.pre, post: null, feelingOff: r.feelingOff }])),
      today: athlete.today,
      catalog,
      library: planLibrary,
    });
    if (conditions.length > 0) {
      const shown = conditions.slice(0, CONDITION_FINDINGS_SHOWN).join("; ");
      return refuse(
        "plan_refused",
        `The condition rules refuse it: ${shown}${conditions.length > CONDITION_FINDINGS_SHOWN ? `; and ${conditions.length - CONDITION_FINDINGS_SHOWN} more` : ""}.`,
        "Use moves the athlete's conditions allow on any day — or design that strength or mobility as reviewed workouts with plan_set, where a move can carry an alternate.",
      );
    }
    // A sore area is never loaded today or tomorrow, insistence or none (the safety review of S1, I2): as a workout's.
    const focusAreas = new Map(
      parsedArray(extra.focus).flatMap((f) => {
        const x = f as { id?: unknown; refs?: unknown } | null;
        return typeof x?.id === "string" && Array.isArray(x.refs) ? [[x.id, x.refs.filter((r): r is string => typeof r === "string")] as const] : [];
      }),
    );
    const sore = planSoreFindings(sessions as PlanSession[], {
      sore: (date) => soreAreasOf(extra.sore, { today: athlete.today, date, focusAreas }),
      today: athlete.today,
      library: planLibrary,
    });
    if (sore.length > 0) {
      const shown = sore.slice(0, CONDITION_FINDINGS_SHOWN).join("; ");
      return refuse(
        "plan_refused",
        `The sore-area check refuses it: ${shown}${sore.length > CONDITION_FINDINGS_SHOWN ? `; and ${sore.length - CONDITION_FINDINGS_SHOWN} more` : ""}.`,
        "Swap each move that loads a sore area for one that spares it, or start the plan's lifting after tomorrow — whatever they asked: if they insisted, say plainly you won't, and offer the closest safe option.",
      );
    }
    // A lift's exercises get their watch identity, as the wake gives them (the catalog read above).
    if (catalog) resolveOpsExercises([op as CoachOp], catalog.index);
    const overlaps = (parsedArray(extra.overlaps) as Array<{ name?: unknown; start?: unknown; end?: unknown }>).flatMap((b) =>
      typeof b.name === "string" && typeof b.start === "string" && typeof b.end === "string"
        ? [{ code: "plan_overlap", message: `Overlaps your ${b.name} (${dayMonth(b.start)} – ${dayMonth(b.end)})` }]
        : [],
    );
    const words = planCardWords(op, plan?.name ?? null);
    const at = ctx.now.toISOString();
    const toolUseId = ctx.toolUseId ?? `call-${at}`;
    const next: PlanStructureOp = {
      kind: "plan_structure",
      id: PLAN_STRUCTURE_ID,
      op,
      why,
      issues: [
        ...overlaps,
        // A run the watch won't take (a distance block) stays in the app: said on the card (2026-10-18, decision guidance).
        ...[planOffWatchNote(sessions as PlanSession[])].filter((n) => n !== null),
        ...[...verdict.advisory, ...verdict.soft].map((v) => ({ code: v.rule, message: v.detail })),
      ],
      title: words.title,
      summary: words.summary,
      lines: planLines(op, op.kind === "createPlan" && op.continuesPlanId && typeof continued?.name === "string" ? new Map([[op.continuesPlanId, continued.name]]) : undefined),
      planKey: planId !== null ? `plan:${planId}` : `new:${(op as Extract<PlanStructureChange, { kind: "createPlan" }>).discipline}`,
      date: firstDateOf(op, athlete.today),
      toolUseId,
      ...(held ? { replaces: [...(held.replaces ?? []), held.toolUseId] } : {}),
      at,
    };
    const ops = held ? all.map((o) => (o === held ? next : o)) : [...all, next];
    if (!(await upsertProposal(ctx, proposalId, ops, opsText, at))) {
      return refuse("proposal_changed", "The proposal was changed while the plan was being stored.", "Call propose_plan again with the same change.");
    }
    // An auto run that plans a whole plan may spend a set's ceiling (once; the loop records it).
    ctx.set?.raisePlan?.();
    return storedAnswer(proposalId, next, { replaced: !!held });
  },
};
