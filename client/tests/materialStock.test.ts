import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  editBackpack: vi.fn(),
  fetchBackpack: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/utils/backendApi', () => ({ apiGet: vi.fn() }));
vi.mock('@/utils/paths', () => ({ isTauri: () => false }));
vi.mock('../src/records/inventory/backpackStore', () => ({
  editBackpack: mocks.editBackpack, fetchBackpack: mocks.fetchBackpack, saveBackpackScan: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key }, uiLanguage: (language: string) => language }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { MaterialStockPanel } from '@/features/furniture-clothing/MaterialStockPanel';
import type { BackpackSection } from '@/records/inventory/backpackStore';
import type { Inventory } from '@/records/cooking/cookingRecord';
import { loadBackpack, setMaterialCount, useBackpackScan } from '@/flows/backpackScan';
import { entryOf, bagShelves, certainCount, craftStock, findInBag, heldCount, type BagShelves } from '@/records/inventory/backpackCounts';
import { craftMaterials } from '@/catalog/craftMaterials';
import { knownCounts } from '@/records/inventory/inventory';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { getMaterialByName } from '@/catalog/materialPrices';
import { makeWorkbenchDom, WorkbenchEvent, type WorkbenchElement } from './stubs/workbenchDom';

const idOf = (name: string) => String(getMaterialByName(name)!.id);
const [WOOD, ORE, GUM, BEETLE, FLOWER, FISH] = ['碎木', '陨星矿石', '树胶', '步甲虫', '白百合', '罗非鱼'].map(idOf);
const AT = '2026-12-22T07:00:00Z';
const LATER = '2026-12-22T09:00:00Z';
const section = (items: Record<string, number | null>, more: Partial<BackpackSection> = {}): BackpackSection =>
  ({ items, unknown: 0, source: 'scan', updated_at: AT, ...more });
/** null when nobody can say */
const sureCount = (shelves: BagShelves, id: string) => certainCount(heldCount(shelves, id));
const inventory = (items: Record<string, number[]>): Inventory => ({ items, source: 'scan', updated_at: AT });
const view = (sections: Record<string, BackpackSection>, ingredients: Inventory | null = null) =>
  ({ selected_key: 'default', active_key: null, sections, ingredients });
const show = (sections: Record<string, BackpackSection>, ingredients: Inventory | null = null) =>
  useBackpackScan.setState({ shelves: bagShelves(sections, ingredients), ingredients });

beforeEach(() => {
  vi.clearAllMocks();
  useBackpackScan.setState({ busy: false, account: 'default', shelves: {}, ingredients: null, loadFailed: false });
});

describe('the materials of furniture', () => {
  const materials = craftMaterials(furnitureCatalog);

  it('are each listed once, wood and flowers and insects alike', () => {
    const ids = materials.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining([WOOD, ORE, BEETLE, FLOWER, FISH]));
    expect(materials.every(({ id }) => /^\d+$/.test(id))).toBe(true);
    // Not in the price table, which knows no event materials.
    expect(materials.find(({ name }) => name === '新春红包封面')).toMatchObject({ id: '30032', category: 'material' });
  });

  it('have the count of the backpack, and ingredients that of the cooking inventory', () => {
    const sections = { planting: section({ [WOOD]: 99 }, { unknown: 1, carried: { [ORE]: 4 }, carried_at: AT }), creatures: section({ [BEETLE]: null }) };
    const ingredients = inventory({ [FLOWER]: [51], [FISH]: [7, 2, 0] });
    const stock = craftStock(materials, bagShelves(sections, ingredients), ingredients);
    expect(stock.get(WOOD)!.levels.counts).toEqual([99]);
    expect(stock.get(ORE)).toEqual({ levels: { counts: [0], carried: [4], unknown: [false], unread: [false], unknownStars: false }, carriedAt: Date.parse(AT) });
    expect(stock.get(BEETLE)!.levels.unknown).toEqual([true]);
    expect(stock.get(FLOWER)!.levels.counts).toEqual([51]);
    expect(stock.get(FISH)!.levels.counts).toEqual([7, 2, 0]);
  });

  it('are 0 only where a scan or the player says so', () => {
    const levels = (sections: Record<string, BackpackSection>, ingredients: Inventory | null = null) => {
      const stock = craftStock(materials, bagShelves(sections, ingredients), ingredients);
      return [WOOD, FLOWER, FISH].map((id) => knownCounts(stock.get(id)!.levels));
    };
    expect(levels({})).toEqual([[null], [null], [null, null, null]]);
    // A clean look at the tab: what it did not show is not there. Fish are on the other one.
    expect(levels({ planting: section({}) }, { ...inventory({}), coverage: 'partial' })).toEqual([[0], [0], [null, null, null]]);
    expect(levels({ planting: section({ [WOOD]: null }) })[0]).toEqual([null]);
    const typed = { ...inventory({ [FLOWER]: [0], [FISH]: [8, 0, 0] }), coverage: 'partial' as const, unread_levels: { [FISH]: [2, 3] } };
    expect(levels({ planting: section({}, { source: 'manual', edited: { [WOOD]: LATER } }) }, typed)).toEqual([[0], [0], [8, null, null]]);
  });

  it('are known to be missing only after a look at the tab that would show them', () => {
    const planting = bagShelves({ planting: section({ [WOOD]: 1 }) });
    expect([WOOD, ORE, BEETLE].map((id) => sureCount(planting, id))).toEqual([1, 0, null]);
    // What was filled in by hand says nothing about the rest.
    const byHand = bagShelves({ planting: section({ [WOOD]: 1 }, { source: 'manual', edited: { [WOOD]: LATER, [GUM]: LATER } }) });
    expect([WOOD, ORE, GUM].map((id) => sureCount(byHand, id))).toEqual([1, null, 0]);
    // Nor does a tab with a cell that was not recognized, and a number from before is not what is there now.
    const doubtful = bagShelves({ planting: section({ [WOOD]: 1 }, { unknown: 1, carried: { [ORE]: 4 }, carried_at: AT, edited: { [GUM]: LATER } }) });
    expect([WOOD, ORE, GUM, idOf('原木')].map((id) => sureCount(doubtful, id))).toEqual([1, null, 0, null]);
  });

  it('are none, not unknown, when an ingredient was set to 0 by hand', () => {
    const held = (stock: Inventory, sections = {}) =>
      [FLOWER, FISH, idOf('草莓')].map((id) => sureCount(bagShelves(sections, stock), id));
    const stock = inventory({ [FLOWER]: [0], [FISH]: [0, 0, 0] });
    expect(held(stock)).toEqual([0, 0, null]);
    expect(held(stock, { planting: section({}, { unknown: 1 }) })).toEqual([0, 0, null]);
    // A picker survey writes 0 for the levels it did not look at.
    expect(held({ ...stock, coverage: 'partial', unread_levels: { [FISH]: [2, 3] } })).toEqual([0, null, null]);
    // There are at least eight, but how many is not known.
    const some = { ...inventory({ [FISH]: [8, 0, 0] }), coverage: 'partial' as const, unread_levels: { [FISH]: [2, 3] } };
    expect(held(some)).toEqual([null, null, null]);
    expect(heldCount(bagShelves({}, some), FISH)).toEqual({ known: 8, possible: Infinity });
    expect(entryOf(bagShelves({}, some).ingredients, FISH)).toMatchObject({ count: null, old: false });
    // Nor when another level has only a number from before.
    expect(held({ ...inventory({ [FISH]: [8, 0, 0] }), coverage: 'partial', carried: { [FISH]: [0, 3, 0] }, carried_at: AT })).toEqual([null, null, null]);
    // What was there before a scan that could not tell may still be there.
    expect(held({ ...stock, coverage: 'partial', carried: { [FLOWER]: [4] }, carried_at: AT })).toEqual([null, 0, null]);
  });

  it('tell a number entered by hand from a scanned one', () => {
    const { planting } = bagShelves({ planting: section({ [WOOD]: 5, [ORE]: 3 }, { edited: { [WOOD]: LATER } }) });
    expect(entryOf(planting, WOOD)).toEqual({ count: 5, at: Date.parse(LATER), old: false, edited: true });
    expect(entryOf(planting, ORE)).toEqual({ count: 3, at: Date.parse(AT), old: false });
  });
});

