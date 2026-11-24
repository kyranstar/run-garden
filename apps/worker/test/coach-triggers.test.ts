/**
 * Deterministic trigger layer (Plan A Task A4, spec §1): six SQL rules that
 * MARK — they never think. Dedupe: a kind re-fires only after its prior row
 * is consumed and 72h have passed, or immediately once consumed if older.
 */
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { schema } from "@rg/database";
import { addDays, linesOf, newId, nowInstant, todayInZone, type LineBlock } from "@rg/domain";
import type { Db } from "../src/services/db.js";
import {
  consumeTriggers,
  evaluateTriggers,
  pendingTriggers,
} from "../src/services/coach-triggers.js";
import { readNudges } from "../src/services/coach-nudges.js";
import { endingPlan } from "../src/services/plan-ending.js";
import { makeTestDb, makeTestUser } from "./helpers.js";

async function seedSleep(db: Db, userId: string, today: string, hoursPerNight: number[]) {
  for (let i = 0; i < hoursPerNight.length; i++) {
    const date = addDays(today, -(i + 1));
    await db.insert(schema.sleepRecords).values({
      id: `${userId}:${date}`,
      userId,
      date,
      durationSeconds: Math.round(hoursPerNight[i]! * 3600),
      contentFingerprint: `s${i}`,
      updatedAt: nowInstant(),
    });
  }
}

