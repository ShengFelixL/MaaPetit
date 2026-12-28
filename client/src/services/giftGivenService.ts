/**
 * 「送了这个」和「已送过」：记下今天送了谁。送的是推荐的那件时，还要从背包减掉（自己做的减材料），确定能发现的喜好记成已解锁。
 *
 * 减掉和记下的都由宿主和这次送礼写在一起（`neighbors.rs`），所以重开客户端、换一台设备、换过账号，撤销时都改得回去。
 */
import { useNeighborRecord } from '@/stores/neighborRecordStore';
import type { GiftChoice } from '@/utils/giftPlan';
import { loadBagShelves } from './bagService';
import type { GivenGift } from './neighborRecordService';

async function note(neighbor: string, given: GivenGift | null): Promise<void> {
  if (await useNeighborRecord.getState().change({ sent: { [neighbor]: given } })) await loadBagShelves();
}

/** `gift` 是送出的推荐，送了别的时为 null：只记今天送过。`uses` 是背包里用掉的，编号 → 几件 */
export function markGiven(neighbor: string, day: string, gift: GiftChoice | null, uses: ReadonlyMap<string, number>): Promise<void> {
  return note(neighbor, {
    day,
    gift: gift?.id ?? null,
    // 不一定的不记成已解锁，等扫描或手动改
    ...(gift?.fresh && !gift.doubtful ? { learned: { kind: gift.match.reaction, key: gift.match.key } } : {}),
    ...(gift?.source === 'shop' ? { bought: true } : {}),
    ...(uses.size ? { uses: Object.fromEntries(uses) } : {}),
  });
}

export const undoGiven = (neighbor: string): Promise<void> => note(neighbor, null);
