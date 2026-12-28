/**
 * Runs of 「自动制作」 and the pages that watch them. The host works on a run whether or not the page that
 * started it is still there. A page here is the store and the service loaded anew over the same browser
 * storage, so a reload is a new page and a second tab is one more.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LivingCatalog } from '@/catalog/livingCatalog';

type Task = Parameters<typeof import('@/runs/workbenchTask').runWorkbenchTask>[0];
type Queue = ReturnType<typeof import('@/records/craftQueue/craftQueueStore').useCraftQueueStore.getState>;
interface Line { id: string; name: string; count: number; made: number; state: string; lacking: Record<string, number> }

/** The computer the game runs on: one run at a time, and one report file for all of them. */
const host = vi.hoisted(() => ({
  reachable: true,
  /** Whether the report file can be read. */
  readable: true,
  /** What it works on, by the id it gave the run. */
  run: null as string | null,
  /** Whether its agent gets as far as writing a report. */
  writes: true,
  /** The orders of every run it was given. */
  starts: [] as Record<string, number>[],
  report: null as { session: string; status: string; lines: string[]; account: string | null; queue: Line[] } | null,
  /** Who is logged in to the game, as far as the agent can tell, and the client's current account. */
  account: null as string | null,
  current: null as string | null,
  /** The runs it was told to stop. */
  stopped: [] as string[],
  /** Tells the page that started the run what became of it. */
  tell: (() => undefined) as (outcome: 'ended' | 'aborted' | 'reloaded') => void,
}));

vi.mock('@/utils/paths', () => ({ isTauri: () => false }));
vi.mock('@/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/utils/backendApi', () => ({
  apiGet: async (path: string) => {
    if (!host.reachable || !host.readable) throw new Error('no answer');
    const session = /^\/scan-report\?report=craft-queue&session=(\w+)$/.exec(path)?.[1];
    return host.report && session === host.report.session ? structuredClone(host.report) : null;
  },
}));
vi.mock('../src/records/inventory/backpackStore', () => ({
  fetchBackpack: async () => {
    if (!host.reachable) throw new Error('no answer');
    return { selected_key: host.current ?? 'default', active_key: host.current, sections: {}, ingredients: null };
  },
}));
vi.mock('../src/services/maaService', () => ({
  maaService: {
    getAllStates: async () => (host.reachable
      ? { instances: host.run ? { 'maapetit-craft-queue': { isRunning: true, activeRun: { id: host.run } } } : {} }
      : null),
    stopTask: async (_instance: string, run: string) => { host.stopped.push(run); },
  },
}));
vi.mock('../src/runs/workbenchTask', () => ({
  /** Like the real one, as far as the page can tell. */
  runWorkbenchTask: async (task: Task) => {
    if (host.run) return task.onError!('busy', false);
    host.run = `run-${host.starts.length + 1}`;
    task.onSubmit!(host.run);
    const { session, queue } = task.params as { session: string; queue: { id: string; name: string; count: number }[] };
    host.starts.push(Object.fromEntries(queue.map(({ id, count }) => [id, count])));
    const lines = queue.map((order) => ({ ...order, made: 0, state: 'waiting', lacking: {} }));
    host.report = host.writes ? { session, status: 'running', lines: ['looking'], account: host.account, queue: lines } : null;
    const polling = setInterval(() => void task.poll!(), POLL_MS);
    task.signal.addEventListener('abort', () => { host.stopped.push(host.run!); });
    const outcome = await new Promise<Parameters<typeof host.tell>[0]>((resolve) => { host.tell = resolve; });
    clearInterval(polling);
    if (outcome === 'reloaded') return new Promise(() => undefined);
    if (outcome === 'aborted') task.onError!('stopped', true);
    else if (host.report?.status === 'succeeded') await task.onSuccess!();
    else task.onError!(await task.failureDetail!(), false);
    await task.poll!();
  },
}));

