/**
 * The marks of the handbooks: what a page shows for what the host keeps, what a task may do to them, that open pages follow, and
 * what becomes of the lists from before each account had its own. What 「同步万象收藏」 may ask to unmark is in albumRemoval.test.ts.
 */
import * as React from 'react';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCropProgress } from '@/components/cropWorkbench/useCropProgress';
import { useFlowerInventory } from '@/components/flowerWorkbench/useFlowerInventory';
import { creatureHandbook, creatures } from '@/catalog/handbookCreatures';
import { cropHandbook } from '@/catalog/handbookCrops';
import { flowerHandbook, flowerTargets } from '@/catalog/handbookFlowers';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import { commitAlbumSync, planAlbumSync } from '@/flows/albumMarks';
import type { AlbumResults } from '@/records/album/albumSync';
import type { Handbook, MarkId } from '@/records/marks/handbookMarks';
import { showAccount } from '@/records/account/shownAccount';
import { loadMarks, marked, markSeen, readMarks, saveMarks, useMarksStore } from '@/records/marks/handbookMarksStore';
import { useHandbookMarks, useMarks } from '@/records/marks/useHandbookMarks';
import { flowerKey, getAllBaseFlowerKeys, getFlowerIconName } from '@/utils/flowerHybrid';
import { freshMarks } from './stubs/marks';
import { LONG_AGO, marksHost } from './stubs/marksHost';
import { makeWorkbenchDom } from './stubs/workbenchDom';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn(), error: vi.fn() }) }));
vi.mock('@/utils/hostClient', async (original) => (await import('./stubs/marksHost')).withMarks(await original<object>()));

const [ANNA, BEN] = ['CN:500000001', 'CN:500000002'];
const [chair, stool, lamp] = furnitureCatalog.items.map(({ id }) => String(id));
const [carp, eel] = creatureHandbook.ids;
const local = new Map<string, string>();
const roots: Root[] = [];

beforeEach(() => {
  local.clear();
  const dom = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', dom.document);
  vi.stubGlobal('window', dom.document.defaultView);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null, setItem: (key: string, text: string) => void local.set(key, text), removeItem: (key: string) => void local.delete(key),
  });
  freshMarks();
});
afterEach(async () => {
  await React.act(async () => roots.splice(0).forEach((root) => root.unmount()));
  vi.unstubAllGlobals();
});

/** A part of a page that is open, down to what its hook gives it */
async function open<T>(use: () => T): Promise<{ readonly now: T; act: (what: () => unknown) => Promise<void> }> {
  let now!: T;
  const Part = () => { now = use(); return null; };
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  roots.push(root);
  await React.act(async () => root.render(React.createElement(Part)));
  return { get now() { return now; }, act: (what) => React.act(async () => void await what()) };
}
const furniturePage = () => open(() => useHandbookMarks(furnitureCatalog, true));
const seen = <Id extends MarkId>(handbook: Handbook<Id>, ...ids: Id[]) => ({ seen: [{ handbook, ids }] });
const furniture = (account?: string) => marksHost.marked('furniture', account);
const whole = async (...kinds: string[]) => (await readMarks(null)).whole(creatureHandbook, kinds);

describe('what a page shows as collected', () => {
  it('is known once the marks were read, and until then nobody may take it for nothing', async () => {
    marksHost.unreadable = 'offline';
    const page = await open(() => ({ looks: useMarks(furnitureCatalog), edits: useHandbookMarks(furnitureCatalog, true) }));
    expect([page.now.looks, page.now.edits.notice?.tone]).toEqual([null, 'error']);
    marksHost.unreadable = null;
    marksHost.mark('furniture', [chair]);
    await page.act(() => marksHost.elsewhere(() => {}));
    expect([[...page.now.looks!], page.now.edits.notice]).toEqual([[chair], null]);
  });

  it('are the base flowers as long as nobody marked one, and none after the last was unticked', async () => {
    const page = await open(() => useFlowerInventory(true));
    expect([...page.now.owned!]).toEqual(getAllBaseFlowerKeys());
    expect(marksHost.asked).toEqual([]);
    await page.act(() => page.now.markOwned(getAllBaseFlowerKeys(), false));
    expect([page.now.owned!.size, marksHost.marked('flower')]).toEqual([0, []]);
  });

  it('are the flowers that are marked, by the ids of today, and none but those the handbook has', async () => {
    marksHost.mark('flower', ['daisy:champagne', 'daisy:white', 'daisy:nope']);
    const page = await open(() => useFlowerInventory(true));
    expect([...page.now.owned!].sort()).toEqual(['daisy:pastel_pink', 'daisy:white']);
    // An old id is gone with the thing it stands for, or that would still be marked
    await page.act(() => page.now.toggleOwned('daisy', 'pastel_pink'));
    expect(marksHost.marked('flower')).toEqual(['daisy:white', 'daisy:nope']);
  });

  it('are the crops, by their numbers', async () => {
    marksHost.mark('crop', [30215, 1]);
    const page = await open(() => useCropProgress(true));
    expect([...page.now.ownedFruits!]).toEqual([30215]);
    await page.act(() => page.now.toggleOwnedFruit(30216));
    expect([[...page.now.ownedFruits!].sort(), marksHost.marked('crop')]).toEqual([[30215, 30216], ['1', '30215', '30216']]);
  });
});

