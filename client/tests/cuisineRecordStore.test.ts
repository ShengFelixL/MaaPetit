import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CuisineRecord, CuisineRecordPatch, CuisineRecordView } from '@/services/cuisineRecordService';

const backend = vi.hoisted(() => ({
  records: new Map<string, CuisineRecord>(),
  active: 'CN:100001' as string,
  patches: [] as { key: string | null; patch: CuisineRecordPatch }[],
}));

vi.mock('@/services/hostClient', () => ({ watchJournal: () => () => {} }));
vi.mock('@/services/cuisineRecordService', async () => {
  const { applyPatch } = await import('@/stores/cuisineRecordStore');
  const empty = (): CuisineRecord => ({ schema_version: 1, cooking_level: null, recipes: {}, inventory: null, updated_at: null });
  const view = (key: string): CuisineRecordView => ({
    selected_key: key,
    active_key: backend.active,
    accounts: [],
    record: backend.records.get(key) ?? empty(),
  });
  return {
    fetchCuisineRecord: vi.fn(async (key: string | null) => view(key ?? backend.active)),
    updateCuisineRecord: vi.fn(async (key: string | null, patch: CuisineRecordPatch) => {
      const selected = key ?? backend.active;
      backend.patches.push({ key, patch });
      const next = applyPatch(view(selected), patch);
      backend.records.set(selected, next.record);
      return next;
    }),
  };
});

import { applyPatch, cuisineDishProgressStorage, useCuisineRecordStore } from '@/stores/cuisineRecordStore';
import { commitAlbumSync, planAlbumSync, setDishProgressStorage } from '@/utils/albumProgress';
import {
  LEGACY_OWNED_STORAGE_KEY,
  OWNED_MIGRATED_STORAGE_KEY,
  collectedRecipeChanges,
  ownedRecipeIds,
} from '@/utils/cuisineOwnedRecipes';
import { CUISINE_RECIPES } from '@/utils/cuisineRecipes';