describe('changing a number', () => {
  it('writes ingredients by star level and everything else to its tab', async () => {
    mocks.editBackpack.mockImplementation(async () => view({ planting: section({ [WOOD]: 8 }) }));
    expect(await setMaterialCount(WOOD, [8])).toBe(true);
    expect(useBackpackScan.getState().shelves.planting?.counts).toEqual({ [WOOD]: 8 });
    await setMaterialCount(WOOD, [0]);
    await setMaterialCount(BEETLE, null);
    await setMaterialCount(FISH, [1, 0, 2]);
    await setMaterialCount(FISH, null);
    expect(mocks.editBackpack.mock.calls.map(([, changes]) => changes)).toEqual([
      { planting: { [WOOD]: 8 } }, { planting: { [WOOD]: null } }, { creatures: { [BEETLE]: null } }, { ingredients: { [FISH]: [1, 0, 2] } },
      { ingredients: { [FISH]: [0, 0, 0] } },
    ]);
  });

  it('writes only the levels typed in, and the others as 0 when a scan just said that there are none', async () => {
    mocks.editBackpack.mockImplementation(async () => view({}));
    await setMaterialCount(FISH, [8, null, null]);
    show({ creatures: section({}) }, { ...inventory({}), coverage: 'partial' });
    await setMaterialCount(FISH, [8, null, null]);
    expect(mocks.editBackpack.mock.calls.map(([, changes]) => changes)).toEqual([
      { ingredients: { [FISH]: [8, null, null] } }, { ingredients: { [FISH]: [8, 0, 0] } },
    ]);
  });

  it('is the only one there is: what another tab counted of the same material goes', async () => {
    // As the backend does it: an item taken out of a tab leaves the time behind.
    const stored: Record<string, BackpackSection> = { consumables: section({ [WOOD]: 7 }), planting: section({ [WOOD]: 7 }), others: section({ 90067: 1 }) };
    mocks.editBackpack.mockImplementation(async (_account: string, changes: Record<string, Record<string, number | null>>) => {
      for (const [tab, items] of Object.entries(changes)) {
        for (const [id, count] of Object.entries(items)) {
          const { [id]: _gone, ...others } = stored[tab].items;
          stored[tab] = { ...stored[tab], items: count ? { ...others, [id]: count } : others, edited: { ...stored[tab].edited, [id]: LATER } };
        }
      }
      return view(stored);
    });
    show(stored);
    await setMaterialCount(WOOD, [3]);
    expect(sureCount(useBackpackScan.getState().shelves, WOOD)).toBe(3);
    await setMaterialCount(WOOD, null);
    expect(sureCount(useBackpackScan.getState().shelves, WOOD)).toBe(0);
    expect(findInBag(useBackpackScan.getState().shelves, WOOD)).toBeNull();
    expect(mocks.editBackpack.mock.calls.every(([, changes]) => !('others' in changes))).toBe(true);
  });

  it('is saved to the account on the page, and to none before one was read', async () => {
    mocks.fetchBackpack.mockResolvedValue({ ...view({ planting: section({ [WOOD]: 3 }) }), selected_key: 'CN:500000001', active_key: 'CN:500000001' });
    mocks.editBackpack.mockImplementation(async () => view({}));
    await loadBackpack();
    await setMaterialCount(WOOD, [8]);
    expect(mocks.editBackpack.mock.calls[0][0]).toBe('CN:500000001');
    useBackpackScan.setState({ account: null });
    expect(await setMaterialCount(WOOD, [8])).toBe(false);
    expect(mocks.editBackpack).toHaveBeenCalledTimes(1);
  });

  it('says so when it was not saved', async () => {
    mocks.editBackpack.mockRejectedValue(new Error('disk'));
    show({ planting: section({ [WOOD]: 3 }) });
    expect(await setMaterialCount(WOOD, [8])).toBe(false);
    expect(useBackpackScan.getState().shelves.planting?.counts).toEqual({ [WOOD]: 3 });
    await vi.waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('bag.saveFailed'));
  });
});

