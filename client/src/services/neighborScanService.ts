/** 「扫描喜好」：在游戏星湾的资料页读出每位友邻解锁了哪些送礼偏好，存进扫描时登录的账号 */
import { create } from 'zustand';
import i18n from '@/i18n';
import { useNeighborRecord } from '@/stores/neighborRecordStore';
import { loggers } from '@/utils/logger';
import type { GiftReaction } from '@/utils/neighborGifts';
import { fetchNeighborRecord, updateNeighborRecord, type GiftKey, type NeighborsFound } from './neighborRecordService';
import { createScanRun, type ScanProgress, type ScanReport } from './scanRun';

interface NeighborReport extends ScanReport {
  /** 账号是不是游戏里的 UID 说的；没读到 UID 时当作客户端当前的账号 */
  account_certain?: boolean;
  /** 读到的友邻；认不准的喜好不在里面，记录里保持原样 */
  results?: NeighborsFound | null;
  /** 看得出入住了没有的 */
  settled?: Readonly<Record<string, boolean>> | null;
}

export const useNeighborScan = create<ScanProgress>(() => ({ busy: false, stopping: false, lines: [] }));

/** 有没有记录里已解锁、游戏里却没解锁的。解锁过的不会变回去，有就多半不是同一个账号 */
const contradicts = (results: NeighborsFound, record: NeighborsFound): boolean =>
  Object.entries(results).some(([id, kinds]) => Object.entries(kinds).some(([reaction, gifts]) =>
    Object.entries(gifts).some(([gift, found]) => !found && record[id]?.[reaction as GiftReaction]?.[gift as GiftKey] === true)));

async function keepFound({ account, account_certain: certain, results, settled }: NeighborReport): Promise<void> {
  if (!account || !results) throw new Error(i18n.t('neighborScan.invalid'));
  const notSaved = (error: unknown): never => {
    loggers.app.warn('保存扫描到的喜好失败:', error);
    throw new Error(i18n.t('neighborScan.saveFailed'));
  };
  if (!certain && contradicts(results, (await fetchNeighborRecord().catch(notSaved)).found)) {
    throw new Error(i18n.t('neighborScan.mismatch'));
  }
  const saved = await updateNeighborRecord(account, { found: results, ...(settled ? { settled } : {}) }).catch(notSaved);
  await useNeighborRecord.getState().load(saved.account_key);
  // 不看页面上的记录：记录一变它自己也会重读，这时可能还是之前的账号
  const shown = await fetchNeighborRecord().catch(() => null);
  if (shown && shown.account_key !== saved.account_key) scan.addLine(i18n.t('neighborScan.otherAccount'));
}

const scan = createScanRun<NeighborReport>({
  instanceId: 'maapetit-neighbor-scan',
  taskName: 'neighbor_scan',
  entry: 'MaaPetit_NeighborScan',
  report: 'neighbor-scan',
  texts: 'neighborScan',
  state: { get: useNeighborScan.getState, set: useNeighborScan.setState },
  hasResults: ({ results }) => Object.keys(results ?? {}).length > 0,
  keep: keepFound,
});

export const startNeighborScan = (): Promise<void> => scan.start();
export const stopNeighborScan = scan.stop;
