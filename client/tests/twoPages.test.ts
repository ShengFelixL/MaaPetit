/**
 * Two pages of one browser have both seen what was kept, and neither has heard of the other yet. Each changes something, and both changes
 * are kept: a change says what to make of what is saved at that moment (`records/device/deviceRecord.ts`). A page that saves what it has
 * instead writes the old state over the other's change, and nobody notices.
 *
 * Something new kept on this device has a line here as well. What the host keeps, it puts together entry by entry itself.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, text: string) => void kept.set(key, text),
    removeItem: (key: string) => void kept.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

/** A page of its own, opened now: it has read what there is */
async function open() {
  vi.resetModules();
  vi.stubGlobal('window', new EventTarget());
  const [plans, queue, options, corrections, albumMarks] = await Promise.all([
    import('@/records/cookingPlan/cookingAutoCookPlanStore'), import('@/records/craftQueue/craftQueueStore'), import('@/records/giftPlan/giftPlanOptionsStore'),
    import('@/records/album/albumCorrectionsStore'), import('@/records/album/albumMarksStore'),
  ]);
  return {
    ...options, ...corrections, ...albumMarks,
    crafts: queue.useCraftQueueStore.getState(), cook: plans.useAutoCookPlanStore.getState(), explore: plans.useExplorePlanStore.getState(),
  };
}
type Page = Awaited<ReturnType<typeof open>>;
type Change = (page: Page) => unknown;

const [CHAIR, BED, LAMP] = ['1142', '1836', '1128'];
const ME = 'CN:500000001';
const correction = (raw: string, label: string): Change => ({ rememberChoices }) =>
  rememberChoices({ fish: { count: 1, names: [raw] } }, [{ tab: 'fish', raw, index: 0, candidates: [label] }], new Map([[0, label]]));
const recipes = (saved: unknown) => (saved as { entries: { recipe: string; portions: number | 'skip' }[] }).entries.map(({ recipe, portions }) => [recipe, portions]);
const queued = { entries: [{ id: CHAIR, count: 2 }, { id: BED, count: 1 }], unsettled: null };
const planned = { entries: [{ recipe: '时鱼汤', portions: 5, materials: [] }, { recipe: '天然沙拉', portions: 2, materials: [] }] };

