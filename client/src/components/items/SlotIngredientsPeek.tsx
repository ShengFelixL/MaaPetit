/** 一格能放哪些食材的小卡：菜谱卡片上点「鱼类」这样的一格时弹出，点其中一种再看那种食材 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cookingMaterialName } from '@/catalog/cookingMaterialName';
import { matchesHandbookQuery } from '@/catalog/gameNames';
import { cookingItems, slotIngredients } from '@/catalog/handbookCooking';
import { getSlotLabel, type Recipe } from '@/catalog/recipes';
import { lastRead } from '@/records/account';
import { entryOf } from '@/records/inventory';
import { useBackpack } from '@/records/inventory/store';
import { HandbookSearch } from '@/components/ui/HandbookUI';
import { PeekDialog } from '@/components/ui/PeekDialog';
import { BackpackCount } from './BackpackControls';
import { SlotQualityTag } from './CookingSlotIngredients';
import { HandbookItemIcon } from './HandbookItemIcon';

/** 食材不少于这么多种时才放搜索框 */
const SEARCH_FROM = 9;

export function SlotIngredientsPeek({ recipe, index, onPick, onClose }: {
  recipe: Recipe;
  /** 第几格，从 0 数起 */
  index: number;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const inventory = useBackpack((state) => lastRead(state)?.inventory ?? null);
  const [query, setQuery] = useState('');
  const slot = recipe.ingredients[index];
  const ids = slotIngredients(recipe, index);
  const items = ids.map((id) => ({ id, ...cookingItems[id], text: cookingMaterialName(id, cookingItems[id].name, language) }));
  const found = items.filter(({ name, text }) => matchesHandbookQuery(query.trim(), name, text));
  return (
    <PeekDialog
      name={getSlotLabel(slot)}
      icon={slot.quality === 'normal' ? null : <SlotQualityTag quality={slot.quality} />}
      note={t('handbook.ingredientSlot', { index: index + 1, count: ids.length })}
      onClose={onClose}
      data-slot-peek={`${recipe.id}:${index}`}
    >
      {ids.length >= SEARCH_FROM && <HandbookSearch value={query} onChange={setQuery} className="!max-w-none" />}
      {found.length === 0 && <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>}
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {found.map(({ id, name, text, price }) => (
          <li key={id} className="min-w-0 [contain-intrinsic-size:auto_44px] [content-visibility:auto]">
            <button
              type="button"
              onClick={() => onPick(id)}
              data-slot-ingredient={id}
              className="flex h-full w-full min-w-0 items-center gap-2 rounded-md border border-border bg-bg-elevated p-2 text-left text-sm hover:border-accent/60 hover:bg-bg-hover"
            >
              <HandbookItemIcon name={name} size={28} />
              <span className="min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">{text}</span>
              <BackpackCount entry={entryOf(inventory, id)} compact />
              <span className="shrink-0 tabular-nums text-text-secondary">{price}</span>
            </button>
          </li>
        ))}
      </ul>
    </PeekDialog>
  );
}
