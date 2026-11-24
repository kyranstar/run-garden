/**
 * read_plans(planId?) — the athlete's plans (§8 §5, stream W): the coach's own blocks (`coach_plans`, not a loose bucket of
 * one-offs), the athlete's adaptive programmes, the athlete's Studio plan and the watch's plans, each with its id, kind,
 * name, start and end, race day, firm and shape weeks (a block's), the next three sessions still to come (not the Studio
 * plan's: its sessions are the watch's, read_plan lists them), and whether the coach may change its STRUCTURE
 * (`coachMayChange`): only a block it wrote that is still running — propose_plan extends it, firms up a week, winds it
 * down or retires it; a watch plan's sessions are moved, skipped or eased with adjust_plan, a programme is the athlete's
 * own: its `settings` — days, weekly goal, minutes, block length, modes, care (each switched-on condition's with
 * care, on or off) — change with change_programme; a running course is a fixed sequence: its `settings` — days, time and
 * rhythm (R1.6) — change with change_plan, which also eases its next session or pauses it, by the `planId` listed here, and
 * adjust_plan skips or moves one; the Studio plan is the Studio's (the newest,
 * as the plan list shows it: `studioPlanEntryOf`). A block whose last day is at most ENDED_DAYS days back is listed whatever
 * its status, never changeable once it has ended or once the athlete stopped it (retired).
 *
 * TRAINING LINES (training lines §3.1, §3.7): the blocks read are grouped as the plan list groups them (@rg/domain
 * `linesOf`): `lines`, each its sport's name and its phases in order (id, name, dates, ended or not), its end, its
 * `last` phase (the one its end is: what "Extend / Wind down my running plan" acts on) and its goal race. Said once
 * beside the lines: a new block joins a plan only when its proposal names that plan (`continueLine`, CONTINUE_LINE —
 * dates decide nothing; the chip's "Plan what comes after my running plan" reads it while the line's last phase still
 * runs), and a line is
 * extended or wound down through its last phase (`extendLine`, EXTEND_LINE).
 *
 * A block that may not change says what may, in `why` (as propose_plan's refusal does, `endedRefusal`): one the athlete
 * stopped stays stopped (STOPPED) — whether its own status says so or its plan's row does (`planStopped`), and a line of a
 * stopped plan says `stopped` and is neither continued nor extended (continueLine and extendLine are said only while some
 * line is not stopped), so the coach is not offered a continuation (`continuesPlanId`) the plan would refuse; one that ended while its line goes on names the phase it goes on in and, for an
 * extend or a wind-down, the line's last phase; one whose line has ended is continued by a next phase (CONTINUE_LINE).
 *
 * WHAT A PLAN IS FOR AND HOW IT ENDS (plans with a purpose §4.3): every plan and every line carries `purpose` and `brief`
 * (marked: the athlete's or the coach's words), `onEnd` (ask, continue or finish), `pausedUntil` and `objectiveIds` (those
 * still active or paused: one done, dropped or gone since it was linked is served no more, and is not said to be),
 * never a missing key: a block's come through its `program_id`, a programme's and a watch plan's from their own
 * `programs` row, the Studio plan's from the row that holds its id; a plan with no row yet (not backfilled) says null,
 * the kind's own ending (`defaultOnEnd`) and []. A plan's `kind` stays the words above; a line's `kind` is its plan's
 * (`coach` until it has a row).
 *
 * Names are the athlete's, the coach's or an import's words, and a shape week's volume and key sessions the coach's:
 * marked. One statement: the athlete with the plans (each with its registry row beside it), their weeks and next
 * sessions, and the newest Studio plan with its pushes' statuses and whether it was retired, read beside the
 * preferences. The answer fits RESULT_BUDGET_BYTES: shape weeks past what fits are counted (`moreShapeWeeks`), never
 * cut mid-list, and briefs are cut at a word last of all.
 *
 * NEVER A PLAN HIDDEN (R1.6: the owner's course was dropped from the end of an answer that didn't fit, and the coach never saw
 * it). Past what shortening fits (its last room clips names too), the last plans are listed in short instead of in full —
 * `otherPlans`, grouped by kind, courses first: `[id, name, schedule]` each (a course's days, rhythm and time, a programme's
 * days and goal, anything else's dates), a block a line already names by its id alone (fix round 1: so ten of every kind still
 * fit) — and `planId` reads any one plan in full. Courses come before programmes in the full list too, so they go short last.
 * Counted (`morePlans`) only past even that, the watch's plans first and a course's last, and past the per-kind cap of 20.
 *
 * WHY A COURSE'S DATE IS MISSING (R1.7: on 23 Nov a coach that couldn't see the race's quiet days told the owner 7 Dec was
 * scheduled). While a race is near (HELD_BACK_DAYS), a course says which days before it it keeps clear (`raceQuiet`: from, to;
 * "none" for one whose sessions carry no training load), said once beside the plans (`raceQuietNote`); and any course lists
 * the dates of its rhythm a rule holds back — its pause, race day, the race's quiet days — each with the rule's code and the
 * card's own words (`heldBack`). A course a race holds back lists its quiet days among its settings (change_plan's).
 */
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { auditEvents, coachPlans, coachPlanWeeks, objectives, plannedWorkouts, programs, studioPlanPushes, studioPlans, trainingPlans } from "@rg/database";
import {
  adaptiveConfigSchema,
  addDays,
  cadenceOf,
  clipWords,
  courseConfigSchema,
  defaultOnEnd,
  EVERY_WEEKS_MAX,
  linesOf,
  planEnded,
  planOnEndSchema,
  type PlanOnEnd,
  type ProgramKind,
  type TrainingLine,
  type UserPreferences,
} from "@rg/domain";
import { lastPhaseOf, lineBlockOf, LOOSE_PLAN_ID_PREFIX, studioPlanEntryOf, studioPlanOnWatch } from "../coach-plans.js";
import { STUDIO_PLAN_RETIRED } from "../studio-push.js";
import { utf8Bytes } from "../utf8.js";
import type { DesignTool } from "./types.js";
import { answer, dayWords, isErr, parseInput, parsedArray, parsedJson, plural, READ_ROLES, readAthlete, RESULT_BUDGET_BYTES, untrusted } from "./read-common.js";
import { listRevisable, nullOriginWords, ORIGIN_WORDS } from "./read-plan.js";
import { DAY_SHORT, daysWords } from "./change-programme.js";
import { scheduleWords } from "./change-plan.js";
import { HELD_BACK_DAYS, heldBackForModel, raceNameSql, rhythmHeldBack } from "../course-card.js";
import { quietDaysOf } from "../program-slots.js";
import { DISCIPLINE_WORD as PLAN_DISCIPLINE_WORD } from "../plan-summaries.js";

