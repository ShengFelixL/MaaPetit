/** 友邻记录里的送礼偏好：解锁了几条、这一条解锁了没有 */
import type { FoundGifts, GiftKey, NeighborRecordView, NeighborsFound } from './neighborRecord';
import type { Gift, neighbors } from '@/catalog/handbookNeighbors';
import { GIFT_REACTIONS, type GiftReaction } from '@/catalog/neighborGifts';

type Neighbor = (typeof neighbors)[number];

/** 这一条在记录里怎么认 */
export const giftKey = ({ name, itemId }: Pick<Gift, 'name' | 'itemId'>): GiftKey => (itemId === undefined ? `#${name}` : `${itemId}`);

/** 这一条已经解锁、还没解锁，或者没记过 */
export type FoundState = 'found' | 'locked' | 'unknown';

export function foundState(found: FoundGifts | undefined, reaction: GiftReaction, gift: Pick<Gift, 'name' | 'itemId'>): FoundState {
  const known: boolean | undefined = found?.[reaction]?.[giftKey(gift)];
  return known === undefined ? 'unknown' : known ? 'found' : 'locked';
}

/** 点一下改成什么：没记过 → 已解锁 → 未解锁 → 没记过，点错了再点就能回去 */
export const NEXT_FOUND: Readonly<Record<FoundState, boolean | null>> = { unknown: true, found: false, locked: null };

/** 解锁过喜好的、已经入住的，和扫描时看到还没入住的（也读了喜好），肯定已经结识。只点过「还没入住」的说不准 */
export const metByRecord = (found: NeighborsFound, settled: Readonly<Record<string, boolean>>): string[] => [
  ...Object.keys(found).filter((id) => id in settled || Object.values(found[id]).some((gifts) => Object.values(gifts).includes(true))),
  ...Object.keys(settled).filter((id) => settled[id] && !(id in found)),
];

/**
 * 标了已结识的里面，哪些是这个账号的友邻。标记不分账号，所以知道有几个账号（`several`）时，扫描过喜好的只看它自己的记录：
 * 扫描会看到它的每一位友邻，没看到的是别的账号结识的
 */
export function ownNeighbors<T extends { id: string }>(marked: readonly T[], { found, settled, sent }: Pick<NeighborRecordView, 'found' | 'settled' | 'sent'>, several: boolean): readonly T[] {
  // 既有喜好又知道已经入住的，是扫描读到的
  if (!several || !Object.keys(found).some((id) => settled[id])) return marked;
  return marked.filter(({ id }) => id in found || id in settled || id in sent);
}

/** 这一天有几件礼物是在别人店里买的 */
export const giftsBought = (sent: NeighborRecordView['sent'], day: string): number =>
  Object.values(sent).filter((gift) => gift.bought && gift.day === day).length;

/** 解锁了几条、一共几条；这位友邻没有记录时是 null，不能说成一条都没解锁 */
export function foundCount(neighbor: Neighbor, found: FoundGifts | undefined): { count: number; total: number } | null {
  if (!found) return null;
  const states = GIFT_REACTIONS.flatMap((reaction) => neighbor.gifts[reaction].map((gift) => foundState(found, reaction, gift)));
  return { count: states.filter((state) => state === 'found').length, total: states.length };
}
