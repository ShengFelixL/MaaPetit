/** When the task runner names the run to a page that has to remember it beyond a reload. */
import { beforeEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ gameOpen: true, calls: [] as string[] }));
const note = (call: string) => { host.calls.push(call); };

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/utils/controller', () => ({
  resolvePreferredController: () => ({ name: 'pc', type: 'Win32' }),
  requiresUnlockedWorkstation: () => false,
  connectPreferredController: async () => (host.gameOpen ? { config: {}, deviceName: 'game', targetType: 'window' } : null),
}));
vi.mock('@/utils/pipelineOverride', () => ({ generateTaskPipelineOverride: () => '[]' }));
vi.mock('@/components/connection/callbackCache', () => ({
  startGlobalCallbackListener: async () => undefined,
  waitForCtrlResult: async () => 'succeeded',
  waitForResResult: async () => 'succeeded',
  waitForTaskResult: async () => 'succeeded',
}));
vi.mock('../src/services/displayProfileService', () => ({ syncDisplayProfile: async () => undefined }));
vi.mock('../src/services/explorationService', () => ({ dailyWindowReserved: () => false, reserveDailyWindow: async () => () => undefined }));
vi.mock('../src/services/taskStopService', () => ({ stopInstanceTasks: async () => true }));
vi.mock('../src/services/maaService', () => ({
  maaService: {
    getAllStates: async () => ({ instances: {} }),
    init: async () => undefined,
    createInstance: async () => undefined,
    beginManual: async () => { note('reserved'); return 'run-1'; },
    connectController: async () => 1,
    loadResource: async () => [1],
    startTasks: async () => { note('handed over'); return [1]; },
    destroyInstance: async () => undefined,
  },
}));

import { useAppStore } from '@/stores/appStore';
import { runWorkbenchTask } from '@/services/workbenchTask';

beforeEach(() => {
  Object.assign(host, { gameOpen: true, calls: [] });
  vi.stubGlobal('window', { setInterval, clearInterval });
  useAppStore.setState({ projectInterface: { controller: [], resource: [{ name: 'game', path: [] }], task: [] } as never });
});

const run = () => runWorkbenchTask({
  instanceId: 'craft', taskName: 'craft', label: 'craft', entry: 'Craft', params: {}, signal: new AbortController().signal, allowWeb: true,
  onSubmit: (id) => note(`${id} is known`),
  onError: (message) => note(message),
});

it('names the run before the host gets the task, so that a page lost while handing it over is no loss', async () => {
  await run();
  expect(host.calls).toEqual(['reserved', 'run-1 is known', 'handed over']);
});

it('names no run when the preparation fails', async () => {
  host.gameOpen = false;
  await run();
  expect(host.calls).toEqual(['请先打开游戏。']);
});