/** A block that ended this many days ago or less is still listed. */
export const ENDED_DAYS = 30;
/** Plans of each kind read, at most (20 since R1.6 fix round 1: ten of every kind and more still fit in short); any past it
 * are counted (`morePlans`), never dropped unsaid. */
const PLANS_MAX = 20;
/** Sessions still to come shown per plan. */
export const NEXT_SESSIONS = 3;
/** Shape weeks listed per block before the answer's size is weighed. */
const SHAPE_WEEKS_MAX = 12;
/** A shape week's key sessions shown, at most. */
const KEY_SESSIONS_MAX = 4;

const input = z.object({ planId: z.string().min(1).max(200).optional() }).strict();

/** Held-back dates a course lists in full, at most; the rest are counted (`heldBackMore`). */
const READ_HELD_BACK = 3;
/** Said once beside the plans while a race is near and a course is listed (R1.7). */
export const RACE_QUIET_NOTE =
  "A race is near. A course's raceQuiet days before it are kept clear of its sessions; none: its sessions carry no training load, so none is held back for the race (race day itself is always kept clear). heldBack is each date held back by a rule, in the card's words: say that, never that the date is on.";

/** The race as a read weighs it (R1.7): the preferences' race day, its name, and whether it is near enough to say. */
interface RaceNear {
  prefs: UserPreferences;
  name: string | null;
  near: boolean;
}

/** What a read says of the plans it lists in short (`otherPlans`). */
export const OTHER_PLANS_NOTE =
  "Listed in short to fit the answer, by kind: [id, name, schedule] — a coach block by its id alone, its name and dates in lines. read_plans with a planId gives that plan in full.";
/** A name in a short listing: a line, not the whole of a long imported name. */
const SHORT_NAME_MAX = 40;

const pw = plannedWorkouts;

const RUN_CATEGORIES = new Set(["recovery", "easy", "long", "quality", "race"]);
function whatOf(category: string, sport: string): string {
  if (category === "rest") return "rest day";
  if (RUN_CATEGORIES.has(category)) return `run, ${category}`;
  if (category === "strength" || sport === "strength") return "strength";
  if (category === "yoga" || sport === "yoga") return "yoga or mobility";
  return sport || category;
}

/** The next sessions of a plan (its id an SQL expression), still scheduled and not archived, from a day before the UTC
 * day on (the athlete's today is filtered after the read): a JSON array. */
const nextSql = (userId: string, planId: SQL, from: string) => sql`(select json_group_array(json_object('id', n.id, 'date', n.d,
    'time', n.t, 'title', n.title, 'category', n.category, 'sport', n.sport, 'origin', n.origin, 'seconds', n.seconds, 'state', n.state, 'content', n.content, 'source', n.source, 'hasDoc', n.hasDoc)) from (
      select ${pw.id} as id, ${pw.effectiveDate} as d, ${pw.effectiveTime} as t, ${pw.title} as title, ${pw.category} as category, ${pw.sport} as sport,
        ${pw.origin} as origin, ${pw.completionState} as state, ${pw.contentState} as content, ${pw.sourceWorkoutId} as source, ${pw.workoutDoc} is not null as hasDoc, coalesce(${pw.sourceEstimatedDurationSeconds}, ${pw.fallbackEstimatedDurationSeconds}) as seconds
      from ${pw} where ${pw.userId} = ${userId} and ${pw.planId} = ${planId} and ${pw.archivedAt} is null
        and ${pw.completionState} = 'scheduled' and ${pw.effectiveDate} >= ${from}
      order by ${pw.effectiveDate}, ${pw.effectiveTime}, ${pw.id} limit ${NEXT_SESSIONS + 5}) n)`;

/**
 * The dates a course's sessions sit on, done or still to come (R1.7 review, MINOR 1): every row of the plan not archived,
 * scheduled or completed, from a day before the UTC day to the end of the held-back scan — so read_plans' heldBack never
 * names a date that holds one (a session done today, a course paused after it; one moved past the first few next). A
 * scalar subselect: the read stays one statement.
 */
