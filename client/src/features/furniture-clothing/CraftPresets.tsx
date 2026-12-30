/** 预设和愿望单都只向本次制作队列复制。制作、改数量和排序不会写回来源。 */
import { useMemo, useRef, useState } from 'react';
import { Bookmark, Heart, Save } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { livingItemName, type LivingCatalog } from '@/catalog/livingCatalog';
import { CheckboxMark } from '@/components/ui/TriStateCheckbox';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { useCraftRun } from '@/flows/craftQueue';
import { craftWishes, MAX_CRAFT_KINDS, sameCrafts, type CraftEntry } from '@/records/craftQueue';
import { craftPresets, editCraftPreset, useCraftQueueStore } from '@/records/craftQueue/store';
import { useDeviceRecord } from '@/records/device';
import { useBackpack } from '@/records/inventory/store';
import { useWishlistStore } from '@/records/wishlist/store';
import { countText } from '@/utils/uiText';

type Batch = readonly CraftEntry[];
type Source = { seen: Batch; entries: Batch; missing?: Batch; title: string };

function useQueue() {
  const entries = useCraftQueueStore(state => state.entries);
  const unsettled = useCraftQueueStore(state => state.unsettled);
  const busy = useCraftRun(state => state.busy);
  return { entries, locked: busy || !!unsettled };
}

async function applyBatch(seen: Batch, batch: Batch, replace: boolean) {
  return !useCraftRun.getState().busy && useCraftQueueStore.getState().importBatch(seen, batch, replace);
}

export function WishImport({ catalog, onImported }: { catalog: LivingCatalog; onImported?: () => void }) {
  const { t } = useTranslation();
  const { entries, locked } = useQueue();
  const wish = useWishlistStore(state => state.record);
  const bag = useBackpack(state => state.record);
  const all = useMemo(() => wish && craftWishes(catalog, wish.wishes, []), [catalog, wish]);
  const [source, setSource] = useState<(Source & { account: string }) | null>(null);
  const open = async () => {
    if (!wish || !all?.length || locked) return;
    const missing = bag?.accountKey === wish.accountKey ? craftWishes(catalog, wish.wishes, [], bag.inventory) : all;
    const hasStock = !sameCrafts(all, missing);
    if (!onImported && !entries.length && !hasStock && all.length <= MAX_CRAFT_KINDS) {
      if (!await applyBatch(entries, all, false)) toast.info(t('craftQueue.importChanged'));
      return;
    }
    setSource({ seen: entries, entries: all, missing: hasStock ? missing : undefined,
      account: wish.accountKey, title: t('craftQueue.importWishes') });
  };
  return (
    <>
      <button type="button" className="mp-btn mp-btn-sm" disabled={locked || !all?.length}
        onClick={() => void open()} data-craft-from-wishes>
        <Heart className="h-3.5 w-3.5 shrink-0" />
        {onImported ? t('craftQueue.sendWishes') : t('craftQueue.fromWishlist', { kinds: countText(all?.length ?? null) })}
      </button>
      {source && source.account === wish?.accountKey && (
        <BatchDialog catalog={catalog} source={source} onClose={() => setSource(null)} onImported={onImported} />
      )}
    </>
  );
}

