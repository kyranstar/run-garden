/**
 * `describeOps` — the manifest the app computes so the model never has to
 * count (2026-08-17).
 *
 * The fixture below is the live proposal that motivated the whole change,
 * copied out of prod ops JSON: an `ease` on Monday's 600s, a 40-minute
 * ski-legs `add`, and ONE mobility `add` carrying a primary date plus three
 * more in `dates`. Its briefing said the mobility piece landed "on four
 * days" — and the review that reported the briefing as wrong by one had
 * counted only the `dates` array and got three. Two readers, opposite
 * errors, one cause: the count lived in prose and nowhere else.
 */
import { describe, expect, it } from "vitest";
import { coachOpSchema, type CoachOp } from "../src/coach.js";
import { dayLabel, dayRangeLabel, describeOps, hasWatchAddress, type PlannedRef } from "../src/coach-describe.js";
import { watchAddressOf } from "../src/watch-address.js";

const LIVE_OPS: unknown[] = [
  {
    kind: "ease",
    workoutId: "4d2708c7",
    session: {
      category: "easy",
      title: "Easy 35 — legs back under you",
      durationMinutes: 35,
      run: { blocks: [{ kind: "duration", value: 35, intensity: "easy" }] },
    },
  },
  {
    kind: "add",
    date: "2026-08-17",
    session: {
      category: "strength",
      title: "Ski legs — holds and eccentrics",
      durationMinutes: 40,
      lift: {
        exercises: [
          { name: "Wall Sit", sets: 3, holdSeconds: 45, weight: { type: "bodyweight" }, restSeconds: 60 },
          {
            name: "Reverse Step-Down",
            sets: 3,
            reps: 8,
            perSide: true,
            eccentricSeconds: 4,
            weight: { type: "bodyweight" },
            restSeconds: 90,
          },
          {
            name: "Lateral Squats or Side Squats",
            sets: 3,
            reps: 8,
            perSide: true,
            weight: { type: "bodyweight" },
            restSeconds: 75,
          },
          { name: "Single-Leg Calf Raise", sets: 3, reps: 12, perSide: true, restSeconds: 45 },
          { name: "Copenhagen Plank", sets: 2, holdSeconds: 20, perSide: true, restSeconds: 60 },
          { name: "Foam Rolling - IT Bands", sets: 1, holdSeconds: 60, perSide: true, restSeconds: 0 },
        ],
      },
    },
  },
  {
    kind: "add",
    date: "2026-08-18",
    dates: ["2026-08-20", "2026-08-23", "2026-08-24"],
    session: {
      category: "yoga",
      title: "Ankles, hips and desk posture",
      durationMinutes: 10,
      mobility: {
        exercises: [
          { name: "Greatest Stretch", sets: 1, reps: 5, perSide: true, restSeconds: 0 },
          { name: "Lunge Stretch", sets: 1, holdSeconds: 40, perSide: true, restSeconds: 0 },
          { name: "Thoracic Spine Rotation", sets: 1, reps: 6, perSide: true, restSeconds: 0 },
          { name: "Neck Flexion With Positive Pressure Of", sets: 2, reps: 8, restSeconds: 20 },
          { name: "Banded Ankle Eversion", sets: 1, reps: 15, perSide: true, restSeconds: 0 },
        ],
      },
    },
  },
];

const liveOps = LIVE_OPS.map((o) => coachOpSchema.parse(o));

