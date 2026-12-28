/**
 * 今天给每位友邻送什么。几位一起算，同一样东西不会重复分。
 *
 * 先后：能发现新喜好的最多 → 有东西送的最多 → 花费最少或跑得最少（选的那个在前，另一个分平手）→ 最喜爱的优先。
 *
 * 两条规则是玩家试出来的：
 * - 同时对上喜爱和反感时算反感，会被退回。所以只送喜欢的，又喜欢又不喜欢的不送（`worthGiving`）。
 * - 一次只算一条，同时对得上几条时看 `countedAs`。
 *
 * 做法：友邻最多十几位，每一组友邻用二进制的一位表示一位，把所有分法都算完，得到的是确切的最优。
 * - 不用出门的（背包里的、自己做的）：每样东西的每一件最多给一位，算出每一组最好能分到多少。
 * - 要买的：每家店看成「能满足哪几位、各要多少钱」，算出每一组最少跑几家。现在不查今天谁在卖，一样东西当作一家店；
 *   店里的东西不会卖完，所以一家店里同一样能买给好几位。
 * - 再试遍「哪几位去买」。
 * 上面没管几份抢同一种材料。抢的时候，抢的几位里至少有一位要少用一点：每一位各试一次，留下最好的，直到够用。
 * 这时可能不是绝对最优，但不会把材料算给两个人。
 */

import type { HeldCount } from '@/records/inventory';
import type { GiftKey } from '@/records/neighbors';
import type { ItemId } from '@/catalog/backpackItemIds';
import { opinionOf, type Opinion } from '@/catalog/giftReactions';
import type { GiftReaction } from '@/catalog/neighborGifts';

export type GiftGoal = 'cost' | 'visits';
export type GiftSource = 'bag' | 'cook' | 'craft' | 'shop';

/** 一位友邻喜欢的一条：点名的礼物或标签 */
export interface GiftLike {
  reaction: 'love' | 'like';
  /** 在友邻记录里怎么认 */
  key: GiftKey;
  /** 礼物或标签的名字 */
  name: string;
  /** 已经解锁 */
  found: boolean;
  /** 没有记过，不知道解锁了没有；`found` 是 false */
  unsure?: boolean;
  /** 对得上的物品，中文名 */
  items: ReadonlySet<string>;
  /** 按花色推测对得上的花 */
  inferred: ReadonlySet<string>;
}

export interface GiftDislike {
  key: GiftKey;
  name: string;
  found: boolean;
  items: ReadonlySet<string>;
}

export interface Receiver {
  id: string;
  likes: readonly GiftLike[];
  dislikes: readonly GiftDislike[];
  /** 点过「换一个」的 */
  skipped: ReadonlySet<string>;
}

export interface MadeGift {
  source: 'cook' | 'craft';
  /** 材料 id → 用几个 */
  materials: ReadonlyMap<string, number>;
  /** 这些材料能卖多少碎钱；查不到时是 null */
  value: number | null;
  /** 没收集过的家具，不知道玩家会不会做 */
  untried?: boolean;
}

/** 背包里能送的一样东西，和有几件 */
export interface HeldGift extends HeldCount {
  id: string;
  /** 一件能卖多少碎钱，友邻服饰是买价；查不到时是 null */
  value: number | null;
  /** 最后一件留着不送 */
  keepLast?: boolean;
  /** 友邻服饰，已经专门买来送：能发现新喜好时先用它，不看价钱 */
  outfit?: boolean;
}

/** 手头有什么 */
export interface GiftSupply {
  /** 中文名 → 送出去的那件的编号，服饰是友邻版 */
  ids: ReadonlyMap<string, ItemId>;
  /** 按中文名 */
  bag: ReadonlyMap<string, HeldGift>;
  /** 材料够、现在做得了的料理和家具 */
  made: ReadonlyMap<string, MadeGift>;
  /** 材料 id → 手头几个 */
  materials: ReadonlyMap<string, number>;
  /** 格连商店卖的家具 → 买价 */
  shop: ReadonlyMap<string, number>;
  /** 今天还能在别人店里买几件 */
  purchases: number;
}

