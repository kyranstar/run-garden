/**
 * The garden's wire: what `GET /api/garden` and `GET /api/garden/timeline` answer, declared once. The worker builds
 * these (services/garden-sync.ts `buildGardenView`, routes/garden.ts) and checks its answer against them with
 * `satisfies`, so a field it stops sending or starts sending differently is a compile error; the typed client
 * (`@rg/api-client`) returns them as they are, and the UI's `garden-view-model.ts` reads them without casts.
 */
import type { GardenConditionWord, GardenEvent, GardenEventKind, PlantCategory } from "./garden.js";
import type { DisciplineBalance, GardenSnapshot, SpeciesRarity, SpeciesUnlockStatus } from "./garden-snapshot.js";
import type { LocalDate } from "./time.js";

/** The garden's rare visitors (the worker's services/visitors.ts decides who comes and when). */
export type VisitorKind = "deer" | "heron" | "owl" | "fox" | "luna_moth";

/** An unlocked species on the roster. */
export interface GardenSpeciesView {
  speciesId: string;
  name: string;
  /** Absent only for a species id the catalog no longer knows. */
  category: PlantCategory | undefined;
  rarity: SpeciesRarity | undefined;
  unlockedOn: string;
  livingCount: number;
}

/** A codex entry: every species, unlocked or locked, with its hint, real progress and how many are living. */
export type GardenCodexEntry = SpeciesUnlockStatus & { unlockedOn: string | null; livingCount: number };

/** Arrival watermark as the read gives it (see POST /api/garden/seen). */
export interface GardenSeenDto {
  lastSeenDate: string;
  lastSeenSeq: number;
  celebratedSpeciesIds: string[];
  /** Server-stamped on every write: the arrival admission logic (C13) uses it to tell a genuinely rebuilt event
   * (resimulateFrom, createdAt AFTER this) apart from an ordinary one that's simply behind the watermark. */
  updatedAt: string;
}

/** The renderable garden (`buildGardenView`): shared by the page route and the device-authed ambient read. */
export interface GardenViewDto {
  snapshot: GardenSnapshot;
  condition: GardenConditionWord;
  species: GardenSpeciesView[];
  /**
   * Non-persisted events from previewing *today* (rain from a run completed hours ago, plants taking root). The
   * durable simulation only records a day once it's over, but feedback must be same-day: these are what tomorrow's
   * persistence will record for today, computed early. Deterministic, so the durable replay converges to exactly this.
   */
  previewEvents: GardenEvent[];
  /** Arrival watermark (null = never marked; see POST /api/garden/seen). */
  seen: GardenSeenDto | null;
  /** Garden-birthday line, on the anniversary of `createdDate` (age ≥ 1y). */
  anniversary: string | null;
  /** Every species — unlocked and locked — with hints and real progress. */
  codex: GardenCodexEntry[];
  /** The nearest locked species: the "1 more week and it arrives" nudges. */
  nextUnlocks: SpeciesUnlockStatus[];
  /** Wildlife visitors: who's here now and what draws each kind. */
  wildlife: Array<{ kind: string; present: boolean; hint: string }>;
  /** Today's rare visitor, if the pattern and the seeded roll line up. */
  visitor: { kind: VisitorKind; line: string } | null;
  /** The rare-visitor ledger: every kind with sightings and its earn hint. */
  visitors: Array<{
    kind: VisitorKind;
    count: number;
    lastSeen: string | null;
    hint: string;
  }>;
  /** How balanced run/strength/yoga are right now, from the current snapshot state. */
  balance: DisciplineBalance;
  /** Today's adventure shield: sheltered day + what to name in the caption. */
  adventure: { frozenToday: boolean; graceDay: boolean; lastSport: string | null; lastDate: string | null };
  /** Dew this morning (option C, 0020): a settled night on a tended garden.
   * The forecast speaks for it; the scene reads it from the snapshot itself. */
  dewToday: boolean;
  /**
   * True calendar date of the most recent completed run activity (any discipline-agnostic run, matched or unmatched
   * to a planned workout) — null if none ever recorded. C2 (round 2): the decay clock (`balance.run.days`) freezes on
   * shielded/rest days, so it can sit BEHIND real recency once a past shield has ended; the HUD caption needs the true
   * date to stop presenting a paused count as fresh fact.
   */
  lastRunDate: LocalDate | null;
  /**
   * audit#2: does the sim's run-decay clock hold still through TODAY? True on sheltered days — plan gap, observed rest
   * (planned, mercy, or race taper), adventure freeze/grace, rest mode — the exact conditions simulateDay's decay path
   * consults, read from the same fold that rendered `snapshot`. The UI's projected decay must freeze on the sim's own
   * shelter set, not re-derive an approximation ("no next workout") that can contradict the durable clock in either
   * direction.
   */
  runDecayPausedToday: boolean;
  /**
   * The snapshot holds today open (review 2026-12-14, card 2): the preview folded today with its end-of-day costs
   * held, so a forecast counted from it is one day early — tonight's drying is `inDays` 1, not 0. False when the
   * durable sim already closed today or the preview did not run. Absent from payloads cached before it existed.
   */
  todayHeld?: boolean;
}

/** A previewed event of today's: not a row yet, so no `userId` or `createdAt`; its id is prefixed with the user's. */
export type GardenPreviewEvent = GardenEvent & { preview: true; userId?: never; createdAt?: never };

/** A durable event: the `garden_events` row as stored, every column (an empty optional column is `null`, not absent). */
export interface GardenStoredEvent {
  id: string;
  userId: string;
  kind: GardenEventKind;
  date: string;
  seq: number;
  workoutId: string | null;
  activityId: string | null;
  workoutCategory: string | null;
  plantId: string | null;
  speciesId: string | null;
  wildlifeId: string | null;
  detail: string | null;
  simulationVersion: number;
  createdAt: string;
  preview?: never;
}

/** One line of the garden's feed: today's previewed events lead, newest first, then the latest durable rows. */
export type GardenFeedEvent = GardenPreviewEvent | GardenStoredEvent;

export interface GardenRestModeDto {
  active: boolean;
  until: string | null;
}

/** `GET /api/garden`: the renderable garden, its event feed, and rest mode. */
export interface GardenDto extends GardenViewDto {
  events: GardenFeedEvent[];
  restMode: GardenRestModeDto;
}

/** One day of `GET /api/garden/timeline`: just what the scene and its condition label need for a past day. */
export interface GardenTimelineDayDto {
  date: LocalDate;
  view: { snapshot: GardenSnapshot; condition: GardenConditionWord };
}

/** `GET /api/garden/timeline`: every durably simulated day, ascending. */
export interface GardenTimelineDto {
  days: GardenTimelineDayDto[];
}
