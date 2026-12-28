/** 家具「自动制作」：把队列交给 agent 在手工图桌前逐个做，边做边从队列里减掉做好的 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import { dispatchWorkbenchProgressReload } from '@/hooks/useSaveWorkbenchProgress';
import i18n from '@/i18n';
import { useCraftQueueStore } from '@/records/craftQueue/store';
import { apiGet } from '@/utils/backendApi';
import { craftLines, craftSeen, type CraftLine } from '@/records/craftQueue';
import { marksKeyOf } from '@/records/marks';
import { readKnownProgress } from '@/records/marks/store';
import type { LivingCatalog } from '@/catalog/livingCatalog';
import { isTauri } from '@/utils/paths';
import { randomUUID } from '@/utils/randomUUID';
import { fetchBackpack } from '@/records/inventory/store';

const INSTANCE_ID = 'maapetit-craft-queue';
const POLL_MS = 750;

interface CraftReport {
  status?: 'running' | 'succeeded' | 'failed' | 'stopped';
  lines?: unknown;
  /** 制作时登录的账号；说不准是哪个时是 null */
  account?: string | null;
  queue?: unknown;
  /** 列表里看到的卡片：打着勾（以前做过）的，和带小袋子（背包里有）的家具名 */
  crafted?: unknown;
  carried?: unknown;
}

interface CraftRun {
  busy: boolean;
  stopping: boolean;
  lines: string[];
  /** 这一次（或刚结束的那一次）每种家具做得怎样 */
  progress: CraftLine[];
  /** 这一次给图鉴的收集进度补上了几种 */
  collected: number;
  /** 制作时登录的不是现在的账号，或者说不准是哪个，所以没有补 */
  otherAccount: boolean;
}

export const useCraftRun = create<CraftRun>(() => ({ busy: false, stopping: false, lines: [], progress: [], collected: 0, otherAccount: false }));

let cancellation: AbortController | null = null;

function readReport(session: string): Promise<CraftReport | null> {
  return isTauri()
    ? invoke<CraftReport | null>('read_scan_report', { report: 'craft-queue', session })
    : apiGet<CraftReport | null>(`/scan-report?report=craft-queue&session=${encodeURIComponent(session)}`);
}

/** 报告写到了最后。agent 中途断掉时，它一直停在 running */
const isFinal = (report: CraftReport | null | undefined): report is CraftReport => Boolean(report) && report?.status !== 'running';

export function stopCraftQueue(): void {
  if (!cancellation) return;
  useCraftRun.setState({ stopping: true });
  cancellation.abort();
}

/** 收起上一次的结果 */
export function dismissCraftRun(): void {
  if (!cancellation) useCraftRun.setState({ lines: [], progress: [], collected: 0, otherAccount: false });
}

/** 做过、背包里有的家具一定收集过：图鉴里还没勾的补上，不取消任何勾选。返回补了几种 */
function collectSeen(catalog: LivingCatalog, seen: ReadonlySet<string>): number {
  const key = marksKeyOf(catalog.id);
  const owned = readKnownProgress(key, catalog.ids);
  const added = [...seen].filter((id) => !owned.has(id));
  if (!added.length) return 0;
  try {
    localStorage.setItem(key, JSON.stringify([...owned, ...added]));
  } catch {
    return 0;
  }
  dispatchWorkbenchProgressReload(key);
  return added.length;
}

/** 是客户端现在的账号；客户端还不知道有哪些账号时，谁都算 */
async function isCurrentAccount(account: string | null | undefined): Promise<boolean> {
  if (!account) return false;
  const { active_key: current } = await fetchBackpack();
  return current === null || current === account;
}

/** 宿主还在不在做这一次；问不到时是 null */
async function hostStillRuns(run: string): Promise<boolean | null> {
  const { maaService } = await import('../services/maaService');
  const states = await maaService.getAllStates();
  if (!states) return null;
  const { isRunning = false, activeRun } = states.instances[INSTANCE_ID] ?? {};
  return isRunning && (!activeRun || activeRun.id === run);
}

/** 等宿主做完不是这个页面开始的那一次，一边读报告；要停就叫宿主停 */
async function waitForHost(run: string, signal: AbortSignal, refresh: () => Promise<unknown>): Promise<void> {
  const { maaService } = await import('../services/maaService');
  let told = false;
  while ((await hostStillRuns(run)) !== false) {
    if (signal.aborted && !told) told = await maaService.stopTask(INSTANCE_ID, run).then(() => true, () => false);
    await refresh();
    await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
  }
  if (signal.aborted) throw new Error(i18n.t('craftQueue.stopped'));
}

/** 打开家具页时调用：页面刷新前、或者别的页面开始的制作还没有收尾，就接着看它 */
export async function resumeCraftQueue(catalog: LivingCatalog): Promise<void> {
  if (useCraftQueueStore.getState().unsettled) await startCraftQueue(catalog);
}

