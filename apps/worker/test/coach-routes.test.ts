/**
 * Coach HTTP surface (Plan A Tasks A7+A9): state read with inline expiry
 * sweep, one-tap approve/decline with 409s on anything stale, memory CRUD
 * honored by the next dossier, question answers becoming memory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { schema } from "@rg/database";
import { addDays, newId, nowInstant, startOfIsoWeek, todayInZone, type UserPreferences } from "@rg/domain";
import type { Env } from "../src/env.js";
import type { Db } from "../src/services/db.js";
import { coachRoutes, sweepUserProposals } from "../src/routes/coach.js";
import { buildDossier } from "../src/services/coach-context.js";
import { savePreferences } from "../src/services/calendar-sync.js";
import { loadNonCoachPlanEntries } from "../src/services/coach-plans.js";
import { createSession, SESSION_COOKIE } from "../src/auth/sessions.js";
import { cloneTestDb, makeTestDb, makeTestUser, mountRoutes } from "./helpers.js";

function makeEnv(): Env {
  return {
    DB: {} as unknown as Env["DB"],
    ASSETS: {} as unknown as Env["ASSETS"],
    APP_URL: "https://app.test",
    FIXTURE_MODE: "0",
    AI_DEFAULT_ENABLED: "1",
    SESSION_SECRET: "s",
    TOKEN_ENCRYPTION_KEY: "k",
    ALLOWED_GOOGLE_EMAIL: "runner@example.com",
    GOOGLE_CLIENT_ID: "c",
    GOOGLE_CLIENT_SECRET: "c",
    AI_GATEWAY_API_KEY: "test-key",
    // The thread coach's engine, which these pin, runs only with its switch on (§8 §6; thread-coach-switch.test.ts).
    THREAD_COACH: "1",
  } as Env;
}

let db: Db;
let userId: string;
let prefs: UserPreferences;
let cookie: string;

function client() {
  const app = mountRoutes(db, "/api/coach", coachRoutes);
  return {
    get: (path: string) => app.request(path, { headers: { Cookie: cookie } }, makeEnv()),
    post: (path: string, body?: unknown) =>
      app.request(
        path,
        {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        makeEnv(),
      ),
    del: (path: string) =>
      app.request(path, { method: "DELETE", headers: { Cookie: cookie } }, makeEnv()),
  };
}

/** `GET /plans` statements before training lines, measured on three blocks and no buckets. */
const BEFORE_STATEMENTS = 5;

const RESTRAINT = JSON.stringify({ briefing: null, proposals: [], question: null, memoryOps: [] });