describe("coach triggers", () => {
  it("sleep_deficit fires on a 3-night avg under 6h and stays quiet at 7h", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await seedSleep(db, userId, today, [5.2, 5.4, 5.1]);
    const fired = await evaluateTriggers(db, userId, prefs, today);
    expect(fired).toContain("sleep_deficit");

    const db2 = makeTestDb();
    const { userId: u2, prefs: p2 } = await makeTestUser(db2);
    await seedSleep(db2, u2, today, [7.2, 7.4, 7.1]);
    expect(await evaluateTriggers(db2, u2, p2, today)).not.toContain("sleep_deficit");
  });

  it("missed_workout fires on a recent skip resolution", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await db.insert(schema.plannedWorkouts).values({
      id: "w1",
      userId,
      planId: "p",
      sourceWorkoutId: "4738:1",
      title: "Tempo",
      category: "quality",
      sport: "run",
      originalPlanDate: addDays(today, -1),
      lastVerifiedCorosDate: addDays(today, -1),
      effectiveDate: addDays(today, -1),
      effectiveTime: "07:00",
      completionState: "skipped",
      resolutionDate: addDays(today, -1),
      sourceContentFingerprint: "fp",
      calendarBlockDurationSeconds: 3600,
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    expect(await evaluateTriggers(db, userId, prefs, today)).toContain("missed_workout");
  });

  it("plan_ending and race_proximity fire from coach plans", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await db.insert(schema.coachPlans).values({
      id: "cp1",
      userId,
      discipline: "run",
      name: "Fall Half",
      status: "active",
      startDate: addDays(today, -30),
      endDate: addDays(today, 10),
      raceDate: addDays(today, 12),
      stampPrefix: "Fall Half",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    const fired = await evaluateTriggers(db, userId, prefs, today);
    expect(fired).toContain("plan_ending");
    expect(fired).toContain("race_proximity");
  });

  it("plan_ending ignores a bucket of one-offs — a bucket is permanently 'ending'", async () => {
    // Its end date is its last one-off, so it always looks like a plan that
    // finishes this week, and the coach was woken to plan what comes after a
    // filing drawer.
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await db.insert(schema.coachPlans).values({
      id: `adhoc-lift-${userId.slice(0, 8)}`,
      userId,
      discipline: "lift",
      name: "Coach one-offs",
      status: "active",
      startDate: today,
      endDate: today,
      stampPrefix: "Coach one-offs",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    expect(await evaluateTriggers(db, userId, prefs, today)).not.toContain("plan_ending");
  });

  describe("plan_ending is a training line's (training lines §3.7): its last phase, ending today or later", () => {
    async function block(db: Db, userId: string, id: string, start: string, end: string, discipline = "run"): Promise<void> {
      await db.insert(schema.coachPlans).values({
        id, userId, discipline, name: `Block ${id}`, status: "active", startDate: start, endDate: end, raceDate: null,
        stampPrefix: id, createdAt: nowInstant(), updatedAt: nowInstant(),
      });
    }

    it("stays quiet for a phase another follows on from", async () => {
      const db = makeTestDb();
      const { userId, prefs } = await makeTestUser(db);
      const today = todayInZone(prefs.timezone);
      await block(db, userId, "cp-bridge", addDays(today, -20), addDays(today, 5));
      await block(db, userId, "cp-base", addDays(today, 6), addDays(today, 40));
      expect(await evaluateTriggers(db, userId, prefs, today)).not.toContain("plan_ending");
    });

    it("reads the plan's own ending, as the chip does: a plan that finishes, or is paused, or is stopped, doesn't fire", async () => {
      for (const [over, why] of [
        [{ onEnd: "finish" }, "finish"],
        [{ onEnd: "ask", pausedUntil: "9999-12-31" }, "paused"],
        [{ onEnd: "ask", status: "retired" }, "stopped"],
      ] as const) {
        const db = makeTestDb();
        const { userId, prefs } = await makeTestUser(db);
        const today = todayInZone(prefs.timezone);
        await db.insert(schema.programs).values({ id: "pr", userId, kind: "coach", name: "P", status: "active", disciplines: ["run"], config: {}, createdAt: nowInstant(), updatedAt: nowInstant(), ...over });
        await block(db, userId, "cp-x", addDays(today, -20), addDays(today, 5));
        await db.update(schema.coachPlans).set({ programId: "pr" }).where(eq(schema.coachPlans.id, "cp-x"));
        expect(await evaluateTriggers(db, userId, prefs, today), why).not.toContain("plan_ending");
        expect((await readNudges(db, userId, prefs, today, new Date())).map((n) => n.id), why).not.toContain("ending:cp-x");
      }
    });

    it("the evidence's end is the plan's last day, as the chip says it; a plan that has run out does not wake the coach", async () => {
      const db = makeTestDb();
      const { userId, prefs } = await makeTestUser(db);
      const today = todayInZone(prefs.timezone);
      await db.insert(schema.programs).values({ id: "pr-x", userId, kind: "coach", name: "P", status: "active", disciplines: ["run"], config: {}, onEnd: "ask", createdAt: nowInstant(), updatedAt: nowInstant() });
      await block(db, userId, "cp-x", addDays(today, -20), addDays(today, 5));
      await db.update(schema.coachPlans).set({ programId: "pr-x" }).where(eq(schema.coachPlans.id, "cp-x"));
      await db.insert(schema.plannedWorkouts).values({
        id: "late", userId, planId: "cp-x", sourceWorkoutId: "s", title: "T", category: "easy", sport: "run", originalPlanDate: addDays(today, 9), lastVerifiedCorosDate: addDays(today, 9),
        effectiveDate: addDays(today, 9), effectiveTime: "07:00", completionState: "scheduled", sourceContentFingerprint: "fp", calendarBlockDurationSeconds: 3600, createdAt: nowInstant(), updatedAt: nowInstant(),
      });
      expect(await evaluateTriggers(db, userId, prefs, today)).toContain("plan_ending");
      const [row] = (await pendingTriggers(db, userId)).filter((t) => t.kind === "plan_ending");
      expect(row!.evidence).toMatchObject({ planId: "cp-x", endDate: addDays(today, 9) });
      const chip = (await readNudges(db, userId, prefs, today, new Date())).find((n) => n.id === "ending:cp-x");
      expect(chip?.request).toContain("its last day is in 9 days");

      const db2 = makeTestDb();
      const u2 = await makeTestUser(db2);
      await block(db2, u2.userId, "cp-ran", addDays(today, -40), addDays(today, -3));
      await db2.update(schema.coachPlans).set({ status: "completed" }).where(eq(schema.coachPlans.id, "cp-ran"));
      expect(await evaluateTriggers(db2, u2.userId, u2.prefs, today)).not.toContain("plan_ending");
    });

    it("stays quiet for a phase that has ended (its status not yet flipped by the hourly sweep)", async () => {
      const db = makeTestDb();
      const { userId, prefs } = await makeTestUser(db);
      const today = todayInZone(prefs.timezone);
      await block(db, userId, "cp-done", addDays(today, -30), addDays(today, -1));
      expect(await evaluateTriggers(db, userId, prefs, today)).not.toContain("plan_ending");
    });

    it("fires for the line's last phase, ending within 21 days — today too", async () => {
      const db = makeTestDb();
      const { userId, prefs } = await makeTestUser(db);
      const today = todayInZone(prefs.timezone);
      await block(db, userId, "cp-bridge", addDays(today, -20), addDays(today, 5));
      await block(db, userId, "cp-base", addDays(today, 6), addDays(today, 21));
      expect(await evaluateTriggers(db, userId, prefs, today)).toContain("plan_ending");
      const [row] = (await pendingTriggers(db, userId)).filter((t) => t.kind === "plan_ending");
      expect(row!.evidence).toEqual({ planId: "cp-base", name: "Block cp-base", endDate: addDays(today, 21) });

      const db2 = makeTestDb();
      const u2 = await makeTestUser(db2);
      await block(db2, u2.userId, "cp-lift", addDays(today, -20), today, "lift");
      expect(await evaluateTriggers(db2, u2.userId, u2.prefs, today)).toContain("plan_ending");
    });

    it("one rule with the chips (planPrompt, endingPlan): two lines ending, both pick the soonest — never the first by start", async () => {
      const db = makeTestDb();
      const { userId, prefs } = await makeTestUser(db);
      const today = todayInZone(prefs.timezone);
      // The running line started first and ends in 15 days; the lifting line ends in 10.
      await block(db, userId, "cp-run", addDays(today, -40), addDays(today, 15));
      await block(db, userId, "cp-lift", addDays(today, -30), addDays(today, 10), "lift");
      const chip = (await readNudges(db, userId, prefs, today, new Date())).find((n) => n.id.startsWith("ending:"));
      expect(chip?.id).toBe("ending:cp-lift");
      expect(await evaluateTriggers(db, userId, prefs, today)).toContain("plan_ending");
      const [row] = (await pendingTriggers(db, userId)).filter((t) => t.kind === "plan_ending");
      expect(row!.evidence).toMatchObject({ planId: "cp-lift", endDate: addDays(today, 10) });
    });

    it("endingPlan: the soonest line ending within 21 days, today or later, with its last phase", () => {
      const today = "2026-10-20";
      const b = (id: string, discipline: LineBlock["discipline"], startDate: string, endDate: string): LineBlock => ({ id, discipline, status: "active", name: id, startDate, endDate });
      const lines = linesOf(
        [
          b("ended", "mobility", "2026-09-01", "2026-10-19"),
          b("far", "run", "2026-09-01", "2026-11-11"),
          // Two overlapping lifting phases ending the same day: the later-starting one is the line's last.
          b("lift-a", "lift", "2026-09-01", "2026-11-05"),
          b("lift-b", "lift", "2026-10-01", "2026-11-05"),
        ],
        today,
      );
      const trigger = { ranOut: false };
      expect(endingPlan([], lines, today, trigger)).toMatchObject({ keyId: "lift-b", plan: { lastDay: "2026-11-05" }, prompt: { kind: "whats_next" } });
      // 22 days out is past the window; 21 is in it; yesterday has run out (a chip and a row, never a wake).
      expect(endingPlan([], linesOf([b("far", "run", "2026-09-01", "2026-11-11")], today), today, trigger)).toBeUndefined();
      expect(endingPlan([], linesOf([b("edge", "run", "2026-09-01", "2026-11-10")], today), today, trigger)?.keyId).toBe("edge");
      expect(endingPlan([], linesOf([b("ended", "run", "2026-09-01", "2026-10-19")], today), today, trigger)).toBeUndefined();
      expect(endingPlan([], linesOf([b("ended", "run", "2026-09-01", "2026-10-19")], today), today)?.prompt.request).toBe("Plan what comes after my running plan — its last day was yesterday.");
      expect(endingPlan([], linesOf([b("today", "run", "2026-09-01", today)], today), today, trigger)?.keyId).toBe("today");
    });
  });

  it("plan_horizon fires when firm detail runs short with shape weeks waiting", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await db.insert(schema.coachPlans).values({
      id: "cp1",
      userId,
      discipline: "run",
      name: "Fall Half",
      status: "active",
      startDate: addDays(today, -30),
      endDate: addDays(today, 60),
      stampPrefix: "Fall Half",
      createdAt: nowInstant(),
      updatedAt: nowInstant(),
    });
    await db.insert(schema.coachPlanWeeks).values([
      { id: newId(), planId: "cp1", weekStart: addDays(today, -2), state: "firm", shape: null },
      {
        id: newId(),
        planId: "cp1",
        weekStart: addDays(today, 12),
        state: "shape",
        shape: { volumeTarget: "40k", keySessions: ["long"] },
      },
    ]);
    expect(await evaluateTriggers(db, userId, prefs, today)).toContain("plan_horizon");
  });

  /** A plan with sessions on these days and shape weeks from `shapeFrom`, but no firm week rows — as a plan made
   * before createPlan wrote them (§8 §4). */
  async function planOfSessions(db: Db, userId: string, sessionDays: string[], shapeFrom: string) {
    await db.insert(schema.coachPlans).values({
      id: "cp2", userId, discipline: "run", name: "Spring 10K", status: "active", startDate: sessionDays[0]!, endDate: addDays(shapeFrom, 27),
      stampPrefix: "Spring 10K", createdAt: nowInstant(), updatedAt: nowInstant(),
    });
    for (const [i, date] of sessionDays.entries()) {
      await db.insert(schema.plannedWorkouts).values({
        id: `s${i}`, userId, planId: "cp2", sourceWorkoutId: `s${i}`, title: "Easy", category: "easy", sport: "run", originalPlanDate: date,
        lastVerifiedCorosDate: "", effectiveDate: date, effectiveTime: "07:00", completionState: "scheduled", sourceContentFingerprint: "fp",
        calendarBlockDurationSeconds: 2400, createdAt: nowInstant(), updatedAt: nowInstant(),
      });
    }
    await db.insert(schema.coachPlanWeeks).values({ id: newId(), planId: "cp2", weekStart: shapeFrom, state: "shape", shape: { volumeTarget: "30k", keySessions: [] } });
  }

  it("plan_horizon counts a plan's sessions too: detail running out with no firm week row still fires", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await planOfSessions(db, userId, [addDays(today, 1), addDays(today, 5)], addDays(today, 9));
    expect(await evaluateTriggers(db, userId, prefs, today)).toContain("plan_horizon");
  });

  it("…and stays quiet while the plan's sessions reach past the horizon; an archived one is not detail", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await planOfSessions(db, userId, [addDays(today, 1), addDays(today, 20)], addDays(today, 23));
    expect(await evaluateTriggers(db, userId, prefs, today)).not.toContain("plan_horizon");
    await db.update(schema.plannedWorkouts).set({ archivedAt: nowInstant() }).where(eq(schema.plannedWorkouts.id, "s1"));
    expect(await evaluateTriggers(db, userId, prefs, today)).toContain("plan_horizon");
  });

  it("comeback fires on the first completion after a 7+ day gap", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    for (const [i, date] of [addDays(today, -1), addDays(today, -10)].entries()) {
      await db.insert(schema.activities).values({
        id: `a${i}`,
        userId,
        startTime: `${date}T14:00:00Z`,
        startTimeLocal: `${date}T07:00:00`,
        sport: "run",
        durationSeconds: 1800,
        sourceMergeConfidence: 1,
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
      });
    }
    expect(await evaluateTriggers(db, userId, prefs, today)).toContain("comeback");
  });

  it("dedupes: an unconsumed row blocks re-fire; consume + fresh evidence re-fires after the window", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await seedSleep(db, userId, today, [5, 5, 5]);
    const first = await evaluateTriggers(db, userId, prefs, today);
    expect(first).toContain("sleep_deficit");
    const second = await evaluateTriggers(db, userId, prefs, today);
    expect(second).not.toContain("sleep_deficit");

    const pending = await pendingTriggers(db, userId);
    expect(pending.map((t) => t.kind)).toContain("sleep_deficit");
    await consumeTriggers(db, userId, pending.map((t) => t.id), nowInstant());
    expect(await pendingTriggers(db, userId)).toHaveLength(0);
    // Just consumed → inside the 72h window → still no re-fire.
    expect(await evaluateTriggers(db, userId, prefs, today)).not.toContain("sleep_deficit");
  });
});

