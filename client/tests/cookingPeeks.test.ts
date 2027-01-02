import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { forget, toldRecord } from './stubs/accountRecord';
import { inventoryOf } from './stubs/inventory';
import { makeWorkbenchDom, WorkbenchElement, WorkbenchEvent } from './stubs/workbenchDom';

const CARP = '41002', PORK = '2000050', SHOOT = '30268';
vi.mock('@/utils/hostClient', async () => (await import('./stubs/accountRecord')).withRecords({
  read: (name) => toldRecord('CN:100001', name === 'backpack' ? { inventory: inventoryOf({ [CARP]: [5, 2, 0], [SHOOT]: [7] }) }
    : { cooking_level: null, collected_recipes: null, recipes: {} }),
}));
vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { cookingItems, recipeUsesItem, slotIngredients } from '@/catalog/handbookCooking';
import { ingredientItem } from '@/catalog/handbookGiftItems';
import { perfectSale, saleIngredients } from '@/catalog/cookingSale';
import { getMaterialCookingCost, getMaterialSellPrice } from '@/catalog/materialPrices';
import { cheapestPicks, cookingProfit, recipeValue } from '@/catalog/recipeValue';
import { RECIPES, type Recipe } from '@/catalog/recipes';
import { CookingWorkbenchModal } from '@/features/cooking/CookingWorkbenchModal';
import { useCookingRecordStore } from '@/records/cooking/cookingRecordStore';
import { useBackpack } from '@/records/inventory/backpackStore';

const dish = (name: string) => RECIPES.find((recipe) => recipe.name === name)!;
const PIZZA = dish('番茄炸鱼披萨'), SOUP = dish('鲜笃鱼汤');

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

beforeEach(async () => {
  setLanguage('zh-CN');
  dom = makeWorkbenchDom();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('HTMLElement', WorkbenchElement);
  vi.stubGlobal('requestAnimationFrame', dom.scheduleFrame);
  vi.stubGlobal('cancelAnimationFrame', dom.cancelFrame);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  forget(useCookingRecordStore);
  forget(useBackpack);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
});

type Found = WorkbenchElement | undefined;
const all = () => dom.document.body.elements() as WorkbenchElement[];
const marked = (name: string, value?: string): Found =>
  all().find((element) => element.getAttribute(name) !== null && (value === undefined || element.getAttribute(name) === value));
const inside = (element: Found, text: string) => (element!.elements('button') as WorkbenchElement[]).find((button) => button.textContent.includes(text));
const click = (element: Found) => React.act(async () => element!.click());
const escape = () => React.act(async () => { dom.document.dispatchEvent(new WorkbenchEvent('keydown', 'Escape')); });
const show = (recipe?: Recipe, onSearchAggregator?: (name: string) => void) => React.act(async () => root.render(
  React.createElement(CookingWorkbenchModal, { open: true, onClose: vi.fn(), initialRecipeId: recipe?.id, onSearchAggregator })));
const slotOf = (recipe: Recipe, index: number) =>
  (marked('data-cooking-card', recipe.id)!.elements('button') as WorkbenchElement[]).find((button) => button.getAttribute('data-recipe-slot') === String(index));

describe('what is known of an ingredient', () => {
  it('can be looked up for each of them, and for every slot of a dish', () => {
    const ids = Object.keys(cookingItems);
    expect(ids).toHaveLength(395);
    expect(ids.filter((id) => ingredientItem(id)?.id !== id || ingredientItem(id)?.price == null)).toEqual([]);
    expect(RECIPES.filter((recipe) => recipe.ingredients.some((_, index) => !slotIngredients(recipe, index).every((id) => ingredientItem(id))
      || !slotIngredients(recipe, index).length)).map(({ name }) => name)).toEqual([]);
  });

  it('says how to get it, and nothing where nobody knows', () => {
    const way = (name: string) => ingredientItem(Object.keys(cookingItems).find((id) => cookingItems[id].name === name)!)?.material?.way;
    expect(['丰硕番茄', '香菇', '肉', '苹果', '粉月季', '竹笋'].map(way)).toEqual(['crop', 'mushroom', 'shop', 'appleTree', 'flower', undefined]);
  });
});

it('the sale estimate starts from what the card says, for every dish with a value', () => {
  for (const recipe of RECIPES.filter((entry) => recipeValue(entry))) {
    const picked = saleIngredients(recipe, cheapestPicks(recipe));
    expect(picked.reduce((sum, item) => sum + getMaterialCookingCost(item!), 0), recipe.name).toBe(recipeValue(recipe)!.cost);
    expect(perfectSale(picked.reduce((sum, item) => sum + getMaterialSellPrice(item!), 0)).sale - recipeValue(recipe)!.cost).toBe(cookingProfit(recipe));
  }
});

