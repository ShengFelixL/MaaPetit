/** How many pieces of furniture the materials give, and what is short: the crafting queue, the gift suggestions and whoever asks next get one answer */
import { describe, expect, it } from 'vitest';
import { checkCrafts, craftsFromStock, piecesOf, shortBy, type WantedCraft } from '@/records/crafts/craftsFromStock';
import type { CuisineInventory } from '@/records/cooking/cookingRecord';
import { bagShelves, type BagShelves } from '@/records/inventory/backpackCounts';
import { estimateCrafts } from '@/records/craftQueue/craftQueue';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { getMaterialByName } from '@/catalog/materialPrices';

const AT = '2026-12-22T07:00:00Z';
const pieceOf = (name: string) => furnitureCatalog.items.find((item) => item.name === name)!;
const idOf = (material: string) => String(getMaterialByName(material)!.id);
const swing = pieceOf('拾穗黄昏秋千'); // 奇异小麦 ×3, 杉木 ×5
const [WHEAT, FIR] = ['奇异小麦', '杉木'].map(idOf); // the first one is cooked with, too, and counted at the stove
const swings = (count: number) => ({ id: String(swing.id), craft: swing.craft!, count });
/** After a scan of the materials that left nothing open. With `unread` one more stack of these was seen at the stove, and its number was not read */
const scanned = (counts: Record<string, number | null>, stove: Record<string, number[]> = {}, unread: string[] = []): BagShelves => {
  const ingredients: CuisineInventory = { items: stove, source: 'scan', updated_at: AT,
    unresolved: unread.map((material) => ({ material, rank: null, stars: 0, count: null })) };
  return bagShelves({ planting: { items: counts, unknown: 0, source: 'scan', updated_at: AT } }, ingredients);
};
const short = (shelves: BagShelves, count: number) =>
  Object.fromEntries(checkCrafts([swings(count)], shelves).needs.map((need) => [need.material, shortBy(need)]));

