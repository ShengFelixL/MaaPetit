import { describe, expect, it } from 'vitest';
import { giftTagItems, giftTagWikiSource } from '@/utils/handbookGiftTags';
import { neighbors } from '@/utils/handbookNeighbors';
import { loadLivingEntries } from '@/utils/livingLookup';

const tagGifts = neighbors.flatMap((neighbor) =>
  Object.values(neighbor.gifts).flatMap((gifts) => gifts.filter((gift) => gift.kind === 'tag')));

describe('neighbor gift tag lists', () => {
  it('lists every preview item of a tag that has a list', () => {
    for (const gift of tagGifts) {
      const list = giftTagItems(gift.name);
      if (!list) continue;
      for (const item of gift.preview ?? []) {
        expect(list.items, `${gift.name} → ${item}`).toContain(item);
      }
    }
  });

  it('prefers local handbook data and marks the BWIKI lists', () => {
    expect(giftTagItems('鱼')).toMatchObject({ source: 'local' });
    expect(giftTagItems('赶海生物')).toMatchObject({ source: 'local' });
    expect(giftTagItems('花')).toMatchObject({ source: 'local' });
    expect(giftTagItems('#烧烤')?.items).toHaveLength(16);
    expect(giftTagItems('神秘菜肴')?.items).toHaveLength(4);
    expect(giftTagItems('竹制')).toMatchObject({ source: 'wiki' });
    expect(giftTagItems('竹制')?.items).toHaveLength(10);
    expect(giftTagItems('甲虫')).toMatchObject({ source: 'wiki' });
    expect(giftTagItems('眼镜')?.items).toContain('灰色暖绒眼罩');
    expect(giftTagItems('头戴物')?.items).toContain('露草斗笠');
    expect(giftTagWikiSource.license).toBe('CC BY-SA 4.0');
  });

  it('guesses same-colored flowers for color tags only', () => {
    expect(giftTagItems('白色')?.inferred).toContain('白百合');
    expect(giftTagItems('白色')?.items).not.toContain('白百合');
    expect(giftTagItems('木制')?.inferred).toEqual([]);
    expect(giftTagItems('花')?.inferred).toEqual([]);
  });

  it('has a list for every tag of every neighbor once the furniture is loaded', async () => {
    const living = await loadLivingEntries();
    for (const gift of tagGifts) {
      const list = giftTagItems(gift.name, living);
      expect(list, gift.name).not.toBeNull();
      expect(list!.items, gift.name).toEqual(expect.arrayContaining(gift.preview ?? []));
    }
    expect(giftTagItems('冰箱', living)).toMatchObject({ source: 'local', items: expect.arrayContaining(['超市冰柜']) });
    expect(giftTagItems('冰箱')).toBeNull(); // the furniture is not loaded yet
    expect(giftTagItems('没有这个标签', living)).toBeNull();
  });

  it('tells dishes that always contain an ingredient from those that only may', () => {
    const fruit = giftTagItems('含水果')!;
    expect(fruit.source).toBe('recipe');
    expect(fruit.items).toContain('竹香苹果冰');
    expect(fruit.optional).toContain('和煦花果茶'); // fruit or flowers
    expect(giftTagItems('含番茄')!.items).toContain('番茄龙虾汤');
    expect(giftTagItems('含番茄')!.optional).toContain('炒鲜蔬'); // any vegetable
    expect(giftTagItems('含海鲜')!.items).toContain('海鲜粥');
    for (const { items, optional } of [fruit, giftTagItems('含番茄')!, giftTagItems('含海鲜')!]) {
      expect(items.filter((item) => optional.includes(item))).toEqual([]);
    }
  });

  it('has no duplicate items within a tag', () => {
    for (const gift of tagGifts) {
      const items = giftTagItems(gift.name)?.items ?? [];
      expect(new Set(items).size, gift.name).toBe(items.length);
    }
  });
});