describe('an ingredient in the details of a dish', () => {
  it('opens over the dish, which stays as it was', async () => {
    await show(PIZZA);
    const fold = () => (all().find((element) => element.tagName.toLowerCase() === 'h4' && element.textContent.includes('第 2 格'))!
      .parentNode as WorkbenchElement).elements('button').find((button) => button.getAttribute('aria-expanded') !== null) as WorkbenchElement;
    await click(fold()); // the slot shows all it takes
    expect(fold().getAttribute('aria-expanded')).toBe('true');
    await click(inside(dom.document.body as unknown as WorkbenchElement, '草鱼'));
    const peek = marked('data-ingredient-peek', CARP)!;
    expect((peek.elements('li') as WorkbenchElement[]).map(({ textContent }) => textContent)).toEqual(
      ['★×5售价 14 碎钱', '★★×2售价 15 碎钱', '★★★×0售价 18 碎钱']);
    expect(peek.textContent).toContain('怎么获得');
    await escape();
    expect(marked('data-ingredient-peek')).toBeUndefined();
    expect(fold().getAttribute('aria-expanded')).toBe('true');
  });

  it('leads to the dishes that can use it only when asked', async () => {
    await show(PIZZA);
    await click(inside(dom.document.body as unknown as WorkbenchElement, '草鱼'));
    expect(marked('data-cooking-card')).toBeUndefined();
    await click(inside(marked('data-ingredient-peek'), '使用该食材的菜谱'));
    expect(marked('data-ingredient-peek')).toBeUndefined();
    const shown = all().flatMap((element) => element.getAttribute('data-cooking-card') ?? []);
    expect(shown).toEqual(expect.arrayContaining([PIZZA.id]));
    expect(shown.every((id) => recipeUsesItem(RECIPES.find((recipe) => recipe.id === id)!, CARP))).toBe(true);
  });
});

describe('a card in the recipe list', () => {
  it('lists what a slot takes, and comes back to the list from an ingredient', async () => {
    const search = vi.fn();
    await show(undefined, search);
    await click(slotOf(PIZZA, 1));
    const list = marked('data-slot-peek')!;
    expect(list.textContent).toContain('第 2 格 · 可用 125 种');
    expect((list.elements('li')[0] as WorkbenchElement).textContent).toBe('草鱼×714');
    await click(marked('data-slot-ingredient', CARP));
    expect([marked('data-ingredient-peek'), marked('data-slot-peek')].every(Boolean)).toBe(true);
    await escape();
    expect([marked('data-ingredient-peek'), marked('data-slot-peek')].map(Boolean)).toEqual([false, true]);
    await click(marked('data-slot-ingredient', CARP));
    await click(marked('data-shop-search'));
    expect(search).toHaveBeenCalledWith('草鱼', 'consignment');
    expect(marked('data-slot-peek')).toBeUndefined();
  });

  it('shows the ingredient at once where nothing else fits', async () => {
    await show();
    await click(slotOf(SOUP, 0));
    expect(marked('data-slot-peek')).toBeUndefined();
    const peek = marked('data-ingredient-peek', SHOOT)!;
    expect(peek.textContent).toContain('×7');
    expect(peek.textContent).not.toContain('怎么获得'); // nobody knows, and nothing is made up
  });

  it('works out the sale from its value line, without opening the dish', async () => {
    await show();
    await click(marked('data-cooking-value', PIZZA.id));
    const value = recipeValue(PIZZA)!; // it opens with what the card went by
    expect(marked('data-sale-profit')!.textContent).toBe(`食材值 ${value.cost} 碎钱，收益 +${value.sale - value.cost}`);
    expect(marked('data-sale-peek', PIZZA.id)!.textContent).toContain('完美熟练度售价试算');
    expect(marked('data-sale-bought')).toBeUndefined();
    expect(marked('data-cooking-card')).toBeDefined();
  });

  it('tells the two prices of what is bought, and only where it is used', async () => {
    const porkSlot = (recipe: Recipe) => recipe.ingredients.findIndex((_, index) => slotIngredients(recipe, index).join() === PORK);
    const meat = RECIPES.find((recipe) => porkSlot(recipe) >= 0)!;
    await show();
    await click(marked('data-cooking-value', meat.id));
    expect(marked('data-sale-bought')!.textContent).toContain('按买价 10 碎钱算成本，按回收价 2 碎钱算售价。');
    await escape();
    await click(slotOf(meat, porkSlot(meat)));
    const peek = marked('data-ingredient-peek', PORK)!;
    expect(peek.textContent).toContain('买价 10 碎钱');
    expect(peek.textContent).toContain('杂货店购买');
    expect(marked('data-shop-search')).toBeUndefined(); // nobody sells it on
  });
});