class MemoryStorage {
  readonly store = new Map<string, string>();
  getItem(key: string) {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.store.set(key, String(value));
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
}

const [dishA, dishB, dishC] = CUISINE_RECIPES;
const record = (overrides: Partial<CuisineRecord> = {}): CuisineRecord => ({
  schema_version: 1,
  cooking_level: null,
  recipes: {},
  inventory: null,
  updated_at: null,
  ...overrides,
});
const view = (overrides: Partial<CuisineRecord> = {}): CuisineRecordView => ({
  selected_key: 'CN:100001',
  active_key: 'CN:100001',
  accounts: [],
  record: record(overrides),
});

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal('localStorage', storage);
  backend.records.clear();
  backend.patches.length = 0;
  backend.active = 'CN:100001';
  useCuisineRecordStore.setState({ view: null, chosenKey: null, error: null, loading: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDishProgressStorage(null);
});

describe('hand edits in the optimistic view', () => {
  it('changes one material, keeps the others and the scan fields, and marks the inventory manual', () => {
    const scanned = view({
      inventory: { items: { 41001: [3, 0, 1], 30161: [12] }, source: 'scan', updated_at: 'x', complete: true } as never,
    });
    const next = applyPatch(scanned, { inventory_items: { 41001: [3, 2, 1], 30161: null, 41002: [0, 0, 4] } });
    expect(next.record.inventory).toMatchObject({
      items: { 41001: [3, 2, 1], 41002: [0, 0, 4] },
      source: 'manual',
      complete: true,
    });
    expect(next.record.inventory!.items).not.toHaveProperty('30161');
    expect(scanned.record.inventory!.items[30161]).toEqual([12]);
    expect(applyPatch(view(), { inventory_items: { 30161: [7] } }).record.inventory).toMatchObject({
      items: { 30161: [7] },
      source: 'manual',
    });
  });

  it('ticks and unticks collected dishes one at a time', () => {
    const next = applyPatch(view(), { collected_recipes: { [dishA.id]: true, [dishB.id]: true } });
    expect(ownedRecipeIds(next.record)).toEqual(new Set([dishA.id, dishB.id]));
    const unticked = applyPatch(next, { collected_recipes: { [dishA.id]: false } });
    expect(unticked.record.collected_recipes!.items).toEqual([dishB.id]);
    expect(ownedRecipeIds(null).size).toBe(0);
  });

  it('only unticks dishes it knows, and maps old recipe ids', () => {
    expect(collectedRecipeChanges(['未来的新菜', dishA.id], [dishB.id])).toEqual({ [dishB.id]: true, [dishA.id]: false });
    expect(ownedRecipeIds(record({ collected_recipes: { items: ['绵密麦奶', '未来的新菜'], updated_at: null } }))).toEqual(
      new Set(['绵绵麦奶']),
    );
  });
});

describe('moving the old local ticks into the account record', () => {
  it('migrates once into the current account and leaves other accounts empty', async () => {
    storage.setItem(LEGACY_OWNED_STORAGE_KEY, JSON.stringify([dishA.id, '绵密麦奶', 'unknown']));
    await useCuisineRecordStore.getState().load();
    expect(backend.patches).toEqual([
      { key: 'CN:100001', patch: { collected_recipes: { [dishA.id]: true, 绵绵麦奶: true } } },
    ]);
    expect(storage.getItem(OWNED_MIGRATED_STORAGE_KEY)).toBe('CN:100001');
    expect(ownedRecipeIds(useCuisineRecordStore.getState().view!.record)).toEqual(new Set([dishA.id, '绵绵麦奶']));

    await useCuisineRecordStore.getState().load();
    await useCuisineRecordStore.getState().selectAccount('CN:100002');
    expect(backend.patches).toHaveLength(1);
    expect(useCuisineRecordStore.getState().view!.record.collected_recipes ?? null).toBeNull();
  });

  it('does not touch a record that already has its own ticks', async () => {
    storage.setItem(LEGACY_OWNED_STORAGE_KEY, JSON.stringify([dishA.id]));
    backend.records.set('CN:100001', record({ collected_recipes: { items: [], updated_at: null } }));
    await useCuisineRecordStore.getState().load();
    expect(backend.patches).toEqual([]);
  });

  it('moves ticks again once a game account replaces the default record', async () => {
    storage.setItem(LEGACY_OWNED_STORAGE_KEY, JSON.stringify([dishA.id]));
    backend.active = 'default';
    await useCuisineRecordStore.getState().load();
    expect(storage.getItem(OWNED_MIGRATED_STORAGE_KEY)).toBe('default');
    backend.active = 'CN:100003';
    await useCuisineRecordStore.getState().load();
    expect(backend.patches.map((entry) => entry.key)).toEqual(['default', 'CN:100003']);
    expect(storage.getItem(OWNED_MIGRATED_STORAGE_KEY)).toBe('CN:100003');
  });
});

describe('hand edits over a partial scan', () => {
  it('drop the carried count and the unread stacks of the edited ingredient only', () => {
    const partial = view({
      inventory: {
        items: { 41001: [0, 4, 0] },
        source: 'scan',
        updated_at: 'x',
        coverage: 'partial',
        carried: { 41001: [3, 0, 1], 30161: [12] },
        unresolved: [
          { rank: 0, stars: 3, count: null, material: '41001' },
          { rank: 1, stars: 2, count: null },
        ],
      } as never,
    });
    const next = applyPatch(partial, { inventory_items: { 41001: [1, 4, 2] } }).record.inventory!;
    expect(next.carried).toEqual({ 30161: [12] });
    expect(next.unresolved).toEqual([{ rank: 1, stars: 2, count: null }]);
    expect(next.coverage).toBe('partial');
  });
});

describe('album sync writes dishes into the record', () => {
  it('merges and replaces with one-dish changes on the account the workbench shows', async () => {
    backend.records.set('CN:100001', record({ collected_recipes: { items: [dishA.id], updated_at: null } }));
    setDishProgressStorage(cuisineDishProgressStorage);
    await useCuisineRecordStore.getState().load();

    const merge = planAlbumSync({ dishes: { count: 1, names: [dishB.name] } }, false);
    expect(merge.totalAdded).toBe(1);
    commitAlbumSync(merge);
    expect(ownedRecipeIds(useCuisineRecordStore.getState().view!.record)).toEqual(new Set([dishA.id, dishB.id]));
    await vi.waitFor(() => expect(backend.patches).toHaveLength(1));
    expect(backend.patches[0]).toEqual({ key: 'CN:100001', patch: { collected_recipes: { [dishB.id]: true } } });

    const replace = planAlbumSync({ dishes: { count: 1, names: [dishC.name] } }, true);
    expect(replace.totalRemoved).toBe(2);
    commitAlbumSync(replace);
    await vi.waitFor(() => expect(backend.patches).toHaveLength(2));
    expect(backend.patches[1].patch).toEqual({
      collected_recipes: { [dishC.id]: true, [dishA.id]: false, [dishB.id]: false },
    });
    expect(backend.records.get('CN:100001')!.collected_recipes!.items).toEqual([dishC.id]);
  });

  it('goes back to the game account before syncing, like the ingredient sync', async () => {
    backend.records.set('CN:100002', record({ collected_recipes: { items: [dishA.id], updated_at: null } }));
    await useCuisineRecordStore.getState().selectAccount('CN:100002');
    setDishProgressStorage(cuisineDishProgressStorage);
    await cuisineDishProgressStorage.prepare!();
    expect(useCuisineRecordStore.getState().chosenKey).toBeNull();
    expect(useCuisineRecordStore.getState().view!.selected_key).toBe('CN:100001');
    commitAlbumSync(planAlbumSync({ dishes: { count: 1, names: [dishB.name] } }, false));
    await vi.waitFor(() => expect(backend.patches).toHaveLength(1));
    expect(backend.patches[0].key).toBe('CN:100001');
    expect(backend.records.get('CN:100002')!.collected_recipes!.items).toEqual([dishA.id]);
  });

  it('refuses to save dishes before the record is loaded, rolling back the other groups', () => {
    setDishProgressStorage(cuisineDishProgressStorage);
    const plan = planAlbumSync({ crop: { count: 1, names: ['小麦'] }, dishes: { count: 1, names: [dishA.name] } }, false);
    expect(() => commitAlbumSync(plan)).toThrow();
    expect(storage.getItem('maapetit-crop-owned-v1')).toBeNull();
    expect(backend.patches).toEqual([]);
  });
});