describe('what a task saw in the game', () => {
  it('is added to the marks there are, and nothing it did not see is unmarked', async () => {
    marksHost.mark('furniture', [chair]);
    expect((await saveMarks(null, seen(furnitureCatalog, stool, chair, 'no such thing'))).added).toBe(1);
    expect(furniture().sort()).toEqual([chair, stool].sort());
    marksHost.asked = [];
    expect((await saveMarks(null, seen(furnitureCatalog, stool))).added).toBe(0);
    expect(marksHost.asked).toEqual([]);
  });

  it('is marked for whoever was playing, and the page of another account stays as it is', async () => {
    marksHost.accounts = [ANNA, BEN];
    const page = await furniturePage();
    await page.act(() => saveMarks(BEN, seen(furnitureCatalog, chair)));
    expect([furniture(ANNA), furniture(BEN), [...page.now.marked!]]).toEqual([[], [chair], []]);
  });

  it('comes on top of the flowers that count from the start', async () => {
    const base = getAllBaseFlowerKeys();
    const bred = [...flowerHandbook.ids].find((id) => !base.includes(id))!;
    await markSeen(flowerHandbook, [bred, base[0]]);
    expect(marksHost.marked('flower').sort()).toEqual([...base, bred].sort());
  });

  it('leaves the time alone since when a thing is marked', async () => {
    marksHost.mark('furniture', [chair]);
    const { of } = await saveMarks(null, seen(furnitureCatalog, chair, stool));
    expect([of(furnitureCatalog).since(chair), of(furnitureCatalog).since(stool)! > LONG_AGO, of(furnitureCatalog).since(lamp)]).toEqual([LONG_AGO, true, null]);
  });

  it('is no mark when it could not be saved: the task hears of it, or the page that is open says so', async () => {
    marksHost.mark('furniture', [chair]);
    const page = await furniturePage();
    marksHost.unwritable = 'disk full';
    await expect(saveMarks(null, seen(furnitureCatalog, stool))).rejects.toThrow('disk full');
    await page.act(() => markSeen(furnitureCatalog, [stool]));
    expect([furniture(), [...page.now.marked!], page.now.notice?.tone]).toEqual([[chair], [chair], 'warning']);
    Object.assign(marksHost, { unwritable: null, unreadable: 'offline' });
    await page.act(() => marksHost.elsewhere(() => {}));
    await page.act(() => markSeen(furnitureCatalog, [stool]));
    expect([furniture(), [...page.now.marked!], page.now.notice?.tone]).toEqual([[chair], [chair], 'error']);
  });
});

