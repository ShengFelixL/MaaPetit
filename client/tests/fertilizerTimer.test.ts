/** The batch of compost that the host watches (`records/fertilizerTimer`) */
import { beforeEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ changed: () => {}, query: vi.fn(), command: vi.fn() }));
vi.mock('@/utils/hostClient', () => ({
  query: host.query, command: host.command, watchJournal: (_: string, changed: () => void) => { host.changed = changed; return () => {}; },
}));

const batch = { id: 'a', bags: 50, minutes: 800, startedAt: 0, dueAt: 60_000, hostNow: 1_000, handled: false };
let timer: typeof import('@/records/fertilizerTimer/store').useFertilizerTimer.getState;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  timer = (await import('@/records/fertilizerTimer/store')).useFertilizerTimer.getState;
});

it('is read when the page opens and whenever the host has changed it, by the clock of the host', async () => {
  expect(timer().timer).toBeUndefined();
  host.query.mockResolvedValueOnce(batch);
  await timer().load();
  expect(timer()).toMatchObject({ timer: batch, failed: false });
  expect(Math.abs(Date.now() + timer().clockAhead - batch.hostNow)).toBeLessThan(1_000);
  host.query.mockResolvedValueOnce(null);
  host.changed();
  await vi.waitFor(() => expect(timer().timer).toBeNull());
  expect(host.query).toHaveBeenLastCalledWith('get_fertilizer_timer', '/fertilizer-timer');
});

it('is cleared by its id, and an answer from before that does not bring it back', async () => {
  host.query.mockResolvedValueOnce(batch);
  await timer().load();
  let late!: (answer: unknown) => void;
  host.query.mockImplementationOnce(() => new Promise((answer) => { late = answer; })).mockResolvedValueOnce(null);
  const asked = timer().load();
  await vi.waitFor(() => expect(late).toBeDefined());
  await timer().clear('a');
  expect(host.command).toHaveBeenCalledExactlyOnceWith('clear_fertilizer_timer', '/fertilizer-timer/clear', { id: 'a' });
  expect(timer().timer).toBeNull();
  late(batch);
  await asked;
  expect(timer().timer).toBeNull();
});

it('stays as it was when it cannot be read or cleared, and says so until that goes well', async () => {
  host.query.mockResolvedValueOnce(batch);
  await timer().load();
  host.query.mockRejectedValueOnce(new Error('offline'));
  await timer().load();
  expect(timer()).toMatchObject({ timer: batch, failed: true });
  host.query.mockResolvedValueOnce(batch);
  await timer().load();
  expect(timer().failed).toBe(false);
  host.command.mockRejectedValueOnce(new Error('offline'));
  await timer().clear('a');
  expect(timer()).toMatchObject({ timer: batch, failed: true });
});
