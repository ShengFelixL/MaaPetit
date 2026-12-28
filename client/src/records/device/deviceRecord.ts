/**
 * What is kept on this device, in the storage of the browser: the options of a page, and what the player put together there. All
 * accounts share it, and no other device sees it. What the host keeps for each account is in `accountRecord.ts`; which of the
 * two it should be is asked in `docs/zh-cn/develop/layered-framework.md`.
 *
 * A record is what was saved, and a page shows nothing else:
 *
 * - What cannot be read is left out, and the rest is there. A list or a map is read entry by entry (`listOf`, `mapOf`), and
 *   the next save puts back what was left out: a later version may know it.
 * - A change starts from what is saved at that moment, whatever a page still shows: it says what to make of it, and never hands
 *   over what the page has. Else a page that has not heard of another window yet writes over what that one has just changed.
 * - When it cannot be saved, nothing has changed, and the player is told. A page that works on all the same, such as with a queue,
 *   has a working copy (`createWorkingCopy`).
 * - An open page follows every change: its own, that of a task, that of another window.
 *
 * A key stays for good once it was released. When the form changes, `read` goes on taking the old one.
 */
import { useMemo, useSyncExternalStore } from 'react';
import i18n from '@/i18n';
import { loggers } from '@/utils/logger';
import { notifyToast } from '@/utils/notifyToast';

/** How a record is read from the JSON that was saved, and what is saved of it */
export interface Format<T> {
  /** `undefined` when nothing was saved. What it throws at counts as nothing, too */
  read: (stored: unknown) => T;
  /** What to save instead of `next` itself. `stored` is what is there now */
  write?: (next: T, stored: unknown) => unknown;
}

export interface DeviceRecord<T> {
  readonly key: string;
  /** What is saved now. A page uses `useDeviceRecord` */
  read: () => T;
  /** Save what `update` makes of what is saved now; returns whether it was saved, and tells the player when it was not */
  change: (update: (now: T) => T) => boolean;
  /** Calls `changed` whenever it was changed, here or in another window. Returns how to stop that */
  watch: (changed: () => void) => () => void;
}

/** `saveFailed` is the text that says a change was not saved; null when whoever makes it sees to that by himself. */
export function createDeviceRecord<T>(
  key: string,
  { read, write = (next) => next }: Format<T>,
  saveFailed: string | null = 'common.deviceSaveFailed',
): DeviceRecord<T> {
  const valueOf = (stored: unknown): T => {
    if (stored === undefined) return read(undefined);
    try {
      return read(stored);
    } catch {
      return read(undefined);
    }
  };
  return {
    key,
    read: () => valueOf(parse(savedText(key))),
    change: (update) => {
      const stored = parse(savedText(key));
      const text = print(write(update(valueOf(stored)), stored));
      try {
        saveText(key, text);
      } catch (error) {
        loggers.app.warn(`保存到本机失败（${key}）:`, error);
        if (saveFailed !== null) notifyToast('error', i18n.t(saveFailed), saveFailed);
        return false;
      }
      tellSaved(key);
      return true;
    },
    watch: (changed) => watchSaved(key, changed),
  };
}

/** A record on a page, which follows it */
export function useDeviceRecord<T>(record: DeviceRecord<T>): T {
  const text = () => savedText(record.key);
  const saved = useSyncExternalStore(record.watch, text, text);
  return useMemo(() => record.read(), [record, saved]);
}

/**
 * What a page works with while it is open, such as a queue: a change counts there also when it could not be saved. The next one then
 * starts from the page's own, and tries to save both; else it starts from what is saved, like any change of a record. Once another
 * window has saved something, that is what counts.
 *
 * `show` puts it on the page, whoever changed it. An `update` that gives back what it got changes nothing, and nothing is saved.
 */
export function createWorkingCopy<T>(record: DeviceRecord<T>, show: (value: T) => void): Pick<DeviceRecord<T>, 'read'> & { change: (update: (now: T) => T) => void } {
  let unsaved: { value: T } | null = null;
  const read = () => (unsaved ? unsaved.value : record.read());
  record.watch(() => {
    unsaved = null;
    show(record.read());
  });
  return {
    read,
    change: (update) => {
      const now = read();
      const next = update(now);
      if (next === now) return;
      unsaved = record.change(() => next) ? null : { value: next };
      show(next);
    },
  };
}

/** A list. `readEntry` gives null for an entry it cannot make anything of */
export function listOf<Entry>(readEntry: (stored: unknown) => Entry | null): Required<Format<readonly Entry[]>> {
  const entriesOf = (stored: unknown): unknown[] => (Array.isArray(stored) ? stored : []);
  const entry = (stored: unknown) => orNull(() => readEntry(stored));
  return {
    read: (stored) => entriesOf(stored).map(entry).filter((read) => read !== null),
    write: (next, stored) => [...next, ...entriesOf(stored).filter((unread) => entry(unread) === null)],
  };
}

/** Values by name, or by the id of a thing. `readValue` gives null for a value it cannot make anything of */
export function mapOf<Value>(readValue: (stored: unknown, name: string) => Value | null): Required<Format<Readonly<Record<string, Value>>>> {
  const entriesOf = (stored: unknown): [string, unknown][] =>
    (typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? Object.entries(stored) : []);
  const value = ([name, stored]: [string, unknown]) => orNull(() => readValue(stored, name));
  return {
    read: (stored) => Object.fromEntries(entriesOf(stored).flatMap((entry) => {
      const read = value(entry);
      return read === null ? [] : [[entry[0], read]];
    })),
    write: (next, stored) => ({ ...Object.fromEntries(entriesOf(stored).filter((unread) => value(unread) === null)), ...next }),
  };
}

function orNull<T>(read: () => T | null): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

function parse(text: string | null): unknown {
  try {
    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A set is saved as a list: JSON by itself would make nothing of it. `undefined` is nothing, as in `read` */
const print = (value: unknown): string | null => JSON.stringify(value, (_, part: unknown) => (part instanceof Set ? [...part] : part)) ?? null;

/*
 * What lies below the records, for a note that is no JSON, and that no page shows.
 */

/** The text saved under a key; null when there is none, or the browser keeps nothing */
export function savedText(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Save a text under a key; null takes it away. Throws when that was not possible */
export function saveText(key: string, text: string | null): void {
  if (text === null) localStorage.removeItem(key);
  else if (localStorage.getItem(key) !== text) localStorage.setItem(key, text);
}

/** What the parts of one window tell each other when something was saved, with its key. Another window hears of it from the browser (`storage`) */
const SAVED = 'maapetit-device-record-saved';

function tellSaved(key: string): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent === 'undefined') return;
  window.dispatchEvent(new CustomEvent(SAVED, { detail: key }));
}

/** Calls `changed` when another window, or another part of this one, saved something under this key. Returns how to stop that */
function watchSaved(key: string, changed: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => undefined;
  const here = (event: Event) => { if ((event as CustomEvent<string>).detail === key) changed(); };
  // Without a key the other window has cleared everything
  const elsewhere = (event: Event) => { if ([key, null].includes((event as StorageEvent).key)) changed(); };
  window.addEventListener(SAVED, here);
  window.addEventListener('storage', elsewhere);
  return () => {
    window.removeEventListener(SAVED, here);
    window.removeEventListener('storage', elsewhere);
  };
}
