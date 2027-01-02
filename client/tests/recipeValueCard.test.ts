import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { RecipeGridCard, RecipeList } from '@/features/cooking/RecipeCards';
import { setLanguage } from '@/i18n';
import { RECIPES } from '@/catalog/recipes';
import { makeWorkbenchDom } from './stubs/workbenchDom';

beforeAll(() => setLanguage('zh-CN'));
afterAll(() => setLanguage('en-US'));

const byName = (name: string) => RECIPES.find((recipe) => recipe.name === name)!;
const peeks = { openSlot: () => {}, openSale: () => {} };
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

it('writes cost, efficiency and profit on the card and in the list, with the ingredients in the hint', () => {
  const recipe = byName('梦幻星莓漫游派');
  const card = renderToStaticMarkup(createElement(RecipeGridCard, { recipe, peeks, onOpen: () => {} }));
  const list = renderToStaticMarkup(createElement(RecipeList, { recipes: [recipe], peeks, onOpen: () => {} }));
  for (const html of [card, list]) expect(text(html)).toContain('材料价 350 力气/碎钱 0.49 收益 +70');
  const hint = /data-mp-tooltip="([^"]*完美熟练度卖 420 碎钱)"/.exec(card)?.[1].split('\n');
  expect(hint).toHaveLength(recipe.ingredients.length + 2);
  expect(hint![2]).toMatch(/· 小麦$/);
});

it('opens the slot and the sale from the card and the list, and the dish from its title', async () => {
  const dom = makeWorkbenchDom();
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  const recipe = byName('梦幻星莓漫游派');
  const [onOpen, openSlot, openSale] = [vi.fn(), vi.fn(), vi.fn()];
  const props = { onOpen, peeks: { openSlot, openSale } };
  for (const view of [createElement(RecipeGridCard, { recipe, ...props }), createElement(RecipeList, { recipes: [recipe], ...props })]) {
    await act(async () => root.render(view));
    const buttons = dom.document.body.elements('button');
    const slots = buttons.filter((button) => button.getAttribute('data-recipe-slot') !== null);
    expect(slots).toHaveLength(recipe.ingredients.length);
    for (const part of [...slots, buttons.find((button) => button.getAttribute('data-cooking-value') === recipe.id)!]) await act(async () => part.click());
    expect(openSlot.mock.calls).toEqual(recipe.ingredients.map((_, index) => [recipe, index]));
    expect(openSale.mock.calls).toEqual([[recipe]]);
    expect(onOpen).not.toHaveBeenCalled();
    await act(async () => buttons.find((button) => button.getAttribute('data-mp-title-trigger') === '')!.click());
    expect(onOpen).toHaveBeenCalledTimes(1);
    [onOpen, openSlot, openSale].forEach((mock) => mock.mockClear());
  }
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('writes nothing for a dish without fixed ingredients', () => {
  const recipe = RECIPES.find(({ ingredients }) => !ingredients.length)!;
  expect(renderToStaticMarkup(createElement(RecipeGridCard, { recipe, peeks, onOpen: () => {} }))).not.toContain('data-cooking-value');
});

it('stands out in what the list is sorted by', () => {
  const recipe = byName('梦幻星莓漫游派');
  const marked = (highlight: 'efficiency' | 'profit' | null) => [
    createElement(RecipeGridCard, { recipe, highlight, peeks, onOpen: () => {} }),
    createElement(RecipeList, { recipes: [recipe], highlight, peeks, onOpen: () => {} }),
  ].map((view) => /data-value-highlight="([^"]*)"/.exec(renderToStaticMarkup(view))?.[1]);
  expect(marked('profit')).toEqual(['profit', 'profit']);
  expect(marked('efficiency')).toEqual(['efficiency', 'efficiency']);
  expect(marked(null)).toEqual([undefined, undefined]);
});

it('colors the picture as the game does: ordinary dishes blue, only the mystery ones grey', () => {
  const chip = (name: string) => /mp-chip-(\w+)/.exec(renderToStaticMarkup(createElement(RecipeGridCard, { recipe: byName(name), peeks, onOpen: () => {} })))?.[1];
  expect(['海胆龙虾汤', '三色果米糕', '梦幻星莓漫游派', '神秘的菜'].map(chip)).toEqual(['blue', 'purple', 'gold', undefined]);
});
