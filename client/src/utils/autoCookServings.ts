/**
 * 自动做菜现在会不会做一道菜，做得了几份。要放「+自动做菜」、要列出现在做得了的菜，都问这里。
 *
 * 和「食材够不够」（`canCookFromInventory`）是两个问题：食材够的菜里，有很多自动做菜按设置不做，默认只用到蓝色食材。
 */
import type { CuisineRecord } from '@/services/cuisineRecordService';
import { estimateServings, needsUnlock, type AutoCookPlan } from './cookingAutoCookPlan';
import { hasCuisineAlbumData, ownedRecipeIds } from './cuisineOwnedRecipes';
import type { CuisineRecipe } from './cuisineRecipes';
import { getRecipeStatus } from './cuisineRecipeStatus';
import type { GroupMembers } from './ingredientGroups';

/** 「自动做菜」页签的设置，和里面用到的食材组 */
export interface AutoCookSettings {
  plan: Pick<AutoCookPlan, 'entries' | 'maxQuality' | 'maxStars' | 'reserve'>;
  groups: GroupMembers;
}

export interface AutoCookServings {
  /** 学会了。没学会的和待掌握的会跳过，要先探索 */
  learned: boolean;
  /** 读到的食材里，设置让用的够做几份；说不准时是 null：能用的食材有没读全的，或者还没有库存 */
  servings: number | null;
}

export function autoCookServings(recipe: CuisineRecipe, record: CuisineRecord | null, { plan, groups }: AutoCookSettings): AutoCookServings {
  const { entries, maxQuality, maxStars, reserve } = plan;
  const owned = ownedRecipeIds(record);
  const collected = hasCuisineAlbumData(record, owned) ? owned.has(recipe.id) : null;
  return {
    learned: !needsUnlock(getRecipeStatus(recipe, record, owned.has(recipe.id)), recipe, collected),
    servings: estimateServings(recipe, record?.inventory ?? null, { maxQuality, maxStars, reserve, groups }, entries.find((entry) => entry.recipe === recipe.id)?.materials),
  };
}
