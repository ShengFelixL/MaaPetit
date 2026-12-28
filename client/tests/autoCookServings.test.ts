import { describe, expect, it } from 'vitest';
import type { CookingRecord, ProficiencyLevel } from '@/records/cooking/cookingRecord';
import { inventoryOf, partlyKnown } from './stubs/inventory';
import { autoCookServings, type AutoCookSettings } from '@/records/cookingPlan/autoCookServings';
import { DEFAULT_AUTO_COOK_PLAN, slotCandidates } from '@/records/cookingPlan/cookingAutoCookPlan';
import { hasIngredientsFor } from '@/records/recipeStatus/recipeStatus';
import { cookingItems, recipeByName } from '@/catalog/handbookCooking';

// 地三鲜 takes a potato, an eggplant and a pepper; an eggplant has at least purple quality.
const dish = recipeByName.get('地三鲜')!;
const [potato, eggplant, pepper] = slotCandidates(dish).map((slot) => slot.find((id) => cookingItems[id].quality === 2)!);
const [, otherPotato] = slotCandidates(dish)[0].filter((id) => id !== potato);

const three = inventoryOf({ [potato]: [3], [eggplant]: [3], [pepper]: [3] });
const learned = (proficiency: ProficiencyLevel = 4): CookingRecord => ({
  cooking_level: null,
  recipes: { [dish.id]: { state: 'unlocked', proficiency, source: 'scan', updated_at: null } },
});
const settings = (plan: Partial<AutoCookSettings['plan']> = {}): AutoCookSettings => ({ plan: { ...DEFAULT_AUTO_COOK_PLAN, ...plan }, groups: new Map() });
const purple = { maxQuality: 'purple' } as const;

describe('whether Auto-Cook would make a dish now', () => {
  it('is not the question whether the ingredients are there', () => {
    expect(hasIngredientsFor(dish, three)).toBe(true);
    expect(autoCookServings(dish, learned(), three, settings())).toEqual({ learned: true, servings: 0 });
    expect(autoCookServings(dish, learned(), three, settings(purple))).toEqual({ learned: true, servings: 3 });
  });

  it('leaves alone what is kept back, and takes the ingredient chosen for a slot', () => {
    const kept = settings({ ...purple, reserve: { [potato]: { keep: { 0: 2 } } } });
    expect(autoCookServings(dish, learned(), three, kept).servings).toBe(1);
    const chosen = settings({ ...purple, entries: [{ recipe: dish.id, portions: 5, materials: [otherPotato, null, null] }] });
    expect(autoCookServings(dish, learned(), three, chosen).servings).toBe(0);
  });

  it('skips a dish that was never cooked, whatever is there', () => {
    expect(autoCookServings(dish, learned(0), three, settings(purple))).toEqual({ learned: false, servings: 3 });
  });

  it('cannot tell as long as something that would do was not read', () => {
    const partly = partlyKnown({ [eggplant]: [3], [pepper]: [3] });
    expect(autoCookServings(dish, learned(), partly, settings(purple)).servings).toBeNull();
    expect(autoCookServings(dish, learned(), null, settings(purple)).servings).toBeNull();
    expect(autoCookServings(dish, null, null, settings(purple))).toEqual({ learned: true, servings: null });
  });
});
