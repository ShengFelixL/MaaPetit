import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eraser, ListChecks, Sparkles } from 'lucide-react';
import { APPLIANCE_ICON_MAP } from './RecipeCards';
import { HandbookProgress, ProgressGrid } from '@/components/items/HandbookProgress';
import { ProgressBatchButton, ProgressBatchFeedback, useProgressBatch } from '@/components/items/ProgressBatch';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { countMarked, type Marked } from '@/records/marks';
import {
  COOKING_APPLIANCES,
  RECIPES,
  DISH_CATEGORIES,
  getApplianceLabel,
  getCategoryLabel,
  isZeroRareRecipe,
} from '@/catalog/recipes';
import { markDishes, useCookingRecordStore } from '@/records/cooking/store';

const basics = RECIPES.filter(isZeroRareRecipe).map(recipe => recipe.id);
const groups = DISH_CATEGORIES.map(({ id }) => {
  const dishes = RECIPES.filter(recipe => recipe.category === id);
  return { id, icon: dishes[0]?.name, ids: dishes.map(recipe => recipe.id) };
});

export function CookingRecipeCollection({ owned }: { owned: Marked }) {
  const { t } = useTranslation();
  const accountKey = useCookingRecordStore((state) => state.record?.accountKey);
  const batch = useProgressBatch(accountKey, owned, markDishes);
  const disabled = batch.busy || accountKey === undefined;
  return (
    <HandbookProgress key={accountKey} label={t('handbook.recipeCollectionPill')} marked={owned} total={RECIPES.length}>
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
            action: () => <ProgressBatchButton compact batch={batch} ids={group.ids} label={getCategoryLabel(group.id)}
              selectLabel={t('cookingWorkbench.selectAllCategory')} />,
          }))} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <button type="button" onClick={() => void batch.apply(basics, true)} className="mp-btn mp-btn-sm"
            disabled={disabled || countMarked(marked, basics) === basics.length}>
            <ListChecks size={15} />{t('cookingWorkbench.selectZeroRare')}
          </button>
          <ProgressBatchFeedback batch={batch} />
          <ClearRecipes count={marked.size} disabled={disabled} onClear={() => void batch.apply([...marked], false)} />
        </div>
      </section>}
    </HandbookProgress>
  );
}

function ClearRecipes({ count, disabled, onClear }: { count: number; disabled: boolean; onClear: () => void }) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} disabled={disabled || !count}
        className="mp-btn mp-btn-sm mp-btn-ghost text-text-secondary">
        <Eraser size={15} />{t('cookingWorkbench.clearProgress')}
      </button>
      <ConfirmDialog open={open} title={t('cookingWorkbench.clearProgress')}
        message={t('handbook.clearMarkWarning', { name: t('handbook.recipeCollectionPill'), count })}
        confirmText={t('handbook.batchClearConfirmAction', { count })}
        cancelText={t('common.cancel')} destructive confirmOnEnter={false} confirmDisabled={disabled || !count}
        onConfirm={() => { setOpen(false); onClear(); }}
        onCancel={() => setOpen(false)} />
    </>
  );
}