const sessionDatesSql = (userId: string, planId: SQL, from: string) => sql`(select json_group_array(s.d) from (
      select distinct ${pw.effectiveDate} as d from ${pw} where ${pw.userId} = ${userId} and ${pw.planId} = ${planId} and ${pw.archivedAt} is null
        and ${pw.completionState} in ('scheduled', 'completed') and ${pw.effectiveDate} >= ${from} and ${pw.effectiveDate} <= ${addDays(from, HELD_BACK_DAYS + 2)}) s)`;

/** A plan's registry row as one JSON object (or null when there is none), found by `where` (a condition on `programs`
 * aliased `pr`): what the plan is for and how it ends. A scalar subselect, so the read stays one statement. */
const planSql = (userId: string, where: SQL) => sql`json((select json_object('id', pr.id, 'kind', pr.kind, 'purpose', pr.purpose, 'brief', pr.brief,
    'onEnd', pr.on_end, 'pausedUntil', pr.paused_until, 'status', pr.status,
    'objectiveIds', json(case when json_valid(pr.objective_ids) then (select json_group_array(ol.value) from json_each(pr.objective_ids) ol
      where exists (select 1 from ${objectives} ob where ob.user_id = pr.user_id and ob.id = ol.value and ob.status in ('active', 'paused'))) end))
  from ${programs} pr where pr.user_id = ${userId} and ${where} limit 1))`;

interface Row {
  kind: "block" | "programme" | "course" | "watch" | "studio";
  id: string;
  name: string;
  status: string;
  discipline: string | null;
  start: string | null;
  end: string | null;
  race: string | null;
  programId?: string | null;
  /** The plan's own row in the registry, as the read gives it; null while it has none (`planSql`). */
  plan?: unknown;
  config?: unknown;
  weeks?: unknown;
  next?: unknown;
  /** A course's: the dates its sessions sit on, done or to come (`sessionDatesSql`). */
  sessionDates?: unknown;
}

const KIND_WORDS = { block: "coach block", programme: "programme", course: "course", watch: "watch plan", studio: "Studio plan" } as const;

/** What an ended block says comes next (training lines §3.7): a next phase, which joins its line. */
export const CONTINUE_LINE = "To continue a plan, propose its next phase (createPlan), naming the plan (continuesPlanId); it joins it.";
/** Which phase a line's Extend and Wind down act on (training lines §3.3): said once beside the lines, as `last` names it. */
export const EXTEND_LINE = "Extend or wind down a line through its last phase.";
/** A block the athlete stopped (retired): read_plans' `why` and propose_plan's refusal, in the same words. */
export const STOPPED = {
  why: "The athlete stopped this plan (retired).",
  fix: "It stays stopped: propose a new plan (createPlan) only if the athlete asks for one.",
} as const;

/** Whether a plan's registry row (as `planSql` gives it) is retired or archived: the athlete stopped it, so it is not continued. */
function planStopped(raw: unknown): boolean {
  const status = (parsedJson(raw) as { status?: unknown } | null)?.status;
  return status === "retired" || status === "archived";
}

/** Why the coach may not change a plan's structure, in its words. `lineOf`: each block's line, by its id. */
function whyNot(r: Row, today: string, lineOf: ReadonlyMap<string, TrainingLine>): string | null {
  if (r.kind === "watch") return "a watch plan: move, skip or ease its sessions with adjust_plan; its structure is the watch's";
  if (r.kind === "programme") return "the athlete's own programme: its settings change with change_programme; skip or move one session with adjust_plan";
  if (r.kind === "course") {
    return `a course: a fixed sequence, each session written on its day. Change its days, time or rhythm (everyWeeks: its days every 1 to ${EVERY_WEEKS_MAX} weeks), ease its next session or pause it with change_plan (its planId); skip or move one session with adjust_plan`;
  }
  if (r.kind === "studio") return "the athlete's Studio plan: its structure is the Studio's; skip or move one of its sessions with adjust_plan, revise one with propose_workout";
  // Stopped: the block's own status, or its plan's (a stop retires the plan's row once its last block is, so a block
  // that reads completed or running under a retired plan is stopped all the same).
  if (r.status === "retired" || planStopped(r.plan)) return `${STOPPED.why} ${STOPPED.fix}`;
  // Changeable while it runs: active, or a draft of the coach's (as propose_plan takes them) whose last day is ahead.
  const running = r.status === "active" || r.status === "draft";
  const ended = r.end !== null && planEnded(r.end, today);
  if (running && !ended) return null;
  const when = `its end is past (${running ? `on ${r.end}` : r.status})`;
  // Its line goes on: the phase running now (or next) is the one to change, and the line's end is its last phase.
  const line = lineOf.get(r.id);
  const goesOn = line && !line.ended ? line.phases.find((p) => p.id === line.currentPhaseId && p.id !== r.id) : undefined;
  if (line && goesOn) {
    const last = lastPhaseOf(line);
    return last.id === goesOn.id
      ? `${when}; its line goes on in ${goesOn.id}, its last phase: change, extend or wind down that phase instead.`
      : `${when}; its line goes on in ${goesOn.id}: change that phase instead. To extend or wind down the line, its last phase is ${last.id}.`;
  }
  return `${when}. ${CONTINUE_LINE}`;
}

