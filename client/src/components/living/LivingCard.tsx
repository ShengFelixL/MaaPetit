import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { bagEntry, type BagShelf } from '@/utils/bagLiving';
import { livingItemName, livingLabel, type LivingCatalog, type LivingItem } from '@/utils/livingCatalog';
import { ShopSearchButton } from '../aggregator/ShopSearchButton';
import type { HandbookLayout } from '../handbook/HandbookUI';
import { CraftButton } from './CraftButton';
import { livingPlace, livingWaySummary } from './livingCardInfo';
import { LivingThumb } from './LivingThumb';
import { WishButton } from './WishButton';

/** 家具和服饰图鉴共用的卡片：图标、名称、怎么获得，最后是「想要」「自动制作」和「聚合站」。分类和套组在详情里 */
export function LivingCard({ catalog, item, checked, bag, layout, onOpen, onToggle, onSearchAggregator }: {
  catalog: LivingCatalog;
  item: LivingItem;
  checked: boolean;
  bag: BagShelf | undefined;
  layout: HandbookLayout;
  onOpen: (id: string) => void;
  onToggle: (id: string) => void;
  onSearchAggregator?: (query: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const id = String(item.id);
  const name = livingItemName(item, language);
  const place = livingPlace(catalog, item, language);
  const list = layout === 'list';
  return (
    <article
      data-living-card={id}
      className={clsx(
        'relative flex min-w-0 items-center gap-3 rounded-panel border border-border bg-bg-elevated px-3.5 shadow-[var(--mp-card-shadow)] transition-colors hover:border-border-strong',
        list ? 'py-2' : 'py-3',
      )}
    >
      <LivingThumb item={item} size={list ? 48 : 72} checked={checked} onToggle={() => onToggle(id)} bag={bagEntry(bag, id)} />
      <div className={clsx('min-w-0 flex-1', list ? 'flex flex-wrap items-center gap-x-3 gap-y-1' : 'flex flex-col gap-1')}>
        <span className={clsx('flex flex-wrap items-baseline gap-x-2', list && 'min-w-[180px]')}>
          <button
            type="button"
            onClick={() => onOpen(id)}
            className="min-w-0 text-left text-body font-bold text-text-primary [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-panel"
          >
            {name}
          </button>
          {place && <span className="text-caption text-text-secondary" data-living-place>{place}</span>}
        </span>
        {list && item.set && <span className="text-caption text-text-secondary">{livingLabel(item.set, language)}</span>}
        <span className={clsx('text-caption text-text-secondary', list ? 'ml-auto' : 'line-clamp-2')} data-living-way>
          {livingWaySummary(item, language, t)}
        </span>
        <span className={clsx('flex flex-wrap items-center gap-1.5', !list && 'mt-0.5')}>
          <WishButton id={id} name={name} />
          <CraftButton item={item} name={name} />
          {item.glenn !== undefined && onSearchAggregator && (
            <ShopSearchButton name={item.name} onSearch={onSearchAggregator} />
          )}
        </span>
      </div>
    </article>
  );
}
