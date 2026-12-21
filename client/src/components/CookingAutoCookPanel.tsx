import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Check, Compass, Flame, Plus, Square } from 'lucide-react';
import { SelectDropdown } from './ui/SelectDropdown';
import { AutoCookAddRecipe, AutoCookPlanList, AutoCookReserveList } from './CookingAutoCookPlanEditor';
import type { CuisineInventory } from '@/services/cuisineRecordService';
import { cuisineScanAvailable, startAutoCook, stopCuisineScan, useCuisineScan } from '@/services/cuisineScanService';
import { useAutoCookPlanStore, useExplorePlanStore } from '@/stores/cookingAutoCookPlanStore';
import {
  AUTO_COOK_MAX_DISHES,
  AUTO_COOK_QUALITIES,
  EXPLORE_CATEGORIES,
  AUTO_COOK_STARS,
  autoCookParams,
  explorable as canExplore,
  type AutoCookPlan,
  type StockLimits,
} from '@/utils/cookingAutoCookPlan';
import type { RecipeStatusInfo } from '@/utils/cuisineRecipeStatus';
import type { CuisineRecipe } from '@/utils/cuisineRecipes';

type PanelMode = 'cook' | 'explore';

/** 两个页签发起的是同一个任务（自动做菜（重构版）），运行中两边都显示「停止」 */
function RunButton({ plan, mode }: { plan: AutoCookPlan; mode: PanelMode }) {
  const { t } = useTranslation();
  const explore = mode === 'explore';
  const kind = useCuisineScan((state) => state.kind);
  const message = useCuisineScan((state) => (state.messageKind === 'autoCook' ? state.message : ''));
  const available = cuisineScanAvailable();
  const note = !available ? t('cookingWorkbench.autoCookDesktopOnly') : message;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {note && <span className="text-caption text-text-muted" role="status">{note}</span>}
      {kind === 'autoCook' ? (
        <button
          type="button"
          onClick={stopCuisineScan}
          className="mp-btn mp-btn-sm mp-btn-danger shrink-0"
          data-autocook-run="running"
        >
          <Square className="h-3.5 w-3.5 shrink-0" />
          {t('cookingWorkbench.autoCookStop')}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void startAutoCook(autoCookParams(plan))}
          disabled={!available || kind !== null || plan.entries.length === 0}
          data-mp-tooltip={t(explore ? 'cookingWorkbench.exploreStartHint' : 'cookingWorkbench.autoCookStartHint')}
          className="mp-btn mp-btn-sm mp-btn-primary shrink-0"
          data-autocook-run
        >
          {explore ? <Compass className="h-3.5 w-3.5 shrink-0" /> : <Flame className="h-3.5 w-3.5 shrink-0" />}
          {t(explore ? 'cookingWorkbench.exploreStart' : 'cookingWorkbench.autoCookStart')}
        </button>
      )}
    </span>
  );
}

