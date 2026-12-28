/** 家具「自动制作」的队列，留在这台设备上；做好的由 `flows/craftQueue.ts` 减掉 */
import { create } from 'zustand';
import {
  atLeastCrafts,
  CRAFT_QUEUE_KEY,
  MAX_CRAFT_KINDS,
  moveCraft,
  sanitizeCraftQueue,
  sanitizeUnsettledCraft,
  setCraftCount,
  takeCrafted,
  type CraftEntry,
  type CraftLine,
  type UnsettledCraft,
} from './craftQueue';
import { createDeviceRecord, createWorkingCopy } from '@/records/device';

/** 每样改动都马上照着用；没存到这台设备上时玩家会看到提示，关掉以后就没有了 */
interface CraftQueueStore {
  entries: readonly CraftEntry[];
  /** 交给宿主以后还没有收尾的那次制作 */
  unsettled: UnsettledCraft | null;
  /** 记下刚交给宿主的这一次，减过几件从零算起；换掉还没收尾的 */
  begin: (session: string, run: string) => void;
  /** 这一次收尾了，以后不再减；现在记着的不是它时不动 */
  finish: (session: string) => void;
  /** 每种至少排这么多件：不到的补足，没有的加在最后，满了就加不进；够了的不动，所以再叫一次什么也不变 */
  atLeast: (wanted: readonly CraftEntry[]) => void;
  move: (id: string, offset: -1 | 1) => void;
  setCount: (id: string, count: number) => void;
  /** 这次制作到现在一共做好了这些：还没减过的从队列里减掉 */
  take: (session: string, lines: readonly Pick<CraftLine, 'id' | 'made'>[]) => void;
  remove: (id: string) => void;
  /** 清空页面上看到的，返回放回去的办法：这期间新加的排在后面 */
  clear: () => () => void;
}

/**
 * 队列，和这一次已经从里面减了几件。做好一件时两样一起变，所以一起存：分两次存，只存下一半时，刷新以后不是少减一件，
 * 就是多减一件。
 */
type SavedQueue = Pick<CraftQueueStore, 'entries' | 'unsettled'>;

const saved = createDeviceRecord<SavedQueue>(CRAFT_QUEUE_KEY, {
  read: (stored) => {
    const { entries, unsettled } = Object(stored) as Partial<Record<keyof SavedQueue, unknown>>;
    return { entries: sanitizeCraftQueue(entries), unsettled: sanitizeUnsettledCraft(unsettled) };
  },
});

export const useCraftQueueStore = create<CraftQueueStore>((set, get) => {
  const queue = createWorkingCopy(saved, (now) => set(now));
  const edit = (change: (entries: readonly CraftEntry[]) => readonly CraftEntry[]) => queue.change((now) => ({ ...now, entries: change(now.entries) }));
  return {
    ...queue.read(),
    begin: (session, run) => queue.change((now) => ({ ...now, unsettled: { session, run, taken: {} } })),
    finish: (session) => queue.change((now) => (now.unsettled?.session === session ? { ...now, unsettled: null } : now)),
    atLeast: (wanted) => edit((entries) => atLeastCrafts(entries, wanted)),
    move: (id, offset) => edit((entries) => moveCraft(entries, id, offset)),
    setCount: (id, count) => edit((entries) => setCraftCount(entries, id, count)),
    take: (session, lines) => queue.change((now) => {
      const { entries, unsettled } = now;
      if (unsettled?.session !== session) return now; // 别的页面已经收尾了
      const taken = (id: string) => unsettled.taken[id] ?? 0;
      const more = lines.filter(({ id, made }) => made > taken(id));
      if (!more.length) return now;
      return {
        entries: more.reduce((left, { id, made }) => takeCrafted(left, id, made - taken(id)), [...entries]),
        unsettled: { ...unsettled, taken: { ...unsettled.taken, ...Object.fromEntries(more.map(({ id, made }) => [id, made])) } },
      };
    }),
    remove: (id) => edit((entries) => entries.filter((entry) => entry.id !== id)),
    clear: () => {
      const removed = get().entries;
      const others = (entries: readonly CraftEntry[]) => entries.filter(({ id }) => !removed.some((entry) => entry.id === id));
      edit(others);
      return () => edit((entries) => [...removed, ...others(entries)].slice(0, MAX_CRAFT_KINDS));
    },
  };
});
