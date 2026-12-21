import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown } from 'lucide-react';
import { matchesHandbookQuery } from '@/utils/handbook';
import { SearchInput } from './ui/SearchInput';
import { useDropdownPosition } from './ui/SelectDropdown';
import { CheckboxMark } from './ui/TriStateCheckbox';

export interface SlotIngredientOption {
  id: string;
  name: string;
  /** 范围内能用的个数；没有库存记录时不给 */
  stock?: number;
  /** 右侧的说明，如售价 */
  note?: string;
  /** 也能搜到它的中文名（界面不是中文时） */
  alias?: string;
  /** 特优、顶级食材的标记 */
  quality?: 'purple' | 'gold';
}

export interface CookingSlotIngredientsProps {
  value: readonly string[];
  options: readonly SlotIngredientOption[];
  /** 一种都不选时的说法 */
  autoLabel: string;
  ariaLabel: string;
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  /** 只选一种，选完就关 */
  single?: boolean;
}

/** 「紫」「金」小标记：食材的品质，或这一格最低要什么品质 */
export function SlotQualityTag({ quality }: { quality: 'purple' | 'gold' }) {
  const { t } = useTranslation();
  return (
    <span
      className={clsx(
        'shrink-0 rounded px-1 py-0.5 text-micro font-bold leading-none',
        quality === 'gold'
          ? 'bg-amber-500/25 text-amber-700 dark:text-amber-300'
          : 'bg-purple-500/20 text-purple-700 dark:text-purple-300',
      )}
    >
      {t(quality === 'gold' ? 'cookingWorkbench.goldShort' : 'cookingWorkbench.purpleShort')}
    </span>
  );
}

/** 可选的食材不少于这么多种时才放搜索框 */
const SEARCH_FROM = 9;

/**
 * 清单里一格用什么食材：不选就是默认（游戏自动放，或自动选最便宜的），可以勾一种或几种。
 * 勾选时菜单不关，方便接着勾；勾了几种时智能体一种用完换下一种，所以不分先后。
 * `single` 时只选一种（售价试算用）。
 */
export function CookingSlotIngredients({
  value,
  options,
  autoLabel,
  ariaLabel,
  onChange,
  disabled = false,
  single = false,
}: CookingSlotIngredientsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const close = useCallback(() => setOpen(false), []);
  const { position, hasWallpaper, portalZClass } = useDropdownPosition({
    open,
    triggerRef,
    menuRef,
    onClose: close,
    minWidth: 240,
    maxMenuHeight: 340,
    align: 'start',
  });
  const placed = position !== null;

  useEffect(() => {
    if (!open) return;
    setQuery('');
  }, [open]);
  useEffect(() => {
    if (open && placed) searchRef.current?.focus();
  }, [open, placed]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const chosen = useMemo(() => new Set(value), [value]);
  const picked = options.filter((option) => chosen.has(option.id));
  const optionText = (option: SlotIngredientOption) =>
    option.stock === undefined
      ? option.name
      : t('cookingWorkbench.autoCookMaterialStock', { name: option.name, count: option.stock });
  const known = picked.every((option) => option.stock !== undefined);
  const text =
    picked.length === 0
      ? autoLabel
      : picked.length === 1
        ? optionText(picked[0])
        : known
          ? t('cookingWorkbench.autoCookMaterialManyStock', {
              count: picked.length,
              stock: picked.reduce((sum, option) => sum + (option.stock ?? 0), 0),
            })
          : t('cookingWorkbench.autoCookMaterialMany', { count: picked.length });
  const shown = options.filter((option) => matchesHandbookQuery(query, option.name, option.alias));
  const choose = (ids: string[]) => {
    onChange(ids);
    close();
    triggerRef.current?.focus();
  };
  const row = 'flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-bg-hover';

  const menu = open && position && (
    <div
      ref={menuRef}
      id={menuId}
      role="dialog"
      aria-label={ariaLabel}
      data-slot-ingredients-menu
      style={{ top: position.top, bottom: position.bottom, left: position.left, width: position.width, maxHeight: position.maxHeight }}
      className={clsx(
        'mxu-overlay-surface fixed flex flex-col rounded-panel border border-border-strong bg-bg-elevated shadow-[var(--mp-shadow-popover)] outline-none',
        portalZClass,
      )}
    >
      {options.length >= SEARCH_FROM && (
        <div className="shrink-0 border-b border-border/70 p-1.5">
          <SearchInput
            ref={searchRef}
            type="text"
            value={query}
            onChange={setQuery}
            placeholder={t('cookingWorkbench.slotPickerSearchPlaceholder')}
            compact
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {!single && !query.trim() && (
          <button
            type="button"
            className={clsx(row, picked.length === 0 && 'mp-btn-selected')}
            aria-pressed={picked.length === 0}
            data-slot-ingredient=""
            onClick={() => choose([])}
          >
            {autoLabel}
          </button>
        )}
        {shown.map((option) => {
          const active = chosen.has(option.id);
          return (
            <button
              key={option.id}
              type="button"
              role={single ? 'radio' : 'checkbox'}
              aria-checked={active}
              data-slot-ingredient={option.id}
              className={clsx(row, single && active && 'mp-btn-selected')}
              onClick={() =>
                single
                  ? choose([option.id])
                  : onChange(active ? value.filter((id) => id !== option.id) : [...value, option.id])
              }
            >
              {!single && <CheckboxMark state={active ? 'on' : 'off'} />}
              <span className="flex min-w-0 flex-1 items-center gap-1 text-text-primary">
                <span className="truncate">{option.name}</span>
                {option.quality && <SlotQualityTag quality={option.quality} />}
              </span>
              {option.stock !== undefined && <span className="shrink-0 tabular-nums text-text-muted">{option.stock}</span>}
              {option.note && <span className="shrink-0 tabular-nums text-text-muted">{option.note}</span>}
              {single && active && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
            </button>
          );
        })}
        {shown.length === 0 && (
          <p className="px-2.5 py-3 text-center text-xs text-text-muted">{t('cookingWorkbench.slotPickerEmpty')}</p>
        )}
      </div>
      {!single && (
        <p className="shrink-0 border-t border-border/70 px-2.5 py-1.5 text-caption text-text-muted">
          {t('cookingWorkbench.autoCookMaterialManyHint')}
        </p>
      )}
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${ariaLabel}: ${text}`}
        disabled={disabled}
        data-slot-ingredients={value.join(',')}
        onClick={() => setOpen((shownNow) => !shownNow)}
        className={clsx(
          'mp-select-trigger mp-control-sm flex max-w-56 min-w-0 items-center justify-between gap-2 text-left transition-colors',
          disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{text}</span>
        <ChevronDown className={clsx('h-3.5 w-3.5 shrink-0 text-text-secondary transition-transform', open && 'rotate-180')} />
      </button>
      {menu && createPortal(hasWallpaper ? <div className="has-background-image">{menu}</div> : menu, document.body)}
    </>
  );
}
