/**
 * The marks from before each account had its own: one list for all accounts, in the browser. They are given to the accounts
 * once, and the lists stay where they are, for somebody may go back to such a version. Nobody else reads them: since then
 * they are not kept up.
 *
 * When only one account is known they are its marks. With several nobody can say whose a mark is, so each gets them all, as
 * something that was seen: the next 「同步万象收藏」 of an account asks about those that are not its own.
 */
import { createDeviceRecord, savedText } from '@/records/device';
import type { AccountRecord } from '@/records/account';
import type { MarksChanges, MarksRecord } from './handbookMarks';

/** Handbook → where its marks were. `whole`: a thing without one was taken for not collected, unless a note says that they had begun with what a task happened to see */
const LISTS: Readonly<Record<string, { list: string; whole?: true; seenOnly?: string }>> = {
  creature: { list: 'maapetit-creature-owned-v1', whole: true, seenOnly: 'maapetit-creature-from-bag-v1' },
  crop: { list: 'maapetit-crop-owned-v1', whole: true },
  flower: { list: 'maapetit-flower-owned-v1', whole: true },
  furniture: { list: 'maapetit-furniture-owned-v1' },
  clothing: { list: 'maapetit-clothing-owned-v1' },
  neighbor: { list: 'maapetit-neighbor-met-v1' },
  islet: { list: 'maapetit-starsea-visited-v1' },
  chest: { list: 'maapetit-starsea-chest-v1' },
};

/** The ids in a list that was kept in the browser; null when there is none that can be read. One that is no id is left out: the host would refuse them all */
export function oldList(key: string): string[] | null {
  try {
    const stored: unknown = JSON.parse(savedText(key) ?? 'null');
    if (!Array.isArray(stored)) return null;
    return stored.filter((id) => typeof id === 'string' || typeof id === 'number').map(String).filter((id) => /^[^\p{Cc}]{1,64}$/u.test(id));
  } catch {
    return null;
  }
}

/** All that is there, for the host; null when that is nothing */
function oldMarks(): Required<Pick<MarksChanges, 'seen' | 'whole'>> | null {
  const lists = Object.entries(LISTS).flatMap(([handbook, { list, whole = false, seenOnly }]) => {
    const ids = oldList(list);
    return ids ? [{ handbook, ids, whole: whole && (seenOnly === undefined || savedText(seenOnly) === null) }] : [];
  });
  return lists.length ? {
    seen: Object.fromEntries(lists.map(({ handbook, ids }) => [handbook, ids])), whole: Object.fromEntries(lists.filter(({ whole }) => whole).map(({ handbook }) => [handbook, true])),
  } : null;
}

/** The accounts that are still to get them, and whether that is the only one; null as long as nobody has looked. When it cannot be noted, they get them again */
const waiting = createDeviceRecord<Readonly<Record<string, boolean>> | null>('maapetit-marks-for-accounts-v1', {
  read: (stored) => (typeof stored === 'object' && stored !== null ? stored as Record<string, boolean> : null),
}, null);

/** Give them to whoever has not got them yet. `accounts`: who there is to choose from. Rejects when an account could not get them: it does the next time */
export async function handOver(
  accounts: () => Promise<AccountRecord<MarksRecord>['accounts']>, save: (account: string, changes: MarksChanges) => Promise<unknown>,
): Promise<void> {
  const before = waiting.read();
  const old = before && !Object.keys(before).length ? null : oldMarks();
  if (!old) return;
  const known: Readonly<Record<string, boolean>> = before ?? await accounts().then((all) => {
    const named = all.filter(({ uid }) => uid !== null);
    const theirs = named.length ? named : all;
    return Object.fromEntries(theirs.map(({ key }) => [key, theirs.length === 1]));
  });
  waiting.change(() => known);
  const failed: unknown[] = [];
  for (const [account, alone] of Object.entries(known)) {
    try {
      await save(account, alone ? old : { seen: old.seen });
      waiting.change((left) => Object.fromEntries(Object.entries(left ?? known).filter(([key]) => key !== account)));
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length) throw failed[0];
}