describe("describeOps — the live ski-prep proposal", () => {
  it("expands the multi-date add to one line per date, not one line per op", () => {
    const lines = describeOps(liveOps);
    // Three ops. SIX lines: the ease, the strength session, and FOUR
    // mobility days — the primary `date` is a date like any other, which is
    // the off-by-one both the prose and its reviewer were exposed to.
    expect(lines).toHaveLength(6);
    const mobility = lines.filter((l) => l.summary.startsWith("Ankles, hips and desk posture"));
    expect(mobility.map((l) => l.date)).toEqual(["2026-08-18", "2026-08-20", "2026-08-23", "2026-08-24"]);
    // …and it is the same session on each of them: identical but for date.
    for (const l of mobility) {
      expect({ ...l, date: null }).toEqual({ ...mobility[0]!, date: null });
    }
    // The `dates` array alone — the number a careless reader quotes — is
    // three, and no line count anywhere may come from it.
    expect(mobility).not.toHaveLength(3);
  });

  it("sorts chronologically, and leaves the undated ease where it can be seen", () => {
    const lines = describeOps(liveOps);
    const dated = lines.filter((l) => l.date !== null).map((l) => l.date);
    expect(dated).toEqual([...dated].sort());
    expect(dated).toHaveLength(5);
    // The ease is the one line the ops cannot date: `ease` carries a
    // workoutId and the new session, never the day it sits on.
    const ease = lines.find((l) => l.kind === "ease")!;
    expect(ease.date).toBeNull();
    expect(ease.summary).toBe("Easy 35 — legs back under you · 35 min");
    expect(ease.detail).toEqual(["35 min easy"]);
  });

  it("formats session contents with the session sheet's own formatter", () => {
    const strength = describeOps(liveOps).find((l) => l.summary.startsWith("Ski legs"))!;
    expect(strength.date).toBe("2026-08-17");
    expect(strength.summary).toBe("Ski legs — holds and eccentrics · 40 min");
    // The rests are the coach's own numbers (2026-08-17): this proposal wrote
    // 90/75/45 seconds and a foam-roll with none, and the athlete could not see
    // one of them — the same fields the dossier was quoting back to the model.
    // Wall Sit and the Copenhagen say nothing because they carry the schema's
    // default, which nobody chose.
    expect(strength.detail).toEqual([
      "Wall Sit 3×45s",
      "Reverse Step-Down 3×8/side (4s down), 90s rest",
      "Lateral Squats or Side Squats 3×8/side, 75s rest",
      "Single-Leg Calf Raise 3×12/side, 45s rest",
      "Copenhagen Plank 2×20s/side",
      "Foam Rolling - IT Bands 1×60s/side, no rest",
    ]);
    expect(strength.change).toBeNull();
  });

  it("names what an eased session was, when the caller knows — as a struck 'was', never an arrow", () => {
    const planned = new Map<string, PlannedRef>([
      ["4d2708c7", { date: "2026-08-24", summary: "6×600m at 10K pace", durationMinutes: 45 }],
    ]);
    const lines = describeOps(liveOps, planned);
    const ease = lines.find((l) => l.kind === "ease")!;
    expect(ease.date).toBe("2026-08-24");
    // The old state is one clause (with its old length, since that changed
    // too); the new state is the summary; nothing repeats.
    expect(ease.was).toBe("6×600m at 10K pace · 45 min");
    expect(ease.change).toBeNull();
    // …and with that date it takes its real place in the manifest.
    expect(lines.map((l) => l.date)).toEqual([
      "2026-08-17",
      "2026-08-18",
      "2026-08-20",
      "2026-08-23",
      "2026-08-24",
      "2026-08-24",
    ]);
  });

  it("counts the primary date once when the model repeats it inside dates", () => {
    // The same proposal as the reviewer described it — the recurring piece
    // on 20/23/24 with the primary date inside the set. FIVE lines, not
    // three: the de-duplication is `addOpDates`, the same reader `applyOps`
    // uses to write the rows, so manifest and calendar cannot disagree.
    const ops = liveOps.map((op) =>
      op.kind === "add" && op.dates
        ? coachOpSchema.parse({ ...op, date: "2026-08-20", dates: ["2026-08-20", "2026-08-23", "2026-08-24"] })
        : op,
    );
    const lines = describeOps(ops);
    expect(lines).toHaveLength(5);
    expect(lines.filter((l) => l.summary.startsWith("Ankles")).map((l) => l.date)).toEqual([
      "2026-08-20",
      "2026-08-23",
      "2026-08-24",
    ]);
  });

  it("says what a sub-minute block and a unit-bearing one actually are", () => {
    // The manifest is the ONE place the athlete reads what they are approving,
    // so the vocabulary that lets a coach write "15s" has to arrive here as
    // fifteen seconds. A duration block's `value` is minutes — 0.25 of one —
    // and the shared stage formatter is what keeps this line, the stored stage
    // summary and the session sheet from disagreeing about it.
    const strides = coachOpSchema.parse({
      kind: "add",
      date: "2026-08-20",
      session: {
        category: "quality",
        title: "Strides",
        durationMinutes: 40,
        run: {
          blocks: [
            { kind: "duration", value: "15 min", intensity: "easy" },
            { kind: "duration", value: "15s", intensity: "interval" },
            { kind: "duration", value: "45s", intensity: "easy" },
            { kind: "duration", value: "90s", intensity: "threshold" },
            { kind: "distance", value: "1km", intensity: "steady" },
          ],
        },
      },
    });
    expect(describeOps([strides])[0]!.detail).toEqual([
      "15 min easy",
      "15s interval",
      "45s easy",
      "90s threshold",
      "1 km steady",
    ]);
  });
});

