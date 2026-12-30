/** 家具和服饰页的「愿望单」页签：想要的物品按来源分组，顶部按币种汇总购买支出 */
import { useMemo } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { removeWishes, useWishlistStore } from '@/records/wishlist/store';
import { isMarked, type Marked } from '@/records/marks';
import type { Wishes } from '@/records/wishlist';
import { COINS, groupWishes, hasTwoWays, MAX_WISH_COUNT, wishGroups, wishMaterials, wishPrice, wishPrices, wishStock, type WishPrice, type WishRow, type WishSection } from '@/records/wishlist';
import { livingItemName, livingLabel, livingMaterialName, livingWays, type LivingCatalog } from '@/catalog/livingCatalog';
import { ShopSearchButton } from '@/components/items/ShopSearchButton';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { HandbookSection } from '@/components/ui/HandbookUI';
import { BackpackCount } from '@/components/items/BackpackControls';
import { entryOf, type Inventory } from '@/records/inventory';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { undoToast } from '@/components/ui/undoToast';
import { CraftButton } from '@/components/items/CraftButton';
import { livingWayLabel } from '@/components/items/livingCardInfo';
import { GOLD_CLASS, LivingQuantity, MAIN_CLASS, MaterialChip, ROW_CLASS, STEP_CLASS } from './LivingList';
import { LivingSearch } from './LivingSearch';
import { WishImport } from './CraftPresets';
import { WishShops } from './WishShops';

