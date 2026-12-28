/** 「扫描背包」：读游戏背包的各个页签，把件数存进当前账号的背包，在图鉴里显示并标成已收集；其中的食材更新料理「库存」 */
import { create } from 'zustand';
import i18n from '@/i18n';
import { BACKPACK_SECTIONS, type BackpackSectionId } from '@/catalog/backpackTabs';
import { loadLivingCatalogs } from '@/catalog/livingCatalogs';
import { markCollected } from '@/records/album';
import {
  entryOf,
  bagShelves,
  collectedInBag,
  countBag,
  heldCount,
  materialShelf,
  type BagResults,
  type BagShelves,
  starSlots,
  type BackpackView,
} from '@/records/inventory';
import { loggers } from '@/utils/logger';
import { editBackpack, fetchBackpack, saveBackpackScan } from '@/records/inventory/store';
import type { Inventory, EnteredCounts } from '@/records/cooking';
import { watchJournal } from '@/utils/hostClient';
import { createScanRun, type RunProgress, type TaskReport } from '@/runs';

interface BagReport extends TaskReport {
  results?: BagResults | null;
}

interface BackpackScanState extends RunProgress {
  sections: BackpackSectionId[];
  /** shelves 和 ingredients 是哪个账号的；还没读到时为 null */
  account: string | null;
  shelves: BagShelves;
  /** 其中的食材，按星级分开的数量 */
  ingredients: Inventory | null;
  /** 识别到账号以前记下的还单独留着，没有并进这个账号 */
  beforeAccount: boolean;
  /** 存过的件数读不出来 */
  loadFailed: boolean;
}

export const useBackpackScan = create<BackpackScanState>(() => ({
  busy: false,
  stopping: false,
  sections: ['furniture'],
  lines: [],
  account: null,
  shelves: {},
  ingredients: null,
  beforeAccount: false,
  loadFailed: false,
}));

let unwatch: (() => void) | null = null;
/** 读和存按发出的先后编号，只用最后发出的那次的结果 */
let requests = 0;

function show(request: number, { selected_key: account, sections, ingredients, before_account: beforeAccount = false }: BackpackView): void {
  if (request === requests) useBackpackScan.setState({ account, shelves: bagShelves(sections, ingredients), ingredients, beforeAccount, loadFailed: false });
}

/** 读出当前账号存过的件数；之后别处存了新的会自动重读 */
export async function loadBackpack(): Promise<void> {
  unwatch ??= watchJournal('cuisine-record-changed', () => void loadBackpack());
  const request = ++requests;
  try {
    show(request, await fetchBackpack());
  } catch (error) {
    loggers.app.warn('读取背包记录失败:', error);
    if (request === requests) useBackpackScan.setState({ loadFailed: true });
  }
}

function notifyToast(kind: 'success' | 'error', message: string): void {
  void import('sonner').then(({ toast }) => toast[kind](message));
}

/** 手动改一种材料的数量，没有星级的只有一项；整种拿掉和全填 0 一样。记给页面上显示的那个账号。没有存下时提示并返回 false */
export async function setMaterialCount(id: string, counts: EnteredCounts): Promise<boolean> {
  const { account, shelves } = useBackpackScan.getState();
  const request = ++requests;
  const shelf = materialShelf(id);
  // 食材的记录里没有「拿掉」，删了就分不清是没有还是没看过，所以写成 0；
  // 没改的星级也一样：刚扫描过、确定没有的写成 0，别的不写，保持原样
  const rest = heldCount(shelves, id).possible === 0 ? 0 : null;
  const change = shelf === 'ingredients' ? (counts ?? Array<number>(starSlots(id)).fill(0)).map((count) => count ?? rest) : counts?.[0] || null;
  // 别的页签里也有时是同一份，那边以前数到的一起拿掉，不然拿掉以后又变回旧数
  const elsewhere = BACKPACK_SECTIONS.filter((key) => key !== shelf && entryOf(shelves[key], id));
  try {
    if (account === null) throw new Error('还没有读到背包记录');
    show(request, await editBackpack(account, {
      [shelf]: { [id]: change },
      ...Object.fromEntries(elsewhere.map((key) => [key, { [id]: null }])),
    }));
    return true;
  } catch (error) {
    loggers.app.warn('保存手动改的件数失败:', error);
    notifyToast('error', i18n.t('bag.saveFailed'));
    return false;
  }
}

/** 打开窗口时只选当前页面的那几类 */
export function presetBackpackSection(section: BackpackSectionId | readonly BackpackSectionId[]): void {
  if (!scan.running()) useBackpackScan.setState({ sections: typeof section === 'string' ? [section] : [...section] });
}

export function toggleBackpackSection(section: BackpackSectionId): void {
  const { sections } = useBackpackScan.getState();
  if (scan.running() || (sections.includes(section) && sections.length === 1)) return;
  useBackpackScan.setState({
    sections: BACKPACK_SECTIONS.filter((key) => (key === section ? !sections.includes(key) : sections.includes(key))),
  });
}

/** 把报告里读完的几类存进扫描时登录的账号，并把其中的生物、家具和服装标成已收集 */
async function keepResults(report: BagReport): Promise<void> {
  const living = (['furniture', 'clothing'] as const).filter((section) => report.results?.[section]);
  await loadLivingCatalogs(living);
  const found = countBag(report.results);
  if (!found || !report.account) throw new Error(i18n.t('bag.invalid'));
  try {
    const request = ++requests;
    const view = await saveBackpackScan(report.account, found.sections, found.ingredients);
    if (view.active_key === null || view.active_key === view.selected_key) show(request, view);
    else {
      // 扫描后换了账号：页面显示的是现在的账号，不能换成刚存下的这份
      // 图鉴的收集进度不分账号，另一个账号的东西不往里标
      scan.addLine(i18n.t('bag.otherAccount'));
      void loadBackpack();
      return;
    }
  } catch (error) {
    loggers.app.warn('保存背包记录失败:', error);
    throw new Error(i18n.t('bag.saveFailed'));
  }
  try {
    const added = collectedInBag(found).reduce((sum, [group, ids]) => sum + markCollected(group, ids), 0);
    if (added) scan.addLine(i18n.t('bag.collected', { count: added }));
  } catch (error) {
    loggers.app.warn('标记背包里的物品为已收集失败:', error);
    throw new Error(i18n.t('bag.collectFailed'));
  }
}

const scan = createScanRun<BagReport>({
  instanceId: 'maapetit-bag-scan',
  taskName: 'bag_scan',
  entry: 'MaaPetit_BagScanNext',
  report: 'bag-scan',
  texts: 'bag',
  state: { get: useBackpackScan.getState, set: useBackpackScan.setState },
  hasResults: ({ results }) => Object.keys(results ?? {}).length > 0,
  keep: keepResults,
});

export const stopBackpackScan = scan.stop;
export const startBackpackScan = (): Promise<void> => scan.start({ tabs: useBackpackScan.getState().sections });