/** 开始制作。上一次还没有收尾时不开始新的，只接着看那一次：还在做就显示进度，做完了就减掉做好的 */
export async function startCraftQueue(catalog: LivingCatalog): Promise<void> {
  if (cancellation) return;
  const { entries, unsettled: last, begin } = useCraftQueueStore.getState();
  const queue = entries.flatMap(({ id, count }) => {
    const item = catalog.byId.get(id);
    return item?.craft ? [{ id, name: item.name, count }] : [];
  });
  if (!last && !queue.length) return;
  const session = last?.session ?? randomUUID().replace(/-/g, '');
  const controller = new AbortController();
  cancellation = controller;
  if (typeof document !== 'undefined') document.addEventListener('mxu-stop-tasks', stopCraftQueue);
  useCraftRun.setState({ busy: true, stopping: false, lines: [i18n.t('craftQueue.connecting')], progress: [], collected: 0, otherAccount: false });

  const addLine = (line: string) => useCraftRun.setState(({ lines }) => ({
    lines: lines[lines.length - 1] === line ? lines : [...lines, line],
  }));
  let reading: Promise<CraftReport | null | undefined> | null = null;
  const read = async () => {
    const report = await readReport(session);
    const lines = Array.isArray(report?.lines) ? report.lines.filter((line): line is string => typeof line === 'string') : [];
    const progress = craftLines(report?.queue);
    if (lines.length) useCraftRun.setState({ lines, progress });
    useCraftQueueStore.getState().take(session, progress);
    return report;
  };
  /** 同一时刻只读一次。没有这一次的报告时是 null，没读成时是 undefined */
  const refresh = () => {
    reading ??= read().catch(() => undefined).finally(() => { reading = null; });
    return reading;
  };
  /** 等正在读的那次读完再读，拿到的一定是现在的 */
  const latest = async () => {
    await reading;
    return refresh();
  };

  let failure: string | null = null;
  try {
    const { runWorkbenchTask } = await import('@/runs');
    if (last) await waitForHost(last.run, controller.signal, refresh);
    else await runWorkbenchTask({
      instanceId: INSTANCE_ID,
      taskName: 'craft_queue',
      label: i18n.t('craftQueue.task'),
      entry: 'MaaPetit_CraftQueue',
      params: { session, queue },
      signal: controller.signal,
      allowWeb: true,
      pollIntervalMs: POLL_MS,
      onSubmit: (run) => begin(session, run),
      poll: async () => { await refresh(); },
      failureDetail: async () => {
        const ended = isFinal(await latest());
        return (ended && useCraftRun.getState().lines.slice(-1)[0]) || i18n.t('craftQueue.failed');
      },
      onSuccess: async () => {
        if ((await latest())?.status !== 'succeeded') throw new Error(i18n.t('craftQueue.failed'));
        const { toast } = await import('sonner');
        toast.success(useCraftRun.getState().lines.slice(-1)[0] ?? i18n.t('craftQueue.task'));
      },
      onError: (message, aborted) => { failure = aborted ? i18n.t('craftQueue.stopped') : message; },
    });
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    const { unsettled, finish } = useCraftQueueStore.getState();
    const open = unsettled?.session === session ? unsettled : null;
    // 停下来以后再读一次：最后做好的那几件也要减掉。先问宿主停了没有，停了以后读到的才是最后的
    const over = open !== null && (await hostStillRuns(open.run).catch(() => null)) === false;
    const report = await latest();
    // 图鉴的收集进度不分账号，另一个账号的家具不往里标
    const seen = craftSeen(catalog, report ?? null);
    const otherAccount = seen.size > 0 && !(await isCurrentAccount(report?.account).catch(() => false));
    const collected = otherAccount ? 0 : collectSeen(catalog, seen);
    // 停下来了还是「制作中」的，没写到结果就断了，可能已经点过「确认制作」
    useCraftRun.setState(({ progress }) => ({
      collected,
      otherAccount,
      progress: progress.map((line) => (line.state === 'working' ? { ...line, state: 'unknown' } : line)),
    }));
    if (over || isFinal(report)) finish(session);
    if (report && !isFinal(report)) failure ??= i18n.t('craftQueue.failed');
    if (failure) addLine(failure);
    // 从头看着的却没有报告，是还没做就停了；此外读不到结果时，说不准做了几件
    if (open && !report && (last || report === undefined)) addLine(i18n.t('craftQueue.lost'));
    if (typeof document !== 'undefined') document.removeEventListener('mxu-stop-tasks', stopCraftQueue);
    cancellation = null;
    useCraftRun.setState({ busy: false, stopping: false });
  }
}
