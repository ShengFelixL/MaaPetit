import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';

const SCAN = 'CN:100000002';
const host = vi.hoisted(() => ({
  report: null as Record<string, unknown> | null,
  saved: [] as [string, unknown][],
  shown: 'CN:100000002',
  /** 只有一个账号时，按「没有账号」存的会归它 */
  only: null as string | null,
  /** 有人来读友邻记录时先做的事，做完才回答 */
  onRead: null as (() => void | Promise<void>) | null,
  broken: false,
  end: 'success' as 'success' | 'failure',
  params: null as Record<string, unknown> | null,
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/utils/backendApi', () => ({
  apiGet: async (path: string) => {
    if (path.startsWith('/scan-report?report=neighbor-scan&')) return structuredClone(host.report);
    await host.onRead?.();
    const key = new URLSearchParams(path.split('?')[1]).get('accountKey') ?? host.shown;
    return { account_key: key, accounts: [], found: Object.assign({}, ...host.saved.filter(([account]) => account === key).map(([, changes]) => (changes as { found: object }).found)), settled: {}, sent: {} };
  },
  apiPost: async (path: string, { accountKey, changes }: { accountKey: string; changes: unknown }) => {
    if (host.broken || path !== '/account-record') throw new Error('refused');
    const key = accountKey === 'default' ? host.only ?? accountKey : accountKey;
    host.saved.push([key, changes]);
    return { account_key: key, found: (changes as { found: object }).found, settled: {}, sent: {} };
  },
}));
vi.mock('@/services/workbenchTask', () => ({
  runWorkbenchTask: async ({ params, poll, onSuccess, failureDetail, onError }: Record<string, (...args: unknown[]) => Promise<string>> & { params: Record<string, unknown> }) => {
    host.params = params;
    await poll();
    if (host.end === 'success') await onSuccess();
    else onError(await failureDetail(), false);
  },
}));

import { startNeighborScan, useNeighborScan } from '@/services/neighborScanService';
import { useNeighborRecord } from '@/stores/neighborRecordStore';

const found = { heyu: { love: { 2289: true, 2010075: false } } };
const lines = () => useNeighborScan.getState().lines;

beforeEach(() => {
  setLanguage('zh-CN');
  Object.assign(host, { report: { status: 'succeeded', lines: ['鹤玉 · 已解锁 1 条，未解锁 1 条'], account: SCAN, account_certain: true, results: found }, saved: [], shown: SCAN, only: null, onRead: null, broken: false, end: 'success', params: null });
  useNeighborScan.setState({ busy: false, stopping: false, lines: [] });
  useNeighborRecord.setState({ accountKey: null, chosenKey: null, found: {}, error: null });
});
afterEach(() => vi.restoreAllMocks());

describe('the scan of the gift preferences', () => {
  it('saves what was read for the account the game showed, and shows it', async () => {
    await startNeighborScan();
    expect(host.params!.session).toMatch(/^[0-9a-f]{32}$/);
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(useNeighborRecord.getState()).toMatchObject({ accountKey: SCAN, found });
    expect(lines().at(-1)).toBe('扫描完成，已更新解锁的喜好');
    expect(useNeighborScan.getState().busy).toBe(false);
  });

  it('saves who moved in as well, when the scan could tell', async () => {
    host.report = { ...host.report, settled: { heyu: true, harpeno: false } };
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found, settled: { heyu: true, harpeno: false } }]]);
  });

  it('shows the account it read, also when the player had chosen another one, and says so', async () => {
    host.shown = 'CN:100000001';
    await useNeighborRecord.getState().selectAccount('CN:100000001');
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(useNeighborRecord.getState()).toMatchObject({ accountKey: SCAN, found });
    expect(lines().join('\n')).toContain('已存到扫描时的账号');
  });

  it('does not say so while the page is still reading the new record', async () => {
    // The first scan of an account: the page showed the record kept without one. It hears of the change
    // while the scan has it read the record, reads it once more, and that answer comes later.
    let answer = () => {};
    useNeighborRecord.setState({ accountKey: 'default' });
    host.onRead = () => {
      host.onRead = () => {
        host.onRead = null;
        return new Promise<void>((done) => { answer = done; });
      };
      void useNeighborRecord.getState().load();
    };
    await startNeighborScan();
    answer();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(lines().join('\n')).not.toContain('已存到扫描时的账号');
  });

  it('does not say so when the host knew the account and the scan did not', async () => {
    host.report = { ...host.report, account: 'default' };
    host.only = SCAN;
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(lines().join('\n')).not.toContain('已存到扫描时的账号');
  });

  it('is saved all the same when the record cannot be read again', async () => {
    host.onRead = () => { throw new Error('refused'); };
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(lines().at(-1)).toBe('扫描完成，已更新解锁的喜好');
    expect(lines().join('\n')).not.toContain('已存到扫描时的账号');
  });

  describe('without a UID in the game', () => {
    const before = { heyu: { love: { 2010075: true } } };
    beforeEach(() => {
      host.report = { ...host.report, account_certain: false };
      host.saved = [[SCAN, { found: before }]];
    });

    it('is not saved over preferences the account has discovered: the game never hides them again', async () => {
      await startNeighborScan();
      expect(host.saved).toEqual([[SCAN, { found: before }]]);
      expect(lines().at(-1)).toContain('没有保存');
    });

    it('is saved when it fits the record', async () => {
      host.saved = [[SCAN, { found: { heyu: { love: { 2289: false } } } }]];
      await startNeighborScan();
      expect(host.saved.at(-1)).toEqual([SCAN, { found }]);
      expect(lines().at(-1)).toBe('扫描完成，已更新解锁的喜好');
    });

    it('is not saved either when the record cannot be read', async () => {
      host.onRead = () => { throw new Error('refused'); };
      await startNeighborScan();
      expect(host.saved).toEqual([[SCAN, { found: before }]]);
      expect(lines().at(-1)).toBe('无法保存扫描到的喜好');
    });

    it('corrects the record of an account the game did show', async () => {
      host.report = { ...host.report, account_certain: true };
      await startNeighborScan();
      expect(host.saved.at(-1)).toEqual([SCAN, { found }]);
    });
  });

  it('keeps what was read before the scan failed', async () => {
    host.end = 'failure';
    host.report = { ...host.report, status: 'failed', lines: ['鹤玉 · 已解锁 1 条，未解锁 1 条', '「鹤玉」之后的友邻没有读到。'] };
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(lines().at(-1)).toBe('「鹤玉」之后的友邻没有读到。');
  });

  it('does not call it saved when nothing was read or saving failed', async () => {
    host.report = { ...host.report, results: {} };
    await startNeighborScan();
    expect(host.saved).toEqual([]);
    expect(lines().at(-1)).toBe('友邻喜好扫描未完成，请检查游戏画面');
    host.report = { ...host.report, results: found };
    host.broken = true;
    await startNeighborScan();
    expect(lines().at(-1)).toBe('无法保存扫描到的喜好');
  });
});