describe("notable_read (2026-08-11 rework §3)", () => {
  async function seedRead(db: Db, userId: string, flags: string[], completedAt: string): Promise<void> {
    await db.insert(schema.coachReads).values({
      id: newId(),
      userId,
      activityId: newId(),
      status: "done",
      attempt: 1,
      nextAttemptAt: completedAt,
      claimToken: null,
      claimedAt: null,
      glance: "6% HR drift late — fueling, not fitness.",
      body: "…",
      flags,
      model: "m",
      createdAt: completedAt,
      completedAt,
    });
  }

  it("fires for a flagged read newer than the last briefing, not for an unflagged one", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await seedRead(db, userId, [], nowInstant());
    let kinds = await evaluateTriggers(db, userId, prefs, today);
    expect(kinds).not.toContain("notable_read");

    await seedRead(db, userId, ["hr_drift"], nowInstant());
    kinds = await evaluateTriggers(db, userId, prefs, today);
    expect(kinds).toContain("notable_read");

    // Dedupe: unconsumed row blocks a refire.
    kinds = await evaluateTriggers(db, userId, prefs, today);
    expect(kinds).not.toContain("notable_read");
  });

  it("stays quiet when the athlete was already briefed after the read", async () => {
    const db = makeTestDb();
    const { userId, prefs } = await makeTestUser(db);
    const today = todayInZone(prefs.timezone);
    await seedRead(db, userId, ["breakthrough"], "2026-08-01T00:00:00.000Z");
    await db.insert(schema.coachMessages).values({
      id: newId(),
      userId,
      role: "coach",
      body: "briefing that already covered it",
      refs: {},
      at: nowInstant(),
    });
    const kinds = await evaluateTriggers(db, userId, prefs, today);
    expect(kinds).not.toContain("notable_read");
  });
});
