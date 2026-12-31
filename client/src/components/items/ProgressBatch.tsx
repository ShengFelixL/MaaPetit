import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListChecks, MinusSquare, Undo2 } from 'lucide-react';
import clsx from 'clsx';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { countMarked, type Marked, type MarkId } from '@/records/marks';

type Change<Id extends MarkId> = {
  accountKey: string;
  group: readonly Id[];
  changed: readonly Id[];
  on: boolean;
};

/** Keep the last saved batch in the workbench, including while its progress dialog is closed. */
export function useProgressBatch<Id extends MarkId>(
  accountKey: string | undefined,
  marked: Marked<Id>,
  save: (ids: readonly Id[], on: boolean, key: string) => Promise<readonly Id[] | null>,
) {
  const [saved, setSaved] = useState<Change<Id> | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const last = saved?.accountKey === accountKey && marked ? saved : null;

  async function apply(ids: readonly Id[], on: boolean, undo = false) {
    if (pending.current || !marked || accountKey === undefined) return;
    pending.current = true;
    setBusy(true);
    try {
      const changed = await save(ids, on, accountKey);
      if (changed === null) return;
      if (undo) setSaved(null);
      else if (changed.length) setSaved({ accountKey, group: ids, changed, on });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return {
    accountKey, marked, last, busy,
    apply: (ids: readonly Id[], on: boolean) => apply(ids, on),
    undo: () => last && apply(last.changed, !last.on, true),
  };
}

type Batch<Id extends MarkId> = ReturnType<typeof useProgressBatch<Id>>;

export function ProgressBatchFeedback<Id extends MarkId>({ batch }: { batch: Batch<Id> }) {
  const { t } = useTranslation();
  const { last } = batch;
  if (!last) return null;
  return (
    <div className="flex items-center justify-between gap-1 rounded-md bg-accent/10 pl-2 text-caption" role="status">
      {t(last.on ? 'handbook.batchMarkedToast' : 'handbook.batchClearedToast', { count: last.changed.length })}
      <button type="button" className="mp-btn mp-btn-sm mp-btn-ghost text-accent" data-progress-undo
        disabled={batch.busy} onClick={() => void batch.undo()}>
        <Undo2 size={15} />{t('handbook.batchUndo')}
      </button>
    </div>
  );
}

/** Full because of this batch: undo it. Already full before: ask before clearing the entire group. */
export function ProgressBatchButton<Id extends MarkId>({ batch, ids, label, selectLabel, compact = false }: {
  batch: Batch<Id>;
  ids: readonly Id[];
  label: string;
  selectLabel: string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [confirmFor, setConfirmFor] = useState<string | null>(null);
  const { last, marked, busy, accountKey } = batch;
  const complete = countMarked(marked, ids) === ids.length;
  const undo = complete && last?.on && last.group.length === ids.length && ids.every((id, i) => id === last.group[i]);
  const action = undo ? 'undo' : complete ? 'clear' : 'select';
  const title = undo ? t('handbook.undoSelection') : complete ? t('handbook.clearGroup') : selectLabel;
  const Icon = undo ? Undo2 : complete ? MinusSquare : ListChecks;
  const disabled = busy || !marked || !ids.length || accountKey === undefined;

  return (
    <>
      <button type="button" data-progress-batch={label} data-batch-action={action} disabled={disabled}
        className={clsx(compact ? 'mp-icon-btn' : 'mp-btn mp-btn-sm mp-btn-ghost', undo && 'text-accent')}
        aria-label={title + ' · ' + label} data-mp-tooltip={compact ? title : undefined}
        onClick={() => {
          if (undo) void batch.undo();
          else if (complete) setConfirmFor(accountKey ?? null);
          else void batch.apply(ids, true);
        }}>
        <Icon size={16} />{!compact && title}
      </button>
      <ConfirmDialog open={complete && confirmFor === accountKey} title={t('handbook.clearGroup')}
        message={t('handbook.clearMarkWarning', { name: label, count: ids.length })}
        confirmText={t('handbook.batchClearConfirmAction', { count: ids.length })}
        cancelText={t('common.cancel')} destructive confirmOnEnter={false} confirmDisabled={disabled}
        onConfirm={() => { setConfirmFor(null); void batch.apply(ids, false); }}
        onCancel={() => setConfirmFor(null)} />
    </>
  );
}