export interface GiftChoice {
  /** 编号；名单里没有时是 null */
  id: ItemId | null;
  /** 中文名 */
  name: string;
  source: GiftSource;
  /** 花费，碎钱；没有价格资料时是 null */
  cost: number | null;
  /** 为了哪一条送的 */
  match: GiftLike;
  /** 能发现新喜好 */
  fresh: boolean;
  /** 不一定：只按花色推测对得上，不知道这一条解锁了没有，或者可能算成别的一条 */
  doubtful: boolean;
  /** 没收集过的家具，不知道玩家会不会做 */
  untried: boolean;
}

export interface GiftPlan {
  /** 友邻 id → 送什么；没有能送的不在里面 */
  gifts: ReadonlyMap<string, GiftChoice>;
  /** 一共花多少碎钱；没有价格资料的不算 */
  cost: number;
  /** 要跑几家店 */
  visits: number;
}

// 大的先比：一位能发现新喜好 > 一位有东西送 > 不一定的 > 选的目标 > 另一个目标 > 最喜爱的 > 现成的。
// 最多十几位、每件不到十万碎钱，小的加起来超不过大的一份。
const FRESH = 1e13;
const GIVEN = 1e12;
const DOUBT = 6e10;
const VISIT = { cost: 1e2, visits: 1e10 } as const;
const COIN = 1e3;
const LOVED = 4;
const HANDY = { bag: 2, cook: 1, craft: 1, shop: 0 } as const;
/** 没有价格资料的排在有价格的后面 */
const UNKNOWN_COST = 1e5;

/**
 * 送这件会算成哪一条，对不上任何一条时是 null。看到过两次，算的都是资料页里在前的那条：
 * - 缇卡收到「木制」「农牧装饰」的「拾穗丰收谷仓」，两条都没解锁，只亮了「木制」。
 * - 蛮蛮收到「黑色」「拖鞋」的「黑色暖绒拖鞋」，算成了早就解锁的「黑色」，「拖鞋」没亮。
 *
 * 所以在前的已经解锁时，不当作能发现后面那条。在前的没解锁、还对得上另一条喜欢的，算不一定：`likes` 的先后和资料页里的不一定一样
 * （`neighbors/l3/neighbors.py`），另一条已经解锁时还没见过，也可能是已解锁的优先。最喜爱的排在喜欢的前面，不受喜欢的影响。
 */
export function countedAs(likes: readonly GiftLike[], item: string): Pick<GiftChoice, 'match' | 'fresh' | 'doubtful'> | null {
  const matches = likes.filter(({ items, inferred }) => items.has(item) || inferred.has(item));
  if (!matches.length) return null;
  const sure = matches.findIndex(({ items }) => items.has(item));
  // 按花色推测的不一定对得上，所以确定的那条前面的几条都有可能
  const guesses = sure < 0 ? matches : matches.slice(0, sure);
  const first = matches[sure];
  const match = first && !first.found ? first : guesses.find(({ found, unsure }) => !found && !unsure) ?? guesses.find(({ found }) => !found) ?? first ?? matches[0];
  const fresh = !match.found;
  const instead = (like: GiftLike) => like !== match && (like.reaction === 'love' || match.reaction === 'like');
  return { match, fresh, doubtful: match !== first || (fresh && (match.unsure === true || matches.some(instead))) };
}

interface Option extends GiftChoice {
  /** 能给出几份 */
  count: number;
  value: number;
}

/** 推荐送哪些：喜不喜欢是一回事，送不送是另一回事。又喜欢又不喜欢的会被退回，名单里没有写的不知道 */
const worthGiving = (opinion: Opinion): boolean => opinion === 'likes';

