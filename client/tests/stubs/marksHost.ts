/**
 * The host as far as the marks of the handbooks go: each account has its own, here in the memory of a test. What becomes of a change the
 * client works out for its pages by the same rules (`withChanges`). That the real host does it so is held by the case
 * `tests/fixtures/records/marks.json`.
 *
 *     vi.mock('@/utils/hostClient', async (original) => (await import('./stubs/marksHost')).withMarks(await original()));
 */
import { withChanges, type MarksChanges, type MarksRecord } from '@/records/marks/handbookMarks';
import { accountsOf, toldRecord } from './accountRecord';

/** Since when what a test marks beforehand is there, unless it says something else */
export const LONG_AGO = '2026-01-01T00:00:00Z';
const ACCOUNT = 'CN:500000001';

function createMarksHost() {
  const records = new Map<string, MarksRecord>();
  const host = {
    /** Who is signed in; null while nobody can say */
    active: ACCOUNT as string | null,
    accounts: [ACCOUNT],
    /** Why nothing can be read, and nothing saved */
    unreadable: null as string | null,
    unwritable: null as string | null,
    /** What was asked to change, one after the other */
    asked: [] as { account: string; changes: MarksChanges }[],
    /** Called by whoever watches the records, by the event he waits for */
    watchers: new Map<string, Set<() => void>>(),
    reset(): void {
      records.clear();
      Object.assign(host, { active: ACCOUNT, accounts: [ACCOUNT], unreadable: null, unwritable: null, asked: [] });
    },
    of: (account?: string): MarksRecord => records.get(account ?? host.active ?? host.accounts[0]) ?? { marks: {}, whole: {} },
    /** The ids of what is marked in a handbook */
    marked: (handbook: string, account?: string): string[] => Object.keys(host.of(account).marks[handbook] ?? {}),
    /** These and nothing else are marked in it. `whole`: the player began it, or the game showed all of it */
    mark(handbook: string, ids: Iterable<string | number>, how: { account?: string; since?: string; whole?: boolean } = {}): void {
      const { account = host.active ?? host.accounts[0], since = LONG_AGO, whole = true } = how;
      const { marks, whole: before } = host.of(account);
      records.set(account, { marks: { ...marks, [handbook]: Object.fromEntries([...ids].map((id) => [id, since])) }, whole: { ...before, [handbook]: whole } });
    },
    /** These as well */
    also(handbook: string, ids: Iterable<string | number>, { account, since = LONG_AGO }: { account?: string; since?: string } = {}): void {
      const before = host.of(account);
      const added = Object.fromEntries([...ids].map((id) => [id, since]));
      records.set(account ?? host.active ?? host.accounts[0], { ...before, marks: { ...before.marks, [handbook]: { ...before.marks[handbook], ...added } } });
    },
    /** Another client does something, or a task (`records-written`), and everybody hears of it */
    async elsewhere(change: () => void, event: 'account-record-changed' | 'records-written' = 'account-record-changed'): Promise<void> {
      change();
      for (const refresh of host.watchers.get(event) ?? []) refresh();
      await new Promise((done) => { setTimeout(done, 0); });
    },
    async read(account: string | null) {
      await Promise.resolve();
      if (host.unreadable !== null) throw new Error(host.unreadable);
      const key = account ?? host.active ?? host.accounts[0];
      return toldRecord(key, structuredClone(host.of(key)), { accounts: accountsOf([...new Set([...host.accounts, key])], host.active) });
    },
    async change(account: string, changes: MarksChanges) {
      await Promise.resolve();
      if (host.unwritable !== null) throw new Error(host.unwritable);
      host.asked.push({ account, changes: structuredClone(changes) });
      records.set(account, withChanges(host.of(account), changes, `${new Date().toISOString().slice(0, 19)}Z`));
      return host.read(account);
    },
  };
  return host;
}

/** One for all copies of this module: a test may load the client anew */
const shared = globalThis as { marksHost?: ReturnType<typeof createMarksHost> };
export const marksHost = (shared.marksHost ??= createMarksHost());

interface HostClient {
  query: (command: string, path: string, args?: { record?: string; accountKey?: string | null }) => unknown;
  command: (name: string, path: string, body?: { record?: string; accountKey: string; changes: MarksChanges }) => unknown;
  watchJournal: (event: string, refresh: () => void) => unknown;
}

/** The way to the host, with this one behind it for the marks. What is not given nobody may ask for */
export function withMarks<T extends object>(real: T): T {
  const other = real as Partial<HostClient>;
  const refuse = (name: string) => { throw new Error(`this test has no host for ${name}`); };
  return {
    ...real,
    query: (command, path, args) => (args?.record === 'marks' ? marksHost.read(args.accountKey ?? null) : (other.query ?? refuse)(command, path, args)),
    command: (name, path, body) => (body?.record === 'marks' ? marksHost.change(body.accountKey, body.changes) : (other.command ?? refuse)(name, path, body)),
    watchJournal: (event, refresh) => {
      marksHost.watchers.set(event, (marksHost.watchers.get(event) ?? new Set()).add(refresh));
      return (other.watchJournal ?? (() => () => undefined))(event, refresh);
    },
  } satisfies HostClient as unknown as T;
}
