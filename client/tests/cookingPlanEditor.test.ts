import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SelectDropdownProps } from '@/components/ui/SelectDropdown';
import type { CuisineRecord } from '@/services/cuisineRecordService';
import {
  planOptionValue,
  sanitizePlan,
  slotCandidates,
  type AutoCookPlanEntry,
} from '@/utils/cookingAutoCookPlan';
import { CUISINE_RECIPES } from '@/utils/cuisineRecipes';
import type { RecipeStatusInfo } from '@/utils/cuisineRecipeStatus';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));
// Each option of a dropdown is a button, so a choice is one click.
vi.mock('@/components/ui/SelectDropdown', () => ({
  SelectDropdown: (props: SelectDropdownProps) =>
    React.createElement(
      'div',
      { 'data-select': props.ariaLabel, 'data-value': props.value, 'data-disabled': String(!!props.disabled) },
      props.options.map((option) =>
        React.createElement('button', { key: option.value, type: 'button', 'data-option': option.value, onClick: () => props.onChange(option.value) }, option.label),
      ),
    ),
}));
const records = vi.hoisted(() => {
  const state = { view: null as null | { record: unknown }, loading: false, load: () => Promise.resolve() };
  return { state };
});
vi.mock('@/stores/cuisineRecordStore', () => ({
  useCuisineRecordStore: Object.assign((select: (state: typeof records.state) => unknown) => select(records.state), {
    getState: () => records.state,
  }),
}));

import { AutoCookAddRecipe, AutoCookPlanList, AutoCookReserveList } from '@/components/CookingAutoCookPlanEditor';
import { CookingPlanOptionEditor } from '@/components/CookingPlanOptionEditor';

const soup = CUISINE_RECIPES.find((recipe) => recipe.name === '时鱼汤')!;
const [fish, otherFish] = slotCandidates(soup)[0];
const entries: AutoCookPlanEntry[] = sanitizePlan({
  entries: [
    { recipe: '时鱼汤', portions: 5, materials: [fish, null] },
    { recipe: '菌菇汤', portions: 0, target: 'unlock' },
  ],
}).entries;
const info = (status: RecipeStatusInfo['status'], proficiency: RecipeStatusInfo['proficiency'] = null): RecipeStatusInfo =>
  ({ status, proficiency, basis: 'record', unlockLevel: null });
const statusById = new Map([['时鱼汤', info('unlocked', 2)], ['菌菇汤', info('locked')], ['天然沙拉', info('unlocked', 0)]]);
const record = (items: Record<string, number[]>): CuisineRecord => ({
  schema_version: 1,
  cooking_level: null,
  recipes: {},
  inventory: { items, source: 'manual', updated_at: null },
  updated_at: null,
});

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

