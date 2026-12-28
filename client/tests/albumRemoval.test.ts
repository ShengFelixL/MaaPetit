/**
 * What 「同步万象收藏」 may ask to unmark, from the report of a scan to what is stored: the real service, rules and
 * record store, with the host's records and the scan itself played by the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CookingRecord, CookingChanges, CuisineRecordView } from '@/records/cooking/cookingRecord';

const host = vi.hoisted(() => ({
  records: new Map<string, CookingRecord>(),
  /** The game account the host treats as current: it learns of a change late. */
  active: 'CN:500000001',
  offline: false,
  writes: [] as (string | null)[],
}));
const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  runWorkbenchTask: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/utils/backendApi', () => ({ apiGet: mocks.apiGet }));
vi.mock('@/utils/paths', () => ({ isTauri: () => false }));
vi.mock('../src/runs/workbenchTask', () => ({ runWorkbenchTask: mocks.runWorkbenchTask }));
vi.mock('@/utils/hostClient', () => ({ watchJournal: () => () => undefined }));
vi.mock('@/records/cooking/cookingRecord', async () => {
  const { withChanges } = await import('@/records/cooking/cookingRecordStore');
  const empty = (): CookingRecord => ({ schema_version: 1, cooking_level: null, recipes: {}, inventory: null, updated_at: null });
  const view = (key: string): CuisineRecordView => ({
    selected_key: key,
    active_key: host.active,
    accounts: [...new Set([host.active, ...[...host.records.keys()].sort(), key])]
      .map((account) => ({ key: account, uid: account.slice(3), is_active: account === host.active })),
    record: host.records.get(key) ?? empty(),
  });
  const reachable = () => { if (host.offline) throw new Error('offline'); };
  return {
    fetchCuisineRecord: async (key: string | null) => { reachable(); return view(key ?? host.active); },
    updateCuisineRecord: async (key: string | null, patch: CookingChanges) => {
      reachable();
      const account = key ?? host.active;
      host.writes.push(account);
      const { record } = withChanges(view(account), patch);
      host.records.set(account, patch.collected ? { ...record, collected: { ...patch.collected, updated_at: null } } : record);
      return view(account);
    },
  };
});

import { setLanguage } from '@/i18n';
import { useCookingRecordStore } from '@/records/cooking/cookingRecordStore';
import { applyAlbumChoices, confirmStale, keepStale, startAlbum, useAlbum, type AlbumSyncReport } from '@/flows/album';
import { CLOTHING_TABS, FURNITURE_TABS, resolveAlbumItemId, type AlbumResults } from '@/records/album/albumSync';
import { marksKeyOf } from '@/records/marks/handbookMarks';
import { clothingCatalog } from '@/catalog/clothingCatalog';
import { RECIPES } from '@/catalog/recipes';
import { getAllBaseFlowerKeys } from '@/utils/flowerHybrid';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { creatures } from '@/catalog/handbookCreatures';
import type { LivingCatalog } from '@/catalog/livingCatalog';
import { getMaterialByName } from '@/catalog/materialPrices';

const ME = 'CN:500000001';
const OTHER = 'CN:500000002';
const CREATURES = 'maapetit-creature-owned-v1';
const FLOWERS = 'maapetit-flower-owned-v1';
const [soup, stew, cake, salad] = RECIPES;
const [carp, eel, trout] = creatures.filter(({ kind }) => kind === 'fish');
const fishName = (fish: typeof carp) => fish.names['zh-CN'];
/** A page read to its end. The total is as large as any list of the handbook. */
const page = (...names: string[]) => ({ count: names.length, total: 2000, names });

