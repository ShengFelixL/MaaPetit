import { useMemo } from 'react';
import { useAutoCookPlanStore } from '@/stores/cookingAutoCookPlanStore';
import type { AutoCookSettings } from '@/utils/autoCookServings';
import { useIngredientGroups } from './useIngredientGroups';

/** 「自动做菜」页签现在的设置，问 `autoCookServings` 时用 */
export function useAutoCookSettings(): AutoCookSettings {
  const plan = useAutoCookPlanStore((state) => state.plan);
  const groups = useIngredientGroups();
  return useMemo(() => ({ plan, groups }), [plan, groups]);
}