beforeEach(async () => {
  dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  records.state.view = null;
  records.state.loading = false;
  records.state.load = vi.fn(() => Promise.resolve());
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const render = (element: React.ReactElement) => React.act(async () => root.render(element));
const find = (attribute: string, value?: string) => {
  const found = dom.document.body.elements().find((element) =>
    value === undefined ? element.getAttribute(attribute) !== null : element.getAttribute(attribute) === value);
  expect(found, `${attribute}=${value}`).toBeDefined();
  return found!;
};
const click = (element: WorkbenchElement) => React.act(async () => element.click());
const type = (element: WorkbenchElement, value: string) => React.act(async () => element.input(value));
const html = () => dom.document.body.textContent;
const shape = (list: AutoCookPlanEntry[]) => list.map(({ recipe, portions, materials, target }) => [recipe, portions, materials[0] ?? null, target]);

describe('the plan list as a controlled component', () => {
  it('hands every change back without keeping its own copy', async () => {
    const onChange = vi.fn();
    await render(React.createElement(AutoCookPlanList, {
      entries, statusById, inventory: null, limits: {}, onChange, emptyText: 'empty',
    }));
    await click(find('data-autocook-remove', '时鱼汤'));
    await click(find('data-autocook-down', '时鱼汤'));
    await click(find('data-autocook-unlock', 'on'));
    await type(find('data-autocook-portions', '时鱼汤'), '12');
    const slot = find('data-autocook-slot', '0');
    await click(slot.elements('button').find((button) => button.getAttribute('data-option') === otherFish)!);
    expect(onChange.mock.calls.map(([next]) => shape(next))).toEqual([
      [['菌菇汤', 0, null, 'unlock']],
      [['菌菇汤', 0, null, 'unlock'], ['时鱼汤', 5, fish, 'cook']],
      [['时鱼汤', 5, fish, 'cook'], ['菌菇汤', 0, null, 'cook']],
      [['时鱼汤', 12, fish, 'cook'], ['菌菇汤', 0, null, 'unlock']],
      [['时鱼汤', 5, otherFish, 'cook'], ['菌菇汤', 0, null, 'unlock']],
    ]);
    expect(find('data-autocook-up', '时鱼汤').getAttribute('disabled')).not.toBeNull();
    expect(html()).toContain('cookingWorkbench.autoCookStockUnknown');
  });

  it('adds a dish from the dropdown, unlock first when the record says it is not learned yet', async () => {
    const onChange = vi.fn();
    await render(React.createElement(AutoCookAddRecipe, { entries: entries.slice(0, 1), statusById, onChange }));
    await click(find('data-autocook-browse'));
    expect(dom.document.body.elements().some((element) => element.getAttribute('data-autocook-result') === '时鱼汤')).toBe(false);
    await click(find('data-autocook-result', '菌菇汤'));
    await click(find('data-autocook-result', '乡蔬小麦面'));
    expect(onChange.mock.calls.map(([next]) => shape(next).at(-1))).toEqual([['菌菇汤', 0, null, 'unlock'], ['乡蔬小麦面', 5, null, 'cook']]);
  });

  it('edits the reserve by picking an ingredient and entering a number', async () => {
    const onChange = vi.fn();
    await render(React.createElement(AutoCookReserveList, {
      entries: entries.slice(0, 1), reserve: { [fish]: 3 }, inventory: null, onChange,
    }));
    await type(find('data-autocook-reserve-item', fish).elements('input')[0], '7');
    await click(find('data-autocook-reserve-remove', fish));
    await click(find('data-option', otherFish));
    expect(onChange.mock.calls.map(([next]) => next)).toEqual([{ [fish]: 7 }, {}, { [fish]: 3, [otherFish]: 1 }]);
  });
});

describe('the task option editor', () => {
  const props = (value: string, extra: Partial<React.ComponentProps<typeof CookingPlanOptionEditor>> = {}) => ({
    kind: 'plan' as const, label: 'label', value, error: 'broken', disabled: false, onChange: vi.fn(), params: {}, ...extra,
  });

  it('writes the option value as JSON and shows no estimate without a record', async () => {
    const editor = props(planOptionValue(entries));
    await render(React.createElement(CookingPlanOptionEditor, editor));
    expect(records.state.load).toHaveBeenCalledTimes(1);
    expect(html()).not.toContain('cookingWorkbench.autoCookStock');
    expect(html()).toContain('cookingPlanOption.summaryDishes(count=2)');
    await click(find('data-autocook-remove', '时鱼汤'));
    expect(editor.onChange).toHaveBeenCalledWith(planOptionValue(entries.slice(1)));
  });

  it('estimates the servings from the record within the ranges and the reserve the task sends', async () => {
    // The chosen fish in the first slot limits it; the second slot takes any fish.
    records.state.view = { record: record({ [fish]: [4, 0, 6], [otherFish]: [20, 0, 0] }) };
    await render(React.createElement(CookingPlanOptionEditor, props(planOptionValue(entries.slice(0, 1)))));
    expect(html()).toContain('cookingWorkbench.autoCookStock(count=10)');
    expect(records.state.load).not.toHaveBeenCalled();
    await render(React.createElement(CookingPlanOptionEditor, props(planOptionValue(entries.slice(0, 1)), {
      params: { max_stars: 2, reserve: JSON.stringify({ [fish]: 8 }) },
    })));
    expect(html()).toContain('cookingWorkbench.autoCookStock(count=2)');
  });

  it('offers to clear a value it cannot read', async () => {
    const editor = props('时鱼汤*8');
    await render(React.createElement(CookingPlanOptionEditor, editor));
    expect(html()).toContain('broken');
    await click(dom.document.body.elements('button').find((button) => button.textContent === 'cookingPlanOption.clear')!);
    expect(editor.onChange).toHaveBeenCalledWith('[]');
  });

  it('picks reserve ingredients from the dishes of the same task', async () => {
    const editor = props('{}', { kind: 'reserve', params: { plan: planOptionValue(entries.slice(0, 1)) } });
    await render(React.createElement(CookingPlanOptionEditor, editor));
    await click(find('data-option', fish));
    expect(editor.onChange).toHaveBeenCalledWith(JSON.stringify({ [fish]: 1 }));
    await render(React.createElement(CookingPlanOptionEditor, { ...editor, params: {} }));
    expect(html()).toContain('cookingPlanOption.reserveEmpty');
  });

  it('locks every control while the option is disabled', async () => {
    await render(React.createElement(CookingPlanOptionEditor, props(planOptionValue(entries), { disabled: true })));
    const controls = dom.document.body.elements().filter((element) => ['button', 'input'].includes(element.localName));
    expect(controls.length).toBeGreaterThan(5);
    expect(controls.filter((element) => element.getAttribute('data-option') === null && element.getAttribute('disabled') === null)).toEqual([]);
    expect(find('data-select').getAttribute('data-disabled')).toBe('true');
  });
});