beforeEach(async () => {
  db = makeTestDb();
  ({ userId, prefs } = await makeTestUser(db));
  const token = await createSession(db, userId);
  cookie = `${SESSION_COOKIE}=${token}`;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function seedProposal(id: string, expiresAt: string, status = "pending") {
  await db.insert(schema.coachProposals).values({
    id,
    userId,
    title: "Ease tomorrow",
    evidence: "slept 5h",
    rationale: "r",
    flags: [],
    ops: [{ kind: "skip", workoutId: "w1", reason: "rest" }],
    status,
    createdAt: nowInstant(),
    expiresAt,
  });
}

describe("coach routes", () => {
  it("state returns thread, tray, question, memory count — and sweeps expired proposals inline", async () => {
    const today = todayInZone(prefs.timezone);
    await seedProposal("p-live", addDays(today, 1));
    await seedProposal("p-stale", addDays(today, -1));
    const res = await client().get("/api/coach/state");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      pendingProposals: Array<{ id: string }>;
      wakeAdvised: boolean;
      messages: Array<{ role: string; body: string }>;
    };
    expect(body.pendingProposals.map((p) => p.id)).toEqual(["p-live"]);
    expect(body.wakeAdvised).toBe(true); // no coach message yet → stale briefing
    expect(body.messages.some((m) => m.role === "receipt" && m.body.includes("Out of date — its moment is past"))).toBe(true);
    const [stale] = await db
      .select()
      .from(schema.coachProposals)
      .where(eq(schema.coachProposals.id, "p-stale"));
    expect(stale!.status).toBe("expired");
  });

  it("audit C4/C14: a recent wake failure backs wakeAdvised off (not true forever)", async () => {
    // A recent failure receipt (as coach-wake.ts writes on a gateway error)
    // means "already tried" — with no open trigger, wakeAdvised should be
    // false, not true on every single visit while the LLM is down.
    await db.insert(schema.coachMessages).values({
      id: newId(),
      userId,
      role: "receipt",
      body: "The coach couldn't think just now — try again in a moment.",
      refs: { wakeFailure: true },
      at: nowInstant(),
    });
    const body = (await (await client().get("/api/coach/state")).json()) as { wakeAdvised: boolean };
    expect(body.wakeAdvised).toBe(false);
  });

  it("audit C4/C14: wakeAdvised clears back to true once a failure ages past the backoff window", async () => {
    await db.insert(schema.coachMessages).values({
      id: newId(),
      userId,
      role: "receipt",
      body: "The coach couldn't think just now — try again in a moment.",
      refs: { wakeFailure: true },
      at: new Date(Date.now() - 40 * 60_000).toISOString(), // > 30-min backoff
    });
    const body = (await (await client().get("/api/coach/state")).json()) as { wakeAdvised: boolean };
    expect(body.wakeAdvised).toBe(true);
  });

  it("approve applies ops, writes the receipt, and 409s a second tap", async () => {
    const today = todayInZone(prefs.timezone);
    await db.insert(schema.plannedWorkouts).values({
      id: "w1",
      userId,
      planId: "p",
      sourceWorkoutId: "4738:w1",
      title: "Tempo",
      category: "quality",
      sport: "run",
      originalPlanDate: addDays(today, 1),
      lastVerifiedCorosDate: addDays(today, 1),
      effectiveDate: addDays(today, 1),
      effectiveTime: "07:00",
      completionState: "scheduled",
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 3600,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    await seedProposal("p1", addDays(today, 1));
    const first = await client().post("/api/coach/proposals/p1/approve");
    expect(first.status).toBe(200);
    const [w] = await db.select().from(schema.plannedWorkouts).where(eq(schema.plannedWorkouts.id, "w1"));
    expect(w!.completionState).toBe("skipped");
    const msgs = await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId));
    expect(msgs.some((m) => m.role === "receipt" && m.body.startsWith("✓ approved"))).toBe(true);

    const second = await client().post("/api/coach/proposals/p1/approve");
    expect(second.status).toBe(409);
  });

  it("approve refuses a proposal whose moment has passed, even from a page that still shows it pending", async () => {
    // The expiry sweep runs on state reads and the hourly job, so a pending
    // row can outlive its `expiresAt` by up to an hour — and a stale page can
    // tap approve on it after midnight (audit 1, coach finding 2).
    const today = todayInZone(prefs.timezone);
    const yesterday = addDays(today, -1);
    await db.insert(schema.plannedWorkouts).values({
      id: "w1",
      userId,
      planId: "p",
      sourceWorkoutId: "4738:w1",
      title: "Tempo",
      category: "quality",
      sport: "run",
      originalPlanDate: today,
      lastVerifiedCorosDate: today,
      effectiveDate: today,
      effectiveTime: "07:00",
      completionState: "scheduled",
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 3600,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    await seedProposal("p-old", yesterday);

    const res = await client().post("/api/coach/proposals/p-old/approve");

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "not_pending", status: "expired" });
    const [w] = await db.select().from(schema.plannedWorkouts).where(eq(schema.plannedWorkouts.id, "w1"));
    expect(w!.completionState).toBe("scheduled");
    const [p] = await db.select().from(schema.coachProposals).where(eq(schema.coachProposals.id, "p-old"));
    expect(p!.status).toBe("expired");
    const msgs = await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId));
    expect(msgs.map((m) => m.body)).toEqual(["Out of date — its moment is past: Ease tomorrow"]);
  });

  it("the approve receipt says when an op did nothing — no success for a plan that isn't there", async () => {
    // The proposal was written when the plan existed; by the time the athlete
    // taps, the row is gone. Approving is still the right thing to do (the
    // other ops in a proposal may be fine), but the receipt must not claim a
    // retirement that did not happen.
    const today = todayInZone(prefs.timezone);
    await db.insert(schema.coachProposals).values({
      id: "p-ghost",
      userId,
      title: "Retire the autumn block",
      evidence: "e",
      rationale: "r",
      flags: [],
      ops: [{ kind: "retirePlan", planId: "cp-gone" }],
      status: "pending",
      createdAt: nowInstant(),
      expiresAt: addDays(today, 1),
    });
    const res = await client().post("/api/coach/proposals/p-ghost/approve");
    expect(res.status).toBe(200);
    const applied = (await res.json()) as { applied: { missed: string[] } };
    // A plan's op is applied in chunks now (§8 §4): its refusal is the chunk's sentence, said inside the line.
    expect(applied.applied.missed).toEqual(["that plan isn't there any more, so nothing was retired"]);
    const msgs = await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId));
    const receipt = msgs.find((m) => m.role === "receipt" && m.body.includes("Retire the autumn block"));
    expect(receipt?.body).toContain("isn't there any more");
  });

  it("decline retires the proposal without touching the plan", async () => {
    const today = todayInZone(prefs.timezone);
    await seedProposal("p1", addDays(today, 1));
    const res = await client().post("/api/coach/proposals/p1/decline");
    expect(res.status).toBe(200);
    const [p] = await db.select().from(schema.coachProposals).where(eq(schema.coachProposals.id, "p1"));
    expect(p!.status).toBe("declined");
  });

  it("memory CRUD: deletion is honored by the next dossier", async () => {
    await db.insert(schema.coachMemory).values({
      id: "m1",
      userId,
      kind: "fact",
      body: "Prefers mornings",
      provenance: { source: "message", at: nowInstant() },
      learnedAt: nowInstant(),
      active: true,
    });
    const list = await client().get("/api/coach/memory");
    expect(((await list.json()) as { memory: unknown[] }).memory).toHaveLength(1);

    const del = await client().del("/api/coach/memory/m1");
    expect(del.status).toBe(200);
    const after = await client().get("/api/coach/memory");
    expect(((await after.json()) as { memory: unknown[] }).memory).toHaveLength(0);
    const dossier = await buildDossier(db, userId, prefs, todayInZone(prefs.timezone));
    expect(dossier.text).not.toContain("Prefers mornings");
  });

  it("answering a question writes memory, closes it, and wakes the coach", async () => {
    vi.stubGlobal(
      "fetch",
      (async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: RESTRAINT }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    );
    await db.insert(schema.coachQuestions).values({
      id: "q1",
      userId,
      body: "Finish strong or chase a time?",
      chips: ["Finish strong", "Sub 1:45"],
      askedAt: nowInstant(),
    });
    const res = await client().post("/api/coach/questions/q1/answer", { answer: "Sub 1:45" });
    expect(res.status).toBe(200);
    const [q] = await db.select().from(schema.coachQuestions).where(eq(schema.coachQuestions.id, "q1"));
    expect(q!.answeredAt).not.toBeNull();
    const mem = await db
      .select()
      .from(schema.coachMemory)
      .where(and(eq(schema.coachMemory.userId, userId), eq(schema.coachMemory.active, true)));
    expect(mem.some((m) => m.body.includes("Sub 1:45"))).toBe(true);
    // The user's answer rode a wake as a message.
    const msgs = await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId));
    expect(msgs.some((m) => m.role === "user" && m.body === "Sub 1:45")).toBe(true);
  });

  it("message rejects junk and plans list/rename/retire round-trip", async () => {
    expect((await client().post("/api/coach/message", {})).status).toBe(400);

    await db.insert(schema.coachPlans).values({
      id: "cp1",
      userId,
      discipline: "run",
      name: "Fall Half",
      status: "active",
      startDate: "2026-08-01",
      endDate: "2026-10-11",
      stampPrefix: "Fall Half",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    const rename = await client().post("/api/coach/plans/cp1/rename", { name: "Autumn Half" });
    expect(rename.status).toBe(200);
    const retire = await client().post("/api/coach/plans/cp1/retire");
    expect(retire.status).toBe(200);
    const plans = (await (await client().get("/api/coach/plans")).json()) as {
      plans: Array<{ name: string; status: string }>;
    };
    expect(plans.plans[0]).toMatchObject({ name: "Autumn Half", status: "retired" });
  });

  describe("a rename and the plan a block belongs to", () => {
    const block = (id: string, programId: string | null, owner = userId, status = "active") =>
      db.insert(schema.coachPlans).values({ id, userId: owner, discipline: "run", name: `Block ${id}`, status, startDate: "2026-11-02", endDate: "2026-11-29", stampPrefix: id, programId, createdAt: nowInstant(), updatedAt: nowInstant() });
    const plan = (id: string, name: string, owner = userId) =>
      db.insert(schema.programs).values({ id, userId: owner, kind: "coach", name, status: "active", disciplines: ["run"], startDate: null, endDate: null, raceDate: null, source: null, config: {}, onEnd: "ask", createdAt: nowInstant(), updatedAt: nowInstant(), archivedAt: null });
    const nameOf = async (id: string) => (await db.select({ name: schema.programs.name }).from(schema.programs).where(eq(schema.programs.id, id)))[0]!.name;

    it("a plan of that one block goes by its name, and the list reads the plan's: it follows", async () => {
      await plan("p-one", "Block solo");
      await block("solo", "p-one");
      expect((await client().post("/api/coach/plans/solo/rename", { name: "Autumn Half" })).status).toBe(200);
      expect(await nameOf("p-one")).toBe("Autumn Half");
    });

    it("a plan of several keeps its own: it's named for the line, not a phase of it", async () => {
      await plan("p-two", "Running");
      await block("a", "p-two");
      await block("b", "p-two");
      await client().post("/api/coach/plans/a/rename", { name: "Base again" });
      expect(await nameOf("p-two")).toBe("Running");
    });

    it("a retired sibling is no block of it, as the list has it: a one-phase line, and the rename follows", async () => {
      await plan("p-left", "Running");
      await block("gone", "p-left", userId, "retired");
      await block("live", "p-left");
      await client().post("/api/coach/plans/live/rename", { name: "Autumn Half" });
      expect(await nameOf("p-left")).toBe("Autumn Half");
    });

    it("the retired block's own rename doesn't name the plan its live sibling goes by", async () => {
      await plan("p-kept", "Kept");
      await block("old", "p-kept", userId, "retired");
      await block("now", "p-kept");
      await client().post("/api/coach/plans/old/rename", { name: "Old name" });
      expect(await nameOf("p-kept")).toBe("Kept");
    });

    it("the two writes land together: a failure in the plan's leaves the block as it was", async () => {
      await plan("p-whole", "Block whole");
      await block("whole", "p-whole");
      const clone = cloneTestDb(db, {
        onStatement: (s) => {
          if (/^update "programs"/.test(s)) throw new Error("the plan's write failed");
        },
      });
      const res = await mountRoutes(clone, "/api/coach", coachRoutes).request("/api/coach/plans/whole/rename", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Half way" }) }, makeEnv());
      expect(res.status).toBe(500);
      const [left] = await clone.select({ name: schema.coachPlans.name }).from(schema.coachPlans).where(eq(schema.coachPlans.id, "whole"));
      expect(left!.name).toBe("Block whole");
    });

    it("no plan yet: nothing else changes, not even a plan with the same blocks' count", async () => {
      await plan("p-other", "Untouched");
      await block("other", "p-other");
      await block("free", null);
      await client().post("/api/coach/plans/free/rename", { name: "Named" });
      expect(await nameOf("p-other")).toBe("Untouched");
    });

    it("another account's block renames nothing of theirs, nor of this account's", async () => {
      const { userId: stranger } = await makeTestUser(db);
      await plan("p-theirs", "Theirs", stranger);
      await block("theirs", "p-theirs", stranger);
      await client().post("/api/coach/plans/theirs/rename", { name: "Mine now" });
      expect(await nameOf("p-theirs")).toBe("Theirs");
    });
  });

  it("a line's Stop writes one receipt: its phases before the last none (`stop=more`), its last \"Plan stopped\" (`stop=last`); a Retire its own", async () => {
    // Running phases, by the account's own today (a Stop never retires one that has ended, B2): three weeks in, a week left.
    const today = todayInZone(prefs.timezone);
    for (const id of ["ln1", "ln2", "ln3", "solo"]) {
      await db.insert(schema.coachPlans).values({
        id, userId, discipline: "run", name: `Block ${id}`, status: "active", startDate: addDays(today, -21), endDate: addDays(today, 6), stampPrefix: id,
        createdAt: nowInstant(), updatedAt: nowInstant(),
      });
    }
    const receipts = async () =>
      (await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId))).filter((m) => m.role === "receipt").map((m) => m.body);
    expect((await client().post("/api/coach/plans/ln1/retire?stop=more")).status).toBe(200);
    expect((await client().post("/api/coach/plans/ln2/retire?stop=more")).status).toBe(200);
    expect(await receipts()).toEqual([]);
    expect((await client().post("/api/coach/plans/ln3/retire?stop=last")).status).toBe(200);
    expect(await receipts()).toEqual(["Stopped the plan — completed history stays."]);
    expect((await client().post("/api/coach/plans/solo/retire")).status).toBe(200);
    expect((await receipts()).sort()).toEqual(["Retired the plan — completed history stays.", "Stopped the plan — completed history stays."]);
    const statuses = await db.select({ id: schema.coachPlans.id, status: schema.coachPlans.status }).from(schema.coachPlans).where(eq(schema.coachPlans.userId, userId));
    expect(statuses.every((p) => p.status === "retired")).toBe(true);
  });

  it("a Stop sent with yesterday's today leaves a phase that has ended as it was: never retired, so it stays in Past plans with its credit (B2)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Noon on Nov 10 in the athlete's zone: the base block ended yesterday, the race build is today's.
      vi.setSystemTime(new Date("2026-11-10T20:00:00Z"));
      cookie = `${SESSION_COOKIE}=${await createSession(db, userId)}`;
      expect(todayInZone(prefs.timezone)).toBe("2026-11-10");
      for (const [id, startDate, endDate] of [["base", "2026-10-12", "2026-11-09"], ["build", "2026-11-10", "2026-12-06"], ["solo", "2026-10-12", "2026-11-09"]] as const) {
        await db.insert(schema.coachPlans).values({
          id, userId, discipline: "run", name: `Block ${id}`, status: "active", startDate, endDate, stampPrefix: id, createdAt: nowInstant(), updatedAt: nowInstant(),
        });
      }
      // The page, open since yesterday, still counts the base block as running and stops it first.
      const stale = await client().post("/api/coach/plans/base/retire?stop=more");
      expect(stale.status).toBe(200);
      expect(await stale.json()).toMatchObject({ ok: true });
      expect((await client().post("/api/coach/plans/build/retire?stop=last")).status).toBe(200);
      // A plan's own Retire (no Stop) is as it was: it retires what it is asked to.
      expect((await client().post("/api/coach/plans/solo/retire")).status).toBe(200);
      const status = new Map(
        (await db.select({ id: schema.coachPlans.id, status: schema.coachPlans.status }).from(schema.coachPlans).where(eq(schema.coachPlans.userId, userId))).map((p) => [p.id, p.status]),
      );
      expect(Object.fromEntries(status)).toEqual({ base: "active", build: "retired", solo: "retired" });
      const receipts = (await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId))).filter((m) => m.role === "receipt").map((m) => m.body);
      expect(receipts.sort()).toEqual(["Retired the plan — completed history stays.", "Stopped the plan — completed history stays."]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retiring a plan that isn't there is a 404, not a receipt saying it was retired", async () => {
    // The last silent failure in the coach pipeline (2026-08-17): `retirePlan`
    // against a missing `coach_plans` row did nothing, threw nothing, and the
    // caller wrote "Plan retired" regardless.
    const before = await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId));
    const gone = await client().post("/api/coach/plans/cp-does-not-exist/retire");
    expect(gone.status).toBe(404);
    const after = await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId));
    expect(after.length).toBe(before.length);
    expect(after.some((m) => m.body.includes("Retired the plan"))).toBe(false);
  });
});

