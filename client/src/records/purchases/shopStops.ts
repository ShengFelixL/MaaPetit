/**
 * 购物清单与愿望单「去哪几家买」：在别人的格连商店里每天一共只能买几件，挑出跑得最少的几家。
 * 店里的东西不会卖完，所以想要 3 件的可以在同一家买 3 件。
 */

/** 一次最多算几种物品（下面用一个整数的每一位表示一种） */
export const MAX_SHOP_ITEMS = 30;
/** 先试这么多家以内的全部组合，还不够再逐家挑 */
const EXACT_STOPS = 3;

/** 星空码 → 这家店卖哪些想要的（物品 id） */
export type ShopOffers = ReadonlyMap<string, ReadonlySet<string>>;

export interface ShopStop {
  star: string;
  /** 在这家买什么，各买几件 */
  items: { id: string; count: number }[];
}

export interface ShopAvailability {
  offers: ShopOffers;
  failed: readonly string[];
}

/** 愿望单用编号，购物清单用规范化名称。区分无人出售、查询失败和玩家跳过的卖家。 */
export function chooseShops(wants: ReadonlyMap<string, number>, { offers, failed }: ShopAvailability,
  skipped: ReadonlySet<string>, left: number) {
  const available = new Map([...offers].filter(([star]) => !skipped.has(star)));
  const sold = new Set([...offers.values()].flatMap(ids => [...ids]));
  const remaining = new Set([...available.values()].flatMap(ids => [...ids]));
  const unknown = new Set(failed.filter(id => wants.has(id)));
  return {
    stops: planShopStops(wants, available, left),
    unsold: [...wants.keys()].filter(id => !sold.has(id) && !unknown.has(id)),
    skippedOnly: [...wants.keys()].filter(id => sold.has(id) && !remaining.has(id)),
    failed: [...unknown],
  };
}

/**
 * 今天去哪几家：买够 `limit` 件（想要的不够就全买），三家内选最少的店，更多时逐家补齐。
 * `wants` 是物品 id → 想要几件；都没人卖时返回空的
 */
export function planShopStops(wants: ReadonlyMap<string, number>, offers: ShopOffers, limit: number): ShopStop[] {
  const ids = [...wants.keys()].slice(0, MAX_SHOP_ITEMS);
  const counts = ids.map((id) => Math.max(0, wants.get(id) ?? 0));
  const piecesOf = (mask: number) => {
    let sum = 0;
    for (let bit = 0; bit < ids.length && sum < limit; bit++) if (mask & (1 << bit)) sum += counts[bit];
    return Math.min(sum, limit);
  };

  // 卖的东西一样的店只留第一家；别家全都有的店不用看
  const stars = new Map<number, string>();
  for (const [star, sold] of offers) {
    const mask = ids.reduce((bits, id, bit) => (sold.has(id) ? bits | (1 << bit) : bits), 0);
    if (mask && !stars.has(mask)) stars.set(mask, star);
  }
  const shops = [...stars.keys()]
    .filter((mask, _, all) => !all.some((other) => other !== mask && (other & mask) === mask))
    .sort((a, b) => piecesOf(b) - piecesOf(a));
  const goal = piecesOf(shops.reduce((bits, mask) => bits | mask, 0));
  if (!goal) return [];

  const best = piecesOf(shops[0]);
  const combine = (from: number, bits: number, left: number): number[] | null => {
    if (piecesOf(bits) >= goal) return [];
    if (!left || piecesOf(bits) + best * left < goal) return null;
    for (let index = from; index < shops.length; index++) {
      const rest = combine(index + 1, bits | shops[index], left - 1);
      if (rest) return [shops[index], ...rest];
    }
    return null;
  };
  let chosen: number[] | null = null;
  for (let stops = 1; stops <= EXACT_STOPS && !chosen; stops++) chosen = combine(0, 0, stops);
  if (!chosen) {
    chosen = [];
    for (let bits = 0; piecesOf(bits) < goal;) {
      const next = shops.reduce((a, b) => (piecesOf(bits | b) > piecesOf(bits | a) ? b : a));
      chosen.push(next);
      bits |= next;
    }
  }

  let left = goal;
  let bought = 0;
  return chosen.map((mask) => {
    const items: ShopStop['items'] = [];
    ids.forEach((id, bit) => {
      if (!(mask & (1 << bit)) || bought & (1 << bit) || !left) return;
      const count = Math.min(counts[bit], left);
      if (!count) return;
      items.push({ id, count });
      left -= count;
      bought |= 1 << bit;
    });
    return { star: stars.get(mask)!, items };
  });
}