/**
 * One sample op per kind. The coverage test below fails if the discriminated
 * union grows a kind that is missing here — the same guard the wake prompt's
 * example-coverage test applies to the shapes the model is shown.
 */
const easyRun = {
  category: "easy",
  title: "Easy 40",
  durationMinutes: 40,
  run: { blocks: [{ kind: "duration", value: 40, intensity: "easy" }] },
};
const datedSession = { date: "2026-09-02", session: easyRun };
const shapeWeek = { weekStart: "2026-09-07", volumeTarget: "hold, one quality", keySessions: ["long run"] };

const SAMPLES: Record<CoachOp["kind"], unknown> = {
  ease: { kind: "ease", workoutId: "w1", session: easyRun },
  move: { kind: "move", workoutId: "w1", toDate: "2026-08-20" },
  swap: { kind: "swap", dayA: "2026-08-19", dayB: "2026-08-21" },
  skip: { kind: "skip", workoutId: "w1", reason: "you're travelling" },
  add: { kind: "add", date: "2026-08-20", session: easyRun },
  reshapeWeek: { kind: "reshapeWeek", planId: "cp1", weekStart: "2026-08-24", sessions: [datedSession] },
  firmUp: { kind: "firmUp", planId: "cp1", weekStart: "2026-08-31", sessions: [datedSession] },
  extendPlan: { kind: "extendPlan", planId: "cp1", shapeWeeks: [shapeWeek] },
  windDown: { kind: "windDown", planId: "cp1", sessions: [datedSession] },
  createPlan: {
    kind: "createPlan",
    discipline: "run",
    name: "Post-race block",
    startDate: "2026-08-24",
    endDate: "2026-11-20",
    raceDate: null,
    firmSessions: [datedSession],
    shapeWeeks: [shapeWeek],
  },
  retirePlan: { kind: "retirePlan", planId: "cp1" },
  resolveRaceConflict: { kind: "resolveRaceConflict", keep: "settings" },
  remove: { kind: "remove", workoutId: "w1" },
  restore: { kind: "restore", workoutId: "w1" },
  adjust: { kind: "adjust", workoutId: "w1", durationMinutes: 30 },
};

