import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRecord } from './stubs/accountRecord';
import { makeWorkbenchDom, type WorkbenchElement } from './stubs/workbenchDom';
import type { AggregatorSource } from '@/catalog/aggregatorSource';
import { useAppStore } from '@/stores/appStore';
import type { NeighborRecord } from '@/records/neighbors';
import { useNeighborRecord } from '@/records/neighbors/store';
import { purchaseSnapshot, setPurchasesLeft } from '@/records/purchases/store';
import { afterShoppingStop, shoppingPlan, shoppingQuery, shoppingWants } from '@/records/purchases';
import { useShoppingList, setShoppingQuantity } from '@/records/shoppingList/store';
import { offersToday, shopDay } from '@/services/shopOffersService';
import { buyShoppingStop, undoShoppingStop, useShoppingStops } from '@/flows/shoppingStops';
import { ShoppingRoute } from '@/features/aggregator/ShoppingRoute';

const fetch = vi.hoisted(() => vi.fn());
vi.mock('@/services/aggregatorService', async original => ({ ...await original<object>(), aggregatorFetch: fetch }));

const listKey = 'maapetit.aggregator.favorites';
const reminderKey = 'maapetit.aggregator.itemSubscriptions';
const values = new Map<string, string>();
const list = () => JSON.parse(values.get(listKey) ?? '[]');
const first = { itemName: '布艺小方凳', quantity: 2, catalogCategory: '座椅' };
const second = { itemName: '黑色马丁靴', quantity: 1 };
const star = 'DEMO28A1';
const stop = { star, items: [{ id: first.itemName, count: 2 }, { id: second.itemName, count: 1 }] };
const buyer = (accountKey = 'CN:1', gifted = false) => {
  const record = readRecord<NeighborRecord>({ found: {}, settled: {}, sent: gifted ? {
    n: { day: shopDay(), gift: '1101', bought: true },
  } : {} }, { accountKey });
  useNeighborRecord.setState({ record, told: record, error: null });
};
let full = false;
beforeEach(() => {
  full = false;
  fetch.mockReset();
  values.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error('disk full');
      values.set(key, value);
    },
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-01T14:00:00+08:00'));
  useAppStore.setState({ gameServer: 'cn' });
  buyer();
  setPurchasesLeft(shopDay(), 5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('shopping plan', () => {
  it('counts quantities and separates every reason for an unplanned purchase', () => {
    const wants = shoppingWants([first, second, { itemName: '花', quantity: 0 },
      ...['灯', '椅子', '帽子'].map(itemName => ({ itemName, quantity: 1 }))]);
    const names = shoppingQuery(wants);
    expect(names.has('花')).toBe(false);
    names.delete('帽子');
    const offers = new Map([[star, new Set([first.itemName])], ['SKIP0001', new Set([second.itemName])]]);
    const plan = shoppingPlan(wants, { names, offers, failed: ['灯'] }, new Set(['SKIP0001']), 1);
    expect(plan.rows.get(first.itemName)).toEqual({ count: 1, stop: 1, missing: 1, reason: 'overLimit' });
    expect([...plan.gaps.keys()]).toEqual(['overLimit', 'skipped', 'failed', 'unsold', 'unchecked']);
    expect(plan.pieces).toBe(1);
    expect(shoppingPlan(wants, { names, offers, failed: [] }, new Set(), 0).stops).toEqual([]);
  });

  it('caps a query at 30 kinds and never presents unqueried names as unsold', () => {
    const wants = shoppingWants(Array.from({ length: 32 }, (_, n) => ({ itemName: 'Ａ' + n, quantity: 1 })));
    const names = shoppingQuery(wants);
    expect(names.size).toBe(30);
    expect(names.has('a0')).toBe(true);
    const result = shoppingPlan(wants, { names, offers: new Map(), failed: [] }, new Set(), 5);
    expect(result.gaps.get('unchecked')).toHaveLength(2);
    expect(result.gaps.get('unsold')).toHaveLength(30);
  });

  it('rejects an invalid or duplicate line instead of partially buying a stop', () => {
    const rows = [first, second];
    for (const count of [0, 3, -1, 1.5]) {
      expect(afterShoppingStop(rows, { star, items: [{ id: first.itemName, count }] })).toBeNull();
    }
    expect(afterShoppingStop(rows, { star, items: [...stop.items, stop.items[1]] })).toBeNull();
    expect(afterShoppingStop([first], stop)).toBeNull();
  });
});

describe('recording a shopping stop', () => {
  const before = [first, second];
  const left = () => purchaseSnapshot(shopDay()).left;
  beforeEach(() => {
    values.set(listKey, JSON.stringify(before));
    values.set(reminderKey, JSON.stringify([{ itemName: first.itemName, id: 'test', remindAt: 123 }]));
  });
  const buy = () => buyShoppingStop('cn', purchaseSnapshot(shopDay()), before, stop);
  it('keeps reminders and wishlist data intact, sharing only the remaining allowance with gifts', () => {
    buyer('CN:1', true);
    expect(left()).toBe(4);
    const original = new Map(values);
    const receipt = buy()!;
    expect(list()).toEqual([]);
    expect(left()).toBe(1);
    expect(values.get(reminderKey)).toEqual(original.get(reminderKey));
    expect(undoShoppingStop('cn', receipt)).toBe(true);
    expect(left()).toBe(4);
    expect(values).toEqual(original);
    expect(undoShoppingStop('cn', receipt)).toBe(false);
  });

  it('does not let an old button spend a different account or game day', () => {
    const snapshot = purchaseSnapshot(shopDay());
    buyer('CN:2');
    expect(buyShoppingStop('cn', snapshot, before, stop)).toBeNull();
    buyer();
    vi.setSystemTime(Date.now() + 86_400_000);
    expect(buyShoppingStop('cn', snapshot, before, stop)).toBeNull();
    expect(list()).toEqual(before);
  });

  it('supports a partial purchase and cannot apply the same click twice', () => {
    const previous = purchaseSnapshot(shopDay());
    const takeOne = () => buyShoppingStop('cn', previous, before, { star, items: [{ id: first.itemName, count: 1 }] });
    expect(takeOne()).not.toBeNull();
    expect(takeOne()).toBeNull();
    expect(list()).toEqual([{ ...first, quantity: 1 }, second]);
    expect(left()).toBe(4);
  });

  it('does not spend quota when the list cannot be saved, another client edited it or the allowance is too small', () => {
    full = true;
    expect(buy()).toBeNull();
    expect(left()).toBe(5);
    expect(list()).toEqual(before);
    full = false;
    setPurchasesLeft(shopDay(), 2);
    expect(buy()).toBeNull();
    expect(list()).toEqual(before);
    setPurchasesLeft(shopDay(), 5);
    values.set(listKey, JSON.stringify([first]));
    expect(buy()).toBeNull();
    expect(list()).toEqual([first]);
    expect(left()).toBe(5);
  });

  it.each(['account', 'server', 'day', 'gifts', 'quota', 'list', 'storage'])('refuses a stale undo after a change to %s', change => {
    const receipt = buy()!;
    if (change === 'account') buyer('CN:2');
    if (change === 'server') useAppStore.setState({ gameServer: 'asia' });
    if (change === 'day') vi.setSystemTime(Date.now() + 86_400_000);
    if (change === 'gifts') buyer('CN:1', true);
    if (change === 'quota') setPurchasesLeft(shopDay(), 1);
    if (change === 'list') values.set(listKey, JSON.stringify([second]));
    if (change === 'storage') full = true;
    const snapshot = [left(), list()];
    expect(undoShoppingStop('cn', receipt)).toBe(false);
    expect([left(), list()]).toEqual(snapshot);
  });
});

const offer = (name: string, code: string) => ({ id: name + code, item_name: name, star_code: code });
const result = (items: object[], source: AggregatorSource = 'cn') => ({
  endpoint: 'shop_items', windowKey: shopDay(source), stale: false,
  data: { items, pagination: { totalPages: 1, total: items.length } },
});

describe('seller discovery on the selected server', () => {
  const query = (source: AggregatorSource, cancelled = () => false) =>
    offersToday(shoppingQuery(shoppingWants([first, second])), () => {}, { source, language: 'zh-CN', cancelled });
  it.each(['cn', 'gameta_asia'] as const)('uses %s, ignores other products and closed or invalid codes', async source => {
    const code = source === 'cn' ? star : 'ASIA-' + star;
    fetch.mockResolvedValue(result([offer(first.itemName, code), offer('无关', 'AA123456'),
      { ...offer(first.itemName, 'XX987654'), status: 'closed' }, offer(first.itemName, '12345678')], source));
    const res = await query(source);
    expect(fetch.mock.calls.every(([r]) => r.source === source)).toBe(true);
    expect([...res.offers]).toEqual([[code, new Set([first.itemName])]]);
    expect(res.failed).toEqual([]);
  });

  it('stops fetching the rest of the list after the buyer leaves during a lookup', async () => {
    let left = false;
    fetch.mockImplementationOnce(async () => {
      left = true;
      return result([offer(first.itemName, star)]);
    });
    const res = await query('cn', () => left);
    expect(fetch).toHaveBeenCalledOnce();
    expect(res.offers.size).toBe(0);
  });

  it('does not call the remaining items failed or unsold after two failures', async () => {
    const wants = shoppingWants([first, second, { itemName: '椅子', quantity: 2 }]);
    fetch.mockRejectedValue(new Error('offline'));
    const found = await offersToday(shoppingQuery(wants), () => {}, { source: 'cn', language: 'zh-CN', cancelled: () => false });
    expect(fetch).toHaveBeenCalledTimes(2);
    const { gaps } = shoppingPlan(wants, found, new Set(), 5);
    expect(gaps.get('failed')).toHaveLength(2);
    expect(gaps.get('unchecked')).toEqual([{ name: '椅子', count: 2 }]);
    expect(gaps.has('unsold')).toBe(false);
  });

  it('rejects stale and failed lookups and stops after cancellation', async () => {
    fetch.mockResolvedValueOnce({ ...result([offer(first.itemName, star)]), stale: true }).mockRejectedValueOnce(new Error('offline'));
    const res = await query('cn');
    expect(res.offers.size).toBe(0);
    expect(res.failed).toEqual([first.itemName, second.itemName]);
    fetch.mockClear();
    await query('cn', () => true);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('shopping panel', () => {
  it('only searches on request, replans on skip and quantity change, buys, undoes and clears on account change', async () => {
    const dom = makeWorkbenchDom();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('window', Object.assign(dom.document.defaultView as object, { setTimeout, clearTimeout }));
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement('div')) as unknown as HTMLElement);
    const elements = () => dom.document.body.elements() as WorkbenchElement[];
    const at = (attribute: string) => elements().find(el => el.getAttribute(attribute) !== null);
    const click = (attr: string) => React.act(async () => at(attr)!.click());
    const shops = () => elements().map(el => el.getAttribute('data-shopping-shop')).filter(Boolean);
    const Panel = () => {
      const route = useShoppingStops(useShoppingList(), 'cn', 'zh-CN');
      return React.createElement(ShoppingRoute, { route, nameOf: name => name, renderCode: code => code });
    };
    const other = 'DEMO1234';
    fetch.mockImplementation(async r => result([offer(r.search, star), offer(r.search, other)]));
    setShoppingQuantity(first, 2);
    try {
      await React.act(async () => root.render(React.createElement(Panel)));
      expect(fetch).not.toHaveBeenCalled();
      await click('data-route-find');
      expect(shops()).toEqual([star]);
      await click('data-wish-shop-skip');
      expect(shops()).toEqual([other]);
      await React.act(async () => setShoppingQuantity(first, 3));
      expect(fetch).toHaveBeenCalledOnce();
      await click('data-wish-shop-bought');
      expect(list()).toEqual([]);
      expect(purchaseSnapshot(shopDay()).left).toBe(2);
      await click('data-route-undo');
      expect(list()).toEqual([expect.objectContaining({ quantity: 3 })]);
      let finish!: (value: ReturnType<typeof result>) => void;
      fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await React.act(async () => buyer('CN:2'));
      expect(shops()).toEqual([]);
      expect(at('data-route-undo')).toBeUndefined();
      await click('data-route-find');
      await React.act(async () => buyer('CN:3'));
      await React.act(async () => finish(result([offer(first.itemName, other)])));
      expect(shops()).toEqual([]);
      expect(purchaseSnapshot(shopDay()).left).toBe(5);
    } finally {
      await React.act(async () => root.unmount());
    }
  });
});
