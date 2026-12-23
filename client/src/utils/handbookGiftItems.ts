/**
 * 友邻喜欢的东西里，不是料理、家具和服饰的那些：材料、果子和生物。点开小卡要写的内容从这里取。
 *
 * 材料的售价用材料价格表，怎么获得对照 gameta.gg 的材料页和树木页；生物用生物图鉴。没有资料的返回 null，不做假链接。
 */
import { creatures, type Creature } from './handbookCreatures';
import { islets, type Islet } from './handbookStarsea';
import { getMaterialById } from './materialPrices';

interface MaterialSource {
  /** `handbook.giftWays` 下的键 */
  way: string;
  /** 玩家的格连商店里有卖，能在聚合站搜到 */
  market?: boolean;
}

/** 键是游戏物品 id。「竹子」有两样，友邻要的是砍下来的材料，不是种在地里的植株（50270） */
const MATERIALS: Readonly<Record<number, MaterialSource>> = {
  30109: { way: 'bamboo', market: true },
  30131: { way: 'goldflux', market: true },
  30161: { way: 'appleTree' },
  30265: { way: 'avocadoTree' },
  50000: { way: 'gather', market: true },
};

export interface GiftItem {
  /** 游戏物品 id，背包里也用它 */
  id: string;
  /** 中文名 */
  name: string;
  /** 售价，资料里没有时是 null */
  price: number | null;
  material?: MaterialSource & { islets: readonly Islet[] };
  creature?: Creature;
}

const items = new Map<string, GiftItem>();
for (const creature of creatures) {
  const name = creature.names['zh-CN'];
  items.set(name, { id: creature.id, name, price: creature.price, creature });
}
for (const [id, source] of Object.entries(MATERIALS)) {
  const entry = getMaterialById(Number(id));
  if (!entry) continue;
  const found = islets.filter((islet) => islet.specialties.some(({ itemId }) => itemId === entry.id));
  items.set(entry.name, { id, name: entry.name, price: entry.sellPrices[0], material: { ...source, islets: found } });
}

export const giftItem = (name: string): GiftItem | null => items.get(name) ?? null;
