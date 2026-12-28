/** How the pages of flowers and crops keep what is their own on this device. What is new goes by `records/device` instead */
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { dispatchWorkbenchProgressReload, useSaveWorkbenchProgress } from '@/hooks/useSaveWorkbenchProgress';
import { makeWorkbenchDom } from './stubs/workbenchDom';

const KEY = 'maapetit-flower-inventory-v1';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['in this window', () => dispatchWorkbenchProgressReload(KEY)],
  ['in another one', () => window.dispatchEvent(Object.assign(new Event('storage'), { key: KEY }))],
])('an open page takes what was saved %s, and writes nothing back', async (_where, tell) => {
  const kept = new Map<string, string>();
  const setItem = vi.fn();
  const { document } = makeWorkbenchDom();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', document.defaultView);
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem });
  const load = () => new Set<string>(JSON.parse(kept.get(KEY) ?? '[]'));
  let shown: string[] = [];
  function Page() {
    const [flowers, setFlowers] = React.useState(load);
    shown = [...flowers];
    useSaveWorkbenchProgress(KEY, flowers, true, undefined, { load, apply: setFlowers });
    return null;
  }
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body.appendChild(document.createElement('div')) as unknown as HTMLElement);
  await React.act(async () => root.render(React.createElement(Page)));
  expect(shown).toEqual([]);

  await React.act(async () => {
    kept.set(KEY, '["daisy:white"]');
    tell();
  });
  expect(shown).toEqual(['daisy:white']);
  expect(setItem).not.toHaveBeenCalled();
  await React.act(async () => root.unmount());
});
