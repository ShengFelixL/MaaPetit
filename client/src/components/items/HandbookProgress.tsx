import { useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Shapes } from 'lucide-react';
import clsx from 'clsx';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { ProgressBar, progressState } from '@/components/ui/Progress';
import { HandbookProgressPill } from '@/components/ui/HandbookUI';
import { countMarked, type Marked, type MarkId } from '@/records/marks';
import { HandbookItemIcon } from './HandbookItemIcon';

/** 明细按需展开。页头和弹窗始终用同一本图鉴的分母，未读到记录时不提供操作。 */
export function HandbookProgress<Id extends MarkId>({
  label, marked, current = marked && marked.size, total, children,
}: {
  label: string;
  marked: Marked<Id>;
  current?: number | null;
  total: number;
  children: (marks: ReadonlySet<Id>) => ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const value = marked === null ? null : current;
  const { known, complete, percent, displayPercent } = progressState(value, total);
  return <>
    <HandbookProgressPill label={label} current={value} total={total}
      expanded={known && open} onClick={known ? () => setOpen(true) : undefined} />
    {known && marked && value !== null && open && (
      <DialogFrame open onClose={() => setOpen(false)} width={648} closeLabel={t('common.close')}
        testId="handbook-progress" className="!max-h-[82dvh]" bodyClassName="!pb-5 space-y-3"
        title={<span className="flex items-center gap-3">
          <span className={clsx('relative grid size-14 shrink-0 place-items-center', complete ? 'text-success' : 'text-accent')}>
            <svg viewBox="0 0 40 40" aria-hidden="true" className="absolute inset-0 size-full -rotate-90 fill-none" strokeWidth={3.5}>
              <circle cx="20" cy="20" r="17" className="stroke-border" />
              {percent > 0 && <circle cx="20" cy="20" r="17" pathLength={100} stroke="currentColor"
                strokeLinecap="round" strokeDasharray={`${percent} 100`} />}
            </svg>
            <span className="text-caption font-bold tabular-nums">{displayPercent}%</span>
          </span>
          <span className="min-w-0">
            <span className="block truncate">{label}</span>
            <span className="flex gap-2 text-body font-normal text-text-secondary tabular-nums">
              <span>{value} / {total}</span>
              {!complete && <span>· {t('handbook.progressRemaining', { count: total - value })}</span>}
            </span>
          </span>
        </span>}>
        {children(marked)}
      </DialogFrame>
    )}
  </>;
}

interface ProgressRow<Id extends MarkId> {
  id: string;
  label: string;
  icon: string | ReactElement;
  ids: readonly Id[];
  action?: (complete: boolean) => ReactNode;
}

/** 四舍五入只用于总览文字。每条进度线按实际数量绘制，只有全部收齐才显示绿色。 */
export function ProgressGrid<Id extends MarkId>({ marked, rows, heading, columns = 3 }: {
  marked: ReadonlySet<Id>;
  rows: readonly ProgressRow<Id>[];
  heading?: string;
  columns?: 2 | 3 | 4;
}) {
  return <section className="@container" aria-label={heading}>
    {heading && <h3 className="mb-1 text-caption font-semibold text-text-secondary">{heading}</h3>}
    <div className={clsx('grid gap-x-4 gap-y-1',
      columns === 2 && '@[32rem]:grid-cols-2',
      columns === 3 && '@[24rem]:grid-cols-2 @[35rem]:grid-cols-3',
      columns === 4 && '@[19rem]:grid-cols-2 @[36rem]:grid-cols-4')}>
      {rows.map(({ id, label, icon, ids, action }) => {
        if (!ids.length) return null;
        const current = countMarked(marked, ids)!;
        const { complete } = progressState(current, ids.length);
        return <div key={id} className="flex min-w-0 items-center gap-2 py-1" data-progress-group={id}>
          {typeof icon === 'string'
            ? <HandbookItemIcon name={icon} size={32} fallbackIcon={<Shapes size={18} />} />
            : <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-bg-tertiary text-accent">{icon}</span>}
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center justify-between gap-1.5 text-body font-medium">
              <span className="truncate" data-mp-tooltip={label}>{label}</span>
              <span className={clsx('inline-flex shrink-0 items-center gap-1 text-caption tabular-nums',
                complete ? 'text-success' : 'text-text-secondary')}>
                {complete && <Check size={13} />}{current} / {ids.length}
              </span>
            </div>
            <ProgressBar current={current} total={ids.length} label={label} className="block h-1.5 overflow-hidden rounded-full bg-border/70" />
          </div>
          {action?.(complete)}
        </div>;
      })}
    </div>
  </section>;
}

/** 大类和套组是同一份收集进度的两种分法，不相加。 */
export function ProgressBreakdown({ marked, categories, sets, categoryLabel, setLabel }: {
  marked: ReadonlySet<string>;
  categories: ProgressRow<string>[];
  sets: ProgressRow<string>[];
  categoryLabel: string;
  setLabel: string;
}) {
  return <>
    <ProgressGrid heading={categoryLabel} marked={marked} rows={categories} />
    {sets.length > 0 && <div className="border-t border-border pt-3">
      <ProgressGrid heading={setLabel} marked={marked} rows={sets} />
    </div>}
  </>;
}
