/**
 * A synthetic year for Wrapped's tests (and its screenshots): a runner who lifts twice a week, does yoga on Fridays,
 * hikes most months, races a half in April and took two weeks off in March. Built through the real fold
 * (`computeWrapped`), from a seeded generator, so every run gets the same year. Synthetic data only.
 */
import { computeWrapped, type WrappedActivityRow, type WrappedInput } from "@rg/analytics";
import { wrappedWindowFor, type WrappedDto } from "@rg/domain";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

export function syntheticYearInput(today = "2026-12-08"): WrappedInput {
  const r = rng(2026);
  const window = wrappedWindowFor(2026, today)!;
  const acts: WrappedActivityRow[] = [];
  const base = (date: string, o: Partial<WrappedActivityRow>): WrappedActivityRow => ({
    date,
    minute: null,
    sport: "run",
    category: null,
    seconds: 1800,
    meters: null,
    elevationMeters: null,
    avgHr: null,
    cadenceSpm: null,
    bestKmSecPerKm: null,
    tempC: null,
    windKph: null,
    feel: null,
    title: null,
    ...o,
  });
  const sleep: WrappedInput["sleep"] = [];
  const health: WrappedInput["health"] = [];
  for (let day = new Date(Date.UTC(2026, 0, 1)); iso(day) <= window.to; day = new Date(day.getTime() + 86_400_000)) {
    const date = iso(day);
    const doy = Math.round((day.getTime() - Date.UTC(2026, 0, 1)) / 86_400_000);
    const dow = (day.getUTCDay() + 6) % 7; // Monday 0
    const season = Math.sin(((doy - 100) / 365) * Math.PI * 2); // −1 midwinter, +1 midsummer
    const tempC = 13 + season * 12 + (r() - 0.5) * 8;
    const sick = date >= "2026-03-09" && date <= "2026-03-22";
    const progress = doy / 342;
    health.push({ date, rhr: 56 - progress * 6 + (r() - 0.5) * 3, vo2: 47 + progress * 4 });
    if (r() > 0.12) {
      const bed = 22 * 60 + 30 + Math.round((r() - 0.3) * 80);
      sleep.push({ date, seconds: Math.round((6.6 + r() * 1.5) * 3600), bedMinute: bed % 1440 });
    }
    if (sick) continue;
    if ((dow === 1 || dow === 3) && r() > 0.1) {
      const km = 6 + r() * 4;
      const pace = 330 - progress * 20 + (r() - 0.5) * 20;
      acts.push(base(date, { minute: 6 * 60 + 20 + Math.round(r() * 60), meters: km * 1000, seconds: Math.round(km * pace), avgHr: 142 + r() * 10, cadenceSpm: 170 + r() * 6, bestKmSecPerKm: pace - 25 - r() * 20, tempC, windKph: r() * 30, elevationMeters: 40 + r() * 80, feel: 3 + Math.round(r() * 2) }));
    }
    if (dow === 5) {
      const km = date === "2026-04-11" ? 21.1 : 10 + progress * 9 + r() * 3;
      const pace = date === "2026-04-11" ? 286 : 345 - progress * 15;
      acts.push(base(date, { minute: 7 * 60 + 30 + Math.round(r() * 45), meters: km * 1000, seconds: Math.round(km * pace), avgHr: 148 + r() * 8, cadenceSpm: 168 + r() * 6, bestKmSecPerKm: pace - 20, tempC, windKph: r() * 35, elevationMeters: 80 + r() * 150, feel: 4, category: date === "2026-04-11" ? "race" : "long" }));
    }
    if ((dow === 0 || dow === 2) && r() > 0.15) {
      acts.push(base(date, { sport: "strength", minute: 18 * 60 + Math.round(r() * 50), seconds: 2400 + Math.round(r() * 1200), avgHr: 112 + r() * 10 }));
    }
    if (dow === 4 && r() > 0.25) {
      acts.push(base(date, { sport: "yoga", minute: 19 * 60 + 30, seconds: 1800 + Math.round(r() * 900) }));
    }
    if (dow === 6 && r() > 0.7) {
      const summer = season > 0.3;
      acts.push(base(date, { sport: summer ? "hike" : "walk", minute: 9 * 60 + Math.round(r() * 120), seconds: summer ? 10800 + Math.round(r() * 7200) : 3600, meters: summer ? 14000 : 5000, elevationMeters: summer ? 500 + r() * 700 : 30, cadenceSpm: 110, tempC, windKph: r() * 25 }));
    }
  }

  const strengthMoves = [
    ["Goblet squat", 24],
    ["Romanian deadlift", 40],
    ["Push-up", 0],
    ["Bent-over row", 22],
    ["Split squat", 16],
    ["Side plank", 0],
  ] as const;
  const moves: WrappedInput["strength"]["moves"] = [];
  const lifts = acts.filter((a) => a.sport === "strength");
  for (const [i] of lifts.entries()) {
    for (const [name, kg] of strengthMoves) {
      if (r() < 0.25) continue;
      const sets = 3;
      const reps = 8 + Math.round(r() * 4);
      moves.push({ name, sets, reps: sets * reps, kg: sets * reps * (kg + Math.floor(i / 10)) });
    }
  }
  const mobility = ["Dead bug", "Cat-cow", "World's greatest stretch", "Hip airplane", "Bird dog", "Couch stretch", "90/90 switch", "Glute bridge", "Chin tuck", "Thoracic rotation", "Wall angel", "Shaking (TRE)", "Calf raise", "Pigeon"];
  const moveSessions: string[][] = [];
  for (let i = 0; i < lifts.length + 40; i++) {
    moveSessions.push(mobility.filter((_, k) => r() < 0.9 - k * 0.055));
  }

  return {
    window,
    activities: acts,
    health,
    sleep,
    strength: { sessions: lifts.length, moves },
    moveSessions,
    garden: {
      unlocked: [
        { speciesId: "birch", name: "Paper birch", rarity: "common", category: "tree", date: "2026-02-14" },
        { speciesId: "poppy", name: "Field poppy", rarity: "common", category: "flower", date: "2026-04-11" },
        { speciesId: "iris", name: "Meadow iris", rarity: "uncommon", category: "flower", date: "2026-05-30" },
        { speciesId: "maple", name: "Field maple", rarity: "uncommon", category: "tree", date: "2026-07-04" },
        { speciesId: "ginkgo", name: "Ginkgo", rarity: "rare", category: "tree", date: "2026-09-19" },
        { speciesId: "aster", name: "Wood aster", rarity: "common", category: "flower", date: "2026-10-03" },
      ],
      planted: 48,
      plantsAtStart: 14,
      plantsNow: 55,
      wildlife: [
        { kind: "bees", date: "2026-04-20" },
        { kind: "butterflies", date: "2026-06-02" },
        { kind: "frogs", date: "2026-08-15" },
      ],
      visitors: [
        { kind: "deer", first: false },
        { kind: "heron", first: true },
      ],
    },
    coach: { yours: 212, coach: 340, busiest: { date: "2026-10-27", count: 18 } },
    saves: { moves: 9 },
    races: [{ date: "2026-04-11", title: "Spring half", meters: 21100, seconds: 6035 }],
  };
}

export function syntheticYear(today?: string): WrappedDto {
  return computeWrapped(syntheticYearInput(today));
}
