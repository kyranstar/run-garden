/**
 * THE RANGE BUILD IS THE PER-DAY BUILD (perf/range-built-garden): `loadDayInputs` against the per-day derivation as it
 * stood (`referenceDayInput`, garden-day-input-reference.ts), on whatever history the calling suite seeded.
 *
 * Two ways a day is built, both checked byte for byte (JSON.stringify — the stored form, key order included):
 *
 *  - AS A READ BUILDS IT ("stored"): every day of the history with the stored inputs as they stand — the per-day
 *    reference, `buildDayInput` (now the range loader over one day), and the whole history as one "stored" range.
 *  - AS THE WALK BUILDS IT ("built"): from `from` on, each day built and written before the next, as walkForward wrote
 *    them — the per-day reference in one copy of the database, the range loader in windows of several sizes in others
 *    (each window's days written before the next window is built, as the walk does). Twice: with the stored inputs from
 *    `from` on cleared first in every copy, as a replay purges them; and with them left as they are, as a walk finds the
 *    rows a walk killed part-way wrote past garden_state (the per-day walk overwrote each before the next day read it).
 */
import { expect } from "vitest";
import { and, eq, gte } from "drizzle-orm";
import { schema } from "@rg/database";
import { addDays, type LocalDate, type UserPreferences } from "@rg/domain";
import type { GardenDayInput } from "@rg/garden-engine";
import type { Db } from "../src/services/db.js";
import { buildDayInput, loadDayInputs } from "../src/services/garden-sync.js";
import { referenceDayInput } from "./garden-day-input-reference.js";
import { cloneTestDb } from "./helpers.js";

const { gardenDayInputs } = schema;

const STAMP = "2026-01-01T00:00:00.000Z";

async function write(db: Db, userId: string, input: GardenDayInput): Promise<void> {
  const value = input as unknown as Record<string, unknown>;
  await db
    .insert(gardenDayInputs)
    .values({ id: `${userId}:${input.date}`, userId, date: input.date, input: value, updatedAt: STAMP })
    .onConflictDoUpdate({ target: gardenDayInputs.id, set: { input: value, updatedAt: STAMP } });
}

async function clearFrom(db: Db, userId: string, from: LocalDate): Promise<void> {
  await db.delete(gardenDayInputs).where(and(eq(gardenDayInputs.userId, userId), gte(gardenDayInputs.date, from)));
}

const days = (from: LocalDate, to: LocalDate): LocalDate[] => {
  const out: LocalDate[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

export interface RangeProof {
  /** Days compared as a read builds them. */
  storedDays: number;
  /** Days compared as the walk builds them, per window size. */
  builtDays: number;
  /** The per-day reference's inputs, as the walk built them after a purge: what the calling suite can inspect. */
  reference: GardenDayInput[];
}

/**
 * Prove the range loader equal to the per-day build on `db` (left as it was: every rebuild runs in a copy) for every day
 * from `from` through `to`, read-built over [`readFrom` ?? `from`, `to`].
 */
export async function proveRangeBuild(
  db: Db,
  userId: string,
  prefs: UserPreferences,
  from: LocalDate,
  to: LocalDate,
  opts: { readFrom?: LocalDate; windows?: number[] } = {},
): Promise<RangeProof> {
  // As a read builds them: each day with the stored inputs as they stand.
  const readDays = days(opts.readFrom ?? from, to);
  const asRead = cloneTestDb(db);
  const perDay: string[] = [];
  for (const d of readDays) {
    const expected = JSON.stringify(await referenceDayInput(asRead, userId, d, prefs));
    perDay.push(expected);
    expect(JSON.stringify(await buildDayInput(asRead, userId, d, prefs)), `buildDayInput ${d}`).toBe(expected);
  }
  const wholeRead = (await loadDayInputs(asRead, userId, readDays[0]!, to, prefs, "stored")).map((i) => JSON.stringify(i));
  expect(wholeRead).toEqual(perDay);

  let reference: GardenDayInput[] = [];
  for (const purged of [true, false]) {
    // As the walk builds them: the per-day reference, each day written before the next.
    const refDb = cloneTestDb(db);
    if (purged) await clearFrom(refDb, userId, from);
    const built: GardenDayInput[] = [];
    for (const d of days(from, to)) {
      const input = await referenceDayInput(refDb, userId, d, prefs);
      built.push(input);
      await write(refDb, userId, input);
    }
    if (purged) reference = built;
    const expected = built.map((i) => JSON.stringify(i));

    // The range loader, a window at a time, each window written before the next is built.
    const windows = opts.windows ?? [1, 2, 3, 7, 31, days(from, to).length];
    for (const span of windows) {
      const rangeDb = cloneTestDb(db);
      if (purged) await clearFrom(rangeDb, userId, from);
      const got: string[] = [];
      for (let start = from; start <= to; start = addDays(start, span)) {
        const end = addDays(start, span - 1) < to ? addDays(start, span - 1) : to;
        const loaded = await loadDayInputs(rangeDb, userId, start, end, prefs, "built");
        expect(loaded.map((i) => i.date)).toEqual(days(start, end));
        for (const input of loaded) {
          got.push(JSON.stringify(input));
          await write(rangeDb, userId, input);
        }
      }
      const label = `window ${span}${purged ? "" : ", stale rows in range"}`;
      expect(got.length, label).toBe(expected.length);
      for (let i = 0; i < expected.length; i++) expect(got[i], `${label}, ${built[i]!.date}`).toBe(expected[i]);
    }
  }
  return { storedDays: readDays.length, builtDays: reference.length, reference };
}