/** The newest Studio plan as the read gives it (one JSON object, or null), as the plan list shows it — or null when the
 * list doesn't (nothing of it on the watch, or retired). */
function studioRowOf(raw: unknown, today: string): Row | null {
  const s = parsedJson(raw) as { id?: unknown; name?: unknown; brief?: unknown; createdAt?: unknown; pushes?: unknown; retired?: unknown; plan?: unknown } | null;
  if (!s || typeof s.id !== "string" || typeof s.createdAt !== "string" || s.retired) return null;
  const pushes = parsedArray(s.pushes).filter((p): p is string => typeof p === "string");
  if (!studioPlanOnWatch(pushes)) return null;
  const e = studioPlanEntryOf({ id: s.id, plan: { name: typeof s.name === "string" ? s.name : undefined }, brief: s.brief ?? null, createdAt: s.createdAt }, pushes, today, null);
  return { kind: "studio", id: e.id, name: e.name, status: e.status, discipline: e.discipline, start: e.startDate, end: e.endDate, race: null, plan: s.plan ?? null };
}

/** How much of each plan an answer shows: its shape weeks and its next sessions, and a brief's characters, at most; and, in
 * the tightest room (R1.6), a name's, a plan's and a line's phase's alike (absent: whole). */
interface Room {
  shapes: number;
  next: number;
  brief: number;
  name?: number;
}

/** A name within a room: whole, or clipped at a word. */
const nameIn = (name: string, room: Room) => untrusted(room.name === undefined ? name : clipWords(name, room.name));

/** A plan's brief is stored at 1,000 characters at most (BRIEF_MAX): a room that shows it whole. */
const BRIEF_WHOLE = 1000;

/** A coach block's discipline to `programs.disciplines`' word: named once (plan-summaries.ts), read here by any text. */
const DISCIPLINE_WORD: Record<string, string> = PLAN_DISCIPLINE_WORD;

/** What a plan says of itself, within `room`: what it is for (`purpose`), the longer account (`brief`), how it ends
 * (`onEnd`), until when it is paused and the objectives it serves — each always there: null, the kind's own ending and
 * [] for what its row doesn't hold, or for a plan with no row yet — and `planId`, the registry row's id (what change_plan
 * takes; null while there is no row). `kind` and `disciplines` say which default applies. */
function planFieldsOf(raw: unknown, kind: ProgramKind, disciplines: readonly string[], room: Room) {
  const p = (parsedJson(raw) ?? {}) as { id?: unknown; kind?: unknown; purpose?: unknown; brief?: unknown; onEnd?: unknown; pausedUntil?: unknown; objectiveIds?: unknown };
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() !== "" ? untrusted(clipWords(v.trim(), max)) : null);
  const onEnd: PlanOnEnd = planOnEndSchema.safeParse(p.onEnd).data ?? defaultOnEnd(kind, disciplines);
  return {
    kind: typeof p.kind === "string" ? p.kind : kind,
    purpose: text(p.purpose, BRIEF_WHOLE),
    brief: text(p.brief, room.brief),
    onEnd,
    pausedUntil: typeof p.pausedUntil === "string" ? p.pausedUntil : null,
    objectiveIds: parsedArray(p.objectiveIds).filter((x): x is string => typeof x === "string"),
    planId: typeof p.id === "string" ? p.id : null,
  };
}

/** The defaults' kind and disciplines for each way a plan is read. */
function defaultsOf(r: Pick<Row, "kind" | "discipline">): { kind: ProgramKind; disciplines: string[] } {
  switch (r.kind) {
    case "programme":
      return { kind: "adaptive", disciplines: ["strength"] };
    case "course":
      return { kind: "course", disciplines: ["yoga"] };
    case "watch":
      return { kind: "coros_import", disciplines: ["run"] };
    case "studio":
      return { kind: "coach", disciplines: ["strength"] };
    default:
      return { kind: "coach", disciplines: [DISCIPLINE_WORD[r.discipline ?? ""] ?? "run"] };
  }
}

/** A switched-on condition with care, as a programme's care setting names it. */
interface Caring {
  profileId: string;
  care: string;
}