/** 一位友邻对每样写到的东西怎么看；按花色推测的花算对得上 */
function opinionsOf({ likes, dislikes }: Receiver): Map<string, Opinion> {
  const reactions = new Map<string, GiftReaction[]>();
  const note = (names: Iterable<string>, reaction: GiftReaction) => {
    for (const name of names) reactions.set(name, [...reactions.get(name) ?? [], reaction]);
  };
  for (const { reaction, items, inferred } of likes) note([...items, ...inferred], reaction);
  for (const { items } of dislikes) note(items, 'dislike');
  return new Map([...reactions].map(([name, all]) => [name, opinionOf(all)]));
}

/** 一位友邻能收的每样东西，好的在前 */
function options(receiver: Receiver, supply: GiftSupply): Option[] {
  const found: Option[] = [];
  for (const [name, opinion] of opinionsOf(receiver)) {
    if (!worthGiving(opinion) || receiver.skipped.has(name)) continue;
    const { match, fresh, doubtful } = countedAs(receiver.likes, name)!;
    const base = GIVEN + (fresh ? FRESH : 0) - (doubtful ? DOUBT : 0) + (match.reaction === 'love' ? LOVED : 0);
    const add = (source: GiftSource, cost: number | null, count: number, untried = false, weight = cost) => {
      if (count <= 0) return;
      const value = base - (untried ? DOUBT : 0) + HANDY[source] - COIN * Math.min(UNKNOWN_COST, weight ?? UNKNOWN_COST);
      found.push({ id: supply.ids.get(name) ?? null, name, source, cost, match, fresh, doubtful, untried, count, value });
    };
    const held = supply.bag.get(name);
    if (held) add('bag', held.value, spareCount(held).known, false, held.outfit && fresh ? 0 : held.value);
    const made = supply.made.get(name);
    if (made) add(made.source, made.value, Math.min(...[...made.materials].map(([id, count]) => Math.floor((supply.materials.get(id) ?? 0) / count)), Infinity), made.untried);
    const price = supply.shop.get(name);
    if (price !== undefined) add('shop', price, Infinity);
  }
  return found.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh'));
}

const key = ({ name, source }: Pick<GiftChoice, 'name' | 'source'>) => `${source} ${name}`;

/** 背包里能拿几件出来送：留着最后一件的，那一件不算 */
export const spareCount = ({ known, possible, keepLast }: HeldCount & { keepLast?: boolean }): HeldCount => {
  const kept = keepLast ? 1 : 0;
  return { known: Math.max(0, known - kept), possible: Math.max(0, possible - kept) };
};

/** 不用出门的：每一组友邻最好能分到多少（`best`），和怎么分（`take`） */
function atHome(menus: readonly (readonly Option[])[]) {
  const people = menus.length;
  // 别人最多拿走 people - 1 件，所以每位只看最好的 people 件就够
  const units = new Map<string, { count: number; values: Map<number, Option> }>();
  menus.forEach((menu, person) => {
    let left = people;
    for (const option of menu) {
      if (option.source === 'shop') continue;
      if (left <= 0) break;
      left -= option.count;
      const unit = units.get(key(option)) ?? { count: Math.min(option.count, people), values: new Map() };
      unit.values.set(person, option);
      units.set(key(option), unit);
    }
  });
  const pieces = [...units.values()].flatMap(({ count, values }) => Array.from({ length: count }, () => [...values]));
  const size = 1 << people;
  const best = new Float64Array(size).fill(-Infinity);
  best[0] = 0;
  const given = pieces.map(() => new Int8Array(size).fill(-1));
  pieces.forEach((values, piece) => {
    for (let group = size - 1; group > 0; group--) {
      for (const [person, option] of values) {
        const before = group & (1 << person) ? best[group ^ (1 << person)] : -Infinity;
        if (before + option.value > best[group]) {
          best[group] = before + option.value;
          given[piece][group] = person;
        }
      }
    }
  });
  const take = (group: number): [number, Option][] => {
    const taken: [number, Option][] = [];
    let left = group;
    for (let piece = pieces.length - 1; piece >= 0 && left; piece--) {
      const person = given[piece][left];
      if (person < 0) continue;
      taken.push([person, pieces[piece].find(([id]) => id === person)![1]]);
      left ^= 1 << person;
    }
    return taken;
  };
  return { best, take };
}

