/**
 * read_plans (§8 §5, stream W): the conversation coach reads the athlete's plans — its own coach blocks, the athlete's
 * adaptive programmes and the watch's plans — each with its id, kind, name, dates, race day, firm and shape weeks, the
 * next three sessions, and whether the coach may change its structure (only a block it wrote, still running). One
 * statement. Synthetic data only, on the rich fixture's fixed clock (today Wed 13 May 2026).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { schema } from "@rg/database";
import { addDays, newId, REVISABILITY_WORDS } from "@rg/domain";
import type { Env } from "../src/env.js";
import type { Db } from "../src/services/db.js";
import { loadNonCoachPlanEntries } from "../src/services/coach-plans.js";
import { STUDIO_PLAN_RETIRED } from "../src/services/studio-push.js";
import { READ_TOOLS } from "../src/services/design-tools/index.js";
import { readPlans } from "../src/services/design-tools/read-plans.js";
import { RESULT_BUDGET_BYTES } from "../src/services/design-tools/read-common.js";
import { isToolErr, type ToolErr, type ToolOk } from "../src/services/design-tools/types.js";
import { at, day, NOW, OTHER_SENTINEL, seedOtherAthlete, seedOwnerPlans, seedRichAthlete, TODAY } from "./design-read-fixture.js";
import { isWrite, makeTestDb, makeTestUser } from "./helpers.js";

/** The words read_plans puts where it once said "plan what comes after it as a new plan" (training lines §3.7). */
const CONTINUE_LINE = "To continue a plan, propose its next phase (createPlan), naming the plan (continuesPlanId); it joins it.";
/** Beside it: which phase "Extend / Wind down my running plan" means while the line is live (final review, I4). */
const EXTEND_LINE = "Extend or wind down a line through its last phase.";
/** A block the athlete stopped, in propose_plan's own words (final review, I2). */
const STOPPED = "The athlete stopped this plan (retired). Leave it stopped: propose a new plan (createPlan) only if the athlete asks for one.";

/** A line whose plan has no row yet: nothing said, the kind's own ending. */
const NO_ROW = (onEnd: string) => ({ kind: "coach", purpose: null, brief: null, onEnd, pausedUntil: null, objectiveIds: [], planId: null });

const ENV = {} as Env;
let db: Db;
const statements: string[] = [];
let rich: Awaited<ReturnType<typeof seedRichAthlete>>;
let other: Awaited<ReturnType<typeof seedOtherAthlete>>;

beforeEach(async () => {
  statements.length = 0;
  db = makeTestDb({ boundVariableCap: 100, onStatement: (s) => statements.push(s) });
  rich = await seedRichAthlete(db);
  other = await seedOtherAthlete(db);
});

/** A coach block of the athlete's, with its weeks. */
async function block(userId: string, o: { id: string; name: string; status?: string; start: string; end: string; race?: string | null; discipline?: string; weeks?: Array<{ weekStart: string; state: "firm" | "shape"; volumeTarget?: string; keySessions?: string[] }> }) {
  await db.insert(schema.coachPlans).values({
    id: o.id, userId, discipline: o.discipline ?? "run", name: o.name, status: o.status ?? "active", startDate: o.start, endDate: o.end,
    raceDate: o.race ?? null, stampPrefix: o.name, createdAt: at(day(10)), updatedAt: at(day(10)),
  });
  for (const w of o.weeks ?? []) {
    await db.insert(schema.coachPlanWeeks).values({
      id: `${o.id}-${w.weekStart}`, planId: o.id, weekStart: w.weekStart, state: w.state,
      shape: w.state === "shape" ? { volumeTarget: w.volumeTarget ?? "about 30 km", keySessions: w.keySessions ?? ["long run"] } : null,
    });
  }
}

/** A planned session in a plan. */
async function session(userId: string, planId: string, date: string, o: { title?: string; category?: string; state?: string; archived?: boolean; time?: string; minutes?: number } = {}) {
  const id = newId();
  await db.insert(schema.plannedWorkouts).values({
    id, userId, planId, sourceWorkoutId: id, title: o.title ?? "Easy run", category: o.category ?? "easy", sport: "run",
    originalPlanDate: date, lastVerifiedCorosDate: date, effectiveDate: date, effectiveTime: o.time ?? "07:00", sourceContentFingerprint: "fp",
    sourceEstimatedDurationSeconds: (o.minutes ?? 40) * 60, calendarBlockDurationSeconds: (o.minutes ?? 40) * 60 + 900,
    completionState: o.state ?? "scheduled", origin: "coach", archivedAt: o.archived ? at(day(1)) : null, createdAt: at(day(10)), updatedAt: at(day(10)),
  });
  return id;
}

/** A Studio plan of the athlete's: its brief's start and weeks, its pushes' statuses, retired by the athlete or not. */
async function studio(userId: string, o: { id: string; name: string; start?: string; weeks: number; createdAt: string; pushes: string[]; retired?: boolean }) {
  const brief = { goal: "general", durationWeeks: o.weeks, ...(o.start ? { startDate: o.start } : {}) };
  await db.insert(schema.studioPlans).values({ id: o.id, userId, brief, plan: { name: o.name, brief, weeks: [] }, version: 1, createdAt: o.createdAt, updatedAt: o.createdAt });
  for (const [n, status] of o.pushes.entries()) {
    await db.insert(schema.studioPlanPushes).values({ id: newId(), planId: o.id, planVersion: 1, happenDay: addDays(o.start ?? o.createdAt.slice(0, 10), 7 * n), sessionTitle: `W${n + 1} — Lift`, status, updatedAt: o.createdAt });
  }
  if (o.retired) await db.insert(schema.auditEvents).values({ id: newId(), userId, kind: STUDIO_PLAN_RETIRED, detail: { studioPlanId: o.id }, createdAt: o.createdAt });
}

