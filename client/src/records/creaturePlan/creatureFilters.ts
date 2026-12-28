/** Which creatures the handbook lists, and in what order: by what they are like, and by what the player has collected */
import { indexCreatureAlbum } from '@/catalog/creatureAlbum';
import { matchesHandbookQuery } from '@/catalog/gameNames';
import {
  creatureInArea,
  creatures,
  creatureSets,
  matchesCreatureSeason,
  matchesCreatureStarseaScope,
  matchesCreatureTime,
  matchesCreatureWeather,
  type Creature,
  type CreatureAreaFilter,
  type CreatureKind,
  type CreatureMatchMode,
} from '@/catalog/handbookCreatures';
import { matchesProgress } from '@/records/marks';

export type CreatureSortMode = 'default' | 'missingFirst' | 'rankDesc' | 'priceDesc';

export interface CreatureFilters {
  area: CreatureAreaFilter;
  kind: 'all' | CreatureKind;
  query: string;
  progress: 'all' | 'missing' | 'owned';
  season: string;
  time: string;
  weather: string;
  rank: string;
  habitat?: string;
  starseaScope?: string;
  matchMode?: CreatureMatchMode;
  sortBy?: CreatureSortMode;
}

export function createDefaultCreatureFilters(area: CreatureAreaFilter = 'all'): CreatureFilters {
  return {
    area,
    kind: 'all',
    query: '',
    progress: 'all',
    season: 'any',
    time: 'any',
    weather: 'any',
    rank: 'any',
    habitat: 'any',
    starseaScope: 'any',
    matchMode: 'pool',
    sortBy: 'default',
  };
}

export function sortCreatures(
  list: readonly Creature[],
  sortBy: CreatureSortMode,
  owned: ReadonlySet<string>,
): Creature[] {
  if (sortBy === 'default') return [...list];
  const copy = [...list];
  copy.sort((a, b) => {
    if (sortBy === 'missingFirst') {
      const aOwned = owned.has(a.id) ? 1 : 0;
      const bOwned = owned.has(b.id) ? 1 : 0;
      if (aOwned !== bOwned) return aOwned - bOwned;
      if (b.rank !== a.rank) return b.rank - a.rank;
      return (b.price ?? -1) - (a.price ?? -1);
    }
    if (sortBy === 'rankDesc') {
      if (b.rank !== a.rank) return b.rank - a.rank;
      if ((b.price ?? -1) !== (a.price ?? -1)) return (b.price ?? -1) - (a.price ?? -1);
      const aOwned = owned.has(a.id) ? 1 : 0;
      const bOwned = owned.has(b.id) ? 1 : 0;
      return aOwned - bOwned;
    }
    const priceDiff = (b.price ?? -1) - (a.price ?? -1);
    if (priceDiff !== 0) return priceDiff;
    return b.rank - a.rank;
  });
  return copy;
}

export function filterCreatures(
  filters: CreatureFilters,
  owned: ReadonlySet<string>,
  allowedIds?: ReadonlySet<string>,
): Creature[] {
  const habitat = filters.habitat ?? 'any';
  const matchMode = filters.matchMode ?? 'pool';
  const sortBy = filters.sortBy ?? 'default';

  const matched = creatures.filter((creature) => {
    if (allowedIds && !allowedIds.has(creature.id)) return false;
    const setName = creature.set ? creatureSets.get(creature.set)?.names : undefined;
    return creatureInArea(creature, filters.area) &&
      (filters.area !== 'starsea' || matchesCreatureStarseaScope(creature, filters.starseaScope)) &&
      (filters.kind === 'all' || creature.kind === filters.kind) &&
      (habitat === 'any' || creature.habitat === habitat) &&
      matchesProgress(filters.progress, owned.has(creature.id)) &&
      matchesCreatureSeason(creature, filters.season, matchMode) &&
      matchesCreatureTime(creature, filters.time, matchMode) &&
      matchesCreatureWeather(creature, filters.weather, matchMode) &&
      (filters.rank === 'any' || String(creature.rank) === filters.rank) &&
      matchesHandbookQuery(filters.query, ...Object.values(creature.names), ...Object.values(setName ?? {}));
  });

  return sortCreatures(matched, sortBy, owned);
}

const album = indexCreatureAlbum(creatures);

/** The same list in the order of the game's album, each set with how many of it are collected */
export function filterCreatureAlbum(visible: readonly Creature[], owned: ReadonlySet<string>) {
  const ids = new Set(visible.map((item) => item.id));
  return album.map((group) => ({
    ...group,
    total: group.slots.length,
    collected: group.slots.filter(({ item }) => owned.has(item.id)).length,
    slots: group.slots.filter(({ item }) => ids.has(item.id)),
  })).filter((group) => group.slots.length > 0);
}