const members = (group: number): number[] => {
  const people: number[] = [];
  for (let person = 0; group >> person; person++) if (group & (1 << person)) people.push(person);
  return people;
};

/** 要买的：每一组友邻都去买时最好的办法，不超过 `limit` 位 */
function atShops(menus: readonly (readonly Option[])[], limit: number, visit: number) {
  const size = 1 << menus.length;
  const shops = new Map<string, Map<number, Option>>();
  menus.forEach((menu, person) => {
    for (const option of menu) {
      if (option.source !== 'shop') continue;
      const shop = shops.get(option.name) ?? new Map<number, Option>();
      shop.set(person, option);
      shops.set(option.name, shop);
    }
  });
  /** 这一组都在同一家买 */
  const together = new Float64Array(size).fill(-Infinity);
  const where: (Map<number, Option> | undefined)[] = [];
  for (const shop of shops.values()) {
    const all = [...shop.keys()].reduce((group, person) => group | (1 << person), 0);
    for (let group = all; group; group = (group - 1) & all) {
      let value = -visit;
      for (let person = 0; group >> person; person++) if (group & (1 << person)) value += shop.get(person)!.value;
      if (value > together[group]) {
        together[group] = value;
        where[group] = shop;
      }
    }
  }
  const best = new Float64Array(size).fill(-Infinity);
  best[0] = 0;
  const first = new Int32Array(size);
  const counts = new Uint8Array(size);
  for (let group = 1; group < size; group++) {
    counts[group] = counts[group & (group - 1)] + 1;
    if (counts[group] > limit) continue;
    const lowest = group & -group;
    for (let part = group; part; part = (part - 1) & group) {
      if (!(part & lowest)) continue;
      const value = together[part] + best[group ^ part];
      if (value > best[group]) {
        best[group] = value;
        first[group] = part;
      }
    }
  }
  const take = (group: number): { gifts: [number, Option][]; visits: number } => {
    const gifts: [number, Option][] = [];
    let visits = 0;
    for (let left = group; left; left ^= first[left]) {
      visits += 1;
      for (const person of members(first[left])) gifts.push([person, where[first[left]]!.get(person)!]);
    }
    return { gifts, visits };
  };
  return { best, take };
}

interface Assignment {
  /** 第几位 → 送什么 */
  gifts: ReadonlyMap<number, Option>;
  visits: number;
  /** 有多好，越大越好 */
  value: number;
}

function assign(menus: readonly (readonly Option[])[], goal: GiftGoal, purchases: number): Assignment {
  const size = 1 << menus.length;
  const home = atHome(menus);
  // 不是每位都有东西送：每一组里挑最好的一部分
  const served = Int32Array.from({ length: size }, (_, group) => group);
  const reach = Float64Array.from(home.best);
  for (let group = 0; group < size; group++) {
    for (const person of members(group)) {
      const less = group ^ (1 << person);
      if (reach[less] > reach[group]) {
        reach[group] = reach[less];
        served[group] = served[less];
      }
    }
  }
  const shops = atShops(menus, purchases, VISIT[goal]);
  let buying = 0;
  const valueOf = (group: number) => shops.best[group] + reach[(size - 1) ^ group];
  for (let group = 0; group < size; group++) if (valueOf(group) > valueOf(buying)) buying = group;
  const bought = shops.take(buying);
  return { gifts: new Map([...home.take(served[(size - 1) ^ buying]), ...bought.gifts]), visits: bought.visits, value: valueOf(buying) };
}