/** By key: what was kept, what one page and then the other does, and what of it has to be there in the end */
const CHANGES: Record<string, { says: string; kept?: unknown; one: Change; other: Change; both: (saved: never) => [saved: unknown, both: unknown] }[]> = {
  'maapetit-craft-queue-v1': [
    { says: 'one adds a piece, one sets another count', kept: queued, one: ({ crafts }) => crafts.atLeast([{ id: LAMP, count: 3 }]), other: ({ crafts }) => crafts.setCount(CHAIR, 5),
      both: ({ entries }: typeof queued) => [entries, [{ id: CHAIR, count: 5 }, { id: BED, count: 1 }, { id: LAMP, count: 3 }]] },
    { says: 'one takes a piece out, one moves it', kept: queued, one: ({ crafts }) => crafts.remove(BED), other: ({ crafts }) => crafts.move(BED, -1), both: ({ entries }: typeof queued) => [entries, [{ id: CHAIR, count: 2 }]] },
    // Emptied is what the player saw, and what comes back is what was taken out
    { says: 'one adds a piece, one empties the queue', kept: queued, one: ({ crafts }) => crafts.atLeast([{ id: LAMP, count: 1 }]), other: ({ crafts }) => crafts.clear(), both: ({ entries }: typeof queued) => [entries, [{ id: LAMP, count: 1 }]] },
    { says: 'one adds a piece, one empties the queue and takes that back', kept: queued, one: ({ crafts }) => crafts.atLeast([{ id: LAMP, count: 1 }]), other: ({ crafts }) => crafts.clear()(), both: ({ entries }: typeof queued) => [entries, [...queued.entries, { id: LAMP, count: 1 }]] },
    // What a run has made is taken off once, whoever reads its report, and off what the queue is by then
    { says: 'one adds to a piece, one takes off what was made of it', kept: { ...queued, unsettled: { session: 's', run: 'r', taken: {} } }, one: ({ crafts }) => crafts.atLeast([{ id: CHAIR, count: 4 }]), other: ({ crafts }) => crafts.take('s', [{ id: CHAIR, made: 1 }]),
      both: ({ entries }: typeof queued) => [entries[0], { id: CHAIR, count: 3 }] },
    { says: 'both take off what was made', kept: { ...queued, unsettled: { session: 's', run: 'r', taken: {} } }, one: ({ crafts }) => crafts.take('s', [{ id: CHAIR, made: 1 }]), other: ({ crafts }) => crafts.take('s', [{ id: CHAIR, made: 1 }]),
      both: ({ entries }: typeof queued) => [entries[0], { id: CHAIR, count: 1 }] },
  ],
  'maapetit-cooking-autocook-plan-v1': [
    { says: 'one adds a dish, one sets the portions of another', kept: planned, one: ({ cook }) => cook.atLeast([{ recipe: '菌菇汤', portions: 3 }]), other: ({ cook }) => cook.editEntries((entries) => entries.map((entry) => (entry.recipe === '时鱼汤' ? { ...entry, portions: 9 } : entry))),
      both: (saved) => [recipes(saved), [['时鱼汤', 9], ['天然沙拉', 2], ['菌菇汤', 3]]] },
    { says: 'one sets the quality, one what is kept back', kept: planned, one: ({ cook }) => cook.change({ maxQuality: 'purple' }), other: ({ cook }) => cook.editReserve((reserve) => ({ ...reserve, 41002: { keep: { 1: 4 } } })),
      both: ({ maxQuality, reserve }: { maxQuality: string; reserve: object }) => [[maxQuality, reserve], ['purple', { 41002: { keep: { 1: 4 } } }]] },
    { says: 'one adds a dish, one empties the plan', kept: planned, one: ({ cook }) => cook.atLeast([{ recipe: '菌菇汤' }]), other: ({ cook }) => cook.clear(), both: (saved) => [recipes(saved), [['菌菇汤', 5]]] },
  ],
  'maapetit-cooking-explore-plan-v1': [
    { says: 'each adds a dish', one: ({ explore }) => explore.atLeast([{ recipe: '时鱼汤' }]), other: ({ explore }) => explore.atLeast([{ recipe: '菌菇汤' }]), both: (saved) => [recipes(saved).map(([recipe]) => recipe), ['时鱼汤', '菌菇汤']] },
  ],
  'maapetit-gift-plan-v1': [
    { says: 'each sets another option', one: ({ giftPlanOptions }) => giftPlanOptions.change((now) => ({ ...now, goal: 'visits' })), other: ({ giftPlanOptions }) => giftPlanOptions.change((now) => ({ ...now, giveLast: false })),
      both: (saved) => [saved, { goal: 'visits', giveLast: false }] },
  ],
  'maapetit-album-corrections-v1': [
    { says: 'each remembers a name', one: correction('草鱼王', '草鱼'), other: correction('青鱼王', '青鱼'), both: (saved: { raw: string }[]) => [saved.map(({ raw }) => raw), ['草鱼王', '青鱼王']] },
  ],
  'maapetit-album-kept-v1': [
    { says: 'each spares a mark', one: ({ keepMarks }) => keepMarks([{ group: 'creature', ids: ['41002'], names: [] }], ME), other: ({ keepMarks }) => keepMarks([{ group: 'creature', ids: ['41006'], names: [] }], ME),
      both: (saved) => [saved, { [`creature ${ME}`]: ['41002', '41006'] }] },
  ],
};

describe.each(Object.keys(CHANGES))('two pages with %s', (key) => {
  it.each(CHANGES[key])('$says', async ({ kept: before, one, other, both }) => {
    if (before !== undefined) kept.set(key, JSON.stringify(before));
    const [first, second] = [await open(), await open()];
    vi.stubGlobal('window', new EventTarget()); // nobody tells them
    await one(first);
    await other(second);
    const [saved, wanted] = both(JSON.parse(kept.get(key)!) as never);
    expect(saved).toEqual(wanted);
  });
});

it('has a line for everything that is kept on this device', () => {
  const today = Object.keys(JSON.parse(readFileSync('../tests/fixtures/saved/today/browser.json', 'utf8')) as object);
  expect(today).toEqual(expect.arrayContaining(Object.keys(CHANGES)));
  expect(today.filter((key) => !(key in CHANGES)), 'say in CHANGES what two pages do with it').toEqual([]);
});