describe('the materials at hand', () => {
  it('are enough, not enough, or nobody can say', () => {
    const shelves = scanned({ [FIR]: 12 }, { [WHEAT]: [3] }, [WHEAT]);
    expect(checkCrafts([swings(3)], shelves).pieces.get(String(swing.id))).toEqual({ known: 1, possible: 2 });
    expect(short(shelves, 3)).toEqual({ [WHEAT]: null, [FIR]: 3 });
    expect(short(shelves, 1)).toEqual({ [WHEAT]: 0, [FIR]: 0 });
    expect(short({}, 1)).toEqual({ [WHEAT]: null, [FIR]: null });
  });

  it('are there at least once when they were seen without a number', () => {
    const [wood, stone, fish] = ['碎木', '碎石', '食蚊鱼'].map(idOf);
    const sandbags = (count: number) => ({ id: 'sandbag', craft: { [wood]: 5, [stone]: 5, [fish]: 1 }, count });
    const shelves = scanned({ [wood]: 99, [stone]: 99 }, {}, [fish]);
    expect([1, 2].map((count) => checkCrafts([sandbags(count)], shelves).pieces.get('sandbag'))).toEqual([{ known: 1, possible: 1 }, { known: 1, possible: 2 }]);
  });

  it('go to whoever comes first, as in the game', () => {
    const shelves = scanned({ [FIR]: 99 }, { [WHEAT]: [10] });
    const other = { id: 'other', craft: { [WHEAT]: 2 }, count: 3 };
    const pieces = (...wanted: WantedCraft[][]) => wanted.map((lines) => Object.fromEntries(checkCrafts(lines, shelves).pieces));
    expect(pieces([swings(2), other], [other, swings(2)])).toEqual([
      { [swing.id]: { known: 2, possible: 2 }, other: { known: 2, possible: 2 } }, { other: { known: 3, possible: 3 }, [swing.id]: { known: 1, possible: 1 } },
    ]);
    expect(checkCrafts([swings(2), other], shelves).needs).toContainEqual({ material: WHEAT, need: 12, have: { known: 10, possible: 10 } });
  });

  // 鱼形沙包 takes 5 wood, 5 stone and a 食蚊鱼, 映央小圆桌 only 5 wood. The stone gives one sandbag, and the creatures were not scanned
  it('are left for the next in the queue as far as those before it cannot need them', () => {
    const [sandbag, table] = ['鱼形沙包', '映央小圆桌'].map(pieceOf);
    const [wood, stone, fish] = ['碎木', '碎石', '食蚊鱼'].map(idOf);
    const queue = [{ id: String(sandbag.id), craft: sandbag.craft!, count: 2 }, { id: String(table.id), craft: table.craft!, count: 1 }];
    const pieces = (woods: number, creatures: BagShelves = {}) =>
      Object.fromEntries(checkCrafts(queue, { planting: { at: 1, unknown: 0, counts: { [wood]: woods, [stone]: 5 } }, ...creatures }).pieces);
    const caught = (count: number): BagShelves => ({ creatures: { at: 1, unknown: 0, counts: count ? { [fish]: count } : {} } });
    expect(pieces(10)).toEqual({ [sandbag.id]: { known: 0, possible: 1 }, [table.id]: { known: 1, possible: 1 } });
    // Whether the wood is enough for both, the fish decide
    expect(pieces(5)).toEqual({ [sandbag.id]: { known: 0, possible: 1 }, [table.id]: { known: 0, possible: 1 } });
    expect([0, 1].map((count) => pieces(5, caught(count))[table.id])).toEqual([{ known: 1, possible: 1 }, { known: 0, possible: 0 }]);
  });

  it('give no more and no fewer pieces than it says, whatever the counts are that nobody knows', () => {
    const MATERIALS = ['a', 'b', 'c'];
    /** The queue as the game works through it, once every count is known */
    const make = (wanted: readonly WantedCraft[], stock: Readonly<Record<string, number>>) => {
      const left = { ...stock };
      return wanted.map(({ craft, count }) => {
        const made = Math.min(count, ...Object.entries(craft).map(([material, each]) => Math.floor(left[material] / each)));
        for (const [material, each] of Object.entries(craft)) left[material] -= made * each;
        return made;
      });
    };
    // The same every time: a linear congruential generator
    let seed = 20261226;
    const below = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    let open = 0;
    for (let round = 0; round < 3000; round++) {
      const held = Object.fromEntries(MATERIALS.map((material) => {
        const known = below(9);
        return [material, { known, possible: below(2) ? known : below(2) ? known + below(6) : Infinity }];
      }));
      const wanted = Array.from({ length: 1 + below(3) }, (_, index) => ({
        id: `${index}`, count: 1 + below(3), craft: Object.fromEntries(MATERIALS.filter(() => below(3)).map((material) => [material, 1 + below(3)])),
      })).filter(({ craft }) => Object.keys(craft).length);
      const said = piecesOf(wanted, (material) => held[material]);
      // More than the whole queue takes changes nothing
      const all = (material: string) => wanted.reduce((sum, { craft, count }) => sum + (craft[material] ?? 0) * count, 0);
      const counts = (material: string) => {
        const { known, possible } = held[material];
        return Array.from({ length: Math.min(possible, known + all(material)) - known + 1 }, (_, more) => known + more);
      };
      for (const a of counts('a')) for (const b of counts('b')) for (const c of counts('c')) {
        const made = make(wanted, { a, b, c });
        const outside = wanted.filter(({ id }, index) => made[index] < said.get(id)!.known || made[index] > said.get(id)!.possible);
        expect(outside, JSON.stringify({ wanted, held, really: { a, b, c }, made, said: [...said] })).toEqual([]);
      }
      open += [...said.values()].filter(({ known, possible }) => known !== possible).length;
    }
    expect(open).toBeGreaterThan(500);
  });

  it('are counted alike by the queue and the gift suggestions', () => {
    // One stack of the wheat was not read: what was read of it counts, and is not taken for all there is
    for (const [wheat, unread, made, queued] of [[2, [], false, 0], [3, [], true, 1], [2, [WHEAT], false, null], [3, [WHEAT], true, 1]] as const) {
      const shelves = scanned({ [FIR]: 5 }, { [WHEAT]: [wheat] }, [...unread]);
      expect(craftsFromStock([swing], shelves).has(swing)).toBe(made);
      expect(estimateCrafts(furnitureCatalog, [{ id: String(swing.id), count: 1 }], shelves).possible.get(String(swing.id))).toBe(queued);
    }
  });
});
