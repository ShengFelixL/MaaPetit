/** 一个账号的友邻记录（`services/neighborRecordService`） */
import { create } from 'zustand';
import i18n from '@/i18n';
import { watchJournal } from '@/services/hostClient';
import { fetchNeighborRecord, updateNeighborRecord, type NeighborChanges, type NeighborRecordView, type NeighborsFound } from '@/services/neighborRecordService';
import { loggers } from '@/utils/logger';

interface NeighborRecordState {
  /** 记录是哪个账号的；还没读到时为 null，这时不能改 */
  accountKey: string | null;
  /** 能换着看的账号 */
  accounts: NeighborRecordView['accounts'];
  /** 用户选的账号；没选过时为 null，打开页面时看当前账号的 */
  chosenKey: string | null;
  found: NeighborsFound;
  settled: NeighborRecordView['settled'];
  sent: NeighborRecordView['sent'];
  /** 上一次没有读出来的原因；这时 found 是之前读到的，从没读到过就是空的 */
  error: string | null;
  /** 读一个账号的记录；不写时是用户选的，没选过就是当前账号 */
  load: (accountKey?: string | null) => Promise<void>;
  selectAccount: (accountKey: string) => Promise<void>;
  /** 存下修改，返回存下没有；没有存下时弹出提示 */
  change: (changes: NeighborChanges) => Promise<boolean>;
}

let watching = false;
/** 读和存按发出的先后编号，只用最后发出的那次的结果 */
let requests = 0;
/** 最近一次要看的账号，读到后是实际读到的 */
let viewing: string | null = null;

export const useNeighborRecord = create<NeighborRecordState>((set, get) => {
  const show = (request: number, { account_key: accountKey, accounts, found, settled, sent }: NeighborRecordView) => {
    if (request !== requests) return;
    viewing = accountKey;
    set({ accountKey, accounts, found, settled, sent, error: null });
  };
  return {
    accountKey: null,
    accounts: [],
    chosenKey: null,
    found: {},
    settled: {},
    sent: {},
    error: null,
    load: async (accountKey = get().chosenKey) => {
      const request = ++requests;
      viewing = accountKey;
      try {
        if (!watching) {
          // 记录变了，只重读正看着的账号：游戏里换了账号，开着的页面跟着换，刚点的就像没记上
          watchJournal('account-record-changed', () => void get().load(viewing));
          // 任务做完后，游戏里登录的可能是另一个账号了，那时只有 cuisine-record-changed 会来。用户选过账号的不换
          watchJournal('cuisine-record-changed', () => void get().load());
          watching = true;
        }
        show(request, await fetchNeighborRecord(accountKey));
      } catch (error) {
        loggers.app.warn('读取友邻记录失败:', error);
        if (request === requests) set({ error: error instanceof Error ? error.message : String(error) });
      }
    },
    selectAccount: async (accountKey) => {
      set({ chosenKey: accountKey });
      await get().load();
    },
    change: async (changes) => {
      const { accountKey, load } = get();
      const request = ++requests;
      try {
        if (accountKey === null) throw new Error('还没有读到友邻记录');
        show(request, await updateNeighborRecord(accountKey, changes));
        return true;
      } catch (error) {
        loggers.app.warn('保存友邻记录失败:', error);
        void import('sonner').then(({ toast }) => toast.error(i18n.t('handbook.neighborSaveFailed')));
        // 存不下可能是文件坏了，重读一次，读不出来页面上会写明。这期间换看了别的账号就不用了
        if (request === requests) void load(accountKey);
        return false;
      }
    },
  };
});
