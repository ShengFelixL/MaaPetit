/** 玩家自愿记的花田实测：那天开了几朵，和当时算的差多少。留在这台设备上，几个账号共用。这里只算，怎么存在 `flowerJournalStore.ts` */
import { validSnapshot, type GardenSnapshot } from '@/catalog/flowerGarden';

/** 按品质数开出来的花，`actual` 照这个顺序 */
export const grades = ['common', 'blue', 'purple', 'gold'] as const;

export interface Observation {
  id: string;
  day: string;
  version: string;
  weather: string;
  stage: string;
  watered: boolean;
  guest: number;
  npc: number;
  rate: number;
  garden: GardenSnapshot;
  predicted: number;
  /** 每种品质开了几朵；null 是那天没数成 */
  actual: number[] | null;
  byproducts: number;
  /** 别的花田可能串了过来 */
  interference: boolean;
}

/** 存着的一条；读不出来是 null。`id` 可能还没有：以前存的不带 */
export function readObservation(stored: unknown): (Omit<Observation, 'id'> & { id?: unknown }) | null {
  const row = stored as Observation;
  return row && validSnapshot(row.garden) &&
    [row.day, row.version, row.weather, row.stage].every(v => typeof v === 'string') &&
    [row.predicted, row.rate, row.guest, row.npc, row.byproducts].every(Number.isFinite) &&
    (row.actual === null || (Array.isArray(row.actual) && row.actual.length === 4 &&
      row.actual.every(n => Number.isInteger(n) && n >= 0))) ? row : null;
}

/** 没数成的和可能串了的不算在内 */
export function summarizeJournal(rows: readonly Observation[]) {
  const groups = new Map<string, { garden: GardenSnapshot; n: number; delta: number }>();
  const totals = grades.map(() => 0);
  const days = new Map<string, number>();
  for (const { day, actual, garden, predicted, interference } of rows) {
    if (!actual || interference) continue;
    const count = actual.reduce((a, b) => a + b, 0);
    actual.forEach((n, i) => { totals[i] += n; });
    days.set(day, (days.get(day) ?? 0) + count);
    const key = JSON.stringify(garden);
    const group = groups.get(key) ?? { garden, n: 0, delta: 0 };
    group.n++;
    group.delta += count - predicted;
    groups.set(key, group);
  }
  return { totals, days: [...days].sort(([a], [b]) => a.localeCompare(b)), groups: [...groups.values()] };
}