describe('a thing without a mark', () => {
  it('is not collected when the player keeps the list, whatever a task adds to it', async () => {
    const page = await open(() => useHandbookMarks(creatureHandbook, true));
    await page.act(() => page.now.toggle(carp));
    expect(await whole()).toEqual(new Set([carp]));
    await markSeen(creatureHandbook, [eel]);
    expect(await whole()).toEqual(new Set([carp, eel]));
  });

  it('may be collected as long as there are no marks, or only of what was seen', async () => {
    expect(await whole()).toBeNull();
    await markSeen(creatureHandbook, [carp]);
    expect(await whole()).toBeNull();
    await saveMarks(null, { whole: { creature: true } });
    expect(await whole()).toEqual(new Set([carp]));
  });

  it('is not collected among those of which the game showed all, and nobody knows about the others', async () => {
    await saveMarks(null, { ...seen(creatureHandbook, carp), whole: { 'creature/fish': true } });
    expect([await whole(), await whole('fish'), await whole('fish', 'shore')]).toEqual([null, new Set([carp]), null]);
  });

  it('may be collected again once the game says that there is more than is marked, until it has shown all', async () => {
    const page = await open(() => useHandbookMarks(creatureHandbook, true));
    await page.act(() => page.now.toggle(carp));
    marksHost.asked = [];
    for (const all of [false, false, true]) {
      await saveMarks(null, { whole: { 'creature/fish': all } });
      const marks = all ? new Set([carp]) : null;
      expect([await whole(), await whole('fish'), await whole('fish', 'shore'), await whole('shore')]).toEqual([marks, marks, marks, new Set([carp])]);
    }
    expect(marksHost.asked.map(({ changes }) => changes)).toEqual([{ whole: { 'creature/fish': false } }, { whole: { 'creature/fish': true } }]);
    // It takes back what was said, and says nothing of a list that nobody has begun
    await saveMarks(null, { whole: { crop: false } });
    expect(marksHost.of().whole).toEqual({ creature: true, 'creature/fish': true });
  });

  /** Of which of these a thing without a mark is not collected. The scan at the stove rules out ingredients by the same marks (`cooking/collected.py`) */
  const told = async () => {
    const { whole: all } = await readMarks(null);
    const known = { water: all(creatureHandbook, ['fish', 'shore']), crop: all(cropHandbook), flower: all(flowerHandbook) };
    return Object.entries(known).flatMap(([name, marks]) => (marks ? [name] : []));
  };
  const page = (...names: string[]) => ({ count: names.length, total: 2000, names, whole: true });
  const nameOf = (kind: string) => creatures.find((item) => item.kind === kind)!.names['zh-CN'];
  const sync = async (results: AlbumResults) => {
    const { account, plan } = await planAlbumSync(results, { account: ANNA, account_certain: true, started_at: LONG_AGO });
    return commitAlbumSync(account, plan);
  };

  it.each([
    ['the insects were read', { land: page(nameOf('insect')) }],
    ['the fish were read, and nothing of the shore', { fish: page(nameOf('fish')) }],
    ['a name was picked after the scan broke off', { fish: { ...page(nameOf('fish')), picked: true as const } }],
  ])('may be collected when the first marks came from an album of which only %s', async (_what, results) => {
    await sync(results);
    expect(marksHost.marked('creature')).toHaveLength(1);
    expect(await told()).toEqual([]);
    await sync({ fish: page(nameOf('fish')), star: page() });
    expect(await told()).toEqual(['water']);
  });

  it('may be collected when one crop and one flower were picked after a broken scan, until their pages are read', async () => {
    const { family, color } = [...flowerTargets.values()].find((flower) => !getAllBaseFlowerKeys().includes(flowerKey(flower.family, flower.color)))!;
    const flower = getFlowerIconName(family, color);
    await sync({ crop: { ...page('番茄'), picked: true }, flower: { ...page(flower), picked: true } });
    expect([marksHost.marked('crop').length, marksHost.marked('flower').length, await told()]).toEqual([1, getAllBaseFlowerKeys().length + 1, []]);
    await sync({ crop: page('番茄') });
    expect(await told()).toEqual(['crop']);
    await sync({ flower: page(flower) });
    expect(await told()).toEqual(['crop', 'flower']);
  });

  it('may be collected when the first flowers came from a scan of the garden, not from the player', async () => {
    const [bred, other] = [...flowerHandbook.ids].filter((id) => !getAllBaseFlowerKeys().includes(id));
    const page = await open(() => useFlowerInventory(true));
    await page.act(() => page.now.collectOwned([bred]));
    await page.act(() => marksHost.elsewhere(() => {}));
    expect([page.now.owned!.has(bred), marksHost.marked('flower').length, await told()]).toEqual([true, getAllBaseFlowerKeys().length + 1, []]);
    await page.act(() => freshMarks());
    const again = await open(() => useFlowerInventory(true));
    await again.act(() => again.now.markOwned([other], true));
    await again.act(() => again.now.collectOwned([bred]));
    expect(await told()).toEqual(['flower']);
  });
});

describe('a mark that this version does not know', () => {
  it('stays: a later one has the thing, and will want it back', async () => {
    marksHost.mark('furniture', [chair, 'of a later version']);
    marksHost.mark('bird', ['heron']);
    const page = await furniturePage();
    expect([...page.now.marked!]).toEqual([chair]);
    await page.act(() => saveMarks(null, seen(furnitureCatalog, stool)));
    await page.act(() => page.now.toggle(lamp));
    await page.act(() => page.now.toggle(chair));
    expect([furniture().sort(), marksHost.marked('bird')]).toEqual([[stool, lamp, 'of a later version'].sort(), ['heron']]);
  });
});

