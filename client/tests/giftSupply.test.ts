import { beforeAll, describe, expect, it } from 'vitest';
import type { CuisineInventory, CuisineRecord } from '@/records/cooking/cookingRecord';
import { loadBagItemIds, type BagItemIds } from '@/catalog/backpackItemIds';
import { bagShelves } from '@/records/inventory/backpackCounts';
import { planGifts, type Receiver } from '@/records/giftPlan/giftPlan';
import { giftSupply, givenName } from '@/records/giftPlan/giftSupply';
import { cuisineByName } from '@/catalog/handbookCooking';
import { giftTagItems } from '@/catalog/handbookGiftTags';
import { neighbors } from '@/catalog/handbookNeighbors';
import { loadLivingEntries, type LivingEntries } from '@/catalog/livingLookup';
import { giftKey } from '@/records/neighbors/neighborProgress';

let living: LivingEntries;
let ids: BagItemIds;
beforeAll(async () => { [living, ids] = await Promise.all([loadLivingEntries(), loadBagItemIds()]); });

const NOTHING: CuisineInventory = { items: {}, source: 'scan', updated_at: null };
function supply(inventory: CuisineInventory, dish: string, shelves = bagShelves({}, inventory)) {
  const recipes: CuisineRecord['recipes'] = { [cuisineByName.get(dish)!.id]: { state: 'unlocked', proficiency: 1, source: 'scan', updated_at: null } };
  return giftSupply({
    living, ids, shelves, purchases: 0, giveLast: true, collected: new Set(),
    record: { schema_version: 1, cooking_level: null, recipes, inventory, updated_at: null },
  });
}

describe('what can be made', () => {
  it('goes by the number that was read, though another cell of the same was not', () => {
    const lily = ids.get('白百合')!; // an ingredient, and a material of furniture
    const have = supply({
      items: { [lily]: [20] }, source: 'scan', updated_at: '2026-12-23T09:00:00Z',
      unresolved: [{ rank: 0, stars: 0, count: null, material: lily }],
    }, '和煦花果茶');
    const friend: Receiver = { id: 'friend', dislikes: [], skipped: new Set(), likes: [
      { reaction: 'like', key: '2010024', name: '和煦花果茶', found: true, items: new Set(['和煦花果茶']), inferred: new Set() }] };
    expect(planGifts([friend], have, 'cost').gifts.get('friend')).toMatchObject({ name: '和煦花果茶', source: 'cook' });
    expect(have.materials.get(lily)).toBe(20);
    expect([...have.made.values()].some(({ source, materials }) => source === 'craft' && materials.has(lily))).toBe(true);
    // The same goes for giving the flower itself, though nobody knows how many there are altogether.
    const two = ['a', 'b'].map((id): Receiver => ({ ...friend, id, likes: [{ ...friend.likes[0], name: '白百合', items: new Set(['白百合']) }] }));
    expect([...planGifts(two, have, 'cost').gifts.values()].map(({ name, source }) => [name, source])).toEqual([['白百合', 'bag'], ['白百合', 'bag']]);
    expect(have.bag.get('白百合')!.count).toBeNull();
  });

  it('goes by the cooking record alone while the backpack was not read', () => {
    const lily = ids.get('白百合')!;
    const have = supply({ items: { [lily]: [20] }, source: 'scan', updated_at: '2026-12-23T09:00:00Z' }, '和煦花果茶', {});
    expect([have.bag.size, have.made.get('和煦花果茶')?.source, have.made.get('百合盆栽')?.source, have.materials.get(lily)]).toEqual([0, 'cook', 'craft', 20]);
  });
});

describe('what a gift is known by in the records', () => {
  it('is the id of the thing, the same in the lists of the neighbors and in the backpack, and the name of a tag', () => {
    const { ids: known } = supply(NOTHING, '和煦花果茶');
    for (const gift of neighbors.flatMap(({ gifts }) => Object.values(gifts).flat())) {
      expect(giftKey(gift), gift.name).toBe(gift.kind === 'tag' ? `#${gift.name}` : known.get(gift.name));
    }
  });

  it('is there for everything that some neighbor likes, and tells its name again', () => {
    const plan = supply(NOTHING, '和煦花果茶');
    const tags = neighbors.flatMap(({ id, gifts }) => [...gifts.love, ...gifts.like].filter(({ kind }) => kind === 'tag').map(({ name }) => giftTagItems(name, living, id)));
    const names = new Set(tags.flatMap((list) => [...list?.items ?? [], ...list?.inferred ?? []]));
    expect(names.size).toBeGreaterThan(1000);
    expect([...names].filter((name) => givenName(plan, plan.ids.get(name) ?? null) !== name)).toEqual([]);
  });
});
