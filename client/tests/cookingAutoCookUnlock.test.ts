import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_COOK_PLAN_KEY,
  AUTO_EXPLORE_PLAN_KEY,
  FREE_COOK_SLOT_LIMIT,
  autoCookParams,
  defaultPortions,
  explorable,
  needsUnlock,
  sanitizePlan,
  unlockable,
} from '@/utils/cookingAutoCookPlan';
import { CUISINE_RECIPES } from '@/utils/cuisineRecipes';
import type { RecipeStatusInfo } from '@/utils/cuisineRecipeStatus';

const values = new Map<string, string>();

beforeEach(() => {
  values.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.resetModules();
});

const info = (status: RecipeStatusInfo['status'], proficiency: RecipeStatusInfo['proficiency'] = null): RecipeStatusInfo => ({
  status,
  proficiency,
  basis: 'record',
  unlockLevel: null,
});

describe('unlock first', () => {
  it('is the default for locked and never-cooked dishes only', () => {
    expect(needsUnlock(info('locked'))).toBe(true);
    expect(needsUnlock(info('unlocked', 0))).toBe(true); // 待掌握: shows 探索菜肴 in the game
    expect(needsUnlock(info('unlocked', 1))).toBe(false);
    expect(needsUnlock(info('unlocked'))).toBe(false);
    expect(needsUnlock(info('unknown'))).toBe(false);
    expect(needsUnlock(undefined)).toBe(false);
    expect([defaultPortions('unlock'), defaultPortions('cook')]).toEqual([0, 5]);
  });

  it('takes a four-slot dish too: the agent explores it on its own page', () => {
    const four = CUISINE_RECIPES.find((recipe) => recipe.ingredients.length > FREE_COOK_SLOT_LIMIT)!;
    const three = CUISINE_RECIPES.find((recipe) => recipe.ingredients.length === FREE_COOK_SLOT_LIMIT)!;
    expect([four, three].every(Boolean)).toBe(true);
    expect([needsUnlock(info('locked'), four), needsUnlock(info('unlocked', 0), four)]).toEqual([true, true]);
    expect([needsUnlock(info('locked'), three), needsUnlock(info('unlocked', 0), three)]).toEqual([true, true]);
    expect([unlockable(four), unlockable(three)]).toEqual([true, true]);
  });

  it('keeps the target through a saved plan and hands it to the agent only when set', () => {
    const plan = sanitizePlan({
      entries: [
        { recipe: '时鱼汤', portions: 0, target: 'unlock' },
        { recipe: '天然沙拉', portions: 3, target: 'bogus' },
        { recipe: '菌菇汤', portions: 2 },
      ],
    });
    expect(plan.entries.map(({ recipe, target }) => [recipe, target])).toEqual([
      ['时鱼汤', 'unlock'],
      ['天然沙拉', 'cook'],
      ['菌菇汤', 'cook'],
    ]);
    const sent = autoCookParams(plan).plan as Record<string, unknown>[];
    expect(sent[0]).toMatchObject({ recipe: '时鱼汤', portions: 0, target: 'unlock' });
    expect(sent[1]).not.toHaveProperty('target');
    expect(sent[2]).not.toHaveProperty('target');
  });

  it('adds an unlock entry with no portions after it, and switches the target back and forth', async () => {
    const { useAutoCookPlanStore } = await import('@/stores/cookingAutoCookPlanStore');
    const store = useAutoCookPlanStore.getState();
    store.add('时鱼汤', undefined, 'unlock');
    store.add('天然沙拉');
    const entries = () => useAutoCookPlanStore.getState().plan.entries.map(({ recipe, portions, target }) => [recipe, portions, target]);
    expect(entries()).toEqual([
      ['时鱼汤', 0, 'unlock'],
      ['天然沙拉', 5, 'cook'],
    ]);
    store.setTarget('时鱼汤', 'cook');
    store.setTarget('天然沙拉', 'unlock');
    expect(entries()).toEqual([
      ['时鱼汤', 0, 'cook'],
      ['天然沙拉', 5, 'unlock'],
    ]);
    expect(JSON.parse(values.get(AUTO_COOK_PLAN_KEY)!).entries[1].target).toBe('unlock');
  });
});

describe('auto-explore tab', () => {
  it('keeps every dish as explore only, saved apart from the auto-cook plan', async () => {
    const { useAutoCookPlanStore, useExplorePlanStore } = await import('@/stores/cookingAutoCookPlanStore');
    const four = CUISINE_RECIPES.find((recipe) => recipe.ingredients.length > FREE_COOK_SLOT_LIMIT)!;
    // A fresh explore plan allows ingredients up to gold; the auto-cook plan keeps blue.
    expect([useExplorePlanStore.getState().plan.maxQuality, useAutoCookPlanStore.getState().plan.maxQuality]).toEqual(['gold', 'blue']);
    const explore = useExplorePlanStore.getState();
    explore.add('时鱼汤');
    explore.addMany(['天然沙拉', '时鱼汤', four.id]);
    explore.setPortions('天然沙拉', 5);
    explore.setStopWhenFull(true);
    const plan = useExplorePlanStore.getState().plan;
    expect(plan.entries.map(({ recipe, portions, target }) => [recipe, portions, target])).toEqual([
      ['时鱼汤', 0, 'unlock'],
      ['天然沙拉', 0, 'unlock'],
      [four.id, 0, 'unlock'], // four slots: explored on its own page
    ]);
    expect(plan.stopWhenFull).toBe(false);
    expect(autoCookParams(plan).plan).toMatchObject([
      { recipe: '时鱼汤', portions: 0, target: 'unlock' },
      { recipe: '天然沙拉', portions: 0, target: 'unlock' },
      { recipe: four.id, portions: 0, target: 'unlock' },
    ]);
    expect(JSON.parse(values.get(AUTO_EXPLORE_PLAN_KEY)!).entries).toHaveLength(3);
    expect(values.has(AUTO_COOK_PLAN_KEY)).toBe(false);
    expect(useAutoCookPlanStore.getState().plan.entries).toEqual([]);
  });

  it('takes a free cooking dish until the handbook has it', async () => {
    const { useExplorePlanStore } = await import('@/stores/cookingAutoCookPlanStore');
    const assorted = CUISINE_RECIPES.find((recipe) => recipe.category === 'free')!;
    expect([explorable(info('na'), assorted), explorable(info('na'), assorted, true)]).toEqual([true, false]);
    useExplorePlanStore.getState().add(assorted.id);
    expect(useExplorePlanStore.getState().plan.entries.map(({ recipe, target }) => [recipe, target])).toEqual([
      [assorted.id, 'unlock'],
    ]);
    expect(sanitizePlan({ entries: [{ recipe: assorted.id, portions: 0 }] }).entries).toEqual([]); // not on the auto-cook tab
  });

  it('offers only dishes not learned yet that fit in free cooking', () => {
    const three = CUISINE_RECIPES.find((recipe) => recipe.ingredients.length === FREE_COOK_SLOT_LIMIT)!;
    expect([explorable(info('locked'), three), explorable(info('unlocked', 0), three)]).toEqual([true, true]);
    expect([explorable(info('unlocked', 1), three), explorable(info('unknown'), three)]).toEqual([false, false]);
  });
});