describe("GET /plans — studio union (user-nits fix; Stage 2: the old generator's plans are never stuck)", () => {
  /** A studio plan whose brief runs `weeks` weeks from `start` (a Monday). */
  async function seedStudio(id: string, start: string, weeks: number, createdAt: string, name = "Full Body Strength") {
    await db.insert(schema.studioPlans).values({
      id,
      userId,
      brief: { startDate: start, durationWeeks: weeks },
      // Enough of a lifting plan for the detail to read: its brief, and its weeks (no sessions in them).
      plan: { name, brief: { startDate: start, durationWeeks: weeks }, weeks: Array.from({ length: weeks }, () => ({ sessions: [] })) },
      version: 1,
      createdAt,
      updatedAt: createdAt,
    });
  }
  async function seedPush(planId: string, status: string, happenDay: string, title = `${happenDay} — Lift`) {
    await db.insert(schema.studioPlanPushes).values({
      id: newId(),
      planId,
      planVersion: 1,
      happenDay,
      sessionTitle: title,
      status,
      updatedAt: nowInstant(),
    });
  }
  const studioRows = async () =>
    ((await (await client().get("/api/coach/plans")).json()) as {
      plans: Array<{ id: string; name: string; status: string; source?: string; startDate: string; endDate: string }>;
    }).plans.filter((p) => p.source === "studio");

  it("lists only the newest studio plan, with push-derived status", async () => {
    const today = todayInZone(prefs.timezone);
    const monday = startOfIsoWeek(today);
    // Two studio plans: the older one is superseded and must not appear, pushed or not.
    await seedStudio("sp-old", addDays(monday, -14), 8, "2026-07-01T00:00:00.000Z", "Old Lift Block");
    await seedPush("sp-old", "verified", addDays(monday, -14));
    await seedStudio("sp-new", monday, 8, "2026-08-01T00:00:00.000Z");
    // A push still on its way: on (or about to be on) the watch, not yet confirmed there — a draft.
    await seedPush("sp-new", "pending", addDays(monday, 7));
    let rows = await studioRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "sp-new", name: "Full Body Strength", status: "draft" });

    // A verified push flips it to active ("written to COROS").
    await seedPush("sp-new", "verified", monday);
    rows = await studioRows();
    expect(rows[0]).toMatchObject({ id: "sp-new", status: "active" });
  });

  it("a draft the generator never pushed is not listed — the lifting intake card shows instead", async () => {
    const monday = startOfIsoWeek(todayInZone(prefs.timezone));
    await seedStudio("sp-draft", monday, 8, "2026-08-01T00:00:00.000Z");
    expect(await studioRows()).toEqual([]);
    // Every push deleted (a retire, or a replace, that ran to the end): nothing of it is on the watch either.
    await seedPush("sp-draft", "deleted", monday);
    expect(await studioRows()).toEqual([]);
  });

  it("a pushed plan past its last day reads as completed, not active forever", async () => {
    const monday = startOfIsoWeek(todayInZone(prefs.timezone));
    // Four weeks ending the Sunday before this week.
    await seedStudio("sp-over", addDays(monday, -28), 4, "2026-08-01T00:00:00.000Z");
    await seedPush("sp-over", "verified", addDays(monday, -28));
    const rows = await studioRows();
    expect(rows[0]).toMatchObject({ id: "sp-over", status: "completed", endDate: addDays(monday, -1) });
    const detail = (await (await client().get("/api/coach/plans/sp-over/detail")).json()) as { plan: { status: string } };
    expect(detail.plan.status).toBe("completed");
  });

  it("a retired plan leaves the list; its detail says retired", async () => {
    const monday = startOfIsoWeek(todayInZone(prefs.timezone));
    await seedStudio("sp-ret", monday, 8, "2026-08-01T00:00:00.000Z");
    await seedPush("sp-ret", "verified", monday);
    await db.insert(schema.auditEvents).values({
      id: newId(),
      userId,
      kind: "studio_plan_retired",
      detail: { studioPlanId: "sp-ret" },
      createdAt: nowInstant(),
    });
    expect(await studioRows()).toEqual([]);
    const detail = (await (await client().get("/api/coach/plans/sp-ret/detail")).json()) as { plan: { status: string } };
    expect(detail.plan.status).toBe("retired");
  });

  it("studio dates come from the BRIEF, not createdAt (audit finding 6: 'wk 1/1 ends Aug 3')", async () => {
    await seedStudio("sp-brief", "2026-08-17", 16, "2026-08-03T00:00:00.000Z", "16-Week Posterior Chain");
    await seedPush("sp-brief", "verified", "2026-08-17");
    const row = (await studioRows()).find((p) => p.id === "sp-brief")!;
    expect(row.startDate).toBe("2026-08-17");
    expect(row.endDate).toBe("2026-12-06"); // Mon 08-17 + 16*7 - 1
  });

  it("an active COROS training plan with live workouts surfaces as a read-only run card (audit finding 6)", async () => {
    const today = todayInZone("America/Los_Angeles");
    await db.insert(schema.trainingPlans).values({
      id: "tp-10k",
      userId,
      provider: "coros",
      sourcePlanId: "4738",
      name: "10K Training Plan",
      startDate: addDays(today, -21),
      endDate: addDays(today, 42),
      status: "active",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    await db.insert(schema.plannedWorkouts).values({
      id: "wo-live",
      userId,
      planId: "tp-10k",
      sourceWorkoutId: "4738:1",
      title: "Long Run",
      category: "long",
      sport: "run",
      originalPlanDate: addDays(today, 3),
      lastVerifiedCorosDate: addDays(today, 3),
      effectiveDate: addDays(today, 3),
      effectiveTime: "07:00",
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 3600,
      completionState: "scheduled",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    const res = (await (await client().get("/api/coach/plans")).json()) as {
      plans: Array<{ id: string; discipline: string; source?: string; name: string }>;
    };
    const coros = res.plans.find((p) => p.source === "coros")!;
    expect(coros).toMatchObject({ id: "tp-10k", discipline: "run", name: "10K Training Plan" });

    // A strength-majority container (the studio's home) must NOT masquerade
    // as a run plan, even when it owns a stray future run.
    await db.insert(schema.trainingPlans).values({
      id: "tp-s4557",
      userId,
      provider: "coros",
      sourcePlanId: "9001",
      name: "S4557",
      startDate: null,
      endDate: null,
      status: "active",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    for (let i = 0; i < 3; i++) {
      await db.insert(schema.plannedWorkouts).values({
        id: `wo-s${i}`,
        userId,
        planId: "tp-s4557",
        sourceWorkoutId: `9001:${i}`,
        title: `W1 Lift ${i}`,
        category: "strength",
        sport: "strength",
        originalPlanDate: addDays(today, 4 + i),
        lastVerifiedCorosDate: addDays(today, 4 + i),
        effectiveDate: addDays(today, 4 + i),
        effectiveTime: "07:00",
        sourceContentFingerprint: "fp",
        calendarBlockDurationSeconds: 3600,
        completionState: "scheduled",
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
      });
    }
    await db.insert(schema.plannedWorkouts).values({
      id: "wo-s-run",
      userId,
      planId: "tp-s4557",
      sourceWorkoutId: "9001:99",
      title: "Stray Run",
      category: "easy",
      sport: "run",
      originalPlanDate: addDays(today, 5),
      lastVerifiedCorosDate: addDays(today, 5),
      effectiveDate: addDays(today, 5),
      effectiveTime: "07:00",
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 3600,
      completionState: "scheduled",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    const withStrength = (await (await client().get("/api/coach/plans")).json()) as typeof res;
    expect(withStrength.plans.filter((p) => p.source === "coros").map((p) => p.id)).toEqual(["tp-10k"]);

    // Archived-only plans stay off the shelf.
    await db
      .update(schema.plannedWorkouts)
      .set({ archivedAt: nowInstant() })
      .where(eq(schema.plannedWorkouts.id, "wo-live"));
    const after = (await (await client().get("/api/coach/plans")).json()) as typeof res;
    expect(after.plans.find((p) => p.source === "coros")).toBeUndefined();
  });
});

describe("analyze — read-through on the ledger (2026-08-11 rework §2)", () => {
  const GOOD_READ = JSON.stringify({
    glance: "Steady 9:40s; HR drifted late — fueling.",
    body: "Nice steady effort with honest pacing.",
    flags: ["hr_drift"],
  });

  function stubLlm(delayMs = 0): { calls: () => number } {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      (async () => {
        calls += 1;
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: GOOD_READ }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    );
    return { calls: () => calls };
  }

  async function seedAct(): Promise<string> {
    const id = newId();
    await db.insert(schema.activities).values({
      id,
      userId,
      startTime: `${todayInZone(prefs.timezone)}T12:00:00Z`,
      startTimeLocal: `${todayInZone(prefs.timezone)}T05:00:00`,
      sport: "run",
      durationSeconds: 3600,
      trainingLoad: 90,
      title: "Morning Run",
      sourceMergeConfidence: 1,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    return id;
  }

  it("first call generates; second serves the ledger (cached, no new call)", async () => {
    const llm = stubLlm();
    const actId = await seedAct();
    const first = await client().post(`/api/coach/analyze/${actId}`, {});
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { read: { glance: string; body: string; flags: string[] }; cached: boolean };
    expect(firstBody.cached).toBe(false);
    expect(firstBody.read.glance).toContain("HR drifted");
    expect(llm.calls()).toBe(1);

    const second = await client().post(`/api/coach/analyze/${actId}`, {});
    expect(second.status).toBe(200);
    expect(((await second.json()) as { cached: boolean }).cached).toBe(true);
    expect(llm.calls()).toBe(1);
  });

  it("EXACTLY-ONCE: concurrent analyze calls share one LLM call", async () => {
    const llm = stubLlm(40);
    const actId = await seedAct();
    const [a, b] = await Promise.all([
      client().post(`/api/coach/analyze/${actId}`, {}),
      client().post(`/api/coach/analyze/${actId}`, {}),
    ]);
    expect(llm.calls()).toBe(1);
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([200, 202]).toContain(statuses[1]);
  });

  it("honors the aiEnabled kill switch the old path skipped", async () => {
    stubLlm();
    const actId = await seedAct();
    await db
      .update(schema.userPreferences)
      .set({ prefs: { ...prefs, aiEnabled: false } })
      .where(eq(schema.userPreferences.userId, userId));
    const res = await client().post(`/api/coach/analyze/${actId}`, {});
    expect(res.status).toBe(503);
  });

  it("404s an unknown activity", async () => {
    stubLlm();
    const res = await client().post(`/api/coach/analyze/nope`, {});
    expect(res.status).toBe(404);
  });
});

describe("a container of loose sessions is not a training block", () => {
  /** The exact two rows production has (2026-08-17), both minted by
   * `ensureAdhocPlan` with startDate === endDate. */
  async function seedProdBuckets(): Promise<void> {
    await db.insert(schema.coachPlans).values([
      {
        id: "adhoc-lift-deadbeef",
        userId,
        discipline: "lift",
        name: "Coach one-offs",
        status: "active",
        startDate: "2026-08-17",
        endDate: "2026-08-17",
        stampPrefix: "Coach one-offs",
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
      },
      {
        id: "adhoc-mobility-deadbeef",
        userId,
        discipline: "mobility",
        name: "Coach one-offs",
        status: "active",
        startDate: "2026-08-18",
        endDate: "2026-08-18",
        stampPrefix: "Coach one-offs",
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
      },
    ]);
  }

  async function seedHeld(planId: string, date: string, state = "scheduled"): Promise<void> {
    await db.insert(schema.plannedWorkouts).values({
      id: newId(),
      userId,
      planId,
      sourceWorkoutId: `${planId}:${date}`,
      title: "Ski legs",
      category: "strength",
      sport: "strength",
      originalPlanDate: date,
      lastVerifiedCorosDate: "",
      effectiveDate: date,
      effectiveTime: "18:00",
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 2700,
      completionState: state as never,
      resolutionDate: state === "completed" ? date : null,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
  }

  it("answers no `adhoc-` row: the buckets are not plans of the plans read", async () => {
    await seedProdBuckets();
    await seedHeld("adhoc-lift-deadbeef", "2026-08-18");
    await db.insert(schema.coachPlans).values({
      id: "blk",
      userId,
      discipline: "run",
      name: "Post-10K block",
      status: "active",
      startDate: "2026-08-03",
      endDate: "2026-08-30",
      stampPrefix: "P10K",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    const body = (await (await client().get("/api/coach/plans")).json()) as {
      plans: Array<{ id: string }>;
      lines: Array<{ phases: Array<{ id: string }> }>;
    };
    expect(body.plans.map((p) => p.id)).toEqual(["blk"]);
    expect(body.plans.some((p) => p.id.startsWith("adhoc-"))).toBe(false);
    expect(body.lines.flatMap((l) => l.phases.map((p) => p.id))).toEqual(["blk"]);
  });

  it("a real block is still a block", async () => {
    await db.insert(schema.coachPlans).values({
      id: "blk",
      userId,
      discipline: "run",
      name: "Post-10K block",
      status: "active",
      startDate: "2026-08-03",
      endDate: "2026-08-30",
      stampPrefix: "P10K",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    const body = (await (await client().get("/api/coach/plans")).json()) as {
      plans: Array<{ id: string; kind?: string; holds?: unknown }>;
    };
    const blk = body.plans.find((p) => p.id === "blk")!;
    expect(blk.kind).toBe("block");
    expect(blk.holds).toBeUndefined();
  });

  it("never 'completes': the hourly sweep leaves it active and writes no block receipt", async () => {
    await seedProdBuckets();
    await seedHeld("adhoc-lift-deadbeef", "2026-08-17", "completed");
    await db.insert(schema.coachPlans).values({
      id: "blk",
      userId,
      discipline: "run",
      name: "Post-10K block",
      status: "active",
      startDate: "2026-06-01",
      endDate: "2026-06-28",
      stampPrefix: "P10K",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    await sweepUserProposals(db, userId, prefs.timezone);
    const rows = await db.select().from(schema.coachPlans).where(eq(schema.coachPlans.userId, userId));
    const byId = new Map(rows.map((r) => [r.id, r]));
    // The real block, long past its end, completes and gets its receipt.
    expect(byId.get("blk")!.status).toBe("completed");
    // The buckets stay open, whatever dates they carry.
    expect(byId.get("adhoc-lift-deadbeef")!.status).toBe("active");
    expect(byId.get("adhoc-mobility-deadbeef")!.status).toBe("active");
    const msgs = await db.select().from(schema.coachMessages).where(eq(schema.coachMessages.userId, userId));
    expect(msgs.some((m) => m.body.includes("Block complete: Post-10K block"))).toBe(true);
    expect(msgs.some((m) => m.body.includes("Coach one-offs"))).toBe(false);
  });

  it("its detail has no weeks to count, and its adherence is over its contents", async () => {
    await seedProdBuckets();
    await seedHeld("adhoc-lift-deadbeef", "2026-08-18", "completed");
    await seedHeld("adhoc-lift-deadbeef", "2026-08-21", "skipped");
    const body = (await (
      await client().get("/api/coach/plans/adhoc-lift-deadbeef/detail")
    ).json()) as {
      plan: { kind?: string };
      weeks: unknown[];
      sessions: { planned: number; done: number };
      adherencePct: number | null;
    };
    expect(body.plan.kind).toBe("loose");
    // Not one week called "week 1 of 1".
    expect(body.weeks).toEqual([]);
    expect(body.sessions).toEqual({ planned: 2, done: 1 });
    // Both sessions counted, though neither falls inside the row's own dates.
    expect(body.adherencePct).toBe(50);
  });
});

describe("GET /plans answers training lines (2026-10-20)", () => {
  async function seedBlock(
    id: string,
    startDate: string,
    endDate: string,
    status: "draft" | "active" | "completed" | "retired" = "active",
    extra: { discipline?: "run" | "lift" | "mobility"; raceDate?: string } = {},
  ): Promise<void> {
    await db.insert(schema.coachPlans).values({
      id,
      userId,
      discipline: extra.discipline ?? "run",
      name: `Block ${id}`,
      status,
      startDate,
      endDate,
      raceDate: extra.raceDate ?? null,
      stampPrefix: id,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
  }

  async function seedSession(
    planId: string,
    date: string,
    o: { state?: string; archived?: boolean; category?: string } = {},
  ): Promise<void> {
    await db.insert(schema.plannedWorkouts).values({
      id: newId(),
      userId,
      planId,
      sourceWorkoutId: `${planId}:${date}:${o.category ?? "run"}`,
      title: "Easy",
      category: (o.category ?? "run") as never,
      sport: "run",
      originalPlanDate: date,
      lastVerifiedCorosDate: "",
      effectiveDate: date,
      effectiveTime: "07:00",
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 2700,
      completionState: (o.state ?? "scheduled") as never,
      archivedAt: o.archived ? nowInstant() : null,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
  }

  type LinesBody = {
    plans: Array<{ id: string; status: string }>;
    lines: Array<{
      key: string;
      currentPhaseId: string;
      ended: boolean;
      goalRaceDate: string | null;
      phases: Array<{ id: string; futureSessions: number; planRaceDate?: string | null }>;
    }>;
  };
  const read = async () => (await (await client().get("/api/coach/plans")).json()) as LinesBody;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 22:00 on the 20th in Los Angeles (UTC is already the 21st).
    vi.setSystemTime(new Date("2026-10-21T05:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("three abutting coach blocks are one run line; its key, current phase and future sessions are its own", async () => {
    await seedBlock("a1", "2026-09-28", "2026-10-11", "completed");
    await seedBlock("b2", "2026-10-12", "2026-10-25", "active", { raceDate: "2026-12-06" });
    await seedBlock("c3", "2026-10-26", "2026-11-08", "draft");
    await seedSession("a1", "2026-10-05");
    // b2: yesterday (past), today and later (two count), completed, archived and rest (none count).
    await seedSession("b2", "2026-10-19");
    await seedSession("b2", "2026-10-20");
    await seedSession("b2", "2026-10-22");
    await seedSession("b2", "2026-10-23", { state: "completed" });
    await seedSession("b2", "2026-10-24", { archived: true });
    await seedSession("b2", "2026-10-25", { category: "rest" });
    await seedSession("c3", "2026-10-27");
    const body = await read();
    expect(body.lines).toHaveLength(1);
    const line = body.lines[0]!;
    expect(line.key).toBe("run:a1");
    expect(line.currentPhaseId).toBe("b2");
    expect(line.phases.map((p) => [p.id, p.futureSessions])).toEqual([
      ["a1", 0],
      ["b2", 2],
      ["c3", 1],
    ]);
    // The block's own race, not Settings' fallback; the line's goal is its LAST phase's.
    expect(line.phases.find((p) => p.id === "c3")!.planRaceDate).toBeNull();
    expect(line.phases.find((p) => p.id === "b2")!.planRaceDate).toBe("2026-12-06");
    expect(line.goalRaceDate).toBeNull();
    // The flat list still carries every block.
    expect(body.plans.map((p) => p.id).sort()).toEqual(["a1", "b2", "c3"]);
  });

  it("a Settings race day is not a block's own race", async () => {
    await savePreferences(db, userId, { ...prefs, raceDate: "2026-12-12" });
    await seedBlock("solo", "2026-10-12", "2026-10-25");
    const body = await read();
    expect(body.lines[0]!.phases[0]!.planRaceDate).toBeNull();
    expect(body.lines[0]!.goalRaceDate).toBeNull();
  });

  it("a retired block is in no line, though the flat list still has it", async () => {
    await seedBlock("live", "2026-10-12", "2026-10-25");
    await seedBlock("gone", "2026-10-26", "2026-11-08", "retired");
    const body = await read();
    expect(body.lines.flatMap((l) => l.phases.map((p) => p.id))).toEqual(["live"]);
    expect(body.plans.map((p) => p.id).sort()).toEqual(["gone", "live"]);
  });

  it("a full rest week between two Monday-to-Sunday blocks keeps them one line; eight rest days make two (owner, 2026-10-23)", async () => {
    // A ends Sun Oct 18; B starts Mon Oct 26: seven rest days, Oct 19–25.
    await seedBlock("wa", "2026-09-28", "2026-10-18", "completed");
    await seedBlock("wb", "2026-10-26", "2026-11-22");
    expect((await read()).lines.map((l) => l.phases.map((p) => p.id))).toEqual([["wa", "wb"]]);
    // A lifting pair with eight rest days between (Oct 19–26): two lines.
    await seedBlock("la", "2026-09-28", "2026-10-18", "completed", { discipline: "lift" });
    await seedBlock("lb", "2026-10-27", "2026-11-22", "active", { discipline: "lift" });
    const lift = (await read()).lines.filter((l) => l.key.startsWith("lift:")).map((l) => l.phases.map((p) => p.id));
    expect(lift).toEqual([["la"], ["lb"]]);
  });

  it("a completed block stays in its line as a past phase", async () => {
    await seedBlock("old", "2026-09-14", "2026-10-11", "completed");
    await seedBlock("now", "2026-10-12", "2026-10-25");
    const body = await read();
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0]!.phases.map((p) => p.id)).toEqual(["old", "now"]);
    expect(body.lines[0]!.currentPhaseId).toBe("now");
  });

  it("zone: a block ending today in the athlete's zone is not ended, though UTC is tomorrow", async () => {
    await seedBlock("last-day", "2026-10-06", "2026-10-20");
    const body = await read();
    expect(body.lines[0]!.ended).toBe(false);
  });

  it("zone: the day after its end, the line is ended", async () => {
    await seedBlock("done", "2026-10-06", "2026-10-19");
    expect((await read()).lines[0]!.ended).toBe(true);
  });

  it("counts only what a Stop takes off: scheduled sessions of a phase not ended — never a skipped or unresolved one, nor one dated past an ended phase", async () => {
    await seedBlock("ended", "2026-09-28", "2026-10-18", "completed");
    await seedBlock("live", "2026-10-19", "2026-11-15");
    // A session of the ended phase moved past its end: the retire of a Stop never reaches that phase.
    await seedSession("ended", "2026-10-22");
    await seedSession("live", "2026-10-21");
    await seedSession("live", "2026-10-22", { state: "skipped" });
    await seedSession("live", "2026-10-23", { state: "unresolved" });
    await seedSession("live", "2026-10-24", { state: "missed" });
    await seedSession("live", "2026-10-25");
    const line = (await read()).lines[0]!;
    expect(line.phases.map((p) => [p.id, p.futureSessions])).toEqual([
      ["ended", 0],
      ["live", 2],
    ]);
  });

  it("an account with 120 coach blocks still answers (D1 binds at most 100 variables a statement), at the same statements as three", async () => {
    const stmts: string[] = [];
    db = makeTestDb({ boundVariableCap: 100, onStatement: (sql) => stmts.push(sql) });
    ({ userId, prefs } = await makeTestUser(db));
    cookie = `${SESSION_COOKIE}=${await createSession(db, userId)}`;
    await seedBlock("a1", "2026-09-28", "2026-10-11", "completed");
    await seedBlock("b2", "2026-10-12", "2026-10-25");
    await seedBlock("c3", "2026-10-26", "2026-11-08", "draft");
    await seedSession("b2", "2026-10-22");
    stmts.length = 0;
    expect((await client().get("/api/coach/plans")).status).toBe(200);
    const three = stmts.length;
    // Years of blocks, retired and completed among them: one a fortnight back from the three above.
    for (let n = 0; n < 117; n++) {
      const start = addDays("2026-09-14", -14 * n);
      await seedBlock(`old-${n}`, start, addDays(start, 13), n % 3 === 0 ? "retired" : "completed");
    }
    stmts.length = 0;
    const res = await client().get("/api/coach/plans");
    expect(res.status).toBe(200);
    expect(stmts.length).toBe(three);
    const body = (await res.json()) as LinesBody;
    expect(body.plans).toHaveLength(120);
    const live = body.lines.find((l) => l.phases.some((p) => p.id === "b2"))!;
    expect(live.phases.find((p) => p.id === "b2")!.futureSessions).toBe(1);
  });

  it("costs at most one statement more than the plans read did before lines", async () => {
    const stmts: string[] = [];
    db = makeTestDb({ onStatement: (sql) => stmts.push(sql) });
    ({ userId, prefs } = await makeTestUser(db));
    cookie = `${SESSION_COOKIE}=${await createSession(db, userId)}`;
    await seedBlock("a1", "2026-09-28", "2026-10-11", "completed");
    await seedBlock("b2", "2026-10-12", "2026-10-25");
    await seedBlock("c3", "2026-10-26", "2026-11-08", "draft");
    await seedSession("b2", "2026-10-22");
    stmts.length = 0;
    const res = await client().get("/api/coach/plans");
    expect(res.status).toBe(200);
    expect(stmts.length).toBeLessThanOrEqual(BEFORE_STATEMENTS + 1);
  });
});

/**
 * A call's statements in round trips. D1's binding answers each statement asynchronously; the test database answers
 * at once, inside the call that asks. So a WAVE is the statements asked before any answer is read: those asked in one
 * turn of the microtask queue (a branch of a `Promise.all` asks its first statement before the other's answer is
 * read), and a wave ends when the queue moves on.
 */
function wavesOf() {
  const waves: string[][] = [];
  let open = false;
  return {
    waves,
    onStatement: (sql: string) => {
      if (!open) {
        waves.push([]);
        open = true;
        queueMicrotask(() => {
          open = false;
        });
      }
      waves.at(-1)!.push(sql);
    },
  };
}

describe("the plans that are no coach rows (`loadNonCoachPlanEntries`): the plan list's and the week's one reader, two round trips deep", () => {
  it("the Studio plan on the watch and the COROS plan: three statements, the Studio's one beside the COROS plans' read", async () => {
    const w = wavesOf();
    db = makeTestDb({ onStatement: w.onStatement });
    ({ userId, prefs } = await makeTestUser(db));
    const today = todayInZone(prefs.timezone);
    const monday = startOfIsoWeek(today);
    await db.insert(schema.studioPlans).values({
      id: "sp-on", userId, brief: { startDate: monday, durationWeeks: 8 }, plan: { name: "Full Body Strength", weeks: [] }, version: 1,
      createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-01T00:00:00.000Z",
    });
    await db.insert(schema.studioPlanPushes).values({ id: newId(), planId: "sp-on", planVersion: 1, happenDay: monday, sessionTitle: "W1 — Lift", status: "verified", updatedAt: nowInstant() });
    await db.insert(schema.trainingPlans).values({
      id: "tp-run", userId, provider: "coros", sourcePlanId: "4738", name: "10K Training Plan", startDate: addDays(today, -21), endDate: addDays(today, 42),
      status: "active", createdAt: nowInstant(), updatedAt: nowInstant(),
    });
    await db.insert(schema.plannedWorkouts).values({
      id: "wo-run", userId, planId: "tp-run", sourceWorkoutId: "4738:1", title: "Long Run", category: "long", sport: "run", originalPlanDate: addDays(today, 3),
      lastVerifiedCorosDate: addDays(today, 3), effectiveDate: addDays(today, 3), effectiveTime: "07:00", sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 3600, completionState: "scheduled", createdAt: nowInstant(), updatedAt: nowInstant(),
    });
    await Promise.resolve();
    w.waves.length = 0;
    const { studioEntries, corosEntries } = await loadNonCoachPlanEntries(db, userId, prefs);
    expect(studioEntries.map((e) => [e.id, e.status])).toEqual([["sp-on", "active"]]);
    expect(corosEntries.map((e) => e.id)).toEqual(["tp-run"]);
    // The Studio plan with its pushes' statuses and whether it was retired, in one statement; the COROS plans, then
    // their sessions. The two branches run side by side: two round trips, not five.
    expect(w.waves.flat()).toHaveLength(3);
    expect(w.waves).toHaveLength(2);
    // Each statement's own table: its last `from` (a subquery's comes first, in the select list).
    expect(w.waves[0]!.map((s) => [...s.matchAll(/from "(\w+)"/g)].at(-1)?.[1])).toEqual(["studio_plans", "training_plans"]);

    // Another plan's retirement is not this one's.
    await db.insert(schema.auditEvents).values({ id: newId(), userId, kind: "studio_plan_retired", detail: { studioPlanId: "sp-older" }, createdAt: nowInstant() });
    expect((await loadNonCoachPlanEntries(db, userId, prefs)).studioEntries.map((e) => e.id)).toEqual(["sp-on"]);
    // A retired Studio plan is not listed, from the same one statement.
    await db.insert(schema.auditEvents).values({ id: newId(), userId, kind: "studio_plan_retired", detail: { studioPlanId: "sp-on" }, createdAt: nowInstant() });
    await Promise.resolve();
    w.waves.length = 0;
    expect((await loadNonCoachPlanEntries(db, userId, prefs)).studioEntries).toEqual([]);
    expect(w.waves.flat()).toHaveLength(3);
  });
});

describe("GET /plans/:id/detail (2026-08-11 rework §4)", () => {
  it("404s an unknown plan", async () => {
    expect((await client().get("/api/coach/plans/nope/detail")).status).toBe(404);
  });

  it("studio lift plan: prescribed progressions, weeks list, sessions", async () => {
    const monday = startOfIsoWeek(todayInZone(prefs.timezone));
    // The live data shape (round 5): the synced catalog's own name is the
    // i18n KEY — only COROS's locale table (embedded) knows "Seated Front
    // Press". T1004 ("Push-ups") rides along to pin the units-sweep rule: a
    // kg number on a movement that carries no external load is never graphed
    // as kilograms, however the plan happens to have stored it.
    await db.insert(schema.corosExercises).values([
      {
        id: "469646463400591360",
        name: "T1015",
        raw: { id: "469646463400591360", name: "T1015" },
        updatedAt: nowInstant(),
      },
      {
        id: "469646463400591361",
        name: "T1004",
        raw: { id: "469646463400591361", name: "T1004" },
        updatedAt: nowInstant(),
      },
    ]);
    const mkWeek = (bench: number, squat: number) => ({
      sessions: [
        {
          title: "Full Body",
          weekday: 1,
          exercises: [
            { originId: "469646463400591360", name: "T1015", sets: 3, reps: 8, weight: { type: "kg", value: bench }, restSeconds: 120 },
            { originId: "S2", name: "Back Squat", sets: 4, reps: 6, weight: { type: "kg", value: squat }, restSeconds: 150 },
            { originId: "469646463400591361", name: "T1004", sets: 2, reps: 12, weight: { type: "kg", value: bench }, restSeconds: 60 },
          ],
        },
      ],
    });
    const liftPlan = {
      name: "Strength Block B",
      brief: {
        goal: "strength",
        durationWeeks: 3,
        sessionsPerWeek: 1,
        preferredDays: [1],
        sessionMinutes: 60,
        equipment: "full gym",
        constraints: "",
        notes: "",
        startDate: monday,
      },
      weeks: [mkWeek(52, 75), mkWeek(56, 80), mkWeek(60, 85)],
    };
    await db.insert(schema.studioPlans).values({
      id: "sp1",
      userId,
      brief: liftPlan.brief,
      plan: liftPlan,
      version: 1,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });

    const res = await client().get("/api/coach/plans/sp1/detail");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      plan: { discipline: string; source: string };
      weeks: Array<{ index: number; state: string; summary: string; current: boolean }>;
      progressions: Array<{ key: string; label: string; from: number; to: number; series: Array<{ week: number; value: number }> }>;
      sessions: { planned: number; done: number };
    };
    expect(body.plan.discipline).toBe("lift");
    expect(body.weeks).toHaveLength(3);
    expect(body.weeks[0]!.summary).toContain("sets");
    expect(body.weeks[0]!.current).toBe(true);
    // "T1015" resolved through the catalog — the actual name, everywhere.
    const bench = body.progressions.find((p) => p.label === "Seated Front Press")!;
    expect(body.progressions.map((pr) => pr.label).join()).not.toContain("T10");
    expect(body.weeks[0]!.summary).toContain("seated front press");
    expect(bench.from).toBe(52);
    expect(bench.to).toBe(60);
    expect(bench.series.map((s) => s.value)).toEqual([52, 56, 60]);
    expect(body.sessions.planned).toBe(3);
    // Never "Push-ups 52 → 60 kg" (audit 2026-08-14) — not as a progression,
    // not in the week line — even though the plan stored it as a kg weight.
    expect(body.progressions.map((pr) => pr.label)).not.toContain("Push-ups");
    expect(body.weeks[0]!.summary).not.toContain("push-ups");

    // The weeks list reads loads in the athlete's unit (Audit C M-8): pounds for this (default) account, kilos once
    // the athlete switches.
    expect(prefs.weightUnit).toBe("lb");
    expect(body.weeks[0]!.summary).toContain("seated front press 114.5lb");
    expect(body.weeks[0]!.summary).not.toMatch(/\dkg/);
    await savePreferences(db, userId, { ...prefs, weightUnit: "kg" });
    const kg = (await (await client().get("/api/coach/plans/sp1/detail")).json()) as typeof body;
    expect(kg.weeks[0]!.summary).toContain("seated front press 52kg");
  });

  it("lift progressions carry the week's heaviest logged set as `actual` (Phase 2a+)", async () => {
    // Pinned: the plan's weeks are dated from this Wednesday's Monday.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-07T18:00:00Z"));
    try {
      const monday = "2026-10-05";
      await db.insert(schema.corosExercises).values({ id: "41", name: "T1041", updatedAt: nowInstant() });
      const week = (kg: number) => ({
        sessions: [
          {
            title: "Upper",
            weekday: 2,
            exercises: [{ originId: "41", name: "T1041", sets: 3, reps: 6, weight: { type: "kg", value: kg }, restSeconds: 120 }],
          },
        ],
      });
      const liftPlan = {
        name: "Bench Block",
        brief: {
          goal: "strength",
          durationWeeks: 3,
          sessionsPerWeek: 1,
          preferredDays: [2],
          sessionMinutes: 45,
          equipment: "bench",
          constraints: "",
          notes: "",
          startDate: monday,
        },
        weeks: [week(20), week(22.5), week(25)],
      };
      await db.insert(schema.studioPlans).values({
        id: "sp-actual",
        userId,
        brief: liftPlan.brief,
        plan: liftPlan,
        version: 1,
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
      });
      // What the watch logged on Tuesday of week 1: 50 lb (22.68 kg) on the bench.
      await db.insert(schema.performedSessions).values({
        id: "ps-w1",
        userId,
        source: "watch",
        sourceRef: "lbl-w1",
        localDate: "2026-10-06",
        payloadHash: "h",
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
      });
      await db.insert(schema.performedSets).values({
        id: "ps-w1:0:0",
        performedSessionId: "ps-w1",
        entryIndex: 0,
        exerciseId: "coros:T1041",
        setIndex: 0,
        reps: 6,
        loadValue: 50,
        loadUnit: "lb",
        loadKg: 22.68,
      });

      const res = await client().get("/api/coach/plans/sp-actual/detail");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { progressions: Array<{ label: string; series: Array<{ week: number; value: number; actual?: number }> }> };
      const bench = body.progressions.find((p) => p.label === "Bench Press")!;
      expect(bench.series).toEqual([
        { week: 1, value: 20, actual: 22.7 },
        { week: 2, value: 22.5 },
        { week: 3, value: 25 },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("coach run plan: firm/shape weeks, long-run progression, shape weeks excluded from series", async () => {
    const monday = startOfIsoWeek(todayInZone(prefs.timezone));
    const w1 = addDays(monday, -7);
    await db.insert(schema.coachPlans).values({
      id: "cp9",
      userId,
      discipline: "run",
      name: "Fall Half Block",
      status: "active",
      startDate: w1,
      endDate: addDays(w1, 4 * 7 - 1),
      raceDate: null,
      stampPrefix: "FH",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    await db.insert(schema.coachPlanWeeks).values([
      { id: newId(), planId: "cp9", weekStart: w1, state: "firm", shape: null },
      { id: newId(), planId: "cp9", weekStart: monday, state: "firm", shape: null },
      { id: newId(), planId: "cp9", weekStart: addDays(monday, 7), state: "shape", shape: { volumeTarget: "~4h easy focus", keySessions: ["long 11 mi"] } },
      { id: newId(), planId: "cp9", weekStart: addDays(monday, 14), state: "shape", shape: { volumeTarget: "peak week", keySessions: [] } },
    ]);
    const mkRun = async (date: string, meters: number | null, seconds: number, state = "scheduled") => {
      await db.insert(schema.plannedWorkouts).values({
        id: newId(),
        userId,
        planId: "cp9",
        sourceWorkoutId: `cw-${newId().slice(0, 8)}`,
        // A COROS code-name on purpose: the weeks list must humanize it.
        title: meters ? "T1004" : "Easy run",
        category: meters ? "long" : "easy",
        sport: "run",
        originalPlanDate: date,
        lastVerifiedCorosDate: date,
        effectiveDate: date,
        effectiveTime: "07:00",
        sourceContentFingerprint: "fp",
        sourceEstimatedDurationSeconds: seconds,
        calendarBlockDurationSeconds: seconds,
        expectedDistanceMeters: meters,
        completionState: state,
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
      });
    };
    await mkRun(addDays(w1, 5), 14484, 5400, "completed"); // 9 mi, done last week
    await mkRun(addDays(w1, 2), null, 2700, "completed");
    await mkRun(addDays(monday, 5), 16093, 6000); // 10 mi this week

    const res = await client().get("/api/coach/plans/cp9/detail");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      weeks: Array<{ index: number; state: string; volumeTarget: string | null; current: boolean; done: boolean }>;
      progressions: Array<{ key: string; series: Array<{ week: number; value: number }> }>;
      adherencePct: number | null;
    };
    expect(body.weeks).toHaveLength(4);
    expect(body.weeks[0]!.done).toBe(true);
    expect(body.weeks[1]!.current).toBe(true);
    expect(body.weeks[2]!.state).toBe("shape");
    expect(body.weeks[2]!.volumeTarget).toBe("~4h easy focus");
    // "T1004" never reaches the reader — category words do.
    const summaries = (body.weeks as unknown as Array<{ summary: string }>).map((w) => w.summary).join(" | ");
    expect(summaries).not.toContain("T1004");
    expect(summaries).toContain("Long run");
    const long = body.progressions.find((p) => p.key === "run:long-run")!;
    // Shape weeks have no planned workouts — series carries only W1 and W2.
    expect(long.series.map((s) => s.week)).toEqual([1, 2]);
    expect(long.series.map((s) => s.value)).toEqual([9, 10]);
  });
});

describe("question expiry + dismiss (audit finding 9)", () => {
  it("a 73h-old open question expires on state read, with a receipt", async () => {
    await db.insert(schema.coachQuestions).values({
      id: "q-old",
      userId,
      body: "Race day?",
      chips: ["soon"],
      askedAt: new Date(Date.now() - 73 * 3600 * 1000).toISOString(),
    });
    const body = (await (await client().get("/api/coach/state")).json()) as {
      openQuestion: unknown;
      messages: Array<{ role: string; body: string }>;
    };
    expect(body.openQuestion).toBeNull();
    expect(body.messages.some((m) => m.role === "receipt" && m.body.includes("This question is out of date"))).toBe(true);
  });

  it("dismiss closes an open question without minting a memory", async () => {
    await db.insert(schema.coachQuestions).values({
      id: "q-live",
      userId,
      body: "Race day?",
      chips: ["soon"],
      askedAt: nowInstant(),
    });
    const res = await client().post("/api/coach/questions/q-live/dismiss");
    expect(res.status).toBe(200);
    const [q] = await db.select().from(schema.coachQuestions).where(eq(schema.coachQuestions.id, "q-live"));
    expect(q!.answeredAt).not.toBeNull();
    expect(q!.memoryId).toBeNull();
    const mem = await db.select().from(schema.coachMemory).where(eq(schema.coachMemory.userId, userId));
    expect(mem).toHaveLength(0);
  });
});

describe("COROS plan detail (user nit 2026-08-12: the card must open)", () => {
  it("returns weeks + run progressions for an imported training plan", async () => {
    const today = todayInZone("America/Los_Angeles");
    const w1 = startOfIsoWeek(addDays(today, -7));
    await db.insert(schema.trainingPlans).values({
      id: "tp-open",
      userId,
      provider: "coros",
      sourcePlanId: "4738",
      name: "COROS plan",
      startDate: null,
      endDate: null,
      status: "active",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    // Three weeks of runs with a building long run (progression needs >1 value).
    for (let wk = 0; wk < 3; wk++) {
      await db.insert(schema.plannedWorkouts).values({
        id: `wo-d${wk}`,
        userId,
        planId: "tp-open",
        sourceWorkoutId: `4738:d${wk}`,
        title: "Long Run",
        category: "long",
        sport: "run",
        originalPlanDate: addDays(w1, wk * 7 + 5),
        lastVerifiedCorosDate: addDays(w1, wk * 7 + 5),
        effectiveDate: addDays(w1, wk * 7 + 5),
        effectiveTime: "07:00",
        sourceContentFingerprint: "fp",
        calendarBlockDurationSeconds: 3600,
        expectedDistanceMeters: 10_000 + wk * 2_000,
        completionState: "scheduled",
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
      });
    }
    const res = await client().get("/api/coach/plans/tp-open/detail");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      plan: { source: string; name: string };
      weeks: Array<{ state: string; summary: string }>;
      progressions: Array<{ key: string }>;
    };
    expect(body.plan.source).toBe("coros");
    expect(body.plan.name).toBe("COROS running plan");
    expect(body.weeks.length).toBeGreaterThanOrEqual(3);
    expect(body.weeks.every((w) => w.state === "firm")).toBe(true);
    expect(body.progressions.some((p) => p.key === "run:long-run")).toBe(true);
  });
});

/**
 * WORK THE ATHLETE IS WAITING ON MAY NOT RIDE ON POST-RESPONSE EXECUTION
 * (2026-08-17).
 *
 * This is the test that was missing when the wake was moved to `waitUntil`
 * so that a client abort could not cut it short. Prod answered in one wake:
 *
 *   waitUntil() tasks did not complete within the allowed time after
 *   invocation end and have been cancelled.
 *
 * Zero coach messages, zero `llm_usage` rows, the trigger still unconsumed —
 * the detached task died before the first model call even returned, so the
 * persist-early invariant never got its chance. The old test passed, because
 * it asserted the dispatch and not the delivery.
 *
 * So each of these three routes is driven with an execution context that
 * KEEPS whatever it is handed instead of running it, which is the runtime's
 * behaviour after the response, and the coach's answer has to be on disk
 * anyway by the time the response exists.
 */
describe("a wake is awaited inside its request, never deferred past it", () => {
  const BRIEFING = "Tuesday and Friday are the two real leg sessions.";
  const WAKE_OUTPUT = JSON.stringify({
    briefing: BRIEFING,
    proposals: [],
    question: null,
    memoryOps: [],
  });

  /** A runtime that never runs deferred work — anything handed here is work
   * the athlete never gets. */
  function cancellingCtx() {
    const deferred: Promise<unknown>[] = [];
    return {
      deferred,
      ctx: {
        waitUntil: (p: Promise<unknown>) => void deferred.push(p),
        passThroughOnException: () => {},
      } as unknown as ExecutionContext,
    };
  }

  function stubGateway(): void {
    vi.stubGlobal(
      "fetch",
      (async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: WAKE_OUTPUT }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as typeof fetch,
    );
  }

  async function coachSaid(): Promise<string[]> {
    const rows = await db
      .select()
      .from(schema.coachMessages)
      .where(and(eq(schema.coachMessages.userId, userId), eq(schema.coachMessages.role, "coach")));
    return rows.map((m) => m.body);
  }

  const cases: Array<[string, string, unknown]> = [
    ["POST /wake", "/api/coach/wake", { force: true }],
    ["POST /message", "/api/coach/message", { body: "replan this week around a trip on the 26th" }],
  ];

  for (const [label, path, payload] of cases) {
    it(`${label}: the reply exists when the response does, and nothing was deferred`, async () => {
      stubGateway();
      const { deferred, ctx } = cancellingCtx();
      const app = mountRoutes(db, "/api/coach", coachRoutes);
      const res = await app.request(
        path,
        {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        makeEnv(),
        ctx,
      );
      expect(res.status).toBe(200);

      // Nothing about the coach's answer was handed to a hook the runtime
      // cancels seconds later.
      expect(deferred).toHaveLength(0);
      // …and the answer itself is already durable, right now, with no
      // further awaiting of anything.
      expect(await coachSaid()).toEqual([BRIEFING]);
    });
  }

  it("POST /questions/:id/answer: same rule — the answer's wake finishes in the request", async () => {
    stubGateway();
    await db.insert(schema.coachQuestions).values({
      id: "q1",
      userId,
      body: "Finish strong or chase a time?",
      chips: ["Finish strong", "Sub 1:45"],
      askedAt: nowInstant(),
    });
    const { deferred, ctx } = cancellingCtx();
    const app = mountRoutes(db, "/api/coach", coachRoutes);
    const res = await app.request(
      "/api/coach/questions/q1/answer",
      {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ answer: "Sub 1:45" }),
      },
      makeEnv(),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(deferred).toHaveLength(0);
    expect(await coachSaid()).toEqual([BRIEFING]);
  });

  /**
   * The other half of the contract: the athlete's words are durable before
   * the wake risks a single second, so a client that walks away mid-request
   * still finds its message in the thread and is still owed a reply.
   */
  it("the words and the awaiting-reply marker land before the thinking starts", async () => {
    let messagesWhenTheModelWasAsked: string[] = [];
    let triggersWhenTheModelWasAsked = 0;
    vi.stubGlobal("fetch", (async () => {
      messagesWhenTheModelWasAsked = (
        await db
          .select()
          .from(schema.coachMessages)
          .where(and(eq(schema.coachMessages.userId, userId), eq(schema.coachMessages.role, "user")))
      ).map((m) => m.body);
      triggersWhenTheModelWasAsked = (
        await db.select().from(schema.coachTriggers).where(eq(schema.coachTriggers.userId, userId))
      ).filter((t) => t.kind === "unanswered_message" && !t.consumedAt).length;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: WAKE_OUTPUT }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch);

    const res = await client().post("/api/coach/message", { body: "replan this week around a trip on the 26th" });
    expect(res.status).toBe(200);
    expect(messagesWhenTheModelWasAsked).toEqual(["replan this week around a trip on the 26th"]);
    expect(triggersWhenTheModelWasAsked).toBe(1);
  });

  /**
   * And the flag the UI now watches instead of the response: true while the
   * wake holds its lock, false the moment it is done. The client fires the
   * POST and never depends on it settling, so this is the whole delivery
   * path for a reply.
   */
  it("coachThinking is true mid-wake and false once the wake has landed", async () => {
    let thinkingDuringTheWake: boolean | undefined;
    vi.stubGlobal("fetch", (async () => {
      const state = (await (await client().get("/api/coach/state")).json()) as { coachThinking: boolean };
      thinkingDuringTheWake = state.coachThinking;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: WAKE_OUTPUT }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch);

    await client().post("/api/coach/message", { body: "how does this week look?" });
    expect(thinkingDuringTheWake).toBe(true);
    const after = (await (await client().get("/api/coach/state")).json()) as { coachThinking: boolean };
    expect(after.coachThinking).toBe(false);
  });
});

/**
 * A page visit must not cost a third of a dollar.
 *
 * Replays the live 2026-08-17 sequence at the HTTP boundary, which is exactly
 * what "navigate, remount, poll" reduces to: the panel re-reads
 * /api/coach/state on every mount and fires POST /api/coach/wake whenever the
 * server says `wakeAdvised`. The per-mount `useRef` in plan.tsx is re-armed by
 * every remount, so the client cannot be the thing that holds the line — the
 * server has to refuse, and these assert that it does.
 */
describe("the $0.33-per-visit leak (live 2026-08-17)", () => {
  const BRIEFING = JSON.stringify({
    briefing: "Ski legs before the 26th — here's the shape of it.",
    proposals: [],
    question: null,
    memoryOps: [],
  });

  /** Every gateway call the coach makes, so a test can assert on spend. */
  function countingGateway(): () => number {
    let calls = 0;
    vi.stubGlobal("fetch", (async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: BRIEFING }, finish_reason: "stop" }],
          usage: { prompt_tokens: 20_943, completion_tokens: 9_031 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch);
    return () => calls;
  }

  /** The athlete marks a session skipped — which is what fired the ambient
   * `missed_workout` trigger two minutes before the second wake. */
  async function skipASession() {
    const today = todayInZone(prefs.timezone);
    await db.insert(schema.plannedWorkouts).values({
      id: "w-skipped",
      userId,
      planId: "p",
      sourceWorkoutId: "4738:w-skipped",
      title: "Easy 40",
      category: "easy",
      sport: "run",
      originalPlanDate: addDays(today, -2),
      lastVerifiedCorosDate: addDays(today, -2),
      effectiveDate: addDays(today, -2),
      effectiveTime: "07:00",
      completionState: "skipped",
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 2400,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
  }

  async function stateBody() {
    return (await (await client().get("/api/coach/state")).json()) as { wakeAdvised: boolean };
  }

  it("REGRESSION: a remount minutes after a briefing does not bill a second wake", async () => {
    const calls = countingGateway();

    // 1. The athlete asks something; the coach answers. One Opus call.
    await client().post("/api/coach/message", { body: "replan around a ski trip on the 26th" });
    expect(calls()).toBe(1);

    // 2. Acting on that briefing, they mark a stale session skipped. The next
    //    /state poll evaluates triggers and `missed_workout` fires — a real,
    //    freshly-fired, correctly-deduped trigger. Nothing is broken here.
    await skipASession();
    const afterSkip = await stateBody();
    const triggers = await db
      .select()
      .from(schema.coachTriggers)
      .where(and(eq(schema.coachTriggers.userId, userId), isNull(schema.coachTriggers.consumedAt)));
    expect(triggers.map((t) => t.kind)).toContain("missed_workout");

    // 3. …and the server still declines to advise a wake, because the
    //    briefing is minutes old and the next one would say the same thing.
    expect(afterSkip.wakeAdvised).toBe(false);

    // 4. Navigate away and back — the ref re-arms, the panel remounts, and it
    //    would fire the wake if the server let it. It doesn't, and even a
    //    client that POSTs anyway is refused before a token is spent.
    await client().post("/api/coach/wake", { force: false });
    expect(calls()).toBe(1);
  });

  it('"Check in" still works on the same state — force bypasses the gate', async () => {
    const calls = countingGateway();
    await client().post("/api/coach/message", { body: "replan around a ski trip on the 26th" });
    await skipASession();
    expect((await stateBody()).wakeAdvised).toBe(false);

    await client().post("/api/coach/wake", { force: true });
    expect(calls()).toBe(2);
  });

  it("a genuinely new athlete message still wakes the coach immediately", async () => {
    const calls = countingGateway();
    await client().post("/api/coach/message", { body: "replan around a ski trip on the 26th" });
    await skipASession();
    expect((await stateBody()).wakeAdvised).toBe(false);

    await client().post("/api/coach/message", { body: "actually the trip moved to the 28th" });
    expect(calls()).toBe(2);
  });

  it("an unanswered message survives a dropped wake and is advised on the next open", async () => {
    // The gateway is down: the words and the trigger land, the reply doesn't.
    vi.stubGlobal("fetch", (async () => new Response("nope", { status: 500 })) as typeof fetch);
    await client().post("/api/coach/message", { body: "how does this week look?" });
    // Age the failure receipt past the backoff so it isn't what's talking.
    await db
      .update(schema.coachMessages)
      .set({ at: new Date(Date.now() - 40 * 60_000).toISOString() })
      .where(and(eq(schema.coachMessages.userId, userId), eq(schema.coachMessages.role, "receipt")));
    expect((await stateBody()).wakeAdvised).toBe(true);
    // 20s, not the 5s default: a failed message wake sleeps 2s and retries
    // before it writes its receipt, and that pause is the real behaviour.
  }, 20_000);
});

describe("cost visibility", () => {
  it("reports rolling 7-day spend by kind, and ignores what fell out of the window", async () => {
    const rows = [
      { kind: "coach_wake", cost: 330_490, at: nowInstant() },
      { kind: "coach_wake", cost: 327_670, at: nowInstant() },
      { kind: "coach_read", cost: 21_780, at: nowInstant() },
      { kind: "coach_wake", cost: 999_999, at: new Date(Date.now() - 8 * 86_400_000).toISOString() },
    ];
    for (const r of rows) {
      await db.insert(schema.llmUsage).values({
        id: newId(),
        userId,
        kind: r.kind,
        model: "anthropic/claude-opus-5",
        inputTokens: 100,
        outputTokens: 200,
        costMicros: r.cost,
        cacheHit: false,
        requestFingerprint: newId(),
        createdAt: r.at,
      });
    }
    const body = (await (await client().get("/api/coach/spend")).json()) as {
      spentMicros: number;
      spentUsd: number;
      byKind: Array<{ kind: string; calls: number; costMicros: number }>;
    };
    expect(body.spentMicros).toBe(330_490 + 327_670 + 21_780);
    expect(body.spentUsd).toBe(0.68);
    // Sorted by spend, so the expensive thing is the first thing you read.
    expect(body.byKind[0]).toMatchObject({ kind: "coach_wake", calls: 2, costMicros: 658_160 });
    expect(body.byKind[1]).toMatchObject({ kind: "coach_read", calls: 1 });
  });
});