const local = new Map<string, string>();
const marked = (key: string) => JSON.parse(local.get(key) ?? 'null');
const mark = (key: string, ids: readonly (string | number)[]) => local.set(key, JSON.stringify(ids));
const dishesOf = (account: string) => host.records.get(account)?.collected_recipes?.items;
const cook = (account: string, ...dishes: { id: string }[]) => host.records.set(account, {
  schema_version: 1, cooking_level: null, recipes: {}, inventory: null, updated_at: null,
  collected_recipes: { items: dishes.map(({ id }) => id), updated_at: null },
});
const idOf = (catalog: LivingCatalog, name: string) => String(catalog.items.find((item) => item.name === name)!.id);
const asked = () => useAlbum.getState().pendingStale?.stale.flatMap(({ names }) => names) ?? null;
const lines = () => useAlbum.getState().lines;

function report(results: AlbumResults, extra: object = {}): AlbumSyncReport {
  return { status: 'succeeded', lines: ['扫描完成'], account: ME, account_certain: true, other_accounts: false, results, ...extra } as AlbumSyncReport;
}

/** Start a sync whose scan reports ``result``; ``during`` happens while it runs. */
async function sync(result: AlbumSyncReport, during?: () => void): Promise<void> {
  mocks.apiGet.mockResolvedValue(result);
  mocks.runWorkbenchTask.mockImplementationOnce(async (task: {
    onStarted: () => void; onSuccess: () => Promise<void>; failureDetail: () => Promise<string>; onError: (message: string, aborted: boolean) => void;
  }) => {
    task.onStarted();
    during?.();
    if (result.status === 'succeeded') await task.onSuccess();
    else task.onError(await task.failureDetail(), false);
  });
  await startAlbum();
}

beforeEach(() => {
  setLanguage('zh-CN');
  vi.clearAllMocks();
  local.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, value),
    removeItem: (key: string) => void local.delete(key),
  });
  vi.stubGlobal('window', { dispatchEvent: vi.fn() });
  host.records.clear();
  host.writes.length = 0;
  Object.assign(host, { active: ME, offline: false });
  useCookingRecordStore.setState({ view: null, chosenKey: null, error: null, loading: false });
  useAlbum.setState({ busy: false, saving: false, sections: ['creature', 'plant', 'dishes'], lines: [], lastPlan: null, pendingStale: null, review: null });
});

afterEach(() => {
  setLanguage('en-US');
  vi.unstubAllGlobals();
});

describe('whose album was scanned', () => {
  it('compares with, adds to and unmarks in the record of that account only', async () => {
    cook(ME, soup, stew);
    cook(OTHER, stew, cake);
    await sync(report({ dishes: page(stew.name, salad.name) }, { account: OTHER }));
    expect(dishesOf(OTHER)).toEqual([stew.id, cake.id, salad.id]);
    expect(asked()).toEqual([cake.name]);
    await confirmStale();
    expect(dishesOf(OTHER)).toEqual([stew.id, salad.id]);
    expect(dishesOf(ME)).toEqual([soup.id, stew.id]);
    expect(new Set(host.writes)).toEqual(new Set([OTHER]));
  });

  it('starts a record for an account that is new here with what was read, and asks nothing', async () => {
    cook(ME, soup, stew);
    await sync(report({ dishes: page(cake.name) }, { account: OTHER, other_accounts: true }));
    expect([dishesOf(OTHER), dishesOf(ME)]).toEqual([[cake.id], [soup.id, stew.id]]);
    expect(asked()).toBeNull();
  });

  it('answers for that account when another one is current by then', async () => {
    cook(ME, soup);
    cook(OTHER, cake);
    await sync(report({ dishes: page(soup.name, '神秘的某') })); // 神秘的菜 or 神秘的茶
    host.active = OTHER; // the player logged in with the other account, and the host learnt of it
    await applyAlbumChoices(useAlbum.getState().review!, new Map([[0, '神秘的茶']]));
    expect(dishesOf(ME)).toEqual([soup.id, '神秘的茶']);
    expect(dishesOf(OTHER)).toEqual([cake.id]);
    expect(asked()).toBeNull();
  });

  it.each([
    ['an old report does not say', { account: undefined, account_certain: undefined, other_accounts: undefined }],
    ['the account was only assumed', { account_certain: false }],
    ['it could be any of several', { account: null, account_certain: false, other_accounts: true }],
  ])('only adds when %s', async (_why, extra) => {
    cook(ME, soup, stew);
    mark(CREATURES, [carp.id, eel.id]);
    await sync(report({ fish: page(fishName(carp)), dishes: page(soup.name, cake.name) }, extra));
    expect(dishesOf(ME)).toEqual([soup.id, stew.id, cake.id]);
    expect(asked()).toBeNull();
  });
});