describe('a page that is open', () => {
  it('shows what a task and another client marked, and changes nothing itself', async () => {
    const page = await furniturePage();
    const card = await open(() => useMarks(furnitureCatalog));
    await page.act(() => markSeen(furnitureCatalog, [chair]));
    expect([[...page.now.marked!], [...card.now!]]).toEqual([[chair], [chair]]);
    marksHost.asked = [];
    await page.act(() => marksHost.elsewhere(() => marksHost.mark('furniture', [stool])));
    expect([[...page.now.marked!], [...card.now!], marksHost.asked]).toEqual([[stool], [stool], []]);
  });

  it('keeps what the player ticks; what cannot be saved is not ticked, and the page says so', async () => {
    const page = await furniturePage();
    await page.act(() => page.now.toggle(chair));
    await page.act(() => page.now.mark([stool, lamp], true));
    await page.act(() => page.now.mark([chair, lamp], false));
    expect([furniture(), [...page.now.marked!], page.now.notice]).toEqual([[stool], [stool], null]);
    marksHost.unwritable = 'disk full';
    await page.act(() => page.now.toggle(chair));
    expect([furniture(), [...page.now.marked!], page.now.notice?.tone]).toEqual([[stool], [stool], 'warning']);
    marksHost.unwritable = null;
    await page.act(() => page.now.toggle(lamp));
    expect([furniture().sort(), page.now.notice]).toEqual([[stool, lamp].sort(), null]);
  });

  it('changes that thing alone, also when it has not heard yet of what another client ticked', async () => {
    marksHost.mark('furniture', [chair]);
    const page = await furniturePage();
    marksHost.mark('furniture', [chair, lamp]);
    await page.act(() => page.now.toggle(stool));
    expect([furniture().sort(), [...page.now.marked!].sort()]).toEqual([[chair, lamp, stool].sort(), [chair, lamp, stool].sort()]);
    await page.act(() => { page.now.toggle(chair); page.now.toggle(stool); page.now.toggle(stool); });
    expect(furniture().sort()).toEqual([lamp, stool].sort());
  });

  it('shows and changes the account the player picked, says whose they are, and else goes along with the game', async () => {
    Object.assign(marksHost, { active: ANNA, accounts: [ANNA, BEN] });
    marksHost.mark('furniture', [chair], { account: ANNA });
    marksHost.mark('furniture', [stool], { account: BEN });
    const page = await furniturePage();
    const shown = () => [[...page.now.marked!].sort(), page.now.otherAccount?.selected];
    expect(shown()).toEqual([[chair], undefined]);
    await page.act(() => showAccount(BEN)); // on whichever page
    expect(shown()).toEqual([[stool], BEN]);
    await page.act(() => page.now.toggle(lamp));
    expect([furniture(ANNA), furniture(BEN).sort()]).toEqual([[chair], [stool, lamp].sort()]);
    // After a task somebody else is in the game
    const signIn = (account: string) => page.act(() => marksHost.elsewhere(() => { marksHost.active = account; }, 'records-written'));
    await signIn('CN:500000003');
    expect(shown()).toEqual([[stool, lamp].sort(), BEN]);
    await page.act(() => showAccount(null));
    expect(shown()).toEqual([[], undefined]);
    await signIn(ANNA);
    expect(shown()).toEqual([[chair], undefined]);
  });
});

/** The client as it starts in a browser that an earlier version has used */
async function start() {
  vi.resetModules();
  return import('@/records/marks/handbookMarksStore');
}