describe("describeOps — every op kind is described", () => {
  it("has a sample for every kind in the union", () => {
    const advertised = (coachOpSchema.options as Array<{ shape: { kind: { value: CoachOp["kind"] } } }>).map(
      (o) => o.shape.kind.value,
    );
    expect(advertised.filter((k) => !(k in SAMPLES)), "op kinds with no describeOps test").toEqual([]);
  });

  it("produces at least one non-empty line for each, and never a blank summary", () => {
    for (const [kind, raw] of Object.entries(SAMPLES)) {
      const lines = describeOps([coachOpSchema.parse(raw)]);
      expect(lines.length, `${kind} produced no line`).toBeGreaterThan(0);
      for (const l of lines) {
        expect(l.kind, `${kind} mislabelled its line`).toBe(kind);
        expect(l.summary.trim().length, `${kind} produced a blank summary`).toBeGreaterThan(0);
      }
    }
  });

  // R1.7, the owner's copy rule: nothing comes off by itself. Each change says what is done to it, in the passive.
  it("says each session taken off in the passive, never as coming off by itself", () => {
    const changeOf = (kind: CoachOp["kind"]) => describeOps([coachOpSchema.parse(SAMPLES[kind])])[0]!.change;
    expect(changeOf("skip")).toBe("taken off the plan — you're travelling");
    expect(describeOps([coachOpSchema.parse({ kind: "skip", workoutId: "w1" })])[0]!.change).toBe("taken off the plan");
    expect(changeOf("reshapeWeek")).toBe("everything already planned that week is taken off");
    expect(changeOf("windDown")).toBe("what is still planned in these weeks is taken off and replaced by the sessions below");
    expect(changeOf("retirePlan")).toBe("its remaining sessions are taken off the calendar");
    const all = Object.values(SAMPLES).flatMap((raw) => describeOps([coachOpSchema.parse(raw)]).map((l) => l.change));
    expect(all.filter((c) => /\bcomes? off\b/.test(c))).toEqual([]);
  });

  it("puts plan-level ops last and dates the rest", () => {
    const ops = [SAMPLES.retirePlan, SAMPLES.resolveRaceConflict, SAMPLES.add].map((o) =>
      coachOpSchema.parse(o),
    );
    const lines = describeOps(ops);
    expect(lines.map((l) => l.kind)).toEqual(["add", "retirePlan", "resolveRaceConflict"]);
    expect(lines[0]!.date).toBe("2026-08-20");
    expect(lines[1]!.date).toBeNull();
    expect(lines[2]!.date).toBeNull();
  });

  it("says a race conflict's outcome under its \"Resolved\" badge, a passive either way (R1.8 re-check, MINOR 1 and 2)", () => {
    const [settings] = describeOps([coachOpSchema.parse(SAMPLES.resolveRaceConflict)]);
    expect([settings!.summary, settings!.change]).toEqual(["Your race day stands", "the plan's race-labelled session is made a hard session"]);
    const [plan] = describeOps([coachOpSchema.parse({ ...SAMPLES.resolveRaceConflict, keep: "plan" })]);
    expect([plan!.summary, plan!.change]).toEqual(["Race day set to the plan's race date", "the date in your settings is matched to the plan"]);
  });

  it("describes both sides of a swap and both ends of a move", () => {
    const swap = describeOps([coachOpSchema.parse(SAMPLES.swap)]);
    expect(swap.map((l) => l.date)).toEqual(["2026-08-19", "2026-08-21"]);
    // Under the row's "Swapped" badge, before Approve and after it alike (R1.8 review, MINOR 3): no "will be", no repeat.
    expect(swap[0]!.summary).toBe("With Fri 21 Aug's session");
    expect(swap[1]!.summary).toBe("With Wed 19 Aug's session");
    expect(swap.map((l) => l.change)).toEqual([null, null]);

    const planned = new Map<string, PlannedRef>([["w1", { date: "2026-08-18", summary: "Threshold 4×8" }]]);
    const move = describeOps([coachOpSchema.parse(SAMPLES.move)], planned);
    // ONE line, under the destination — the origin is the struck "was"; the
    // destination is the day header's job (manifest dedup, 2026-08-19).
    expect(move.map((l) => [l.date, l.summary, l.was])).toEqual([
      ["2026-08-20", "Threshold 4×8", "Tue 18 Aug"],
    ]);
    // Without the lookup there is only the day it lands on — never invented.
    expect(describeOps([coachOpSchema.parse(SAMPLES.move)]).map((l) => l.date)).toEqual(["2026-08-20"]);
  });

  it("an adjust on a watch-addressed row says the watch is unchanged; an unpushed coach row does not", () => {
    const op = [coachOpSchema.parse(SAMPLES.adjust)];
    const ref = (src: string | null, inPlan: string | null, prog: string | null, verified = "2026-08-20"): PlannedRef => ({
      summary: "Tempo",
      onWatch: hasWatchAddress({
        sourceWorkoutId: src,
        sourceIdInPlan: inPlan,
        sourceProgramId: prog,
        lastVerifiedCorosDate: verified,
      }),
    });
    const onWatch = describeOps(op, new Map([["w1", ref("4738:12", "3", "9")]]));
    expect(onWatch[0]!.summary.endsWith("· watch unchanged")).toBe(true);
    const coachRow = describeOps(op, new Map([["w1", ref("coach-abc", null, null)]]));
    expect(coachRow[0]!.summary).not.toContain("watch unchanged");
    // Audit 1, coach finding 6: a pushed lift eased into content that cannot
    // be pushed is UNPUSHED, which clears `lastVerifiedCorosDate` and keeps the
    // source ids. It is no longer on the watch, so there is nothing "unchanged".
    const unpushed = describeOps(op, new Map([["w1", ref("4738:12", "3", "9", "")]]));
    expect(unpushed[0]!.summary).not.toContain("watch unchanged");
  });

  it("an adjust re-timed by the rule (2026-10-20) says the new structure on one line — never 'watch unchanged', no 'was'", () => {
    const op = [coachOpSchema.parse({ kind: "adjust", workoutId: "w1", durationMinutes: 25 })];
    const ref: PlannedRef = { date: "2026-08-20", summary: "Tempo", durationMinutes: 35, onWatch: true, retime: { minutes: 25, summary: "3 × 5 min (was 5 × 5)" } };
    const [line] = describeOps(op, new Map([["w1", ref]]));
    expect(line).toMatchObject({ date: "2026-08-20", summary: "Tempo 35 → 25 min · 3 × 5 min (was 5 × 5)", was: null, change: null });
    // The rule's minutes, not the coach's: the count closest to 27 makes 25.
    const asked27 = describeOps([coachOpSchema.parse({ kind: "adjust", workoutId: "w1", durationMinutes: 27 })], new Map([["w1", ref]]));
    expect(asked27[0]!.summary).toBe("Tempo 35 → 25 min · 3 × 5 min (was 5 × 5)");
    // One block: its length says it all.
    const block = describeOps(op, new Map([["w1", { ...ref, summary: "Easy run", retime: { minutes: 25, summary: "" } }]]));
    expect(block[0]!.summary).toBe("Easy run 35 → 25 min");
    // A length unknown before: just the new one.
    const unknown = describeOps(op, new Map([["w1", { summary: "Tempo", retime: { minutes: 25, summary: "3 × 5 min (was 5 × 5)" } }]]));
    expect(unknown[0]!.summary).toBe("Tempo — 25 min · 3 × 5 min (was 5 × 5)");
  });

  it("the manifest and the worker read ONE watch-address predicate", () => {
    const rows = [
      { sourceWorkoutId: "4738:12", sourceIdInPlan: "3", sourceProgramId: "9", lastVerifiedCorosDate: "2026-08-20" },
      { sourceWorkoutId: "4738:12", sourceIdInPlan: "3", sourceProgramId: "9", lastVerifiedCorosDate: "" },
      { sourceWorkoutId: "coach-abc", sourceIdInPlan: "3", sourceProgramId: "9", lastVerifiedCorosDate: "2026-08-20" },
      { sourceWorkoutId: "4738:12", sourceIdInPlan: null, sourceProgramId: "9", lastVerifiedCorosDate: "2026-08-20" },
      { sourceWorkoutId: "4738:12", sourceIdInPlan: "3", sourceProgramId: null, lastVerifiedCorosDate: "2026-08-20" },
    ];
    expect(rows.map(hasWatchAddress)).toEqual(rows.map((r) => watchAddressOf(r) !== null));
    expect(watchAddressOf(rows[0]!)).toEqual({
      corosPlanId: "4738",
      idInPlan: "3",
      programId: "9",
      happenDay: "2026-08-20",
    });
  });

  it("a remove says the session comes off the watch only when the app pushed it there", () => {
    // Ruling A1 (b): removing a session the app pushed unpushes it; an imported
    // or never-pushed session's watch copy is not touched, and the card says so.
    const op = [coachOpSchema.parse({ kind: "remove", workoutId: "w1" })];
    const pushed = describeOps(op, new Map([["w1", { summary: "Easy 30", appPushed: true }]]));
    expect(pushed[0]!.change).toBe(
      "taken off the plan entirely — not counted as a missed or rested day · taken off your watch",
    );
    const imported = describeOps(op, new Map([["w1", { summary: "Easy 30", onWatch: true }]]));
    expect(imported[0]!.change).toBe(
      "taken off the plan entirely — not counted as a missed or rested day · your watch is not changed",
    );
    expect(describeOps(op)[0]!.change).toContain("your watch is not changed");
  });

  it("renders a circuit as rounds rather than as loose sets", () => {
    const op = coachOpSchema.parse({
      kind: "add",
      date: "2026-08-20",
      session: {
        category: "yoga",
        title: "Ankles and hips",
        durationMinutes: 10,
        mobility: {
          rounds: 2,
          exercises: [
            { name: "Couch stretch", sets: 1, holdSeconds: 45, perSide: true },
            { name: "Ankle rocks", sets: 1, reps: 12, perSide: true, restSeconds: 0 },
          ],
        },
      },
    });
    expect(describeOps([op])[0]!.detail).toEqual([
      "2 rounds: Couch stretch 1×45s/side · Ankle rocks 1×12/side, no rest",
    ]);
  });

  it("lists a created plan's firm sessions and its sketched weeks", () => {
    const lines = describeOps([coachOpSchema.parse(SAMPLES.createPlan)]);
    expect(lines.map((l) => l.date)).toEqual(["2026-08-24", "2026-09-02", "2026-09-07"]);
    expect(lines[0]!.summary).toBe("New plan: Post-race block · Mon 24 Aug to Fri 20 Nov");
    expect(lines[2]!.summary).toBe("Week of Mon 7 Sep — hold, one quality");
    expect(lines[2]!.change).toBe("sketched: long run");
  });

  it("says plainly whose a new block is: the plan it continues by its name, a new plan it starts, or neither for an old op", () => {
    const base = SAMPLES.createPlan as Record<string, unknown>;
    const continuing = describeOps([coachOpSchema.parse({ ...base, continuesPlanId: "plan-x" })], undefined, new Map([["plan-x", "Synthetic running"]]))[0]!;
    expect(continuing.summary).toBe("Next phase: Post-race block · Mon 24 Aug to Fri 20 Nov");
    expect(continuing.change).toBe('continues "Synthetic running"');
    expect(describeOps([coachOpSchema.parse({ ...base, continuesPlanId: "plan-x" })])[0]!.change).toBe("continues one of your plans");
    const starting = describeOps([coachOpSchema.parse({ ...base, newPlan: { name: "Fresh start", purpose: "Be sturdy" } })])[0]!;
    expect(starting.summary).toBe("New plan: Post-race block · Mon 24 Aug to Fri 20 Nov");
    expect(starting.change).toBe('starts a new plan, "Fresh start"');
    expect(describeOps([coachOpSchema.parse(base)])[0]!.change).toBeNull();
  });
});

describe("a day and a span, as the athlete reads them (fix wave 3B, B-I3)", () => {
  it("a day is its weekday, date and month; a span says the month once when it doesn't change", () => {
    expect(dayLabel("2026-10-17")).toBe("Sat 17 Oct");
    expect(dayRangeLabel("2026-10-16", "2026-10-22")).toBe("Fri 16 – Thu 22 Oct");
    expect(dayRangeLabel("2026-10-30", "2026-11-05")).toBe("Fri 30 Oct – Thu 5 Nov");
    expect(dayRangeLabel("2026-12-30", "2027-01-02")).toBe("Wed 30 Dec – Sat 2 Jan");
    expect(dayRangeLabel("2026-10-17", "2026-10-17")).toBe("Sat 17 Oct");
    // Not a date: as it came, never a thrown error on a line the athlete reads.
    expect(dayRangeLabel("someday", "2026-10-17")).toBe("someday – Sat 17 Oct");
  });
});