/** One plan as the model reads it, within `room`. */
function planOf(r: Row, today: string, room: Room, caring: readonly Caring[], lineOf: ReadonlyMap<string, TrainingLine>, race: RaceNear): Record<string, unknown> {
  const out: Record<string, unknown> = { id: r.id, kind: KIND_WORDS[r.kind], name: nameIn(r.name, room) };
  if (r.discipline) out.discipline = r.discipline;
  out.status = r.status;
  const { kind: _own, ...fields } = planFieldsOf(r.plan, defaultsOf(r).kind, defaultsOf(r).disciplines, room);
  Object.assign(out, fields);
  out.start = r.start;
  out.end = r.end;
  if (r.race) out.raceDate = r.race;
  if (r.kind === "programme") {
    const c = adaptiveConfigSchema.safeParse(parsedJson(r.config) ?? {});
    out.weeklyGoal = c.success ? c.data.weeklyGoal : null;
    // What change_programme changes, as the athlete's settings sheet shows it: [] days is any day.
    if (c.success) {
      out.settings = {
        days: c.data.preferredDays.map((d) => DAY_SHORT[d]),
        weeklyGoal: c.data.weeklyGoal,
        minutes: c.data.defaultMinutes,
        blockWeeks: c.data.blockWeeks,
        modes: c.data.modes,
        care: caring.map((p) => ({ ...p, on: c.data.careProfiles.includes(p.profileId) })),
      };
    }
  }
  // What change_plan changes of a course's schedule (R1.6): its days, its time, its rhythm and, every 2 weeks or more, the
  // Monday it counts from.
  if (r.kind === "course") {
    const c = courseConfigSchema.safeParse(parsedJson(r.config) ?? {});
    if (c.success) {
      const { everyWeeks, from } = cadenceOf(c.data);
      // R1.7: its quiet days before a race, only when a race holds it back (`quietDaysOf`).
      const quiet = quietDaysOf(c.data);
      out.settings = {
        days: [...c.data.weekdays].sort((a, b) => a - b).map((d) => DAY_SHORT[d]),
        time: c.data.time,
        everyWeeks,
        ...(from ? { from } : {}),
        ...(quiet !== null ? { quietDaysBeforeRace: c.data.quietDaysBeforeRace } : {}),
      };
      const raceDate = race.prefs.raceDate;
      if (race.near && raceDate) out.raceQuiet = quiet === null ? "none" : { from: addDays(raceDate, -quiet), to: raceDate };
      // The dates of its rhythm a rule holds back, but one a session sits on: every live or done session of the plan (R1.7
      // review, MINOR 1), not only its next few.
      const kept = new Set((parsedArray(r.sessionDates) as unknown[]).filter((d): d is string => typeof d === "string"));
      const held = rhythmHeldBack(c.data, { today, pausedUntil: fields.pausedUntil, prefs: race.prefs, kept });
      if (held.length > 0) {
        const told = heldBackForModel(r.name, held, { pausedUntil: fields.pausedUntil, quietDays: quiet, raceName: race.name }).heldBack;
        out.heldBack = told.slice(0, READ_HELD_BACK).map((h) => ({ ...h, line: untrusted(h.line) }));
        if (held.length > READ_HELD_BACK) out.heldBackMore = held.length - READ_HELD_BACK;
      }
    }
  }
  if (r.kind === "block") {
    const weeks = (parsedArray(r.weeks) as Array<{ weekStart?: unknown; state?: unknown; shape?: unknown }>)
      .filter((w) => typeof w.weekStart === "string")
      .sort((a, b) => String(a.weekStart).localeCompare(String(b.weekStart)));
    out.firmWeeks = weeks.filter((w) => w.state === "firm").map((w) => w.weekStart);
    // The shape weeks still to come (one whose Monday is past is still this week's).
    const shapes = weeks.filter((w) => w.state === "shape" && String(w.weekStart) >= addDays(today, -6));
    out.shapeWeeks = shapes.slice(0, room.shapes).map((w) => {
      const s = (parsedJson(w.shape) ?? w.shape) as { volumeTarget?: unknown; keySessions?: unknown } | null;
      const keys = Array.isArray(s?.keySessions) ? s.keySessions.filter((k): k is string => typeof k === "string") : [];
      return {
        weekStart: w.weekStart,
        volumeTarget: untrusted(typeof s?.volumeTarget === "string" ? s.volumeTarget : ""),
        keySessions: keys.slice(0, KEY_SESSIONS_MAX).map(untrusted),
      };
    });
    if (shapes.length > room.shapes) out.moreShapeWeeks = shapes.length - room.shapes;
  }
  if (r.kind !== "studio") out.next = (parsedArray(r.next) as Array<Record<string, unknown>>)
    .filter((n) => typeof n.date === "string" && n.date >= today)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time).localeCompare(String(b.time)))
    .slice(0, room.next)
    .map((n) => {
      const origin = typeof n.origin === "string" ? n.origin : null;
      const originWords = origin ? ORIGIN_WORDS[origin] : nullOriginWords(String(n.id), typeof n.source === "string" ? n.source : null);
      return {
        id: n.id,
        date: n.date,
        day: dayWords(String(n.date), today),
        time: n.time,
        what: whatOf(String(n.category ?? ""), String(n.sport ?? "")),
        minutes: typeof n.seconds === "number" && n.seconds > 0 ? Math.round(n.seconds / 60) : null,
        ...(originWords ? { origin: originWords } : {}),
        revisable: listRevisable(
          { origin, category: typeof n.category === "string" ? n.category : null, sport: typeof n.sport === "string" ? n.sport : null, state: typeof n.state === "string" ? n.state : null, content: typeof n.content === "string" ? n.content : null, date: String(n.date), hasDoc: n.hasDoc === 1, courseOutline: r.kind === "course" },
          today,
        ),
        title: untrusted(typeof n.title === "string" ? n.title : ""),
      };
    });
  const why = whyNot(r, today, lineOf);
  out.coachMayChange = why === null;
  if (why) out.why = why;
  return out;
}

const SOURCE = "the athlete's plans: the coach's blocks and their lines, their programmes, the Studio plan and the watch's plans";