describe('the lists from before each account had its own', () => {
  const OLD = {
    'maapetit-creature-owned-v1': [carp, eel], 'maapetit-crop-owned-v1': [30215], 'maapetit-furniture-owned-v1': [chair],
    'maapetit-neighbor-met-v1': ['manna'], 'maapetit-starsea-visited-v1': ['heartsea'], 'maapetit-starsea-chest-v1': ['glasswater'],
  };
  const keep = (lists: Record<string, unknown>) => { for (const [key, list] of Object.entries(lists)) local.set(key, JSON.stringify(list)); };
  const ids = (account: string) => Object.fromEntries(Object.entries(marksHost.of(account).marks).map(([handbook, marks]) => [handbook, Object.keys(marks)]));
  const EVERYTHING = {
    creature: [carp, eel], crop: ['30215'], furniture: [chair], neighbor: ['manna'], islet: ['heartsea'], chest: ['glasswater'],
  };

  it('go to the account when there is only one, and what the player kept up himself is whole', async () => {
    keep(OLD);
    await (await start()).loadMarks();
    expect(ids(ANNA)).toEqual(EVERYTHING);
    expect(marksHost.of(ANNA).whole).toEqual({ creature: true, crop: true, furniture: false, neighbor: false, islet: false, chest: false });
  });

  it('are not whole when a note says that they began with what a task saw', async () => {
    keep({ ...OLD, 'maapetit-creature-from-bag-v1': 1 });
    await (await start()).loadMarks();
    expect(marksHost.of(ANNA).whole).toMatchObject({ creature: false, crop: true });
  });

  it('go to each of several accounts, and nobody takes them for all that it has', async () => {
    marksHost.accounts = [ANNA, BEN];
    keep(OLD);
    await (await start()).loadMarks();
    expect([ids(ANNA), ids(BEN)]).toEqual([EVERYTHING, EVERYTHING]);
    expect(Object.values({ ...marksHost.of(ANNA).whole, ...marksHost.of(BEN).whole })).not.toContain(true);
  });

  it('come on top of what the account has by then, and are there before anybody looks', async () => {
    keep(OLD);
    marksHost.mark('furniture', [stool]);
    const { saveMarks: save } = await start();
    const { added, of } = await save(null, seen(furnitureCatalog, chair));
    expect([added, [...of(furnitureCatalog).marked].sort()]).toEqual([0, [chair, stool].sort()]);
  });

  it('are given once: what the player unmarks stays unmarked, and the lists stay for an earlier version', async () => {
    keep(OLD);
    await (await start()).loadMarks();
    marksHost.mark('furniture', []);
    local.set('maapetit-furniture-owned-v1', JSON.stringify([chair, stool]));
    await (await start()).loadMarks();
    expect(furniture()).toEqual([]);
    expect(JSON.parse(local.get('maapetit-creature-owned-v1')!)).toEqual([carp, eel]);
  });

  it('are still waiting for an account whose record could not be written, and for nobody else', async () => {
    marksHost.accounts = [ANNA, BEN];
    keep(OLD);
    const change = marksHost.change;
    marksHost.change = async (account, changes) => {
      if (account === BEN) throw new Error('disk full');
      return change(account, changes);
    };
    await (await start()).loadMarks();
    marksHost.change = change;
    marksHost.mark('furniture', [], { account: ANNA });
    marksHost.accounts = [ANNA, BEN, 'CN:500000003']; // known only since then, so they are not its own
    await (await start()).loadMarks();
    expect([furniture(ANNA), ids(BEN), ids('CN:500000003')]).toEqual([[], EVERYTHING, {}]);
  });

  it('may be broken, or hold what is no id: the rest is there', async () => {
    local.set('maapetit-creature-owned-v1', '{bad');
    keep({ 'maapetit-crop-owned-v1': { 30215: true }, 'maapetit-furniture-owned-v1': [chair, null, { id: 1 }, '', 'x'.repeat(65)] });
    await (await start()).loadMarks();
    expect(ids(ANNA)).toEqual({ furniture: [chair] });
  });

  it('change nothing where there are none, and one that an earlier version makes later is still taken', async () => {
    await (await start()).loadMarks();
    expect(marksHost.asked).toEqual([]);
    keep(OLD);
    await (await start()).loadMarks();
    expect(ids(ANNA)).toEqual(EVERYTHING);
  });
});

it('says what the account in use has marked, and not what another one has that the pages show', async () => {
  // 「同步万象收藏」 skips the pages of the album whose counts are the same: those of the player who is in the game
  Object.assign(marksHost, { active: ANNA, accounts: [ANNA, BEN] });
  marksHost.mark('creature', [carp], { account: ANNA });
  marksHost.mark('creature', [carp, eel], { account: BEN });
  await loadMarks();
  expect([...marked(creatureHandbook)!]).toEqual([carp]);
  showAccount(BEN);
  await loadMarks();
  expect([useMarksStore.getState().record?.accountKey, marked(creatureHandbook)]).toEqual([BEN, null]);
  showAccount(null);
  await loadMarks();
  expect([...marked(creatureHandbook)!]).toEqual([carp]);
});
