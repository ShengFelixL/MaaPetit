/** 食材的小卡：手头各星级有几个、卖多少、怎么获得。料理页面里点食材时原地弹出，底下的菜谱不关 */
import { useTranslation } from 'react-i18next';
import { cookingMaterialName } from '@/catalog/cookingMaterialName';
import { ingredientItem, type GiftItem } from '@/catalog/handbookGiftItems';
import { getMaterialById } from '@/catalog/materialPrices';
import { lastRead } from '@/records/account';
import { shownItem } from '@/records/inventory';
import { useBackpack } from '@/records/inventory/store';
import { PeekDialog } from '@/components/ui/PeekDialog';
import { HowToGet } from './GiftItemPeek';
import { HandbookItemIcon } from './HandbookItemIcon';
import type { SearchAggregator } from './ShopSearchButton';
import { LevelCount } from './StockCards';

interface Props {
  /** 要看的食材；传 null 表示不显示 */
  id: string | null;
  onClose: () => void;
  onSearchAggregator?: SearchAggregator;
  /** 去看能用它做的菜 */
  onShowRecipes?: (id: string) => void;
}

export function IngredientPeek({ id, ...props }: Props) {
  const item = id === null ? null : ingredientItem(id);
  return item && <PeekCard key={item.id} item={item} {...props} />;
}

function PeekCard({ item, onClose, onSearchAggregator, onShowRecipes }: Omit<Props, 'id'> & { item: GiftItem }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const inventory = useBackpack((state) => lastRead(state)?.inventory ?? null);
  const material = getMaterialById(Number(item.id));
  const prices = material?.sellPrices ?? [item.price];
  const { levels } = shownItem(inventory, item.id);
  const bought = material?.buyPrice !== undefined;
  return (
    <PeekDialog
      name={cookingMaterialName(item.id, item.name, language)}
      icon={<HandbookItemIcon name={item.name} size={56} />}
      note={bought && t('cookingWorkbench.buyPrice', { price: material.buyPrice })}
      actions={onShowRecipes && (
        <button type="button" className="mp-btn mp-btn-sm" onClick={() => onShowRecipes(item.id)}>
          {t('cookingWorkbench.ingredientRecipes')}
        </button>
      )}
      onClose={onClose}
      data-ingredient-peek={item.id}
    >
      <ul className="divide-y divide-border/60 rounded-md border border-border px-3 text-sm tabular-nums">
        {prices.map((price, index) => (
          <li key={index} className="flex items-center gap-3 py-1.5" data-ingredient-level={index + 1}>
            {prices.length > 1 && <span className="w-10 tracking-[-1px]">{'★'.repeat(index + 1)}</span>}
            {inventory && levels[index] && <LevelCount level={levels[index]} />}
            {price !== null && <span className="ml-auto text-text-secondary">{t('handbook.price', { price })}</span>}
          </li>
        ))}
      </ul>
      {/* 肉、蛋、奶在杂货店买，不能寄售 */}
      <HowToGet item={item} onSearchAggregator={bought ? undefined : onSearchAggregator} />
    </PeekDialog>
  );
}
