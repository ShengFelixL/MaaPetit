/** 售价试算的小卡：点菜谱卡片上的材料价、收益时弹出，先填好卡片上算价用的那几种食材 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { cheapestPicks } from '@/catalog/recipeValue';
import { getRecipeName, type Recipe } from '@/catalog/recipes';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { PeekDialog } from '@/components/ui/PeekDialog';
import { CookingSale } from './CookingSale';

export function RecipeSalePeek({ recipe, onClose }: { recipe: Recipe; onClose: () => void }) {
  const { t } = useTranslation();
  const initial = useMemo(() => cheapestPicks(recipe), [recipe]);
  return (
    <PeekDialog
      name={getRecipeName(recipe)}
      icon={<HandbookItemIcon name={recipe.name} size={40} rounded />}
      note={t('cookingWorkbench.salePreview')}
      onClose={onClose}
      data-sale-peek={recipe.id}
    >
      <div className="text-xs text-text-secondary"><CookingSale recipe={recipe} initial={initial} /></div>
    </PeekDialog>
  );
}
