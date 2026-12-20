/**
 * 友邻礼物 #标签 → 物品清单。
 *
 * 游戏里的礼物标签只带件数和几件预览（neighbors.json 的 itemCount / preview），没有完整清单。
 * - 鱼、赶海生物、花、料理类标签：直接用本地图鉴数据归类。
 * - 家具/服饰的颜色、材质、风格、细分，以及甲虫：来自 BWIKI 玩家整理的筛选表
 *   （neighborGiftTags.json 的 source 字段记录出处），不是官方数据，可能不全。
 * BWIKI 清单再并上游戏给出的预览物品（同一标签在所有友邻处的 preview），预览一定属于该标签。
 * 两边都查不到的标签返回 null，卡片保持纯展示。
 */
import wiki from '@/data/handbook/neighborGiftTags.json';
import { CUISINE_RECIPES } from './cuisineRecipes';
import { creatures } from './handbookCreatures';
import { flowerDetails } from './handbookFlowers';
import { neighbors } from './handbookNeighbors';

export type GiftTagSource = 'local' | 'wiki';

export interface GiftTagItems {
  source: GiftTagSource;
  /** 物品中文名（与图标、翻译包的键一致） */
  items: readonly string[];
}

export const giftTagWikiSource = wiki.source;

const wikiTags: Readonly<Record<string, readonly string[]>> = wiki.tags;

const previews = new Map<string, Set<string>>();
for (const neighbor of neighbors) {
  for (const gift of Object.values(neighbor.gifts).flat()) {
    if (gift.kind !== 'tag' || !gift.preview?.length) continue;
    const key = gift.name.replace(/^#/, '');
    const set = previews.get(key) ?? new Set<string>();
    for (const item of gift.preview) set.add(item);
    previews.set(key, set);
  }
}

const RECIPE_TAGS = new Set(['素菜', '荤菜', '甜点', '饮品', '烧烤', '炖菜']);

function localItems(tag: string): string[] {
  switch (tag) {
    case '鱼':
      return creatures.filter((item) => item.kind === 'fish').map((item) => item.names['zh-CN']);
    case '赶海生物':
      return creatures.filter((item) => item.kind === 'shore').map((item) => item.names['zh-CN']);
    case '花':
      return Object.keys(flowerDetails);
    case '神秘菜肴':
      return CUISINE_RECIPES.filter((recipe) => recipe.category === 'mysterious').map((recipe) => recipe.name);
    default:
      return RECIPE_TAGS.has(tag)
        ? CUISINE_RECIPES.filter((recipe) => recipe.tags.includes(tag)).map((recipe) => recipe.name)
        : [];
  }
}

const cache = new Map<string, GiftTagItems | null>();

export function giftTagItems(tag: string): GiftTagItems | null {
  const key = tag.replace(/^#/, '');
  if (cache.has(key)) return cache.get(key) ?? null;
  const local = localItems(key);
  const listed = wikiTags[key];
  const result: GiftTagItems | null = local.length
    ? { source: 'local', items: local }
    : listed?.length
      ? { source: 'wiki', items: [...new Set([...listed, ...(previews.get(key) ?? [])])] }
      : null;
  cache.set(key, result);
  return result;
}
