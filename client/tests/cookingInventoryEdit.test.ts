import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));
vi.mock('@/components/handbook/HandbookItemIcon', () => ({ HandbookItemIcon: () => null }));

import { AddStockItem, StockItemEditor, draftsToCounts, starSlots } from '@/components/CookingInventoryEdit';
import { CookingInventoryPanel } from '@/components/CookingInventoryPanel';

describe('inventory hand edits', () => {
  it('knows which ingredients have star levels', () => {
    expect(starSlots('41001')).toBe(3); // 三色锦鲤
    expect(starSlots('30161')).toBe(1); // 苹果
  });

  it('edits each star from 3 down to 1, like the read-only card, and can remove the ingredient', () => {
    const html = renderToStaticMarkup(createElement(StockItemEditor, { id: '41001', name: '三色锦鲤', counts: [3, 0, 1] }));
    const fields = [...html.matchAll(/<input[^>]*>/g)].map(([tag]) => [
      /data-stock-count="(\d)"/.exec(tag)?.[1],
      /value="(\d+)"/.exec(tag)?.[1],
    ]);
    expect(fields).toEqual([['3', '1'], ['2', '0'], ['1', '3']]);
    expect(html).toContain('data-stock-remove="41001"');
    const single = renderToStaticMarkup(createElement(StockItemEditor, { id: '30161', name: '苹果', counts: [12] }));
    expect(single.match(/data-stock-count/g)).toHaveLength(1);
    expect(single).toContain('cookingWorkbench.inventoryCount(name=苹果)');
  });

  it('shows a count a partial scan carried over as a hint, not as a value', () => {
    const html = renderToStaticMarkup(
      createElement(StockItemEditor, { id: '41001', name: '三色锦鲤', counts: [0, 2, 0], carried: [4, 0, 0] }),
    );
    const one = [...html.matchAll(/<input[^>]*>/g)].map(([tag]) => tag).find((tag) => tag.includes('data-stock-count="1"'))!;
    expect(one).toContain('value=""');
    expect(one).toContain('placeholder="4"');
    expect(html).toContain('value="2"');
  });

  it('keeps a carried count when another level is edited, and writes nothing when nothing changed', () => {
    const counts = [0, 2, 0];
    const hints = [4, 0, 0];
    expect(draftsToCounts(['', '2', '0'], counts, hints)).toEqual([0, 2, 0]); // untouched: same as now, no write
    expect(draftsToCounts(['', '3', '0'], counts, hints)).toEqual([4, 3, 0]); // the 1-star level keeps its old count
    expect(draftsToCounts(['1', '2', '0'], counts, hints)).toEqual([1, 2, 0]);
    expect(draftsToCounts(['x', '2', '0'], counts, hints)).toBeNull();
    expect(draftsToCounts(['3', '1'], [3, 1])).toEqual([3, 1]);
  });

  it('offers manual entry when nothing has been scanned yet', () => {
    const html = renderToStaticMarkup(createElement(CookingInventoryPanel, { inventory: null }));
    expect(html).toContain('data-cooking-inventory="empty"');
    expect(html).toContain('data-stock-add-search');
    const loaded = renderToStaticMarkup(
      createElement(CookingInventoryPanel, { inventory: { items: { 41001: [1, 0, 0] }, source: 'manual', updated_at: null } }),
    );
    expect(loaded).toContain('data-cooking-inventory-edit="off"');
    expect(renderToStaticMarkup(createElement(AddStockItem, { inventory: null }))).toContain('cookingWorkbench.inventoryAdd');
  });
});
