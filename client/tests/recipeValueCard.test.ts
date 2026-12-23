import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CookingCatalogGridCard, CookingCatalogList } from '@/components/CookingCatalogCards';
import { setLanguage } from '@/i18n';
import { CUISINE_RECIPES } from '@/utils/cuisineRecipes';

beforeAll(() => setLanguage('zh-CN'));
afterAll(() => setLanguage('en-US'));

const byName = (name: string) => CUISINE_RECIPES.find((recipe) => recipe.name === name)!;
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

it('writes cost, efficiency and profit on the card and in the list, with the ingredients in the hint', () => {
  const recipe = byName('梦幻星莓漫游派');
  const card = renderToStaticMarkup(createElement(CookingCatalogGridCard, { recipe, onOpen: () => {} }));
  const list = renderToStaticMarkup(createElement(CookingCatalogList, { recipes: [recipe], onOpen: () => {} }));
  for (const html of [card, list]) expect(text(html)).toContain('材料价 344 力气/碎钱 0.49 收益 +69');
  const hint = /data-mp-tooltip="([^"]*完美熟练度卖 413 碎钱)"/.exec(card)?.[1].split('\n');
  expect(hint).toHaveLength(recipe.ingredients.length + 2);
  expect(hint![2]).toContain('小麦');
});

it('writes nothing for a dish without fixed ingredients', () => {
  const recipe = CUISINE_RECIPES.find(({ ingredients }) => !ingredients.length)!;
  expect(renderToStaticMarkup(createElement(CookingCatalogGridCard, { recipe, onOpen: () => {} }))).not.toContain('data-cooking-value');
});
