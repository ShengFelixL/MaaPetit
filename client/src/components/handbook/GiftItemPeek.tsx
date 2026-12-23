/** 材料、果子和生物的小卡：友邻手册里点开看怎么获得、卖多少钱、背包里有几个 */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { loadBagShelves } from '@/services/bagService';
import { handbookName } from '@/utils/handbook';
import type { GiftItem } from '@/utils/handbookGiftItems';
import { ShopSearchButton } from '../aggregator/ShopSearchButton';
import { BagBadge, useBagEntry } from '../living/BagControls';
import { creatureCardInfo } from './creatureCardInfo';
import { HandbookItemIcon } from './HandbookItemIcon';
import { PeekDialog } from './PeekDialog';

interface Props {
  /** 要看的东西；传 null 表示不显示 */
  item: GiftItem | null;
  /** 把中文名转成当前界面语言 */
  label: (zhText: string) => string;
  onClose: () => void;
  onSearchAggregator?: (query: string) => void;
}

export function GiftItemPeek({ item, ...props }: Props) {
  return item && <PeekCard key={item.id} item={item} {...props} />;
}

function PeekCard({ item, label, onClose, onSearchAggregator }: Props & { item: GiftItem }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const inBag = useBagEntry(item.id);
  useEffect(() => { void loadBagShelves(); }, []);
  const { creature, material } = item;
  const info = creature && creatureCardInfo(creature, language, t);
  return (
    <PeekDialog
      name={label(item.name)}
      icon={<BagBadge entry={inBag}><HandbookItemIcon name={item.name} size={56} /></BagBadge>}
      note={item.price !== null && t('handbook.price', { price: item.price })}
      onClose={onClose}
      data-gift-item-peek={item.id}
    >
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-text-secondary">{t('handbook.living.howToGet')}</p>
        {info && (
          <div className="flex flex-wrap items-center gap-1.5">
            {[info.locText, info.seasonPart, info.timePart].map((fact) => (
              <span key={fact} className="mp-badge mp-badge-neutral">{fact}</span>
            ))}
          </div>
        )}
        {material && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">{t(`handbook.giftWays.${material.way}`)}</span>
            {material.islets.map((islet) => (
              <span key={islet.id} className="mp-badge mp-badge-neutral">{handbookName(islet.names, language)}</span>
            ))}
            {material.market && onSearchAggregator && <ShopSearchButton name={item.name} onSearch={onSearchAggregator} />}
          </div>
        )}
      </div>
    </PeekDialog>
  );
}