export const readPlans: DesignTool = {
  name: "read_plans",
  description:
    "Every plan of the athlete's — your blocks, their programmes, courses, Studio plan, the watch's plans — with ids, dates, settings, next sessions and whether you may change its structure. planId: one in full.",
  inputSchema: {
    type: "object",
    properties: { planId: { type: "string", description: "One plan's id (or its planId) to read in full; left out, every plan." } },
    additionalProperties: false,
  },
  statementCost: 1,
  // An owner-shaped account — a four-phase line with its weeks and sessions, three buckets, a 24-week Studio plan with
  // its pushes — measured 0.55–0.66 ms (the final review) and 0.26 (the CPU bench's step 8, its first call 1.2): 0.8
  // covers both, with room for the answer's shortening rounds.
  cpuWeight: 0.8,
  roles: READ_ROLES,
  async run(ctx, raw) {
    const p = parseInput(input, raw, "planId, or no fields");
    if (isErr(p)) return p;
    // The athlete's today is known only after the read: the UTC day's neighbours hold it.
    const utcDay = ctx.now.toISOString().slice(0, 10);
    const from = addDays(utcDay, -1);
    const endedSince = addDays(utcDay, -ENDED_DAYS - 1);
    const cp = coachPlans;
    const { athlete, extra } = await readAthlete(ctx.db, ctx.userId, ctx.now, {
      blocks: sql`(select json_group_array(json_object('kind', 'block', 'id', b.id, 'name', b.name, 'status', b.status, 'discipline', b.discipline,
          'start', b.start_date, 'end', b.end_date, 'race', b.race_date, 'programId', b.program_id,
          'plan', ${planSql(ctx.userId, sql`pr.id = b.program_id`)},
          'weeks', (select json_group_array(json_object('weekStart', w.week_start, 'state', w.state, 'shape', json(w.shape)))
            from ${coachPlanWeeks} w where w.plan_id = b.id),
          'next', json(${nextSql(ctx.userId, sql`b.id`, from)}))) from (
          select * from ${cp} where ${cp.userId} = ${ctx.userId} and substr(${cp.id}, 1, ${LOOSE_PLAN_ID_PREFIX.length}) <> ${LOOSE_PLAN_ID_PREFIX}
            and (${cp.status} in ('active', 'draft') or ${cp.endDate} >= ${endedSince})
          order by case when ${cp.status} = 'active' then 0 else 1 end, ${cp.startDate} desc, ${cp.id} limit ${PLANS_MAX}) b)`,
      programmes: sql`(select json_group_array(json_object('kind', 'programme', 'id', g.id, 'name', g.name, 'status', g.status,
          'discipline', (select group_concat(value, ', ') from json_each(case when json_valid(g.disciplines) then g.disciplines else '[]' end)),
          'start', g.start_date, 'end', g.end_date, 'race', g.race_date, 'config', g.config,
          'plan', ${planSql(ctx.userId, sql`pr.id = g.id`)},
          'next', json(${nextSql(ctx.userId, sql`g.id`, from)}))) from (
          select * from ${programs} where ${programs.userId} = ${ctx.userId} and ${programs.kind} = 'adaptive' and ${programs.status} = 'active'
          order by ${programs.createdAt} desc, ${programs.id} limit ${PLANS_MAX}) g)`,
      courses: sql`(select json_group_array(json_object('kind', 'course', 'id', g.id, 'name', g.name, 'status', g.status,
          'discipline', (select group_concat(value, ', ') from json_each(case when json_valid(g.disciplines) then g.disciplines else '[]' end)),
          'start', g.start_date, 'end', g.end_date, 'race', g.race_date, 'config', g.config,
          'plan', ${planSql(ctx.userId, sql`pr.id = g.id`)},
          'next', json(${nextSql(ctx.userId, sql`g.id`, from)}),
          'sessionDates', json(${sessionDatesSql(ctx.userId, sql`g.id`, from)}))) from (
          select * from ${programs} where ${programs.userId} = ${ctx.userId} and ${programs.kind} = 'course' and ${programs.status} = 'active' and ${programs.archivedAt} is null
          order by ${programs.createdAt} desc, ${programs.id} limit ${PLANS_MAX}) g)`,
      watch: sql`(select json_group_array(json_object('kind', 'watch', 'id', t.id, 'name', t.name, 'status', t.status, 'discipline', 'run',
          'start', t.start_date, 'end', t.end_date, 'plan', ${planSql(ctx.userId, sql`pr.id = t.id`)},
          'next', json(${nextSql(ctx.userId, sql`t.id`, from)}))) from (
          select * from ${trainingPlans} where ${trainingPlans.userId} = ${ctx.userId} and ${trainingPlans.status} = 'active' and ${trainingPlans.archivedAt} is null
          order by ${trainingPlans.startDate} desc, ${trainingPlans.id} limit ${PLANS_MAX}) t)`,
      // The newest Studio plan (the plan list's, loadNonCoachPlanEntries: newest first, the same tie-break), its pushes'
      // statuses and whether the athlete retired it.
      studio: sql`(select json_object('id', s.id, 'name', case when json_valid(s.plan) then json_extract(s.plan, '$.name') end,
          'brief', case when json_valid(s.brief) then json(s.brief) end, 'createdAt', s.created_at,
          'plan', ${planSql(ctx.userId, sql`json_valid(pr.source) and json_extract(pr.source, '$.studioPlanId') = s.id`)},
          'pushes', json((select json_group_array(p.status) from ${studioPlanPushes} p where p.plan_id = s.id)),
          'retired', exists (select 1 from ${auditEvents} a where a.user_id = ${ctx.userId} and a.kind = ${STUDIO_PLAN_RETIRED}
            and json_extract(a.detail, '$.studioPlanId') = s.id)) from (
          select ${studioPlans.id} as id, ${studioPlans.plan} as plan, ${studioPlans.brief} as brief, ${studioPlans.createdAt} as created_at
          from ${studioPlans} where ${studioPlans.userId} = ${ctx.userId}
          order by ${studioPlans.createdAt} desc, ${studioPlans.id} desc limit 1) s)`,
      // How many of each kind there are, past the cap or not (fix round 1): none is ever left out unsaid.
      counts: sql`json_array(
          (select count(*) from ${cp} where ${cp.userId} = ${ctx.userId} and substr(${cp.id}, 1, ${LOOSE_PLAN_ID_PREFIX.length}) <> ${LOOSE_PLAN_ID_PREFIX}
            and (${cp.status} in ('active', 'draft') or ${cp.endDate} >= ${endedSince})),
          (select count(*) from ${programs} where ${programs.userId} = ${ctx.userId} and ${programs.kind} = 'adaptive' and ${programs.status} = 'active'),
          (select count(*) from ${programs} where ${programs.userId} = ${ctx.userId} and ${programs.kind} = 'course' and ${programs.status} = 'active' and ${programs.archivedAt} is null),
          (select count(*) from ${trainingPlans} where ${trainingPlans.userId} = ${ctx.userId} and ${trainingPlans.status} = 'active' and ${trainingPlans.archivedAt} is null))`,
      // R1.7: the race's name, for a course's held-back words (course-card.ts).
      raceName: raceNameSql(ctx.userId),
    });
    const today = athlete.today;
    const raceDay = athlete.prefs.raceDate;
    const race: RaceNear = {
      prefs: athlete.prefs,
      name: typeof extra.raceName === "string" ? extra.raceName : null,
      near: raceDay !== null && raceDay >= today && raceDay <= addDays(today, HELD_BACK_DAYS),
    };
    const caring = athlete.profiles.flatMap((p) => (p.care ? [{ profileId: p.id, care: p.care.block.label }] : []));
    const blocks = parsedArray(extra.blocks) as Row[];
    const studio = studioRowOf(extra.studio, today);
    const [programmes, courses, watch] = [parsedArray(extra.programmes), parsedArray(extra.courses), parsedArray(extra.watch)] as Row[][];
    // Past the per-kind cap: counted, never dropped unsaid.
    const readOfKind = [blocks.length, programmes!.length, courses!.length, watch!.length];
    const pastCap = (parsedArray(extra.counts) as unknown[]).reduce<number>((n, c, i) => n + Math.max(0, Number(c) - (readOfKind[i] ?? 0)), 0);
    // Courses before programmes (fix round 1): past what fits, the last plans go short first, so a course stays in full longest.
    const rows = [...blocks, ...courses!, ...programmes!, ...(studio ? [studio] : []), ...watch!] as Row[];
    // The blocks as the plan list groups them: lines, each with its phases (a retired block is none).
    const trainingLines = linesOf(
      blocks.flatMap((b) => (b.start && b.end && b.discipline ? [lineBlockOf({ ...b, discipline: b.discipline, startDate: b.start, endDate: b.end, raceDate: b.race, programId: b.programId })] : [])),
      today,
    );
    const lineOf = new Map(trainingLines.flatMap((l) => l.phases.map((p) => [p.id, l] as const)));
    // A line says what its plan says (its blocks carry the plan's row; a line with no plan yet, none of it: the kind's
    // own ending, nothing else).
    const planRowOf = new Map(blocks.flatMap((b) => (b.programId ? [[b.programId, b.plan] as const] : [])));
    // One plan asked for by its id (its own, or its registry row's): that one alone, with its line (R1.6).
    const asked = p.planId;
    const matches = (r: Row) => r.id === asked || (parsedJson(r.plan) as { id?: unknown } | null)?.id === asked;
    const shownLines = asked === undefined ? trainingLines : trainingLines.filter((l) => l.phases.some((ph) => blocks.some((b) => b.id === ph.id && matches(b))));
    const linesFor = (room: Room) => {
      const lines = shownLines.map((l) => ({
        name: l.name,
        discipline: l.discipline,
        phases: l.phases.map((p) => ({ id: p.id, name: nameIn(p.name, room), start: p.startDate, end: p.endDate, ended: planEnded(p.endDate, today) })),
        end: l.endDate,
        last: lastPhaseOf(l).id,
        goalRace: l.goalRaceDate,
        ...planFieldsOf(l.programId ? planRowOf.get(l.programId) : null, "coach", [DISCIPLINE_WORD[l.discipline] ?? "run"], room),
        // A line of a plan the athlete stopped says so, and is neither continued nor extended.
        ...(l.programId && planStopped(planRowOf.get(l.programId)) ? { stopped: true } : {}),
      }));
      // Said once beside the lines (and weighed with them): how to continue a line — the chip's flow ("Plan what comes
      // after my running plan") reads it while the line's last phase still runs, before anything has ended — and that a
      // line is extended or wound down through its last phase ("Extend my running plan", while the line is live). Said
      // only while some line is not stopped: a stopped plan has nothing to continue.
      return lines.some((l) => !("stopped" in l)) ? { lines, continueLine: CONTINUE_LINE, extendLine: EXTEND_LINE } : { lines };
    };
    // The coach's own running blocks first (the ones it may work on), then the others as read. One plan asked for by its id
    // (its own, or its registry row's): that one alone, with its line.
    const mayNot = (r: Row) => Number(whyNot(r, today, lineOf) !== null);
    const ordered = [...rows].filter((r) => asked === undefined || matches(r)).sort((a, b) => mayNot(a) - mayNot(b));
    // Shortened until the answer fits: shape weeks halved down to one, then one next session each, then no shape weeks
    // listed (all counted), then each brief cut shorter — and only then the last plans listed in short (`otherPlans`), never
    // left out; counted (`morePlans`) only past even that.
    const sizeOf = (data: object) => utf8Bytes(JSON.stringify({ provenance: { source: SOURCE, asOf: ctx.now.toISOString() }, missing: athlete.missing, data }));
    const rooms: Room[] = [];
    for (let shapes = SHAPE_WEEKS_MAX; shapes >= 1; shapes = Math.floor(shapes / 2)) rooms.push({ shapes, next: NEXT_SESSIONS, brief: BRIEF_WHOLE });
    rooms.push(
      { shapes: 1, next: 1, brief: BRIEF_WHOLE },
      { shapes: 0, next: 1, brief: BRIEF_WHOLE },
      { shapes: 0, next: 1, brief: 160 },
      { shapes: 0, next: 1, brief: 40 },
      // R1.6: names at a short listing's length too, so every plan can still be named.
      { shapes: 0, next: 1, brief: 40, name: SHORT_NAME_MAX },
    );
    let plans: Array<Record<string, unknown>> = [];
    let linesData = linesFor(rooms[0]!);
    for (const room of rooms) {
      plans = ordered.map((r) => planOf(r, today, room, caring, lineOf, race));
      linesData = linesFor(room);
      if (sizeOf({ plans, ...linesData }) <= RESULT_BUDGET_BYTES) break;
    }
    // The plans in short, grouped by kind, courses first (fix round 1): a block a line names by its id alone.
    const inLines = new Set(shownLines.flatMap((l) => l.phases.map((ph) => ph.id)));
    let short: Row[] = [];
    let left = asked === undefined ? pastCap : 0;
    // Said once while a race is near and a course is listed (R1.7).
    const raceNote = race.near && ordered.some((r) => r.kind === "course") ? { raceQuietNote: RACE_QUIET_NOTE } : {};
    const dataOf = () => ({
      plans,
      ...(short.length > 0 ? { otherPlans: shortGroups(short, inLines), otherPlansNote: OTHER_PLANS_NOTE } : {}),
      ...(left > 0 ? { morePlans: left } : {}),
      ...raceNote,
      ...linesData,
    });
    while (plans.length > 0 && sizeOf(dataOf()) > RESULT_BUDGET_BYTES) {
      short = [ordered[plans.length - 1]!, ...short];
      plans = plans.slice(0, -1);
    }
    // Past even that, the last of the least kept kind goes, counted: a watch plan's first, a course's last.
    while (short.length > 0 && sizeOf(dataOf()) > RESULT_BUDGET_BYTES) {
      const kind = [...SHORT_ORDER].reverse().find((k) => short.some((r) => r.kind === k))!;
      const at = short.map((r) => r.kind).lastIndexOf(kind);
      short = [...short.slice(0, at), ...short.slice(at + 1)];
      left += 1;
    }
    const listed = plans.length + short.length;
    const missing = [
      ...athlete.missing,
      ...(asked !== undefined && ordered.length === 0 ? [`no plan ${JSON.stringify(asked)}: read_plans with no planId names them all`] : []),
      ...(asked === undefined && listed === 0 ? ["no plans yet"] : []),
    ];
    return answer({
      source: SOURCE,
      now: ctx.now,
      missing,
      data: dataOf(),
      summary: listed === 0 ? "No plans yet" : `Read ${plural(listed, "plan")}`,
    });
  },
};