describe('a record that cannot be reached', () => {
  it('at the start leaves its dishes out of the question', async () => {
    cook(ME, soup, stew);
    mark(CREATURES, [carp.id, eel.id]);
    host.offline = true;
    await sync(report({ fish: page(fishName(carp)), dishes: page(soup.name) }), () => { host.offline = false; });
    expect(asked()).toEqual([fishName(eel)]);
  });

  it('when the marks are to go leaves every one of them, and says why', async () => {
    cook(ME, soup, stew);
    mark(CREATURES, [carp.id, eel.id]);
    await sync(report({ fish: page(fishName(carp)), dishes: page(soup.name) }));
    host.offline = true;
    await confirmStale();
    expect(marked(CREATURES)).toEqual([carp.id, eel.id]);
    expect(dishesOf(ME)).toEqual([soup.id, stew.id]);
    expect(lines()[lines().length - 1]).toBe('offline');
  });
});

describe('marks that several accounts share', () => {
  it('are left alone when this computer knows more than one, and the log says so', async () => {
    cook(ME, soup, stew);
    mark(CREATURES, [carp.id, eel.id, trout.id]);
    await sync(report({ fish: page(fishName(carp)), dishes: page(soup.name) }, { other_accounts: true }));
    expect(asked()).toEqual([stew.name]);
    expect(lines().some((line) => line.includes('2 种') && line.includes('共用'))).toBe(true);
    await confirmStale();
    expect(marked(CREATURES)).toEqual([carp.id, eel.id, trout.id]);
    expect(dishesOf(ME)).toEqual([soup.id]);
  });
});

describe('what was marked when the scan started', () => {
  it('is all that can be asked about, however long an answer takes', async () => {
    cook(ME, soup, stew);
    mark(CREATURES, [carp.id, eel.id]);
    const misread = 'n海胆'; // 海胆 or 绿海胆
    await sync(report({ fish: page(fishName(carp)), star: page(misread), dishes: page(soup.name) }), () => {
      mark(CREATURES, [carp.id, eel.id, trout.id]);
      cook(ME, soup, stew, cake);
    });
    expect(asked()).toEqual([fishName(eel), stew.name]);
    await confirmStale();
    const shore = creatures.filter(({ kind }) => kind === 'shore');
    mark(CREATURES, [...marked(CREATURES), shore.find((item) => !fishName(item).includes('海胆'))!.id]);
    await applyAlbumChoices(useAlbum.getState().review!, new Map([[0, '海胆']]));
    expect(marked(CREATURES)).toHaveLength(4);
    expect(dishesOf(ME)).toEqual([soup.id, cake.id]);
    expect(asked()).toBeNull();
  });
});