async function read(userId = rich.userId, input: unknown = {}) {
  statements.length = 0;
  const res = await readPlans.run({ db, env: ENV, userId, run: { id: "run-rp", role: "main", scope: { kind: "auto" }, parentId: null, rehearsal: false }, now: NOW }, input);
  return { res, count: statements.length, writes: statements.filter(isWrite) };
}
const ok = (res: ToolOk | ToolErr): ToolOk & { data: { plans: Array<Record<string, any>> } } => {
  if (isToolErr(res)) throw new Error(`refused: ${res.error} — ${res.why}`);
  return res as ToolOk & { data: { plans: Array<Record<string, any>> } };
};
/** The plans an answer lists in short (R1.6: grouped by kind). */
const shortCount = (data: unknown): number => Object.values((data as { otherPlans?: Record<string, unknown[]> }).otherPlans ?? {}).flat().length;

/** A plan's row in the registry (synthetic words). */
async function planRow(userId: string, o: { id: string; kind: string; name?: string; disciplines?: string[]; purpose?: string | null; brief?: string | null; onEnd?: string | null; pausedUntil?: string | null; objectiveIds?: string[] | null }) {
  await db.insert(schema.programs).values({
    id: o.id, userId, kind: o.kind, name: o.name ?? "Zorbex plan", status: "active", disciplines: o.disciplines ?? ["run"], config: {},
    purpose: o.purpose ?? null, brief: o.brief ?? null, onEnd: o.onEnd ?? null, pausedUntil: o.pausedUntil ?? null, objectiveIds: o.objectiveIds ?? null,
    createdAt: at(day(10)), updatedAt: at(day(10)),
  });
}

/** Objectives of the athlete's, for a plan to link: read_plans says only those still active or paused. */
async function objectivesOf(userId: string, ids: readonly string[], status = "active") {
  for (const id of ids) await db.insert(schema.objectives).values({ id, userId, title: `Objective ${id}`, status, createdAt: at(day(10)), updatedAt: at(day(10)) });
}

describe("read_plans: what each plan is for and how it ends", () => {
  it("a block reads its plan's purpose and brief marked untrusted, its ending, pause and objectives; its line carries the same, one statement", async () => {
    await planRow(rich.userId, { id: "plan-zx", kind: "coach", purpose: "Zorbex steadiness", brief: "Ten sessions, then the floor.", onEnd: "finish", pausedUntil: day(-3), objectiveIds: ["obj-zx", "obj-done", "obj-gone"] });
    // One still served; one done since it was linked; one that is no more. Only the first is said.
    await objectivesOf(rich.userId, ["obj-zx"]);
    await objectivesOf(rich.userId, ["obj-done"], "done");
    await block(rich.userId, { id: "cp-zx", name: "Zorbex block", start: day(2), end: day(-26) });
    await db.update(schema.coachPlans).set({ programId: "plan-zx" }).where(eq(schema.coachPlans.id, "cp-zx"));
    const { res, count } = await read();
    expect(count).toBe(1);
    const data = ok(res).data as { plans: Array<Record<string, any>>; lines: Array<Record<string, any>> };
    const want = {
      purpose: { untrusted: true, text: "Zorbex steadiness" },
      brief: { untrusted: true, text: "Ten sessions, then the floor." },
      onEnd: "finish",
      pausedUntil: day(-3),
      objectiveIds: ["obj-zx"],
    };
    // The registry row's id, what change_plan takes: on the block and on its line.
    expect(data.plans.find((x) => x.id === "cp-zx")).toMatchObject({ ...want, kind: "coach block", planId: "plan-zx" });
    expect(data.lines).toHaveLength(1);
    expect(data.lines[0]).toMatchObject({ ...want, kind: "coach", planId: "plan-zx" });
  });

  it("a plan with no row yet says null and its kind's own ending, never a missing key", async () => {
    await block(rich.userId, { id: "cp-bare", name: "Bare block", start: day(2), end: day(-26) });
    await block(rich.userId, { id: "cp-bare-lift", name: "Bare lift", discipline: "lift", start: day(2), end: day(-26) });
    const data = ok((await read()).res).data as { plans: Array<Record<string, any>>; lines: Array<Record<string, any>> };
    const bare = { purpose: null, brief: null, pausedUntil: null, objectiveIds: [], planId: null };
    const run = data.plans.find((x) => x.id === "cp-bare")!;
    expect(run).toMatchObject({ ...bare, onEnd: "ask" });
    for (const k of ["purpose", "brief", "onEnd", "pausedUntil", "objectiveIds"]) expect(run, k).toHaveProperty(k);
    expect(data.plans.find((x) => x.id === "cp-bare-lift")).toMatchObject({ ...bare, onEnd: "continue" });
    expect(data.lines.find((l) => l.discipline === "run")).toMatchObject({ ...bare, onEnd: "ask", kind: "coach" });
    expect(data.lines.find((l) => l.discipline === "lift")).toMatchObject({ ...bare, onEnd: "continue", kind: "coach" });
  });

  it("a programme and a watch plan read their own rows; a row with no ending says its kind's default", async () => {
    await objectivesOf(rich.userId, ["o-1"]);
    await objectivesOf(rich.userId, ["o-2"], "paused");
    await db.update(schema.programs).set({ purpose: "Zorbex habit", brief: "Three a week.", objectiveIds: ["o-1", "o-2"] }).where(and(eq(schema.programs.userId, rich.userId), eq(schema.programs.kind, "adaptive")));
    for (const id of ["coros-zx", "coros-bare"]) {
      await db.insert(schema.trainingPlans).values({
        id, userId: rich.userId, sourcePlanId: `src-${id}`, name: id, startDate: day(30), endDate: "2026-06-20",
        status: "active", createdAt: at(day(30)), updatedAt: at(day(30)),
      });
    }
    await planRow(rich.userId, { id: "coros-zx", kind: "coros_import", purpose: "Zorbex race", onEnd: "finish" });
    const { res, count } = await read();
    expect(count).toBe(1);
    const plans = ok(res).data.plans;
    expect(plans.find((x) => x.kind === "programme")).toMatchObject({
      purpose: { untrusted: true, text: "Zorbex habit" }, brief: { untrusted: true, text: "Three a week." }, onEnd: "continue", pausedUntil: null, objectiveIds: ["o-1", "o-2"],
    });
    expect(plans.find((x) => x.id === "coros-zx")).toMatchObject({ purpose: { untrusted: true, text: "Zorbex race" }, brief: null, onEnd: "finish", objectiveIds: [] });
    expect(plans.find((x) => x.id === "coros-bare")).toMatchObject({ purpose: null, onEnd: "ask", objectiveIds: [], planId: null });
    // A row that exists says its id: the programme's own, the watch plan's.
    expect(plans.find((x) => x.kind === "programme")!.planId).toBe(plans.find((x) => x.kind === "programme")!.id);
    expect(plans.find((x) => x.id === "coros-zx")!.planId).toBe("coros-zx");
  });

  it("long briefs never push the answer past the budget", async () => {
    for (let n = 0; n < 6; n++) {
      await planRow(rich.userId, { id: `plan-long-${n}`, kind: "coach", purpose: "Zorbex purpose", brief: "A long brief for the size test. ".repeat(30) });
      await block(rich.userId, { id: `cp-long-${n}`, name: `Block ${n}`, start: day(2), end: "2026-12-31" });
      await db.update(schema.coachPlans).set({ programId: `plan-long-${n}` }).where(eq(schema.coachPlans.id, `cp-long-${n}`));
    }
    const r = ok((await read()).res);
    expect(Buffer.byteLength(JSON.stringify({ provenance: r.provenance, missing: r.missing, data: r.data }))).toBeLessThanOrEqual(RESULT_BUDGET_BYTES);
    // The briefs really were cut (at a word, with an ellipsis), not the answer merely small.
    const cut = r.data.plans.filter((p) => String(p.id).startsWith("cp-long-"));
    expect(cut.length).toBeGreaterThan(0);
    for (const p of cut) {
      expect(p.brief.text.length).toBeLessThan(("A long brief for the size test. ".repeat(30)).trim().length);
      expect(p.brief.text.endsWith("…")).toBe(true);
    }
  });

  it("the Studio plan reads the registry row that holds its id; with no row, or a row whose source is not JSON, it says null and its default — the read never fails", async () => {
    await studio(rich.userId, { id: "studio-reg", name: "Full Body Strength", start: "2026-05-04", weeks: 8, createdAt: at(day(12)), pushes: ["verified"] });
    await objectivesOf(rich.userId, ["o-9"]);
    await planRow(rich.userId, { id: "container-zx", kind: "coach", disciplines: ["strength"], purpose: "Zorbex lift", brief: "Lift twice a week.", onEnd: "finish", objectiveIds: ["o-9"] });
    await db.update(schema.programs).set({ source: { studioPlanId: "studio-reg" } }).where(eq(schema.programs.id, "container-zx"));
    await planRow(rich.userId, { id: "junk-source", kind: "coach", purpose: "Not the Studio's" });
    await db.run(sql`update programs set source = 'not json' where id = 'junk-source'`);
    const found = ok((await read()).res).data.plans.find((x) => x.kind === "Studio plan")!;
    expect(found).toMatchObject({ purpose: { untrusted: true, text: "Zorbex lift" }, brief: { untrusted: true, text: "Lift twice a week." }, onEnd: "finish", pausedUntil: null, objectiveIds: ["o-9"] });

    await db.delete(schema.programs).where(eq(schema.programs.id, "container-zx"));
    const { res, count } = await read();
    expect(count).toBe(1);
    const bare = ok(res).data.plans.find((x) => x.kind === "Studio plan")!;
    expect(bare).toMatchObject({ purpose: null, brief: null, onEnd: "continue", pausedUntil: null, objectiveIds: [] });
  });
});

