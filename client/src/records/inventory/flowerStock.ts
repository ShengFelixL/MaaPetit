import { SHOP_FLOWER_KEYS } from '@/catalog/handbookFlowers';
import type { FlowerInventory } from '@/utils/flowerBoard';

/** Stock with every shop flower unlimited, for everything that asks whether there are enough flowers. */
export function withShopFlowers(stock: FlowerInventory): FlowerInventory {
  const result = { ...stock };
  for (const key of SHOP_FLOWER_KEYS) result[key] = Infinity;
  return result;
}
