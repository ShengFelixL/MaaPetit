import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/records/inventory/backpackStore', async (original) => ({
  ...(await original<typeof import('@/records/inventory/backpackStore')>()),
  loadBackpack: async () => undefined,
}));
vi.mock('@/components/items/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { GiftTagPeek } from '@/features/neighbors/GiftTagPeek';
import { useBackpack } from '@/records/inventory/backpackStore';
import { loadBackpackItemIds } from '@/catalog/backpackItemIds';
import type { Inventory } from '@/records/inventory/inventory';
import { giftTagItems } from '@/catalog/handbookGiftTags';
import { loadBackpackItemIds as loadIds } from '@/catalog/backpackItemIds';
import { giftItem } from '@/catalog/handbookGiftItems';
import { neighbors } from '@/catalog/handbookNeighbors';
import { loadLivingEntries, type LivingEntries } from '@/catalog/livingLookup';
import { neighborVersionId } from '@/catalog/neighborVersion';
import { readRecord } from './stubs/accountRecord';
import { afterScans, partlyKnown } from './stubs/inventory';

let dom: ReturnType<typeof makeWorkbenchDom>;
let root: Root;

let living: LivingEntries;
beforeAll(async () => { living = await loadLivingEntries(); });
beforeEach(async () => {
  dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  useBackpack.setState({ record: null });
  vi.unstubAllGlobals();
});

const elements = () => dom.document.body.elements() as WorkbenchElement[];
const attribute = (name: string) => elements().find((element) => element.getAttribute(name) !== null);
const rows = () => elements().filter((element) => element.tagName.toLowerCase() === 'li').map((element) => element.textContent);
const peek = (name: string) => React.createElement(GiftTagPeek, {
  tag: { name }, neighborId: 'manna', label: (text: string) => text, living, opener: () => undefined, onClose: vi.fn(),
});
const open = async (name: string, inventory: Inventory | null) => {
  useBackpack.setState({ record: inventory && readRecord({ inventory }) });
  await React.act(async () => {
    root.render(peek(name));
    await loadBackpackItemIds();
  });
};

describe('the item list of a gift tag', () => {
  it('has an id for every item it can list, so that none stays without a count', async () => {
    const ids = await loadBackpackItemIds();
    const names = new Set(neighbors.flatMap((neighbor) => Object.values(neighbor.gifts).flat())
      .filter((gift) => gift.kind === 'tag')
      .flatMap((gift) => {
        const list = giftTagItems(gift.name, living, 'manna');
        return list ? [...list.items, ...list.inferred] : [];
      }));
    expect(names.size).toBeGreaterThan(1500);
    expect([...names].filter((name) => !ids.has(name))).toEqual([]);
  });

  it('leaves a page alone that was closed before the item names arrived', async () => {
    React.act(() => root.render(peek('白色')));
    React.act(() => root.unmount());
    const update = vi.fn(); // React asks the window what an update came from
    vi.stubGlobal('window', new Proxy(dom.document.defaultView as object, {
      get: (view, key) => (key === 'event' ? update() : Reflect.get(view, key)),
    }));
    await loadBackpackItemIds();
    expect(update).not.toHaveBeenCalled();
  });

  it('puts what is in the backpack first, whichever tab it is in', async () => {
    const ids = await loadBackpackItemIds();
    const [white, bench, top, shirt] = ['白百合', '布艺小方凳', '粉白波点吊带', '学院白衬衣'].map((name) => ids.get(name)!);
    const before = giftTagItems('白色', living, 'manna')!;
    // An outfit of the player's own is no gift; the version for neighbors is.
    expect(before.items).toContain('粉白波点吊带');
    await open('白色', afterScans({ furniture: { [bench]: 26 }, clothing: { [top]: 1, [neighborVersionId(shirt)]: 2 } }, { [white]: [51] }));
    expect(rows().slice(0, 2)).toEqual(['布艺小方凳×26', '学院白衬衣×2']);
    expect(rows()[before.items.length]).toBe('白百合×51'); // the first of the flowers guessed by colour
    expect(rows()).toHaveLength(before.items.length + before.inferred.length);
    expect(rows().filter((row) => row.includes('×'))).toHaveLength(3);
  });

  it('says when a number was not read or is an earlier one', async () => {
    const ids = await loadBackpackItemIds();
    const [first, second] = giftTagItems('水生生物')!.items;
    await open('水生生物', partlyKnown({ [ids.get(first)!]: [{ unread: true }], [ids.get(second)!]: [{ old: 4 }] }));
    expect(rows().slice(0, 2)).toEqual([`${first}×?`, `${second}×4`]);
    const tips = elements().filter((element) => element.getAttribute('data-bag-count') !== null)
      .map((element) => element.getAttribute('aria-label'));
    expect(tips).toEqual(['bag.inBag', 'bag.countOld(count=4)']);
  });

  it('lists them without any count before the first scan', async () => {
    await open('水生生物', partlyKnown());
    expect(rows()).toEqual([...giftTagItems('水生生物')!.items]);
  });
});

it('counts the bamboo that is cut, which neighbors take, not the plant of the same name', async () => {
  expect((await loadIds()).get('竹子')).toBe(giftItem('竹子')!.id);
});