/** The kinds a short listing groups, in its order: courses first (fix round 1), the watch's plans last. */
const SHORT_ORDER = ["course", "programme", "block", "studio", "watch"] as const;

/**
 * The plans in short (R1.6, tightened in fix round 1 so ten of every kind still fit), grouped by kind in SHORT_ORDER: each
 * `[id, name, schedule]` — the id is what change_plan and read_plans take — and a block a line already names (with its dates)
 * by its id alone.
 */
function shortGroups(rows: readonly Row[], inLines: ReadonlySet<string>): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const kind of SHORT_ORDER) {
    const of = rows.filter((r) => r.kind === kind);
    if (of.length > 0) out[KIND_WORDS[kind]] = of.map((r) => (r.kind === "block" && inLines.has(r.id) ? r.id : [r.id, untrusted(clipWords(r.name, SHORT_NAME_MAX)), scheduleOf(r)]));
  }
  return out;
}

/** A plan's schedule in a line: a course's days, rhythm and time; a programme's days and goal; anything else's dates. */
function scheduleOf(r: Row): string {
  if (r.kind === "course") {
    const c = courseConfigSchema.safeParse(parsedJson(r.config) ?? {});
    if (c.success) return scheduleWords({ weekdays: c.data.weekdays, time: c.data.time, everyWeeks: cadenceOf(c.data).everyWeeks });
  }
  if (r.kind === "programme") {
    const c = adaptiveConfigSchema.safeParse(parsedJson(r.config) ?? {});
    if (c.success) return `${daysWords(c.data.preferredDays)} · ${c.data.weeklyGoal} a week`;
  }
  return `${r.start ?? "no start"} → ${r.end ?? "no end"}`;
}