/** 送这件要用掉几个这种材料：自己做用的，或者送的就是它 */
function used({ name, source }: Option, material: string, { bag, made }: GiftSupply): number {
  if (source === 'shop') return 0;
  return source === 'bag' ? Number(bag.get(name)!.id === material) : made.get(name)!.materials.get(material) ?? 0;
}

/** 今天的推荐里，这一样东西一共要送几件；给了 `source` 时只算这样弄来的 */
export const giftPieces = ({ gifts }: Pick<GiftPlan, 'gifts'>, name: string, source?: GiftSource): number =>
  [...gifts.values()].filter((gift) => gift.name === name && (source === undefined || gift.source === source)).length;

/** 送出去以后背包里少了什么，物品 id → 几件。食材不算：自动做菜做完就从库存里减掉了 */
export function takenBy({ name, source }: GiftChoice, { bag, made }: GiftSupply): ReadonlyMap<string, number> {
  if (source === 'craft') return made.get(name)!.materials;
  const held = source === 'bag' ? bag.get(name) : undefined;
  return new Map(held ? [[held.id, 1]] : []);
}

/** 合起来不够用的一种材料，和各位要用几个；都够时是 null */
function shortage(gifts: Assignment['gifts'], supply: GiftSupply): { material: string; users: (readonly [person: number, count: number])[] } | null {
  const materials = new Set([...gifts.values()].flatMap(({ name, source }) => (source === 'cook' || source === 'craft' ? [...supply.made.get(name)!.materials.keys()] : [])));
  for (const material of materials) {
    const users = [...gifts].map(([person, gift]) => [person, used(gift, material, supply)] as const).filter(([, count]) => count);
    if (users.reduce((sum, [, count]) => sum + count, 0) > (supply.materials.get(material) ?? 0)) return { material, users };
  }
  return null;
}

export function planGifts(receivers: readonly Receiver[], supply: GiftSupply, goal: GiftGoal): GiftPlan {
  let menus = receivers.map((receiver) => options(receiver, supply));
  let result = assign(menus, goal, supply.purchases);
  // 每一轮都从一位的名单里划掉几样，所以一定会停
  for (let short = shortage(result.gifts, supply); short; short = shortage(result.gifts, supply)) {
    const { material, users } = short;
    const tries = users.map(([person, count]) => {
      const less = menus.map((menu, index) => (index === person ? menu.filter((option) => used(option, material, supply) < count) : menu));
      return { menus: less, result: assign(less, goal, supply.purchases) };
    });
    ({ menus, result } = tries.reduce((a, b) => (b.result.value > a.result.value ? b : a)));
  }
  const gifts = new Map([...result.gifts].sort(([a], [b]) => a - b)
    .map(([person, { count, value, ...choice }]) => [receivers[person].id, choice] as const));
  return { gifts, visits: result.visits, cost: [...gifts.values()].reduce((sum, { cost }) => sum + (cost ?? 0), 0) };
}

/** 没解锁的反感各拿背包里的什么去试。会退回，所以同一件能给几位试，最后一件也能拿来试 */
export function dislikeTests({ likes, dislikes }: Receiver, supply: GiftSupply): { key: GiftKey; name: string; item: string }[] {
  // 我们的资料有误时，对得上喜爱的可能会被收下：先用对不上的
  const liked = new Set(likes.flatMap(({ items, inferred }) => [...items, ...inferred]));
  return dislikes.filter(({ found }) => !found).flatMap(({ key, name, items }) => {
    const held = [...items].filter((item) => supply.bag.has(item))
      .sort((a, b) => Number(liked.has(a)) - Number(liked.has(b)) || (supply.bag.get(a)!.value ?? UNKNOWN_COST) - (supply.bag.get(b)!.value ?? UNKNOWN_COST));
    return held.length ? [{ key, name, item: held[0] }] : [];
  });
}
