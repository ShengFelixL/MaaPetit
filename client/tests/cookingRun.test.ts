import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  sync: null as null | (() => Promise<boolean>),
  windows: false,
  read: vi.fn(),
  run: vi.fn(),
  load: vi.fn(async () => {}),
}));

// The service listens for the global 停止任务 event on the document; Node has none.
vi.stubGlobal('document', new EventTarget());

// Any desktop system: Linux and macOS clients scan and cook too.
vi.mock('@/utils/paths', async (original) => ({
  ...await original<object>(),
  isTauri: () => true, isWindowsOS: () => host.windows, getConfigDir: () => 'config', joinPath: (...s: string[]) => s.join('/'),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({ readTextFile: host.read }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/flows/collectedIngredients', () => ({
  syncCollectedIngredients: () => (host.sync ? host.sync() : Promise.resolve(true)),
}));
vi.mock('@/runs/workbenchTask', () => ({ runWorkbenchTask: host.run }));
vi.mock('@/records/cooking/cookingRecordStore', async () => {
  const { create } = await import('zustand');
  return {
    useCookingRecordStore: create(() => ({ chosenKey: 'CN:200002' as string | null, load: host.load })),
  };
});

import { useCookingRecordStore } from '@/records/cooking/cookingRecordStore';
import i18n from '@/i18n';
import { scanDishes, startAutoCook, startInventoryScan, startRecipeScan, stopCookingRun, useCookingRun } from '@/flows/cookingRun';

type RunOptions = { signal: AbortSignal; onSuccess: () => Promise<void>; onError: (message: string, aborted: boolean) => void };

beforeEach(() => {
  useCookingRun.setState(useCookingRun.getInitialState());
  host.windows = false;
  host.read.mockReset();
  host.sync = null;
  host.run.mockReset();
  host.load.mockClear();
  useCookingRecordStore.setState({ chosenKey: 'CN:200002' });
});

describe('cuisine scans from the workbench', () => {
  it('freezes the submitted dish plan and drops only per-stack edits on rescan', async () => {
    host.windows = true;
    host.run.mockImplementation(async ({ onSuccess, params }) => {
      host.read.mockResolvedValue(JSON.stringify({ scan: params.scan, time: new Date().toISOString(), dishes: [], skipped: 0 }));
      await onSuccess();
    });
    const { editPlan } = useCookingRun.getState();
    editPlan({ mode: 'reserve', buff: true, edits: new Map([['1/53', 2]]) });
    const submitted = useCookingRun.getState().draft;
    useCookingRun.setState({ active: new AbortController(), kind: 'foodSelect' });
    editPlan({ mode: 'ratio', buff: false, edits: new Map() });
    expect(useCookingRun.getState().draft).toBe(submitted);
    useCookingRun.setState({ active: null, kind: null, messageKind: 'foodSelect', message: 'selected' });
    editPlan({ perfect: true });
    expect(useCookingRun.getState().message).toBe('');
    await scanDishes();
    expect(host.run).toHaveBeenCalledOnce();
    expect(useCookingRun.getState().draft).toEqual({ ...submitted, perfect: true, edits: new Map() });
  });

  it('keeps the plan after an aborted rescan and ignores incomplete progress', async () => {
    host.windows = true;
    const food = { scan: 'last', time: new Date().toISOString(), dishes: [], skipped: 0 };
    useCookingRun.setState({ food });
    const edits = new Map([['1/53', 2]]);
    useCookingRun.getState().editPlan({ edits });
    host.read.mockResolvedValue('{');
    const failure = vi.fn();
    host.run.mockImplementation(async ({ failureDetail, onError }) => {
      failure(await failureDetail());
      onError('', true);
    });
    await scanDishes();
    expect(failure).toHaveBeenCalledWith('');
    expect(useCookingRun.getState().food).toBe(food);
    expect(useCookingRun.getState().draft.edits).toBe(edits);
  });

  it('requires the Windows wheel only for dish scans', async () => {
    await scanDishes();
    expect(host.run).not.toHaveBeenCalled();
    await startRecipeScan();
    expect(host.run).toHaveBeenCalledOnce();
  });

  it('labels Auto-Explore separately while using the same cooking task', async ({ onTestFinished }) => {
    const previous = i18n.language;
    onTestFinished(async () => { await i18n.changeLanguage(previous); });
    await i18n.changeLanguage('vi-VN');
    let running = '';
    host.run.mockImplementation(async ({ onSuccess }: RunOptions) => {
      running = useCookingRun.getState().message;
      await onSuccess();
    });
    await startAutoCook({ explore: true });
    expect(host.run).toHaveBeenCalledWith(expect.objectContaining({ label: 'Bắt đầu khám phá' }));
    expect(useCookingRun.getState().messageKind).toBe('explore');
    expect(running).toBe('Đang khám phá món…');
    expect(useCookingRun.getState().message).toBe('Đã hoàn thành lượt khám phá');
    await startAutoCook({});
    expect(useCookingRun.getState().messageKind).toBe('autoCook');
    expect(running).toBe('Đang nấu theo kế hoạch…');
    expect(useCookingRun.getState().message).toBe('Đã hoàn thành kế hoạch nấu ăn');
  });

  it('follows the game account again after a scan, so the update shows', async () => {
    host.run.mockImplementation(async ({ onSuccess }: RunOptions) => onSuccess());
    await startRecipeScan();
    expect(useCookingRecordStore.getState().chosenKey).toBeNull();
    expect(host.load).toHaveBeenCalledTimes(1);
  });

  it('does not start the scan when stopped while the collection syncs', async () => {
    const gate: { finish?: (value: boolean) => void } = {};
    host.sync = () => new Promise<boolean>((resolve) => { gate.finish = resolve; });
    const running = startInventoryScan();
    await vi.waitFor(() => expect(gate.finish).toBeDefined());
    stopCookingRun();
    gate.finish?.(true);
    await running;
    expect(host.run).not.toHaveBeenCalled();
    expect(useCookingRun.getState()).toMatchObject({ active: null, kind: null, stopping: false, message: '' });
  });

  it('takes one stop and shows it until the agent has wound down', async () => {
    const task: { signal?: AbortSignal; release?: () => void } = {};
    host.run.mockImplementation((options: RunOptions) => new Promise<void>((resolve) => {
      task.signal = options.signal;
      task.release = () => {
        options.onError('', true);
        resolve();
      };
    }));
    const running = startRecipeScan();
    await vi.waitFor(() => expect(task.signal).toBeDefined());
    const aborts = vi.fn();
    task.signal?.addEventListener('abort', aborts);
    stopCookingRun();
    stopCookingRun();
    expect(useCookingRun.getState().stopping).toBe(true);
    expect(aborts).toHaveBeenCalledTimes(1);
    task.release?.();
    await running;
    expect(useCookingRun.getState()).toMatchObject({ active: null, stopping: false });
    expect(useCookingRecordStore.getState().chosenKey).toBe('CN:200002'); // a stopped scan keeps the account shown
    expect(host.load).toHaveBeenCalledTimes(1); // and shows what the agent wrote before the stop
  });
});