export function Wishlist({ catalog, wishes, browseLabel, owned, inventory, onOpen, onCraft, onSearchAggregator }: {
  catalog: LivingCatalog;
  /** 读到了的愿望单，家具和服饰的都在里面 */
  wishes: Wishes;
  /** 图鉴页签的名字，愿望单为空时提示去那里加 */
  browseLabel: string;
  owned: Marked;
  inventory: Inventory | null;
  /** 打开一件物品的详情 */
  onOpen: (id: string) => void;
  onCraft?: () => void;
  onSearchAggregator?: (query: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const change = useWishlistStore((state) => state.change);
  const wished = useMemo(() => new Set(Object.keys(wishes)), [wishes]);
  const groups = useMemo(() => groupWishes(catalog, wishes), [catalog, wishes]);
  const materials = useMemo(() => wishMaterials(catalog, groups.craft), [catalog, groups]);
  const sections = useMemo(() => wishGroups(catalog, groups), [catalog, groups]);
  const rows = sections.flatMap(section => section.rows);
  const collected = rows.filter(({ id }) => isMarked(owned, id));
  const removeCollected = async () => {
    const putBack = await removeWishes(collected.map(({ id }) => id));
    if (putBack) undoToast(t('handbook.living.wishRemoved', { kinds: collected.length }), putBack, t);
  };
  const prices = wishPrices(groups);
  const amountOf = ({ currency, amount }: WishPrice) => currency === COINS
    ? t('handbook.coinsAmount', { price: amount })
    : `${amount} ${livingLabel(currency, language)}`;
  const titles = {
    craft: t('handbook.living.craft'),
    glenn: t('handbook.living.glenn'),
  };

  const row = (section: WishSection, source: string, entry: WishRow, index: number) => {
    const { id, item, count } = entry;
    const cost = wishPrice(section, entry);
    const held = entryOf(inventory, id);
    const stock = wishStock(held);
    const name = livingItemName(item, language);
    const set = (next: number) => void change({ [id]: { ...wishes[id], count: next } });
    const note = section === 'craft'
      ? Object.entries(item.craft ?? {})
        .map(([material, each]) => `${livingMaterialName(catalog.materialName(material), language)} ×${each * count}`)
        .join(' · ')
      : section === 'other'
        ? livingWays(item).filter(way => way !== source).map(way => livingWayLabel(way, language, t)).join(' · ')
        : '';
    return (
      <li key={id} data-wish-row={id} className={ROW_CLASS}>
        <span className="w-5 text-center text-caption tabular-nums text-text-muted" data-wish-index>{index + 1}</span>
        <HandbookItemIcon name={item.name} size={40} />
        <div className={MAIN_CLASS}>
          <div className="flex flex-wrap items-center gap-x-2">
            <button type="button" onClick={() => onOpen(id)} className="text-left text-body font-bold text-text-primary hover:text-accent">
              {name}
            </button>
            {isMarked(owned, id) && (
              <span className="mp-pill mp-pill-sm mp-pill-neutral">
                {t('handbook.labels.owned')}
              </span>
            )}
            <BackpackCount entry={held} />
            {stock !== null && stock >= count && (
              <span className="mp-pill mp-pill-sm mp-pill-ok" data-wish-enough>{t('handbook.living.wishEnough')}</span>
            )}
          </div>
          {note && <p className="text-caption text-text-secondary">{note}</p>}
        </div>
        {hasTwoWays(item) && section !== 'other' && (
          <SelectDropdown
            ariaLabel={`${t('handbook.living.howToGet')} · ${name}`}
            value={section}
            onChange={(value) => void change({ [id]: { count, way: value as 'craft' | 'glenn' } })}
            align="end"
            minMenuWidth={132}
            triggerClassName="h-7 rounded-md border border-border bg-bg-elevated px-2 text-xs text-text-primary hover:border-border-strong transition-colors"
            options={(['craft', 'glenn'] as const).map((value) => ({ value, label: titles[value] }))}
          />
        )}
        {section === 'craft' && <CraftButton item={item} name={name} />}
        {cost && <span className={`ml-auto text-sm font-semibold tabular-nums ${GOLD_CLASS}`} data-wish-price>{amountOf(cost)}</span>}
        {section === 'glenn' && onSearchAggregator && <ShopSearchButton name={item.name} onSearch={onSearchAggregator} />}
        <div className="inline-flex w-[144px] shrink-0 items-center justify-end gap-1">
          <LivingQuantity name={name} label={t('handbook.living.wishHowMany')} count={count} max={MAX_WISH_COUNT}
            onChange={(next) => set(Math.round(next))} />
          <button type="button" className={STEP_CLASS} onClick={() => void change({ [id]: null })}
            data-mp-tooltip={t('handbook.living.wishRemove')} aria-label={`${t('handbook.living.wishRemove')} · ${name}`}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </li>
    );
  };

  return (
    <div className="flex flex-1 flex-col gap-3" data-wish-list>
      <div className="flex flex-wrap items-center gap-2">
        <LivingSearch
          catalog={catalog} exclude={wished} mode="wish"
          placeholder={t('handbook.living.wishSearch')} noMatch={t('handbook.living.wishNoMatch')}
          onAdd={(id) => void change({ [id]: { count: 1 } })}
        />
        {rows.length > 0 && <p className="ml-auto text-caption tabular-nums text-text-secondary">
          {t('handbook.living.wishSummary', { kinds: rows.length, pieces: rows.reduce((sum, { count }) => sum + count, 0) })}
        </p>}
        {collected.length > 0 && (
          <button type="button" className="mp-btn mp-btn-xs mp-btn-ghost mp-btn-destructive" data-wish-remove-owned
            onClick={() => void removeCollected()}>
            {t('handbook.living.wishRemoveOwned', { kinds: collected.length })}
          </button>
        )}
      </div>
      {!rows.length && (
        <div
          data-wish-empty
          className="flex min-h-[160px] flex-1 items-center justify-center rounded-md border border-dashed border-border bg-bg-elevated px-4 text-center text-sm text-text-secondary"
        >
          {t('handbook.living.wishEmpty', { tab: browseLabel })}
        </div>
      )}
      {prices.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-bg-elevated px-4 py-2" data-wish-total>
          <span className="text-sm font-bold text-text-primary">{t('craftQueue.total')}</span>
          <div className={`ml-auto flex flex-col items-end text-sm font-bold tabular-nums ${GOLD_CLASS}`} data-wish-cost>
            {prices.map(price => (
              <span key={price.currency} data-wish-currency={price.currency}>
                {t('handbook.living.wishTotal', { amount: amountOf(price) })}
              </span>
            ))}
          </div>
        </div>
      )}
      {sections.map(({ section, source, rows: items, subtotals }) => {
        const title = section !== 'other' ? titles[section]
          : source === '星海唤舟' ? t('handbook.living.wishStar')
            : source === 'other' ? t('handbook.living.wishOther') : livingWayLabel(source, language, t);
        return (
          <HandbookSection key={source} title={title} actions={section === 'craft' && onCraft ? (
            <WishImport catalog={catalog} onImported={onCraft} />
          ) : subtotals.map(price => (
            <span key={price.currency} className={`text-sm font-semibold tabular-nums ${GOLD_CLASS}`} data-wish-subtotal={source}>
              {t('handbook.living.wishSubtotal', { amount: amountOf(price) })}
            </span>
          ))}>
            {section === 'craft' && materials.length > 0 && (
              <ul className="flex flex-wrap gap-1.5 border-b border-border/60 pb-3" data-wish-materials aria-label={t('handbook.living.wishMaterials')}>
                {materials.map(({ name, count }) => (
                  <MaterialChip key={name} name={name} language={language}>
                    <span className="tabular-nums text-text-secondary">×{count}</span>
                  </MaterialChip>
                ))}
              </ul>
            )}
            {section === 'glenn' && <WishShops />}
            <ul className="divide-y divide-border/60" data-wish-section={source}>
              {items.map((entry, index) => row(section, source, entry, index))}
            </ul>
          </HandbookSection>
        );
      })}
    </div>
  );
}