const POLL_MS = 750;
const ANNA = 'CN:500000001';
const BEN = 'CN:500000002';
const CHAIR = '1';
const BED = '2';
const PIECES = [{ id: 1, name: '灿烂月亮椅', craft: { 5: 10 } }, { id: 2, name: '野风床', craft: { 6: 4 } }];
const catalog = {
  id: 'furniture', items: PIECES, ids: new Set([CHAIR, BED]), byId: new Map(PIECES.map((piece) => [String(piece.id), piece])),
} as unknown as LivingCatalog;

const stored = new Map<string, string>();
/** How many more times the browser saves something before its storage is full. */
let room = Infinity;
let windows: EventTarget[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(host, { reachable: true, readable: true, writes: true, run: null, starts: [], report: null, stopped: [] });
  Object.assign(host, { account: ANNA, current: ANNA });
  stored.clear();
  room = Infinity;
  windows = [];
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (room <= 0) throw new Error('full');
      room -= 1;
      stored.set(key, value);
      // A browser tells only the other pages; the one that wrote reads back what it has.
      queueMicrotask(() => windows.forEach((page) => page.dispatchEvent(Object.assign(new Event('storage'), { key }))));
    },
  });
});
afterEach(async () => {
  // No page may still wait for a run when the next test begins.
  Object.assign(host, { reachable: true, run: null });
  await wait();
  await wait();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Opens the furniture page in a tab of the same browser, which goes on with a run that was not settled. */
async function open() {
  vi.resetModules();
  const page = new EventTarget();
  windows.push(page);
  vi.stubGlobal('window', page);
  const { useCraftQueueStore } = await import('@/records/craftQueue/craftQueueStore');
  const { resumeCraftQueue, startCraftQueue, stopCraftQueue, useCraftRun } = await import('@/flows/craftQueue');
  void resumeCraftQueue(catalog);
  await wait(0);
  return {
    change: (update: (queue: Queue) => void) => update(useCraftQueueStore.getState()),
    add: (id: string, count: number) => useCraftQueueStore.getState().atLeast([{ id, count }]),
    queue: () => Object.fromEntries(useCraftQueueStore.getState().entries.map(({ id, count }) => [id, count])),
    run: () => {
      const { busy, lines, progress } = useCraftRun.getState();
      return { busy, last: lines.at(-1), made: Object.fromEntries(progress.map(({ id, made, state }) => [id, [made, state]])) };
    },
    /** Whether it says that nothing was marked because of the account. */
    otherAccount: () => useCraftRun.getState().otherAccount,
    stop: stopCraftQueue,
    /** Presses 开始制作. */
    start: async () => {
      void startCraftQueue(catalog);
      await wait();
    },
  };
}

/** Time for the pages to look at the host once more. The service loads parts of itself when it needs them. */
async function wait(ms = POLL_MS): Promise<void> {
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(ms);
  await vi.dynamicImportSettled();
}

/** The agent has made this many of a piece so far; the pages read it at their next look. */
async function crafts(id: string, made: number): Promise<void> {
  const line = host.report!.queue.find((order) => order.id === id)!;
  Object.assign(line, { made, state: made === line.count ? 'done' : 'working' });
  host.report!.lines.push(`made ${made} of ${id}`);
  await wait();
}

/** The run is over, with this in the report. */
async function ends(status: string): Promise<void> {
  Object.assign(host.report!, { status, lines: [...host.report!.lines, status] });
  host.run = null;
  host.tell('ended');
  await wait();
}

/** The run is cut off: the report stays as it was, whatever the agent did last. */
async function breaksOff(): Promise<void> {
  host.run = null;
  host.tell('ended');
  await wait();
}

/** The page that started the run goes away, as when a phone was locked, and the furniture page is opened again. */
async function reload() {
  host.tell('reloaded');
  windows = [];
  return open();
}

it('a reload in the middle of a run goes on with it, and starts no other', async () => {
  const before = await open();
  before.add(CHAIR, 5);
  await before.start();
  await crafts(CHAIR, 2);
  expect(before.queue()).toEqual({ [CHAIR]: 3 });
  const page = await reload();
  await wait();
  expect(page.run()).toEqual({ busy: true, last: 'made 2 of 1', made: { [CHAIR]: [2, 'working'] } });
  await page.start();
  await crafts(CHAIR, 4);
  expect(page.queue()).toEqual({ [CHAIR]: 1 });
  await crafts(CHAIR, 5);
  await ends('succeeded');
  expect(page.run()).toEqual({ busy: false, last: 'succeeded', made: { [CHAIR]: [5, 'done'] } });
  expect(page.queue()).toEqual({});
  await page.start();
  expect(host.starts).toEqual([{ [CHAIR]: 5 }]);
});

it('what was made while no page was there comes off once the page is back', async () => {
  const before = await open();
  before.add(CHAIR, 5);
  before.add(BED, 1);
  await before.start();
  await crafts(CHAIR, 1);
  host.tell('reloaded');
  await crafts(CHAIR, 5);
  await ends('failed');
  const page = await reload();
  expect(page.queue()).toEqual({ [BED]: 1 });
  expect(page.run()).toMatchObject({ busy: false, last: 'failed' });
  await page.start(); // only the rest
  expect(host.starts).toEqual([{ [CHAIR]: 5, [BED]: 1 }, { [BED]: 1 }]);
  await crafts(BED, 1);
  await ends('succeeded');
  expect((await reload()).queue()).toEqual({}); // and nothing comes off twice
});

it('a run can be stopped after a reload', async () => {
  const before = await open();
  before.add(CHAIR, 5);
  await before.start();
  await crafts(CHAIR, 2);
  const page = await reload();
  page.stop();
  await wait();
  await wait();
  expect(host.stopped).toEqual(['run-1']); // told once, however long it takes
  expect(page.run().busy).toBe(true);
  await ends('stopped');
  expect(page.run()).toMatchObject({ busy: false, last: 'craftQueue.stopped' });
  expect(page.queue()).toEqual({ [CHAIR]: 3 });
});

it('two tabs that watch the same run take off every piece once', async () => {
  const first = await open();
  first.add(CHAIR, 5);
  const idle = await open();
  const eager = await open();
  await first.start();
  await eager.start(); // nothing is made yet, and it finds the run instead of asking for another one
  const late = await open();
  const tabs = [first, idle, eager, late];
  await crafts(CHAIR, 2);
  expect(tabs.map((tab) => tab.queue())).toEqual(Array(4).fill({ [CHAIR]: 3 }));
  expect(tabs.map((tab) => tab.run().busy)).toEqual([true, false, true, true]);
  expect(eager.run().last).toBe('made 2 of 1');
  await crafts(CHAIR, 5);
  await ends('succeeded');
  await wait();
  expect(tabs.map((tab) => tab.queue())).toEqual(Array(4).fill({}));
  expect(tabs.map((tab) => tab.run().busy)).toEqual(Array(4).fill(false));
  expect(host.starts).toHaveLength(1);
});

it('waits while the host cannot be asked, and takes nothing off that it cannot read', async () => {
  const before = await open();
  before.add(CHAIR, 5);
  await before.start();
  host.reachable = false;
  const page = await reload();
  await crafts(CHAIR, 5);
  expect(page.run().busy).toBe(true);
  expect(page.queue()).toEqual({ [CHAIR]: 5 });
  host.reachable = true;
  await ends('succeeded');
  expect(page.run()).toMatchObject({ busy: false, last: 'succeeded' });
  expect(page.queue()).toEqual({});
});

it('a stop the page did not wait for is settled before the next start', async () => {
  const page = await open();
  page.add(CHAIR, 5);
  await page.start();
  await crafts(CHAIR, 1);
  page.stop();
  host.tell('aborted'); // the agent is still at it when the page gives up waiting
  await wait();
  expect(page.run()).toEqual({ busy: false, last: 'craftQueue.stopped', made: { [CHAIR]: [1, 'unknown'] } });
  await page.start();
  expect(page.run().busy).toBe(true);
  await crafts(CHAIR, 2);
  await ends('stopped');
  expect(page.queue()).toEqual({ [CHAIR]: 3 });
  await page.start();
  expect(host.starts).toEqual([{ [CHAIR]: 5 }, { [CHAIR]: 3 }]);
});

it('does not know what became of the piece an agent was at when it died', async () => {
  const page = await open();
  page.add(CHAIR, 5);
  page.add(BED, 1);
  await page.start();
  await crafts(CHAIR, 2);
  await breaksOff();
  expect(page.run()).toEqual({ busy: false, last: 'craftQueue.failed', made: { [CHAIR]: [2, 'unknown'], [BED]: [0, 'waiting'] } });
  expect(page.queue()).toEqual({ [CHAIR]: 3, [BED]: 1 });
  await page.start(); // the player has seen it, and it is their decision
  expect(host.starts[1]).toEqual({ [CHAIR]: 3, [BED]: 1 });
});

it.each([false, true])('keeps what the agent could not tell when the game was closed in the middle of a round (page reloaded: %s)', async (reloaded) => {
  let page = await open();
  page.add(CHAIR, 5);
  await page.start();
  await crafts(CHAIR, 2);
  if (reloaded) page = await reload();
  host.report!.queue[0].state = 'unknown'; // 确认制作 was pressed, and no result was seen
  await ends('failed');
  expect(page.run()).toEqual({ busy: false, last: 'failed', made: { [CHAIR]: [2, 'unknown'] } });
  expect(page.queue()).toEqual({ [CHAIR]: 3 });
  await page.start();
  expect(host.starts).toEqual([{ [CHAIR]: 5 }, { [CHAIR]: 3 }]);
});

it('settles what it can when the client was closed in the middle of a run', async () => {
  const before = await open();
  before.add(CHAIR, 5);
  await before.start();
  host.tell('reloaded');
  await crafts(CHAIR, 2);
  host.run = null;
  const page = await reload();
  expect(page.run()).toEqual({ busy: false, last: 'craftQueue.failed', made: { [CHAIR]: [2, 'unknown'] } });
  expect(page.queue()).toEqual({ [CHAIR]: 3 });
  await page.start();
  expect(host.starts).toEqual([{ [CHAIR]: 5 }, { [CHAIR]: 3 }]);
});

it('says that a run failed when the agent never wrote a word', async () => {
  const page = await open();
  page.add(CHAIR, 5);
  host.writes = false;
  await page.start();
  await breaksOff();
  expect(page.run()).toEqual({ busy: false, last: 'craftQueue.failed', made: {} });
  expect(page.queue()).toEqual({ [CHAIR]: 5 });
});

it('says when the report of the last run is gone, and starts only when asked again', async () => {
  const before = await open();
  before.add(CHAIR, 5);
  await before.start();
  await crafts(CHAIR, 2);
  host.tell('reloaded');
  host.run = null;
  host.report!.session = 'f'.repeat(32); // another browser has had a run since
  const page = await reload();
  expect(page.run()).toMatchObject({ busy: false, last: 'craftQueue.lost' });
  expect(page.queue()).toEqual({ [CHAIR]: 3 });
  await page.start();
  expect(host.starts).toEqual([{ [CHAIR]: 5 }, { [CHAIR]: 3 }]);
});

it('says so when the last report cannot be read, even if the page watched the run from its start', async () => {
  const page = await open();
  page.add(CHAIR, 5);
  await page.start();
  await crafts(CHAIR, 2);
  host.readable = false;
  await crafts(CHAIR, 4);
  await ends('succeeded');
  expect(page.run()).toMatchObject({ busy: false, last: 'craftQueue.lost' });
  expect(page.queue()).toEqual({ [CHAIR]: 3 });
  host.readable = true;
  await page.start();
  expect(host.starts).toEqual([{ [CHAIR]: 5 }, { [CHAIR]: 3 }]);
});

it('takes the run of another browser neither for its own nor for one to stop', async () => {
  const before = await open();
  before.add(CHAIR, 5);
  await before.start();
  host.tell('reloaded');
  host.run = 'run-of-a-phone';
  host.report!.session = 'f'.repeat(32);
  const page = await reload();
  expect(page.run()).toMatchObject({ busy: false, last: 'craftQueue.lost' });
  await page.start();
  expect(page.run()).toMatchObject({ busy: false, last: 'busy' });
  expect(host.starts).toHaveLength(1);
});

it('a change in a second tab does not bring back what the first one has made', async () => {
  const first = await open();
  first.add(CHAIR, 5);
  const second = await open();
  await first.start();
  await crafts(CHAIR, 5);
  await ends('succeeded');
  expect(second.queue()).toEqual({});
  second.add(BED, 1);
  await wait();
  expect([first.queue(), second.queue()]).toEqual([{ [BED]: 1 }, { [BED]: 1 }]);
  expect(JSON.parse(stored.get('maapetit-craft-queue-v1')!)).toEqual({ entries: [{ id: BED, count: 1 }], unsettled: null });
});

// How many are left and how many were taken off change together. With one of the two saved and the other not, a piece is made again or left out.
it.each([0, 1])('takes a piece off once when only %s more writes are saved before the page is reloaded', async (writes) => {
  const before = await open();
  before.add(CHAIR, 3);
  await before.start();
  room = writes;
  await crafts(CHAIR, 1);
  expect(before.queue()).toEqual({ [CHAIR]: 2 });
  room = Infinity;
  const page = await reload();
  await wait();
  expect(page.queue()).toEqual({ [CHAIR]: 2 });
});

it('goes on with a queue that could not be saved, and saves all of it as soon as that is possible', async () => {
  const page = await open();
  room = 0;
  page.add(CHAIR, 5);
  page.add(BED, 1);
  expect(page.queue()).toEqual({ [CHAIR]: 5, [BED]: 1 });
  room = Infinity;
  page.add(BED, 2);
  expect((await reload()).queue()).toEqual({ [CHAIR]: 5, [BED]: 2 });
});

const made: (queue: Queue) => void = ({ take }) => take('s', [{ id: CHAIR, made: 1 }]);
it.each<[string, string, (queue: Queue) => void, (queue: Queue) => void, Record<string, number>]>([
  ['adds a piece', 'wants more of another', ({ atLeast }) => atLeast([{ id: BED, count: 1 }]), ({ atLeast }) => atLeast([{ id: CHAIR, count: 7 }]), { [CHAIR]: 7, [BED]: 1 }],
  ['adds a piece', 'empties the queue', ({ atLeast }) => atLeast([{ id: BED, count: 1 }]), ({ clear }) => clear(), { [BED]: 1 }],
  ['adds a piece', 'empties the queue and takes that back', ({ atLeast }) => atLeast([{ id: BED, count: 1 }]), ({ clear }) => clear()(), { [CHAIR]: 5, [BED]: 1 }],
  ['wants more of a piece', 'takes off what was made of it', ({ atLeast }) => atLeast([{ id: CHAIR, count: 7 }]), made, { [CHAIR]: 6 }],
  ['takes off what was made', 'does so, too', made, made, { [CHAIR]: 4 }],
])('keeps both changes when one tab %s and another %s before it has heard of that', async (_one, _other, one, other, both) => {
  const first = await open();
  first.add(CHAIR, 5);
  host.run = 'r';
  first.change(({ begin }) => begin('s', 'r'));
  const second = await open();
  windows = [];
  first.change(one);
  second.change(other);
  expect((await reload()).queue()).toEqual(both);
});

// The marks of the handbook are not kept per account.
it.each([
  ['the account the client has open', ANNA, ANNA, true],
  ['a client that knows no current account', BEN, null, true],
  ['another account', BEN, ANNA, false],
  ['an account nobody could make out', null, ANNA, false],
  ['an account nobody could make out, in a client without a current one', null, null, false],
])('marks as collected what was made for %s: %s in the game, %s in the client', async (_, account, current, marked) => {
  Object.assign(host, { account, current });
  const page = await open();
  page.add(CHAIR, 1);
  await page.start();
  await crafts(CHAIR, 1);
  await ends('succeeded');
  expect(JSON.parse(stored.get('maapetit-furniture-owned-v1') ?? '[]')).toEqual(marked ? [CHAIR] : []);
  expect(page.otherAccount()).toBe(!marked);
  expect(page.queue()).toEqual({}); // it was made all the same
  await page.start();
});