describe("read_plans: editability", () => {
  it("each next session reads revisable, and a coach session says what it is", async () => {
    await block(rich.userId, { id: "cp-rev", name: "Rev block", start: day(2), end: day(-26) });
    const id = await session(rich.userId, "cp-rev", day(-1), { category: "strength" });
    await db.update(schema.plannedWorkouts).set({ origin: null, sport: "strength", id: "cw-next" }).where(eq(schema.plannedWorkouts.id, id));
    await session(rich.userId, "cp-rev", day(-2), { category: "easy" });
    const p = ok((await read()).res).data.plans.find((x) => x.id === "cp-rev")!;
    expect(p.next[0]).toMatchObject({ id: "cw-next", origin: "coach session", revisable: true });
    expect(p.next[1].revisable).toEqual({ no: REVISABILITY_WORDS.run.why, instead: REVISABILITY_WORDS.run.instead });
  });
});

describe("read_plans", () => {
  it("is a read tool for every role, offered right after read_plan, one statement, small to describe", () => {
    const names = READ_TOOLS.map((t) => t.name);
    expect(names.indexOf("read_plans")).toBe(names.indexOf("read_plan") + 1);
    expect(readPlans.roles).toEqual(["main", "designer", "reviewer"]);
    expect(readPlans.statementCost).toBe(1);
    expect(readPlans.description.length).toBeLessThanOrEqual(240);
    expect(readPlans.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
  });

  it("lists the coach's blocks — its weeks, the next three sessions, its race day — the programme and the watch plan; the coach may change only its own running block", async () => {
    await block(rich.userId, {
      id: "cp-10k", name: "10K build", start: day(2), end: day(-26), race: day(-26),
      weeks: [
        { weekStart: "2026-05-11", state: "firm" },
        { weekStart: "2026-05-18", state: "shape", volumeTarget: "32k", keySessions: ["tempo", "long"] },
        { weekStart: "2026-05-25", state: "shape", volumeTarget: "35k", keySessions: ["5×1"] },
      ],
    });
    await session(rich.userId, "cp-10k", day(1), { title: "Yesterday's run", state: "completed" });
    // Still only scheduled, but its day has gone (the read reaches a day back, for any zone): not "next".
    await session(rich.userId, "cp-10k", day(1), { title: "Yesterday, not logged" });
    await session(rich.userId, "cp-10k", day(-1), { title: "Gone", archived: true });
    await session(rich.userId, "cp-10k", day(-1), { title: "Tempo", category: "quality", minutes: 50 });
    await session(rich.userId, "cp-10k", day(-3), { title: "Easy" });
    await session(rich.userId, "cp-10k", day(-4), { title: "Jog" });
    await session(rich.userId, "cp-10k", day(-6), { title: "Long 12 km", category: "long", minutes: 75 });
    // A loose bucket is not a plan; one retired long ago is gone; one ended lately is shown, not changeable.
    await block(rich.userId, { id: `adhoc-run-${rich.userId.slice(0, 8)}`, name: "Coach one-offs", start: day(30), end: day(-2) });
    await block(rich.userId, { id: "cp-old", name: "Old block", status: "retired", start: day(120), end: day(60) });
    await block(rich.userId, { id: "cp-done", name: "Sp", status: "completed", start: day(40), end: day(5) });
    await db.insert(schema.trainingPlans).values({
      id: "coros-plan", userId: rich.userId, sourcePlanId: "src-1", name: "Watch", startDate: day(30), endDate: "2026-06-20",
      status: "active", createdAt: at(day(30)), updatedAt: at(day(30)),
    });
    const { res, count, writes } = await read();
    expect(writes).toEqual([]);
    expect(count).toBe(1);
    const plans = ok(res).data.plans;
    const byId = new Map(plans.map((p) => [p.id, p]));
    expect(plans).toHaveLength(4);
    for (const id of ["cp-10k", "cp-done", "coros-plan"]) expect(byId.has(id), id).toBe(true);
    expect(byId.has(`adhoc-run-${rich.userId.slice(0, 8)}`)).toBe(false);
    expect(byId.has("cp-old")).toBe(false);

    const tenK = byId.get("cp-10k")!;
    expect(tenK).toMatchObject({ kind: "coach block", discipline: "run", status: "active", start: day(2), end: day(-26), raceDate: day(-26), coachMayChange: true });
    expect(tenK.name).toEqual({ untrusted: true, text: "10K build" });
    expect(tenK.firmWeeks).toEqual(["2026-05-11"]);
    expect(tenK.shapeWeeks).toEqual([
      { weekStart: "2026-05-18", volumeTarget: { untrusted: true, text: "32k" }, keySessions: [{ untrusted: true, text: "tempo" }, { untrusted: true, text: "long" }] },
      { weekStart: "2026-05-25", volumeTarget: { untrusted: true, text: "35k" }, keySessions: [{ untrusted: true, text: "5×1" }] },
    ]);
    expect(tenK.next.map((n: Record<string, any>) => [n.date, n.title.text, n.minutes])).toEqual([
      [day(-1), "Tempo", 50],
      [day(-3), "Easy", 40],
      [day(-4), "Jog", 40],
    ]);
    expect(tenK.next[0]).toMatchObject({ day: "Thu 14 May · tomorrow", what: "run, quality" });
    expect(typeof tenK.next[0].id).toBe("string");

    const done = byId.get("cp-done")!;
    expect(done).toMatchObject({ kind: "coach block", status: "completed", coachMayChange: false });
    expect(done.why).toMatch(/its end is past/);

    const watch = byId.get("coros-plan")!;
    expect(watch).toMatchObject({ kind: "watch plan", status: "active", coachMayChange: false, start: day(30), end: "2026-06-20" });
    expect(watch.name).toEqual({ untrusted: true, text: "Watch" });
    expect(watch.why).toMatch(/adjust_plan/);
    expect(watch.next).toHaveLength(3);
    for (const n of watch.next) expect(n.date >= TODAY).toBe(true);

    const programme = plans.find((p) => p.kind === "programme")!;
    expect(programme).toMatchObject({ status: "active", coachMayChange: false, weeklyGoal: 3 });
    expect(programme.name).toEqual({ untrusted: true, text: "Strength block" });
    expect(programme.next.length).toBeGreaterThan(0);
    expect(programme.why).toMatch(/settings/i);
    // The coach's own block comes first: it is the one it may work on.
    expect(plans[0]!.id).toBe("cp-10k");
  });

  it("never shows another athlete's plans", async () => {
    await block(other.userId, { id: "cp-other", name: `${OTHER_SENTINEL} block`, start: day(2), end: day(-20) });
    await session(other.userId, "cp-other", day(-1), { title: `${OTHER_SENTINEL} run` });
    const { res } = await read();
    expect(JSON.stringify(ok(res).data)).not.toContain(OTHER_SENTINEL);
  });

  it("an athlete with no plans: an empty list, said in missing; still one statement", async () => {
    const empty = (await makeTestUser(db, { timezone: "America/Los_Angeles" })).userId;
    const { res, count } = await read(empty);
    const r = ok(res);
    expect(r.data.plans).toEqual([]);
    expect(r.missing).toContain("no plans yet");
    expect(count).toBe(1);
    expect(r.summary).toBe("No plans yet");
    // No lines: nothing to continue.
    expect(r.data).not.toHaveProperty("continueLine");
    expect(JSON.stringify(r)).not.toContain(CONTINUE_LINE);
  });

  it("a live line says once how to continue it — the chip's flow, its last phase still running (training lines §3.7)", async () => {
    // One phase, ending in 12 days: "Plan what comes after my running plan" is offered, and nothing has ended.
    await block(rich.userId, { id: "cp-live", name: "10K build", start: day(30), end: day(-12) });
    const { res, count } = await read();
    expect(count).toBe(1);
    const r = ok(res) as ToolOk & { data: Record<string, any> };
    expect(r.data.lines).toHaveLength(1);
    expect(r.data.plans.find((p: Record<string, any>) => p.id === "cp-live")).toMatchObject({ coachMayChange: true });
    expect(r.data.continueLine).toBe(CONTINUE_LINE);
    expect(JSON.stringify(r).split(CONTINUE_LINE)).toHaveLength(2);
    // Only programmes and watch plans: no lines, nothing to continue.
    const { userId } = await makeTestUser(db, { timezone: "America/Los_Angeles" });
    await db.insert(schema.trainingPlans).values({
      id: "tp-only", userId, sourcePlanId: "src-only", name: "Watch plan", startDate: day(10), endDate: day(-20), status: "active", createdAt: at(day(10)), updatedAt: at(day(10)),
    });
    const watchOnly = ok((await read(userId)).res) as ToolOk & { data: Record<string, any> };
    expect(watchOnly.data.plans).toHaveLength(1);
    expect(watchOnly.data.lines).toEqual([]);
    expect(watchOnly.data).not.toHaveProperty("continueLine");
    expect(watchOnly.data).not.toHaveProperty("extendLine");
  });

  it("refuses a field it doesn't take, naming it", async () => {
    const { res } = await read(rich.userId, { zzz: 1 });
    expect(isToolErr(res)).toBe(true);
    expect((res as ToolErr).why).toContain('"zzz"');
  });

  // REBASED R1.6 (never a plan hidden, DEBUG-tre-cadence §5.2): the last plans are listed in short, not counted away.
  it("past what shortening can fit: the last plans are listed in short (otherPlans), never a list cut mid-way", async () => {
    const long = (s: string) => `${s} ${"with a very long name the watch gave it ".repeat(4)}`.trim();
    for (let n = 0; n < 10; n++) {
      await block(rich.userId, { id: `cp-many-${n}`, name: long(`Block ${n}`), start: day(2), end: "2026-12-31" });
      await db.insert(schema.trainingPlans).values({
        id: `tp-many-${n}`, userId: rich.userId, sourcePlanId: `src-${n}`, name: long(`Watch plan ${n}`), startDate: day(30), endDate: "2026-12-31",
        status: "active", createdAt: at(day(30)), updatedAt: at(day(30)),
      });
      for (let d = 1; d <= 3; d++) {
        await session(rich.userId, `cp-many-${n}`, day(-d), { title: long(`Session ${d}`) });
        await session(rich.userId, `tp-many-${n}`, day(-d), { title: long(`Watch session ${d}`) });
      }
    }
    const { res, count } = await read();
    const r = ok(res) as ToolOk & { data: { plans: Array<Record<string, any>>; otherPlans?: Record<string, unknown[]>; morePlans?: number } };
    expect(count).toBe(1);
    expect(Buffer.byteLength(JSON.stringify({ provenance: r.provenance, missing: r.missing, data: r.data }))).toBeLessThanOrEqual(RESULT_BUDGET_BYTES);
    expect(shortCount(r.data)).toBeGreaterThan(0);
    expect(r.data.morePlans).toBeUndefined();
    // 10 blocks, 10 watch plans, the fixture's programme: every one named, in full or in short.
    expect(r.data.plans.length + shortCount(r.data)).toBe(21);
    // The coach's own running blocks come first: the ones in short are the others.
    expect(r.data.plans[0]!.kind).toBe("coach block");
  });

  it("lists the coach's blocks as training lines with their phases, and the Studio plan read-only — still one statement; an ended phase says how to continue its line", async () => {
    // Three running blocks in a row: the bridge ended yesterday (the hourly sweep hasn't flipped it), the base runs, the
    // build follows with the race. A retired block and a bucket of one-offs are no phase; a lifting block is a line of its own.
    await block(rich.userId, { id: "cp-bridge", name: "Bridge block", start: day(27), end: day(1) });
    await block(rich.userId, { id: "cp-base", name: "Base block", start: TODAY, end: day(-25) });
    await block(rich.userId, { id: "cp-build", name: "Race build", start: day(-26), end: day(-53), race: day(-53) });
    await block(rich.userId, { id: "cp-dropped", name: "Dropped block", status: "retired", start: day(5), end: day(-10) });
    await block(rich.userId, { id: `adhoc-run-${rich.userId.slice(0, 8)}`, name: "Coach one-offs", start: day(30), end: day(-2) });
    await block(rich.userId, { id: "cp-lift", name: "Strength base", discipline: "lift", start: day(10), end: day(-20) });
    // Two Studio plans: only the newest is the athlete's (as the plan list shows it), written to the watch.
    await studio(rich.userId, { id: "studio-old", name: "Old Lift Block", start: "2026-02-02", weeks: 8, createdAt: at(day(110)), pushes: ["verified"] });
    await studio(rich.userId, { id: "studio-new", name: "Full Body Strength", start: "2026-05-04", weeks: 8, createdAt: at(day(12)), pushes: ["verified", "pending"] });
    const { res, count, writes } = await read();
    expect(writes).toEqual([]);
    expect(count).toBe(1);
    const data = ok(res).data as { plans: Array<Record<string, any>>; lines: Array<Record<string, any>> };
    const phase = (id: string, name: string, start: string, end: string, ended: boolean) => ({ id, name: { untrusted: true, text: name }, start, end, ended });
    expect(data.lines).toEqual([
      {
        name: "Running",
        discipline: "run",
        phases: [phase("cp-bridge", "Bridge block", day(27), day(1), true), phase("cp-base", "Base block", TODAY, day(-25), false), phase("cp-build", "Race build", day(-26), day(-53), false)],
        end: day(-53),
        last: "cp-build",
        goalRace: day(-53),
        ...NO_ROW("ask"),
      },
      { name: "Lifting", discipline: "lift", phases: [phase("cp-lift", "Strength base", day(10), day(-20), false)], end: day(-20), last: "cp-lift", goalRace: null, ...NO_ROW("continue") },
    ]);
    // Which phase "Extend my running plan" means while the line is live: its last, said once beside the lines.
    expect((ok(res).data as Record<string, unknown>).extendLine).toBe(EXTEND_LINE);
    // The blocks list keeps its ids.
    const byId = new Map(data.plans.map((p) => [p.id, p]));
    for (const id of ["cp-bridge", "cp-base", "cp-build", "cp-lift"]) expect(byId.get(id), id).toMatchObject({ kind: "coach block" });
    expect(byId.get("cp-base")!.coachMayChange).toBe(true);
    // The bridge ended and its line goes on: its why points at the phase running now, and an extend or a wind-down at
    // the line's last phase — as propose_plan's refusal does — never at continuing the line past its end.
    const bridge = byId.get("cp-bridge")!;
    expect(bridge.coachMayChange).toBe(false);
    expect(bridge.why).toBe(`its end is past (on ${day(1)}); its line goes on in cp-base: change that phase instead. To extend or wind down the line, its last phase is cp-build.`);
    expect(bridge.why).not.toContain(CONTINUE_LINE);
    expect(JSON.stringify(ok(res))).not.toContain("as a new plan");
    // A block the athlete stopped stays stopped.
    expect(byId.get("cp-dropped")).toMatchObject({ coachMayChange: false, why: STOPPED });

    // The Studio plan: the newest, read-only, with the dates the plan list gives it.
    expect(byId.has("studio-old")).toBe(false);
    const lift = byId.get("studio-new")!;
    expect(lift).toMatchObject({ kind: "Studio plan", discipline: "lift", status: "active", start: "2026-05-04", end: "2026-06-28", coachMayChange: false });
    expect(lift.name).toEqual({ untrusted: true, text: "Full Body Strength" });
    expect(lift.why).toMatch(/Studio/);
    expect(lift.why).toMatch(/adjust_plan/);
  });

  it("each block that may not change says what may: a stopped one stays stopped, an ended one in a live line names the phase it goes on in, an ended line is continued", async () => {
    // Stopped mid-way by the athlete (retired), its last day still ahead: never "continue it".
    await block(rich.userId, { id: "cp-stopped", name: "Stopped build", status: "retired", start: day(14), end: day(-14) });
    // A line of two phases that ended last week: a next phase continues it — whichever phase is asked about.
    await block(rich.userId, { id: "cp-spring-1", name: "Spring base", status: "completed", start: day(40), end: day(21), discipline: "mobility" });
    await block(rich.userId, { id: "cp-spring-2", name: "Spring build", status: "completed", start: day(20), end: day(6), discipline: "mobility" });
    // A two-phase line whose first phase ended yesterday: the phase it goes on in is also its last.
    await block(rich.userId, { id: "cp-first", name: "First block", start: day(20), end: day(1), discipline: "lift" });
    await block(rich.userId, { id: "cp-second", name: "Second block", start: TODAY, end: day(-20), discipline: "lift" });
    // Overlapping phases: the line's last phase is the one its end is, not the one that started last.
    await block(rich.userId, { id: "cp-long", name: "Long base", start: day(3), end: day(-40), discipline: "run" });
    await block(rich.userId, { id: "cp-short", name: "Short sharpener", start: day(2), end: day(-12), discipline: "run" });
    // A draft the coach wrote, still ahead: propose_plan takes a change to it, so it is changeable here too.
    await block(rich.userId, { id: "cp-draft", name: "Draft block", status: "draft", start: day(-50), end: day(-70), discipline: "run" });
    const { res, count } = await read();
    expect(count).toBe(1);
    const data = ok(res).data as { plans: Array<Record<string, any>>; lines: Array<Record<string, any>>; continueLine: string; extendLine: string };
    const byId = new Map(data.plans.map((p) => [p.id, p]));
    expect(byId.get("cp-stopped")).toMatchObject({ coachMayChange: false, why: STOPPED });
    for (const id of ["cp-spring-1", "cp-spring-2"]) expect(byId.get(id), id).toMatchObject({ coachMayChange: false, why: `its end is past (completed). ${CONTINUE_LINE}` });
    expect(byId.get("cp-first")).toMatchObject({
      coachMayChange: false,
      why: `its end is past (on ${day(1)}); its line goes on in cp-second, its last phase: change, extend or wind down that phase instead.`,
    });
    expect(byId.get("cp-second")).toMatchObject({ coachMayChange: true });
    expect(byId.get("cp-draft")).toMatchObject({ coachMayChange: true });
    expect(data.lines.map((l) => [l.name, l.phases.map((p: { id: string }) => p.id), l.last])).toEqual([
      ["Mobility", ["cp-spring-1", "cp-spring-2"], "cp-spring-2"],
      ["Lifting", ["cp-first", "cp-second"], "cp-second"],
      ["Running", ["cp-long", "cp-short"], "cp-long"],
      ["Running", ["cp-draft"], "cp-draft"],
    ]);
    // Said once each, beside the lines.
    expect(data.continueLine).toBe(CONTINUE_LINE);
    expect(data.extendLine).toBe(EXTEND_LINE);
    expect(JSON.stringify(data).split(EXTEND_LINE)).toHaveLength(2);
  });

  it("a stopped plan is not offered as continuable: its blocks say it is stopped whatever their own status, its line says so, and no line left to continue means nothing said of continuing", async () => {
    // The plan's row is retired (the athlete stopped it); a block of it still reads completed and another still running.
    await planRow(rich.userId, { id: "pr-stopped", kind: "coach", name: "Zorbex plan", onEnd: "ask" });
    await db.update(schema.programs).set({ status: "retired" }).where(eq(schema.programs.id, "pr-stopped"));
    await block(rich.userId, { id: "cp-s1", name: "Stopped one", status: "completed", start: day(40), end: day(21) });
    await block(rich.userId, { id: "cp-s2", name: "Stopped two", start: day(20), end: day(-12) });
    await db.update(schema.coachPlans).set({ programId: "pr-stopped" }).where(sql`${schema.coachPlans.id} in ('cp-s1', 'cp-s2')`);
    const { res, count } = await read();
    expect(count).toBe(1);
    const data = ok(res).data as { plans: Array<Record<string, any>>; lines: Array<Record<string, any>>; continueLine?: string; extendLine?: string };
    const byId = new Map(data.plans.map((p) => [p.id, p]));
    for (const id of ["cp-s1", "cp-s2"]) expect(byId.get(id), id).toMatchObject({ coachMayChange: false, why: STOPPED });
    expect(data.lines).toHaveLength(1);
    expect(data.lines[0]).toMatchObject({ stopped: true, planId: "pr-stopped" });
    // Nothing on it to continue or extend, so nothing said of either.
    expect(data).not.toHaveProperty("continueLine");
    expect(data).not.toHaveProperty("extendLine");
    expect(JSON.stringify(data)).not.toContain("continuesPlanId");
  });

  it("an archived plan's blocks are stopped too", async () => {
    await planRow(rich.userId, { id: "pr-archived", kind: "coach", onEnd: "ask" });
    await db.update(schema.programs).set({ status: "archived" }).where(eq(schema.programs.id, "pr-archived"));
    await block(rich.userId, { id: "cp-a", name: "Archived one", start: day(20), end: day(-12) });
    await db.update(schema.coachPlans).set({ programId: "pr-archived" }).where(eq(schema.coachPlans.id, "cp-a"));
    const data = ok((await read()).res).data as { plans: Array<Record<string, any>>; lines: Array<Record<string, any>> };
    expect(data.plans.find((p) => p.id === "cp-a")).toMatchObject({ coachMayChange: false, why: STOPPED });
    expect(data.lines[0]).toMatchObject({ stopped: true });
  });

  it("a running plan's line beside a stopped one is still continued, said once, and its own entry doesn't say stopped", async () => {
    await planRow(rich.userId, { id: "pr-stopped", kind: "coach", onEnd: "ask" });
    await db.update(schema.programs).set({ status: "retired" }).where(eq(schema.programs.id, "pr-stopped"));
    await planRow(rich.userId, { id: "pr-live", kind: "coach", disciplines: ["strength"], onEnd: "continue" });
    await block(rich.userId, { id: "cp-s", name: "Stopped one", start: day(20), end: day(-12) });
    await block(rich.userId, { id: "cp-l", name: "Live one", start: day(20), end: day(-12), discipline: "lift" });
    await db.update(schema.coachPlans).set({ programId: "pr-stopped" }).where(eq(schema.coachPlans.id, "cp-s"));
    await db.update(schema.coachPlans).set({ programId: "pr-live" }).where(eq(schema.coachPlans.id, "cp-l"));
    const data = ok((await read()).res).data as { plans: Array<Record<string, any>>; lines: Array<Record<string, any>>; continueLine?: string };
    expect(data.lines.map((l) => [l.planId, l.stopped ?? false])).toEqual(expect.arrayContaining([["pr-stopped", true], ["pr-live", false]]));
    expect(data.continueLine).toBe(CONTINUE_LINE);
    expect(data.plans.find((p) => p.id === "cp-l")).toMatchObject({ coachMayChange: true });
  });

  it("an owner-shaped account (the CPU bench's, step 8): one running line of four phases, its last the taper; the Studio plan; no bucket — one statement, within the budget", async () => {
    const owner = await seedOwnerPlans(db, rich.userId);
    const { res, count } = await read();
    expect(count).toBe(1);
    const r = ok(res) as ToolOk & { data: Record<string, any> };
    expect(r.data.lines.map((l: Record<string, any>) => [l.name, l.phases.map((p: { id: string }) => p.id), l.last, l.goalRace])).toEqual([
      ["Running", owner.phases, owner.phases[3], "2026-07-12"],
    ]);
    const ids = r.data.plans.map((p: { id: string }) => p.id);
    expect(ids).toEqual(expect.arrayContaining([...owner.phases, owner.studioPlanId]));
    expect(ids.some((id: string) => id.startsWith("adhoc-"))).toBe(false);
    expect(r.data.morePlans).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify({ provenance: r.provenance, missing: r.missing, data: r.data }))).toBeLessThanOrEqual(RESULT_BUDGET_BYTES);
  });

  describe("the Studio plan is the plan list's own (GET /api/coach/plans): the same entry, or none", () => {
    afterEach(() => vi.useRealTimers());
    const cases: Array<{ name: string; plans: Array<Parameters<typeof studio>[1]>; listed: string | null; status?: string }> = [
      { name: "written to the watch and running: active", plans: [{ id: "sp-a", name: "Lift A", start: "2026-05-04", weeks: 6, createdAt: at(day(12)), pushes: ["verified"] }], listed: "sp-a", status: "active" },
      { name: "a push still on its way: draft", plans: [{ id: "sp-b", name: "Lift B", start: "2026-05-18", weeks: 4, createdAt: at(day(3)), pushes: ["pending", "failed"] }], listed: "sp-b", status: "draft" },
      { name: "past its last day: completed", plans: [{ id: "sp-c", name: "Lift C", start: "2026-03-02", weeks: 4, createdAt: at(day(80)), pushes: ["verified"] }], listed: "sp-c", status: "completed" },
      { name: "no start in its brief: its creation day's week", plans: [{ id: "sp-d", name: "Lift D", weeks: 3, createdAt: "2026-05-06T10:00:00.000Z", pushes: ["verified"] }], listed: "sp-d", status: "active" },
      { name: "every push deleted: none", plans: [{ id: "sp-e", name: "Lift E", start: "2026-05-04", weeks: 6, createdAt: at(day(12)), pushes: ["deleted", "deleted"] }], listed: null },
      { name: "never pushed: none", plans: [{ id: "sp-f", name: "Lift F", start: "2026-05-04", weeks: 6, createdAt: at(day(12)), pushes: [] }], listed: null },
      { name: "retired by the athlete: none", plans: [{ id: "sp-g", name: "Lift G", start: "2026-05-04", weeks: 6, createdAt: at(day(12)), pushes: ["verified"], retired: true }], listed: null },
      {
        name: "the newest never pushed, an older one on the watch: none (the newest is the athlete's)",
        plans: [
          { id: "sp-h-old", name: "Lift H old", start: "2026-04-06", weeks: 8, createdAt: at(day(40)), pushes: ["verified"] },
          { id: "sp-h-new", name: "Lift H new", start: "2026-05-18", weeks: 8, createdAt: at(day(2)), pushes: [] },
        ],
        listed: null,
      },
      {
        name: "two made at the same moment: the same one in both lists (the later id)",
        plans: [
          { id: "sp-i-a", name: "Lift I a", start: "2026-05-04", weeks: 6, createdAt: at(day(12)), pushes: ["verified"] },
          { id: "sp-i-b", name: "Lift I b", start: "2026-05-11", weeks: 6, createdAt: at(day(12)), pushes: ["verified"] },
        ],
        listed: "sp-i-b",
        status: "active",
      },
    ];
    for (const c of cases) {
      it(c.name, async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(NOW);
        const { userId, prefs } = await makeTestUser(db, { timezone: "America/Los_Angeles" });
        for (const p of c.plans) await studio(userId, p);
        const { res, count } = await read(userId);
        expect(count).toBe(1);
        const shown = ok(res).data.plans.filter((p) => p.kind === "Studio plan");
        const { studioEntries } = await loadNonCoachPlanEntries(db, userId, prefs);
        expect(studioEntries.map((e) => e.id)).toEqual(c.listed ? [c.listed] : []);
        expect(shown.map((p) => ({ id: p.id, name: p.name.text, status: p.status, start: p.start, end: p.end }))).toEqual(
          studioEntries.map((e) => ({ id: e.id, name: e.name, status: e.status, start: e.startDate, end: e.endDate })),
        );
        if (c.status) expect(shown[0]!.status).toBe(c.status);
        for (const p of shown) expect(p.coachMayChange).toBe(false);
      });
    }
  });

  it("the answer fits the budget whatever its names' lengths — the lines and how to continue them counted with the plans", async () => {
    // Ten blocks of one line, sessions with long imported titles: the answer sits at the budget's edge, plans left out
    // and counted. The first block's next session grows 40 characters a read, so some read lands within the
    // continuation's hundred-odd bytes of the budget, either side.
    const long = (s: string) => `${s} ${"with a very long title the watch gave it ".repeat(5)}`.trim();
    for (let n = 0; n < 10; n++) {
      await block(rich.userId, { id: `cp-edge-${n}`, name: `Block ${n} — a long name for the size test`, start: day(2), end: "2026-12-31" });
      for (let d = 1; d <= 3; d++) await session(rich.userId, `cp-edge-${n}`, day(-d), { title: long(`Session ${d}`) });
    }
    const [first] = await db.select({ id: schema.plannedWorkouts.id }).from(schema.plannedWorkouts)
      .where(and(eq(schema.plannedWorkouts.planId, "cp-edge-0"), eq(schema.plannedWorkouts.effectiveDate, day(-1))));
    let dropped = 0;
    for (let k = 0; k < 30; k++) {
      await db.update(schema.plannedWorkouts).set({ title: `${long("Session 1")}${"x".repeat(40 * k)}` }).where(eq(schema.plannedWorkouts.id, first!.id));
      const r = ok((await read()).res) as ToolOk & { data: Record<string, any> };
      expect(r.data.continueLine).toBe(CONTINUE_LINE);
      expect(Buffer.byteLength(JSON.stringify({ provenance: r.provenance, missing: r.missing, data: r.data })), `k=${k}`).toBeLessThanOrEqual(RESULT_BUDGET_BYTES);
      // REBASED R1.6: past the edge, plans go short (otherPlans), never counted away; all eleven named every time.
      expect(r.data.morePlans, `k=${k}`).toBeUndefined();
      expect(r.data.plans.length + shortCount(r.data), `k=${k}`).toBe(11);
      dropped = Math.max(dropped, shortCount(r.data));
    }
    expect(dropped).toBeGreaterThan(0);
  });

  it("many blocks with many weeks still fit the result budget: every block named, its shape weeks shortened and counted", async () => {
    const mondays = Array.from({ length: 30 }, (_, k) => new Date(Date.UTC(2026, 4, 18 + 7 * k)).toISOString().slice(0, 10));
    for (let n = 0; n < 8; n++) {
      await block(rich.userId, {
        id: `cp-big-${n}`, name: `Block ${n} with a long name for the size test`, start: day(2), end: "2026-12-31",
        weeks: mondays.map((weekStart) => ({ weekStart, state: "shape" as const, volumeTarget: "about 40 km of easy running", keySessions: ["a long run of two hours", "a tempo of forty minutes", "strides"] })),
      });
      for (let d = 1; d <= 4; d++) await session(rich.userId, `cp-big-${n}`, day(-d), { title: `Session ${d} of block ${n}` });
    }
    const { res, count } = await read();
    const r = ok(res);
    expect(count).toBe(1);
    expect(Buffer.byteLength(JSON.stringify({ provenance: r.provenance, missing: r.missing, data: r.data }))).toBeLessThanOrEqual(RESULT_BUDGET_BYTES);
    // Every plan is named, in full or (REBASED R1.6) in short — the fixture's own beside the eight; each next session now
    // carries its `revisable`, so the room is a plan tighter; each one shown keeps its first shape week.
    const shown = r.data.plans.filter((p) => String(p.id).startsWith("cp-big-"));
    const named = r.data.plans.length + shortCount(r.data);
    expect((r.data as { morePlans?: number }).morePlans).toBeUndefined();
    expect(named).toBe(9);
    // REBASED R1.6: a plan in short takes the room a count didn't, so one block fewer is shown in full.
    expect(shown.length).toBeGreaterThanOrEqual(5);
    for (const big of shown) {
      expect(big.shapeWeeks.length + big.moreShapeWeeks).toBe(30);
      if (big.shapeWeeks.length > 0) expect(big.shapeWeeks[0].weekStart).toBe("2026-05-18");
      expect(big.next.length).toBeGreaterThanOrEqual(1);
    }
  });
});