/** 菜谱卡片右下角的「+自动探索」：已在清单里时显示「✓ 自动探索」，再点一下移出 */
export function ExploreToggleButton({ recipeId }: { recipeId: string }) {
  const { t } = useTranslation();
  const added = useExplorePlanStore((state) => state.plan.entries.some((entry) => entry.recipe === recipeId));
  const full = useExplorePlanStore((state) => state.plan.entries.length >= AUTO_COOK_MAX_DISHES);
  const { add, remove } = useExplorePlanStore.getState();
  return (
    <button
      type="button"
      onClick={() => (added ? remove(recipeId) : add(recipeId, 0, 'unlock'))}
      disabled={!added && full}
      aria-pressed={added}
      aria-label={t(added ? 'cookingWorkbench.exploreAdded' : 'cookingWorkbench.exploreAdd')}
      data-mp-tooltip={t(added ? 'cookingWorkbench.exploreAdded' : full ? 'cookingWorkbench.exploreFull' : 'cookingWorkbench.exploreAdd')}
      className={clsx(
        'relative z-10 inline-flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-xs px-1.5 text-caption font-medium text-accent disabled:opacity-40',
        added ? 'bg-accent/15' : 'hover:bg-accent/10',
      )}
      data-explore-toggle={recipeId}
    >
      {added ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
      {t('cookingWorkbench.tabExplore')}
    </button>
  );
}

/**
 * 工作台「自动做菜」页签：排好要做的菜、份数和食材，从这里发起时只用这里的方案。
 * ``mode="explore"`` 是「自动探索」页签：只列还没学会的菜，每道只探索，方案另存一份。
 */
export function CookingAutoCookPanel({
  statusById,
  inventory,
  mode = 'cook',
  collected,
}: {
  statusById: Map<string, RecipeStatusInfo>;
  inventory: CuisineInventory | null;
  mode?: PanelMode;
  /** 图鉴已收集的菜：自由烹饪专属的菜只在没收集时能探索 */
  collected?: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const explore = mode === 'explore';
  const store = explore ? useExplorePlanStore : useAutoCookPlanStore;
  // 自动做菜只做学会了的菜：没学会的菜从这里转去自动探索的清单
  const toExplore = explore ? undefined : (recipeId: string) => useExplorePlanStore.getState().add(recipeId, 0, 'unlock');
  const plan = store((state) => state.plan);
  const { setEntries, setReserveAll, setQuality, setStars, setStopWhenFull, clear } = store.getState();
  const explorable = useCallback(
    (recipe: CuisineRecipe) => canExplore(statusById.get(recipe.id), recipe, collected?.has(recipe.id) ?? false),
    [statusById, collected],
  );
  const qualityOptions = AUTO_COOK_QUALITIES.map((quality) => ({
    value: quality,
    label: t(`cookingWorkbench.autoCookQuality_${quality}`),
  }));
  const starOptions = AUTO_COOK_STARS.map((stars) => ({
    value: String(stars),
    label: t(`cookingWorkbench.autoCookStars_${stars}`),
  }));
  const limits: StockLimits = { maxQuality: plan.maxQuality, maxStars: plan.maxStars, reserve: plan.reserve };

  return (
    <section className="shrink-0 space-y-3" data-cooking-autocook={explore ? 'explore' : ''}>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-bold text-text-primary">
          {t(explore ? 'cookingWorkbench.exploreTitle' : 'cookingWorkbench.autoCookTitle', { count: plan.entries.length })}
        </h3>
        <AutoCookAddRecipe
          entries={plan.entries}
          statusById={statusById}
          onChange={setEntries}
          only={explore ? explorable : undefined}
          categories={explore ? EXPLORE_CATEGORIES : undefined}
          onExplore={toExplore}
        />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <RunButton plan={plan} mode={mode} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-secondary">
        <label className="inline-flex items-center gap-2">
          {t('cookingWorkbench.autoCookQuality')}
          <SelectDropdown
            value={plan.maxQuality}
            options={qualityOptions}
            onChange={(value) => setQuality(value as typeof plan.maxQuality)}
            ariaLabel={t('cookingWorkbench.autoCookQuality')}
            minMenuWidth={150}
            triggerClassName="mp-control-sm"
          />
        </label>
        <label className="inline-flex items-center gap-2" data-mp-tooltip={t('cookingWorkbench.autoCookStarsHint')}>
          {t('cookingWorkbench.autoCookStars')}
          <SelectDropdown
            value={String(plan.maxStars)}
            options={starOptions}
            onChange={(value) => setStars(Number(value) as typeof plan.maxStars)}
            ariaLabel={t('cookingWorkbench.autoCookStars')}
            minMenuWidth={150}
            triggerClassName="mp-control-sm"
          />
        </label>
        {!explore && (
          <label className="inline-flex cursor-pointer items-center gap-1.5" data-mp-tooltip={t('cookingWorkbench.autoCookStopWhenFullHint')}>
            <input type="checkbox" checked={plan.stopWhenFull} onChange={(event) => setStopWhenFull(event.target.checked)} />
            {t('cookingWorkbench.autoCookStopWhenFull')}
          </label>
        )}
        {plan.entries.length > 0 && (
          <button type="button" onClick={clear} className="mp-btn mp-btn-sm mp-btn-ghost mp-btn-destructive ml-auto">
            {t('cookingWorkbench.autoCookClear')}
          </button>
        )}
      </div>
      <AutoCookReserveList
        entries={plan.entries}
        reserve={plan.reserve}
        inventory={inventory}
        limits={limits}
        onChange={setReserveAll}
        label={
          <span className="cursor-help" data-mp-tooltip={t('cookingWorkbench.autoCookReserveHint')}>
            {t('cookingWorkbench.autoCookReserve')}
          </span>
        }
      />

      <AutoCookPlanList
        entries={plan.entries}
        statusById={statusById}
        inventory={inventory}
        limits={limits}
        onChange={setEntries}
        emptyText={t(explore ? 'cookingWorkbench.exploreEmpty' : 'cookingWorkbench.autoCookEmpty')}
        explore={explore}
        onExplore={toExplore}
      />
      <p className="text-caption text-text-muted">{t(explore ? 'cookingWorkbench.exploreNote' : 'cookingWorkbench.autoCookNote')}</p>
    </section>
  );
}
