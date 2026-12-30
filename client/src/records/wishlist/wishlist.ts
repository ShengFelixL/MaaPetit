/** 愿望单里记什么，和照着它算的：按怎么获得分组，合计材料和价钱 */
import type { Entry } from '@/records/inventory';
import { UNKNOWN_WAY, livingWays, type LivingCatalog, type LivingItem } from '@/catalog/livingCatalog';

export interface Wish {
  /** 想要几件，1～999 */
  count: number;
  /** 又能自己做、又能在格连商店买的，走哪边；不写是自己做 */
  way?: 'craft' | 'glenn';
}

/** 物品编号 → 想要几件 */
export type Wishes = Readonly<Record<string, Wish>>;
/** 逐件修改，null 是移出清单；别处同时改的其他物品不受影响 */
export type WishChanges = Readonly<Record<string, Wish | null>>;

export const MAX_WISH_COUNT = 999;
/** 资料里碎钱的叫法 */
export const COINS = '碎钱';

export type WishSection = 'craft' | 'glenn' | 'other';

export interface WishRow {
  id: string;
  item: LivingItem;
  count: number;
}

export function withWishChanges(wishes: Wishes, changes: WishChanges): Wishes {
  const next: Record<string, Wish> = { ...wishes };
  for (const [id, change] of Object.entries(changes)) {
    if (change) next[id] = change;
    else delete next[id];
  }
  return next;
}

/** 又能自己做、又能在格连商店买，由用户选走哪边 */
export const hasTwoWays = (item: LivingItem) => item.craft !== undefined && item.glenn !== undefined;

export function wishSection(item: LivingItem, wish: Wish): WishSection {
  if (hasTwoWays(item)) return wish.way ?? 'craft';
  if (item.craft) return 'craft';
  return item.glenn !== undefined ? 'glenn' : 'other';
}

/** 这份图鉴里想要的物品，按怎么获得分三段，段内按图鉴的顺序；不在这份资料里的不算 */
export function groupWishes(catalog: LivingCatalog, wishes: Wishes): Record<WishSection, WishRow[]> {
  const groups: Record<WishSection, WishRow[]> = { craft: [], glenn: [], other: [] };
  for (const item of catalog.items) {
    const id = String(item.id);
    const wish = wishes[id];
    if (wish) groups[wishSection(item, wish)].push({ id, item, count: wish.count });
  }
  return groups;
}

/** 自己做的那些一共要哪些材料（中文名），多的在前 */
export function wishMaterials(catalog: LivingCatalog, rows: readonly WishRow[]): { name: string; count: number }[] {
  const totals = new Map<string, number>();
  for (const { item, count } of rows) {
    for (const [material, each] of Object.entries(item.craft ?? {})) {
      const name = catalog.materialName(material);
      totals.set(name, (totals.get(name) ?? 0) + each * count);
    }
  }
  return [...totals].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

type WishGroups = Record<WishSection, WishRow[]>;
export interface WishPrice { currency: string; amount: number }

/** 只看本款成品的可靠数量。友邻版、收集标记、旧数都不能抵扣。 */
export function wishStock(entry: Entry | null): number | null {
  return entry && !entry.old ? entry.count : null;
}

export function wishPrice(section: WishSection, { item, count }: WishRow): WishPrice | null {
  if (section === 'craft') return null;
  const currency = section === 'glenn' ? COINS : item.currency;
  const each = section === 'glenn' ? item.glenn : item.price;
  return currency && each !== undefined ? { currency, amount: each * count } : null;
}

function sumPrices(prices: readonly (WishPrice | null)[]): WishPrice[] {
  const totals = new Map<string, number>();
  for (const price of prices) {
    if (price) totals.set(price.currency, (totals.get(price.currency) ?? 0) + price.amount);
  }
  return [...totals].map(([currency, amount]) => ({ currency, amount }));
}

/** 同一种货币跨商店相加，碎钱和足迹排在最前。 */
export function wishPrices(groups: WishGroups): WishPrice[] {
  const order = (currency: string) => currency === COINS ? 0 : currency === '络米足迹' ? 1 : 2;
  return sumPrices([...groups.glenn.map(row => wishPrice('glenn', row)), ...groups.other.map(row => wishPrice('other', row))])
    .sort((a, b) => order(a.currency) - order(b.currency));
}

interface WishGroup {
  section: WishSection;
  source: string;
  rows: WishRow[];
  subtotals: WishPrice[];
}

const CHANNELS = ['络米电视购', '星海唤舟', '星空街市'];

const channel = (item: LivingItem) => {
  const [first] = livingWays(item);
  return CHANNELS.find(name => first.startsWith(name)) ?? first;
};

/** 按整份图鉴决定是否单列，不随愿望单增删改变标题。有标价的商店始终独立，多来源只统计一次。 */
export function wishGroups(catalog: LivingCatalog, groups: WishGroups): WishGroup[] {
  const sizes = new Map<string, number>();
  const shops = new Set([...CHANNELS, UNKNOWN_WAY]);
  for (const item of catalog.items) {
    if (item.craft || item.glenn !== undefined) continue;
    const source = channel(item);
    sizes.set(source, (sizes.get(source) ?? 0) + 1);
    if (item.currency && item.price !== undefined) shops.add(source);
  }
  const bySource = new Map<string, WishRow[]>();
  for (const row of groups.other) {
    const way = channel(row.item);
    const source = shops.has(way) || (sizes.get(way) ?? 0) >= 5 ? way : 'other';
    if (!bySource.has(source)) bySource.set(source, []);
    bySource.get(source)!.push(row);
  }
  const result: WishGroup[] = [];
  const add = (section: WishSection, source: string, rows: WishRow[]) => {
    if (rows.length) result.push({ section, source, rows, subtotals: sumPrices(rows.map(row => wishPrice(section, row))) });
  };
  add('craft', 'craft', groups.craft);
  add('glenn', 'glenn', groups.glenn);
  for (const source of CHANNELS) {
    add('other', source, bySource.get(source) ?? []);
    bySource.delete(source);
  }
  for (const [source, rows] of bySource) {
    if (source !== 'other' && source !== UNKNOWN_WAY) add('other', source, rows);
  }
  add('other', 'other', bySource.get('other') ?? []);
  add('other', UNKNOWN_WAY, bySource.get(UNKNOWN_WAY) ?? []);
  // 仅当同一种货币分布在多个分组时，才需要在总额之外再列分组小计。
  const currencies = result.flatMap(group => group.subtotals.map(price => price.currency));
  for (const group of result) {
    group.subtotals = group.subtotals.filter(({ currency }) => currencies.indexOf(currency) !== currencies.lastIndexOf(currency));
  }
  return result;
}
