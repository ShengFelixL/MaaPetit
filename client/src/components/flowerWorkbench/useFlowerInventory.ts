import { useCallback, useMemo, useState } from 'react';
import { useSaveWorkbenchProgress } from '@/hooks/useSaveWorkbenchProgress';
import {
  FLOWER_INVENTORY_KEY, collectFlowers, getParentStockUpdate, readInventory, updateFlowerStock,
  type FlowerInventory,
} from '@/utils/flowerBoard';
import {
  flowerKey, getAllBaseFlowerKeys, getFamilyColorTiers, type FlowerColorId, type FlowerFamilyId,
} from '@/utils/flowerHybrid';
import { availableStock, LEDGER_KEY, loadLedger, reconcileStockNotes, type Ledger } from '@/utils/flowerJournal';
import { flowerHandbook, isShopFlower } from '@/catalog/handbookFlowers';
import { withShopFlowers } from '@/records/inventory';
import { markSeen } from '@/records/marks/store';
import { ticked, useEditableMarks } from '@/records/marks/store';

// 扫描与试算统一按商店花无限计算，扫描数量变化不会冲掉手填的试算值。
function availableForLayout(inventory: FlowerInventory, ledger: Ledger) {
  return withShopFlowers(availableStock(inventory, ledger));
}

export function previewParentCounts(
  inventory: FlowerInventory, ledger: Ledger, family: FlowerFamilyId, counts: Partial<Record<FlowerColorId, number>>,
) {
  const edited = { ...counts };
  for (const color of Object.keys(edited) as FlowerColorId[]) {
    // 商店花的试算数量不写回，其他花需加回已预留的数量。
    if (isShopFlower(family, color)) delete edited[color];
    else edited[color] = edited[color]! + (ledger[flowerKey(family, color)]?.reserve ?? 0);
  }
  return getParentStockUpdate(inventory, family, edited);
}

export function useFlowerInventory(open: boolean) {
  /** 收集了哪些花色；null 是还不知道 */
  const { marked: owned, setMarked: setOwned, notice, otherAccount } = useEditableMarks(flowerHandbook, open);

  const [inventory, setInventory] = useState(readInventory);
  const [ledger, setLedger] = useState(loadLedger);
  const ledgerFailed = useSaveWorkbenchProgress(LEDGER_KEY, ledger, open, undefined, { load: loadLedger, apply: setLedger });
  const available = useMemo(() => availableForLayout(inventory, ledger), [inventory, ledger]);
  const inventorySaveFailed = useSaveWorkbenchProgress(FLOWER_INVENTORY_KEY, inventory, open, undefined, {
    load: readInventory,
    apply: setInventory,
  });

  const toggleOwned = (family: FlowerFamilyId, color: FlowerColorId) => {
    const key = flowerKey(family, color);
    setOwned((prev) => ticked(prev, [key], !prev.has(key)));
  };

  const markOwned = (keys: readonly string[], checked: boolean) => setOwned((prev) => ticked(prev, keys, checked));
  /** 扫描看到的花一定收集过。扫描不说是谁的，当作现在这个账号的；没存下时和手动勾的一样会提示 */
  const collectOwned = useCallback((keys: readonly string[]) => void markSeen(flowerHandbook, keys), []);
  const resetOwned = () => setOwned(new Set(getAllBaseFlowerKeys()));

  const setFamilyOwnedAll = (family: FlowerFamilyId, selectAll: boolean) => {
    const tiers = getFamilyColorTiers(family);
    setOwned((prev) => {
      const next = new Set(prev);
      for (const tier of tiers) {
        const key = flowerKey(family, tier.color);
        if (selectAll || tier.generation === 0) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  };

  // 同一操作内把新可用量交给排阵，避免等库存生效后再同步试算草稿。
  const commitInventory = useCallback((
    next: FlowerInventory, nextLedger = reconcileStockNotes(ledger, inventory, next, false),
  ) => {
    if (nextLedger !== ledger) setLedger(nextLedger);
    setInventory(next);
    return availableForLayout(next, nextLedger);
  }, [inventory, ledger]);
  const clearInventory = () => commitInventory({}, reconcileStockNotes(ledger, inventory, {}, true));
  const setStock = (family: FlowerFamilyId, color: FlowerColorId, count: number) => {
    const next = updateFlowerStock(inventory, family, color, count);
    // 仅在图鉴卡片上填入正数时自动标记收集，即使手头数量未变。
    if (count > 0) setOwned((prev) => collectFlowers(prev, [flowerKey(family, color)]));
    return next === inventory ? available : commitInventory(next);
  };

  return {
    owned, toggleOwned, markOwned, collectOwned, resetOwned, setFamilyOwnedAll,
    inventory, ledger, available, commitInventory, clearInventory, setStock,
    notice, inventorySaveFailed, ledgerFailed, otherAccount,
  };
}