describe('the materials tab', () => {
  let dom: ReturnType<typeof makeWorkbenchDom>;
  let root: Root | null = null;
  beforeEach(async () => {
    dom = makeWorkbenchDom();
    vi.stubGlobal('window', dom.document.defaultView);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const { createRoot } = await import('react-dom/client');
    root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
  });
  afterEach(async () => {
    await React.act(async () => root?.unmount());
    vi.unstubAllGlobals();
  });
  const render = () => React.act(async () => root!.render(React.createElement(MaterialStockPanel, { catalog: furnitureCatalog })));
  const all = (attribute: string): WorkbenchElement[] =>
    ['div', 'section', 'button', 'span'].flatMap((tag) => dom.document.body.elements(tag)).filter((element) => element.getAttribute(attribute) !== null);
  const cards = () => all('data-stock-item').map((card) => card.getAttribute('data-stock-item'));

  it('offers a scan or typing when nothing is known', async () => {
    await render();
    expect(all('data-material-stock')[0].getAttribute('data-material-stock')).toBe('empty');
    expect(all('data-testid').map((element) => element.getAttribute('data-testid'))).toContain('bag-scan-trigger');
    await React.act(async () => all('data-material-stock-fill')[0].click());
    expect(cards()).toHaveLength(craftMaterials(furnitureCatalog).length);
  });

  it('says so when the numbers from before the account was known are not in this backpack', async () => {
    const text = async (more = {}) => {
      mocks.fetchBackpack.mockResolvedValue({ ...view({}), selected_key: 'CN:500000001', active_key: 'CN:500000001', ...more });
      await React.act(async () => loadBackpack());
      await render();
      return dom.document.body.textContent;
    };
    expect(await text({ before_account: true })).toContain('materialStock.beforeAccount');
    expect(await text()).not.toContain('materialStock.beforeAccount');
    // The stove scan that found the account out has its flowers; the wood typed in before is still missing.
    expect(await text({ before_account: true, ingredients: inventory({ [FLOWER]: [5] }) })).toContain('materialStock.beforeAccount');
    expect(await text({ before_account: true, sections: { planting: section({ [WOOD]: 5 }) } })).not.toContain('materialStock.beforeAccount');
  });

  it('keeps the window of the scan started here when the first numbers come in', async () => {
    const byTestId = (id: string) => all('data-testid').find((element) => element.getAttribute('data-testid') === id);
    await render();
    await React.act(async () => byTestId('bag-scan-trigger')!.click());
    expect(byTestId('bag-scan-dialog')).toBeDefined();
    await React.act(async () => {
      useBackpackScan.setState({ lines: ['扫描完成'] });
      show({ planting: section({ [WOOD]: 99 }) });
    });
    expect(cards()).toEqual([WOOD]);
    expect(byTestId('bag-scan-dialog')!.textContent).toContain('扫描完成');
  });

  it('says that there is nothing only after a sure look at both tabs', async () => {
    const seen = async (sections: Record<string, BackpackSection>) => {
      show(sections);
      await render();
      const text = dom.document.body.textContent;
      return [all('data-material-stock')[0].getAttribute('data-material-stock'), text.includes('materialStock.none'), text.includes('materialStock.emptyDesc')];
    };
    // The creature handbook scans only its own tab: wood and stone are on the other one.
    expect(await seen({ creatures: section({}) })).toEqual(['empty', false, true]);
    expect(await seen({ creatures: section({}), planting: section({}, { source: 'manual', edited: { [WOOD]: LATER } }) })).toEqual(['empty', false, true]);
    expect(await seen({ creatures: section({}), planting: section({}, { unknown: 2 }) })).toEqual(['empty', false, true]);
    expect(dom.document.body.textContent).toContain('bag.tabPlanting · bag.unknown(count=2)');
    expect(await seen({ creatures: section({}), planting: section({}) })).toEqual(['loaded', true, false]);
  });

  it('asks for the numbers nobody knows, and keeps a typed 0', async () => {
    mocks.editBackpack.mockImplementation(async () => view({ planting: section({}, { source: 'manual', edited: { [GUM]: LATER } }) }));
    show({ creatures: section({}) }, { ...inventory({}), coverage: 'partial' });
    await render();
    await React.act(async () => (all('data-cooking-inventory-edit')[0] ?? all('data-material-stock-fill')[0]).click());
    const field = (id: string) => all('data-stock-item').find((card) => card.getAttribute('data-stock-item') === id)!.elements('input')[0];
    expect([field(GUM).value, field(GUM).getAttribute('placeholder')]).toEqual(['', '?']);
    expect(field(BEETLE).value).toBe('0'); // the creatures were scanned, without a doubt
    await React.act(async () => field(GUM).input('0'));
    await React.act(async () => { field(GUM).dispatchEvent(new WorkbenchEvent('focusout')); });
    expect(mocks.editBackpack).toHaveBeenCalledWith('default', { planting: { [GUM]: null } });
    expect(field(GUM).value).toBe('0');
    expect(field(WOOD).value).toBe('');
  });

  it('lists what is there, and everything while editing', async () => {
    show({ planting: section({ [WOOD]: 99 }, { unknown: 2 }) }, inventory({ [FLOWER]: [51], [idOf('草莓')]: [3] }));
    await render();
    expect(cards()).toEqual([WOOD, FLOWER]); // strawberries make no furniture
    const text = dom.document.body.textContent;
    expect(text).toContain(`materialStock.held(count=2,total=${craftMaterials(furnitureCatalog).length})`);
    expect(text).toContain('bag.tabCreatures · materialStock.notScanned');
    expect(text).toContain('bag.tabPlanting · bag.unknown(count=2)');
    await React.act(async () => all('data-cooking-inventory-edit')[0].click());
    expect(cards()).toHaveLength(craftMaterials(furnitureCatalog).length);
  });
});