describe('what the album cannot settle', () => {
  it('does not take the skin tones, which have no page, for not collected', async () => {
    const skins = clothingCatalog.items.filter(({ kind }) => kind === 'skin-tone').map(({ id }) => String(id));
    expect(skins).toHaveLength(7);
    const [shovel, rod] = ['缀绿铲子', '缀绿钓竿'].map((name) => idOf(clothingCatalog, name));
    mark(marksKeyOf(clothingCatalog.id), [...skins, shovel, rod]);
    await sync(report({ ...Object.fromEntries(CLOTHING_TABS.map((tab) => [tab, page()])), 'clothing-tools': page('缀绿铲子') }));
    expect(asked()).toEqual(['缀绿钓竿']);
    await confirmStale();
    expect(marked(marksKeyOf(clothingCatalog.id))).toEqual([...skins, shovel]);
  });

  it('asks nothing about a page with fewer things than the handbook lists for it', async () => {
    mark(CREATURES, [carp.id, eel.id]);
    const all = creatures.filter(({ kind }) => kind === 'fish').length;
    await sync(report({ fish: { ...page(fishName(carp)), total: all - 1 } }));
    expect(asked()).toBeNull();
    expect(lines().some((line) => line.includes(String(all)) && line.includes(String(all - 1)))).toBe(true);
    await sync(report({ fish: { ...page(fishName(carp)), total: all } }));
    expect(asked()).toEqual([fishName(eel)]);
  });

  it('does not ask again about what the player kept', async () => {
    cook(ME, soup, stew);
    cook(OTHER, stew);
    mark(CREATURES, [carp.id, eel.id]);
    const results = { fish: page(fishName(carp)), dishes: page(soup.name) };
    await sync(report(results));
    expect(asked()).toEqual([fishName(eel), stew.name]);
    keepStale();
    mark(CREATURES, [carp.id, eel.id, trout.id]);
    await sync(report(results));
    expect(asked()).toEqual([fishName(trout)]);
    // What was kept for one account says nothing about the dishes of another.
    await sync(report({ dishes: page(soup.name) }, { account: OTHER }));
    expect(asked()).toEqual([stew.name]);
  });
});

describe('names picked after a scan broke off', () => {
  it('do not stand for a page that was read: the default flowers stay and nothing is asked', async () => {
    await sync(report({ flower: { count: 1, total: 2000, names: ['某粉风铃草'] } }, { status: 'failed' }));
    await applyAlbumChoices(useAlbum.getState().review!, new Map([[0, '浅粉风铃草']]));
    expect(marked(FLOWERS)).toEqual([...getAllBaseFlowerKeys(), resolveAlbumItemId('flower', '浅粉风铃草')]);
    expect(asked()).toBeNull();
  });
});

describe('the stove', () => {
  it('is told what the game has on a page that was read, and that a page nobody read is as before', async () => {
    const [caught, missed] = creatures.filter((item) => item.kind === 'fish' && getMaterialByName(fishName(item)));
    mark(CREATURES, [caught.id, missed.id]);
    await sync(report({ fish: page(fishName(caught)) }));
    const told = () => host.records.get(ME)!.collected!;
    const { categories, items } = told();
    expect(items).toHaveLength(2);
    await confirmStale();
    expect(told()).toMatchObject({ categories, items: [String(getMaterialByName(fishName(caught))!.id)] });
  });
});

describe('the names', () => {
  it('follow the language of the client, in the question and in the log of what was unmarked', async () => {
    setLanguage('en-US');
    cook(ME, soup, stew);
    mark(CREATURES, [carp.id, eel.id]);
    mark('maapetit-crop-owned-v1', [30215]);
    mark(FLOWERS, ['daisy:white']);
    mark(marksKeyOf(furnitureCatalog.id), [idOf(furnitureCatalog, '灿烂月亮椅')]);
    await sync(report({
      fish: page(fishName(carp)), crop: page(), flower: page(), dishes: page(soup.name),
      ...Object.fromEntries(FURNITURE_TABS.map((tab) => [tab, page()])),
    }));
    const names = asked()!;
    expect(names).toHaveLength(5);
    expect(names).toContain(eel.names.en);
    expect(names.join()).not.toMatch(/\p{Script=Han}/u);
    await confirmStale();
    const last = lines()[lines().length - 1];
    for (const name of names) expect(last).toContain(name);
  });

  it('stay in the log when names are picked after that', async () => {
    cook(ME, soup, stew);
    mark(CREATURES, [carp.id]);
    await sync(report({ star: page('n海胆'), dishes: page(soup.name) }));
    await confirmStale();
    const unmarked = lines()[lines().length - 1];
    expect(unmarked).toContain(stew.name);
    await applyAlbumChoices(useAlbum.getState().review!, new Map([[0, '海胆']]));
    expect(lines()).toContain(unmarked);
    expect(lines().filter((line) => line === '扫描完成')).toHaveLength(1);
  });
});
