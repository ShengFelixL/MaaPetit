import { useTranslation } from 'react-i18next';
import { Eraser, ListChecks, MinusSquare, Sparkles } from 'lucide-react';
import { APPLIANCE_ICON_MAP } from './RecipeCards';
import { HandbookProgress, ProgressGrid } from '@/components/items/HandbookProgress';
import type { Marked } from '@/records/marks';
import {
  COOKING_APPLIANCES,
  RECIPES,
  DISH_CATEGORIES,
  getApplianceLabel,
  getCategoryLabel,
  isZeroRareRecipe,
} from '@/catalog/recipes';
import { markDishes } from '@/records/cooking/store';

const basics = RECIPES.filter(isZeroRareRecipe).map(recipe => recipe.id);
const groups = DISH_CATEGORIES.map(({ id }) => {
  const dishes = RECIPES.filter(recipe => recipe.category === id);
  return { id, icon: dishes[0]?.name, ids: dishes.map(recipe => recipe.id) };
});

export function CookingRecipeCollection({ owned }: { owned: Marked }) {
  const { t } = useTranslation();
  return (
    <HandbookProgress label={t('handbook.recipeCollectionPill')} marked={owned} total={RECIPES.length}>
      {marked => <section className="space-y-3" data-cooking-collection>
        <ProgressGrid heading={t('cookingWorkbench.appliance')} columns={4} marked={marked}
          rows={COOKING_APPLIANCES.map(({ id }) => {
            const icon = APPLIANCE_ICON_MAP[id];
            return { id, label: id === 'any' ? t('cookingWorkbench.applianceAnyCard') : getApplianceLabel(id),
              icon: icon ? <img src={icon} alt="" className="size-8 object-contain" /> : <Sparkles size={20} />,
              ids: RECIPES.filter(recipe => recipe.appliance === id).map(recipe => recipe.id) };
          })} />
        <div className="border-t border-border pt-3">
          <ProgressGrid heading={t('cookingWorkbench.category')} columns={2} marked={marked} rows={groups.map(group => ({
            ...group, label: getCategoryLabel(group.id),
            action: complete => {
              const title = t(complete ? 'cookingWorkbench.unselectAll' : 'cookingWorkbench.selectAllCategory');
              return <button type="button" className="mp-icon-btn"
                aria-label={title + ' · ' + getCategoryLabel(group.id)} data-mp-tooltip={title}
                onClick={() => void markDishes(group.ids, !complete)}>
                {complete ? <MinusSquare size={16} /> : <ListChecks size={16} />}
              </button>;
            },
          }))} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <button type="button" onClick={() => void markDishes(basics, true)} className="mp-btn mp-btn-sm">
            <ListChecks size={15} />{t('cookingWorkbench.selectZeroRare')}
          </button>
          <button type="button" onClick={() => void markDishes(marked, false)} disabled={!marked.size}
            className="mp-btn mp-btn-sm mp-btn-ghost text-text-secondary">
            <Eraser size={15} />{t('cookingWorkbench.clearProgress')}
          </button>
        </div>
      </section>}
    </HandbookProgress>
  );
}
