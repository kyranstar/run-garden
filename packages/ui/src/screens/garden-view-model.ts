/**
 * The garden page's read (`GET /api/garden`, domain `garden-dto.ts`) as the screen uses it: every field typed, and the
 * fields a cached payload from an older server may lack given their fallbacks here, once — so the screen reads a view
 * model and casts nothing. Pure, so it is unit-tested on its own (test/garden-view-model.test.ts).
 */
import { useMemo } from "react";
import type {
  DisciplineBalance,
  GardenCodexEntry,
  GardenConditionWord,
  GardenDto,
  GardenFeedEvent,
  GardenRestModeDto,
  GardenSeenDto,
  GardenSnapshot,
  GardenSpeciesView,
} from "@rg/domain";

/** Fields added to the read after it first shipped: a payload cached before each one existed lacks it. */
type AddedLater =
  | "events"
  | "species"
  | "codex"
  | "wildlife"
  | "visitor"
  | "visitors"
  | "anniversary"
  | "seen"
  | "balance"
  | "adventure"
  | "lastRunDate"
  | "runDecayPausedToday"
  | "dewToday"
  | "todayHeld";

/** The read as it may come back from the query cache: today's server's DTO, or one cached before a field existed. */
export type CachedGardenDto = Omit<GardenDto, AddedLater> & Partial<Pick<GardenDto, AddedLater>>;

export interface GardenViewModel {
  snapshot: GardenSnapshot;
  condition: GardenConditionWord;
  /** The feed: today's previewed events first, then the durable rows. */
  events: GardenFeedEvent[];
  species: GardenSpeciesView[];
  restMode: GardenRestModeDto;
  /** Undefined only from a payload cached before the balance existed: the bars stay away then. */
  balance: DisciplineBalance | undefined;
  /** Undefined only from a payload cached before the adventure shield existed. */
  adventure: GardenDto["adventure"] | undefined;
  lastRunDate: string | null;
  codex: GardenCodexEntry[];
  wildlife: GardenDto["wildlife"];
  visitor: GardenDto["visitor"];
  visitors: GardenDto["visitors"];
  anniversary: string | null;
  seen: GardenSeenDto | null;
  /** Undefined from a payload cached before the field existed: the screen falls back to its own proxy then. */
  runDecayPausedToday: boolean | undefined;
  dewToday: boolean;
  todayHeld: boolean;
}

export function gardenViewModel(dto: CachedGardenDto): GardenViewModel {
  return {
    snapshot: dto.snapshot,
    condition: dto.condition,
    events: dto.events ?? [],
    species: dto.species ?? [],
    restMode: dto.restMode,
    balance: dto.balance,
    adventure: dto.adventure,
    lastRunDate: dto.lastRunDate ?? null,
    codex: dto.codex ?? [],
    wildlife: dto.wildlife ?? [],
    visitor: dto.visitor ?? null,
    visitors: dto.visitors ?? [],
    anniversary: dto.anniversary ?? null,
    seen: dto.seen ?? null,
    runDecayPausedToday: dto.runDecayPausedToday,
    dewToday: dto.dewToday ?? false,
    todayHeld: dto.todayHeld ?? false,
  };
}

/** The view model of the garden query's data: one per payload, so it changes exactly when the payload does. */
export function useGardenView(dto: CachedGardenDto | undefined): GardenViewModel | undefined {
  return useMemo(() => (dto ? gardenViewModel(dto) : undefined), [dto]);
}
