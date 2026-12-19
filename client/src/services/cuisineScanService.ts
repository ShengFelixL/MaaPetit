/**
 * Start the agent's cooking scans from the workbench, without touching the user's task queue.
 *
 * The scan writes the account's cooking record itself (`config/cuisine/`); when it
 * finishes we reload the record so the Inventory tab shows the new counts.
 */
import { create } from 'zustand';
import i18n from '@/i18n';
import { useCuisineRecordStore } from '@/stores/cuisineRecordStore';
import { isTauri, isWindowsOS } from '@/utils/paths';

const INSTANCE_ID = 'maapetit-cuisine-scan';

// Load the toast library lazily so that importing the workbench stays cheap.
function notifyToast(kind: 'success' | 'error', message: string): void {
  void import('sonner').then(({ toast }) => {
    toast[kind](message);
  });
}

/** Which scan is running: the inventory (free cooking list) or the recipes (烹饪台菜谱). Only one runs at a time. */
export type CuisineScanKind = 'inventory' | 'recipes';

interface CuisineScanState {
  active: AbortController | null;
  kind: CuisineScanKind | null;
  message: string;
  /** The scan the message belongs to, so each button shows only its own result. */
  messageKind: CuisineScanKind | null;
}

export const useCuisineScan = create<CuisineScanState>(() => ({
  active: null,
  kind: null,
  message: '',
  messageKind: null,
}));

/** The scan drives the Windows game window, so only the Windows desktop client can start it. */
export function cuisineScanAvailable(): boolean {
  return isTauri() && isWindowsOS();
}

export function stopCuisineScan(): void {
  useCuisineScan.getState().active?.abort();
}

const SCANS: Record<CuisineScanKind, { taskName: string; entry: string; label: string; running: string; done: string }> = {
  inventory: {
    taskName: 'cooking_inventory_scan_next',
    entry: 'MaaPetit_CookingInventoryScanNext',
    label: 'cookingWorkbench.inventoryScan',
    running: 'cookingWorkbench.inventoryScanRunning',
    done: 'cookingWorkbench.inventoryScanDone',
  },
  recipes: {
    taskName: 'cooking_recipe_scan_next',
    entry: 'MaaPetit_CookingRecipeScanNext',
    label: 'cookingWorkbench.syncStation',
    running: 'cookingWorkbench.syncStationRunning',
    done: 'cookingWorkbench.syncStationDone',
  },
};

async function startScan(kind: CuisineScanKind): Promise<void> {
  if (useCuisineScan.getState().active || !cuisineScanAvailable()) return;
  const scan = SCANS[kind];
  const active = new AbortController();
  const stop = () => active.abort();
  useCuisineScan.setState({ active, kind, message: i18n.t(scan.running), messageKind: kind });
  document.addEventListener('mxu-stop-tasks', stop);
  try {
    if (kind === 'inventory') {
      // 扫描前把万象收藏的最新收集情况写进料理记录，扫描用它缩小识别候选
      const { syncCollectedIngredients } = await import('./cuisineCollectedSync');
      await syncCollectedIngredients();
    }
    const { runWorkbenchTask } = await import('./workbenchTask');
    await runWorkbenchTask({
      instanceId: INSTANCE_ID,
      taskName: scan.taskName,
      label: i18n.t(scan.label),
      entry: scan.entry,
      params: {},
      signal: active.signal,
      onSuccess: async () => {
        await useCuisineRecordStore.getState().load();
        const message = i18n.t(scan.done);
        useCuisineScan.setState({ message });
        notifyToast('success', message);
      },
      onError: (message, aborted) => {
        useCuisineScan.setState({ message: aborted ? '' : message });
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useCuisineScan.setState({ message });
    notifyToast('error', message);
  } finally {
    document.removeEventListener('mxu-stop-tasks', stop);
    useCuisineScan.setState({ active: null, kind: null });
  }
}

/** 扫描库存：自由烹饪的食材列表 */
export function startInventoryScan(): Promise<void> {
  return startScan('inventory');
}

/** 同步烹饪台：读取菜谱列表四个分类里每道菜的解锁状态和熟练度 */
export function startRecipeScan(): Promise<void> {
  return startScan('recipes');
}
