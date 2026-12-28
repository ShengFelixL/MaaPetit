/**
 * 格连商店的「只看没收集的」：按名字对照家具图鉴和服饰图鉴里标的收集记录。
 *
 * 图鉴里没有的物品（种子、杂货、路面等）判断不了，不算没收集。
 */
import { useEffect, useMemo, useState } from 'react';
import type { AggregatorItem } from '@/market/contract';
import { useMarks } from '@/records/marks/store';
import type { LivingCatalog, LivingCatalogId } from '@/catalog/livingCatalog';

export interface ShopCollection {
  /** 图鉴里有、还没标成已收集的物品名 */
  missing: ReadonlySet<string>;
  /** 一件都没标过的图鉴：里面的物品会全部算成没收集 */
  unmarked: readonly LivingCatalogId[];
}

type Catalog = Pick<LivingCatalog, 'id' | 'items' | 'ids'>;

/** 每本图鉴，和里面标着的 */
export function shopCollection(catalogs: readonly (readonly [Catalog, ReadonlySet<string>])[]): ShopCollection {
  const missing = new Set<string>();
  const unmarked: LivingCatalogId[] = [];
  for (const [catalog, owned] of catalogs) {
    if (!owned.size) unmarked.push(catalog.id);
    for (const item of catalog.items) if (!owned.has(String(item.id))) missing.add(item.name);
  }
  return { missing, unmarked };
}

export function isUncollected(item: AggregatorItem, collection: ShopCollection): boolean {
  return collection.missing.has(String(item.item_name ?? '').trim());
}

/** 打开开关时才加载两份物品表；它们和收集记录都读到之前是 null。收集记录变了会跟着更新 */
export function useShopCollection(enabled: boolean): ShopCollection | null {
  const [catalogs, setCatalogs] = useState<readonly Catalog[]>([]);
  const [furniture, clothing] = enabled ? catalogs : [];
  const [furnished, dressed] = [useMarks(furniture), useMarks(clothing)];

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void Promise.all([import('@/catalog/furnitureCatalog'), import('@/catalog/clothingCatalog')])
      .then(([{ furnitureCatalog }, { clothingCatalog }]) => {
        if (active) setCatalogs([furnitureCatalog, clothingCatalog]);
      });
    return () => { active = false; };
  }, [enabled]);

  return useMemo(
    () => (furnished && dressed ? shopCollection([[furniture, furnished], [clothing, dressed]]) : null),
    [furniture, clothing, furnished, dressed],
  );
}