function BatchDialog({ catalog, source, onClose, onImported }: {
  catalog: LivingCatalog;
  source: Source;
  onClose: () => void;
  onImported?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { entries, locked } = useQueue();
  const { seen, missing } = source;
  const [deduct, setDeduct] = useState(false);
  const [omit, setOmit] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const rows = deduct && missing ? missing : source.entries;
  const selected = rows.filter(({ id }) => !omit.has(id));
  const merged = new Set([...seen, ...selected].map(({ id }) => id)).size;
  const changed = !sameCrafts(entries, seen);
  const blocked = pending || locked || changed || !selected.length || selected.length > MAX_CRAFT_KINDS;
  const apply = async (replace: boolean) => {
    setPending(true);
    if (await applyBatch(seen, selected, replace)) {
      onClose();
      onImported?.();
    } else {
      setPending(false);
      toast.info(t('craftQueue.importChanged'));
    }
  };
  return (
    <DialogFrame open width={520} title={source.title} onClose={onClose} closeLabel={t('common.close')} busy={pending}
      footer={(
        <>
          <button type="button" className="mp-btn mp-btn-sm" onClick={onClose} disabled={pending}>{t('common.cancel')}</button>
          {seen.length > 0 && (
            <button type="button" className="mp-btn mp-btn-sm mp-btn-destructive" disabled={blocked}
              data-craft-replace onClick={() => void apply(true)}>{t('craftQueue.replace')}</button>
          )}
          <button type="button" className="mp-btn mp-btn-sm mp-btn-primary" disabled={blocked || merged > MAX_CRAFT_KINDS}
            data-craft-merge onClick={() => void apply(false)}>{t(seen.length ? 'craftQueue.merge' : 'craftQueue.load')}</button>
        </>
      )}>
      <div className="space-y-3 text-body text-text-primary">
        {missing && (
          <button type="button" role="checkbox" aria-checked={deduct} data-craft-deduct
            className="flex items-center gap-2 text-left" onClick={() => setDeduct(value => !value)}>
            <CheckboxMark state={deduct ? 'on' : 'off'} />
            {t('craftQueue.deduct')}
          </button>
        )}
        <div className="flex items-center justify-between gap-2">
          <strong data-craft-selected>{t('handbook.living.wishSummary', { kinds: selected.length, pieces: selected.reduce((n, row) => n + row.count, 0) })}</strong>
          <button type="button" className="mp-btn mp-btn-xs" disabled={!rows.length}
            onClick={() => setOmit(selected.length ? new Set(rows.map(row => row.id)) : new Set())}>
            {t(selected.length ? 'craftQueue.unselect' : 'craftQueue.selectAll')}
          </button>
        </div>
        <ul className="max-h-[40vh] divide-y divide-border/60 overflow-auto">
          {rows.map(({ id, count }) => {
            const item = catalog.byId.get(id);
            return (
              <li key={id}>
                <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-2 text-left hover:bg-bg-hover"
                  role="checkbox" aria-checked={!omit.has(id)} data-craft-pick={id} onClick={() => {
                    const next = new Set(omit);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    setOmit(next);
                  }}>
                  <CheckboxMark state={omit.has(id) ? 'off' : 'on'} />
                  {item ? livingItemName(item, i18n.resolvedLanguage ?? i18n.language) : id}
                  <span className="ml-auto tabular-nums">×{count}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {seen.length > 0 && <p className="text-caption text-text-secondary">{t('craftQueue.mergeNote', { kinds: seen.length })}</p>}
        {merged > MAX_CRAFT_KINDS && <p className="text-caption text-warning">{t('craftQueue.full', { count: MAX_CRAFT_KINDS })}</p>}
        {changed && <p className="text-caption text-warning">{t('craftQueue.importChanged')}</p>}
      </div>
    </DialogFrame>
  );
}

type Confirm = { name: string; before: Batch; next: Batch | null };

export function CraftPresets({ catalog, saveCurrent = false }: { catalog: LivingCatalog; saveCurrent?: boolean }) {
  const { t } = useTranslation();
  const { locked } = useQueue();
  const [open, setOpen] = useState(false);
  return (
    <>
      {saveCurrent ? (
        <button type="button" className="mp-btn mp-btn-xs" disabled={locked} data-craft-save-current onClick={() => setOpen(true)}>
          <Save className="h-3.5 w-3.5" />{t('craftQueue.saveAs')}
        </button>
      ) : (
        <button type="button" className="mp-btn mp-btn-sm" disabled={locked} data-craft-presets onClick={() => setOpen(true)}>
          <Bookmark className="h-3.5 w-3.5" />{t('craftQueue.presets')}
        </button>
      )}
      {open && <PresetDialog catalog={catalog} saveCurrent={saveCurrent} close={() => setOpen(false)} />}
    </>
  );
}

function PresetDialog({ catalog, saveCurrent, close }: { catalog: LivingCatalog; saveCurrent: boolean; close: () => void }) {
  const nameInput = useRef<HTMLInputElement>(null);
  const { t } = useTranslation();
  const { entries, locked } = useQueue();
  const presets = useDeviceRecord(craftPresets);
  const [source, setSource] = useState<Source | null>(null);
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const save = (key: string, before: Batch | null, next: Batch | null) => {
    const result = editCraftPreset(key, before, next);
    if (result === 'changed') toast.info(t('craftQueue.importChanged'));
    if (result === 'saved') {
      setName('');
      if (saveCurrent) close();
    }
    setConfirm(null);
  };
  const key = name.trim();
  const exists = Object.prototype.hasOwnProperty.call(presets, key);
  if (source) return <BatchDialog catalog={catalog} source={source} onClose={close} />;
  return (
    <DialogFrame open width={560} title={t(saveCurrent ? 'craftQueue.saveAs' : 'craftQueue.presets')}
      initialFocusRef={saveCurrent && !confirm ? nameInput : undefined} onClose={close} closeLabel={t('common.close')}>
      {confirm ? (
        <div className="space-y-4 text-body">
          <p>{t(confirm.next ? 'craftQueue.updateAsk' : 'craftQueue.deleteAsk', { name: confirm.name })}</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="mp-btn mp-btn-sm" onClick={() => setConfirm(null)}>{t('common.cancel')}</button>
            <button type="button" className="mp-btn mp-btn-sm mp-btn-primary" disabled={locked} data-preset-confirm
              onClick={() => save(confirm.name, confirm.before, confirm.next)}>{t('common.confirm')}</button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {saveCurrent && (
            <p className="text-sm font-semibold text-text-primary" data-preset-current>
              {t('craftQueue.queue')} · {t('handbook.living.wishSummary', {
                kinds: entries.length, pieces: entries.reduce((sum, row) => sum + row.count, 0),
              })}
            </p>
          )}
          <p className="text-caption text-text-secondary">{t('craftQueue.presetHint')}</p>
          <form className="flex flex-wrap items-center gap-2" onSubmit={e => {
            e.preventDefault();
            if (key && entries.length && !exists && !locked) save(key, null, entries);
          }}>
            <input ref={nameInput} type="text" className="mp-input min-w-0 flex-1"
              data-preset-name value={name} maxLength={48} onChange={e => setName(e.target.value)}
              placeholder={t('craftQueue.presetName')} aria-label={t('craftQueue.presetName')} />
            <button type="submit" className="mp-btn mp-btn-sm mp-btn-primary" data-preset-save
              disabled={locked || !key || !entries.length || exists}>{t(saveCurrent ? 'common.save' : 'craftQueue.saveAs')}</button>
          </form>
          {exists && <p className="text-caption text-warning">{t('craftQueue.duplicate')}</p>}
          <ul className="divide-y divide-border/60">
            {Object.entries(presets).map(([title, list]) => (
              <li key={title} className="flex flex-wrap items-center gap-2 py-3">
                <div className="min-w-[120px] flex-1">
                  <p className="break-all text-sm font-semibold text-text-primary">{title}</p>
                  <p className="text-caption text-text-secondary">{t('handbook.living.wishSummary', {
                    kinds: list.length, pieces: list.reduce((sum, row) => sum + row.count, 0),
                  })}</p>
                </div>
                {!saveCurrent && (
                  <button type="button" className="mp-btn mp-btn-sm" data-preset-load={title} disabled={locked}
                    onClick={() => setSource({ title, seen: entries, entries: list })}>{t('craftQueue.load')}</button>
                )}
                <button type="button" className="mp-btn mp-btn-sm" disabled={locked || !entries.length} data-preset-update={title}
                  onClick={() => setConfirm({ name: title, before: list, next: entries })}>{t('craftQueue.update')}</button>
                {!saveCurrent && (
                  <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost mp-btn-destructive" disabled={locked} data-preset-delete={title}
                    onClick={() => setConfirm({ name: title, before: list, next: null })}>{t('common.delete')}</button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </DialogFrame>
  );
}
