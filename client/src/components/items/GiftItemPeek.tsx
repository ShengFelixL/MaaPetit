/** 材料、果子和生物的小卡：友邻手册里点开看怎么获得、卖多少钱、背包里有几个 */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { loadBackpack } from '@/records/inventory/store';
import { flowerGiftColors } from '@/catalog/handbookGiftTags';
import { fertilizerEffect } from '@/catalog/cropPlantingLocales';
import { neighborText, handbookName } from '@/catalog/gameNames';
import type { GiftItem } from '@/catalog/handbookGiftItems';
import { ShopSearchButton, type SearchAggregator } from './ShopSearchButton';
import { BackpackBadge, useBackpackEntry } from './BackpackControls';
import { creatureCardInfo } from './creatureCardInfo';
import { HandbookItemIcon } from './HandbookItemIcon';
import { PeekDialog } from '@/components/ui/PeekDialog';

interface Props {
  children?: import('react').ReactNode;
  /** 要看的东西；传 null 表示不显示 */
  item: GiftItem | null;
  /** 把中文名转成当前界面语言 */
  label: (zhText: string) => string;
  onClose: () => void;
  onSearchAggregator?: SearchAggregator;
}

export function GiftItemPeek({ item, ...props }: Props) {
  return item && <PeekCard key={item.id} item={item} {...props} />;
}

/** 怎么获得，和去寄售物品里搜；两样都没有时不写 */
export function HowToGet({ item: { name, creature, material }, onSearchAggregator }: Pick<Props, 'onSearchAggregator'> & { item: GiftItem }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const info = creature && creatureCardInfo(creature, language, t);
  const places = info ? [info.locText, info.seasonPart, info.timePart]
    : (material?.places ?? []).map((names) => handbookName(names, language));
  if (!material && !places.length && !onSearchAggregator) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold text-text-secondary">{t('handbook.living.howToGet')}</p>
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        {material && <span className="font-semibold">{t(`handbook.giftWays.${material.way}`)}</span>}
        {places.map((place) => <span key={place} className="mp-badge mp-badge-neutral">{place}</span>)}
        {onSearchAggregator && <ShopSearchButton name={name} onSearch={onSearchAggregator} channel="consignment" />}
      </div>
    </div>
  );
}

function PeekCard({ children, item, label, onClose, onSearchAggregator }: Props & { item: GiftItem }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const inBag = useBackpackEntry(item.id);
  useEffect(() => { void loadBackpack(); }, []);
  const { flower, fertilizer } = item;
  const colors = flower ? flowerGiftColors(flower.itemId) : [];
  return (
    <PeekDialog
      name={label(item.name)}
      icon={<BackpackBadge entry={inBag}><HandbookItemIcon name={item.name} size={56} /></BackpackBadge>}
      note={item.price !== null && t('handbook.price', { price: item.price })}
      onClose={onClose}
      data-gift-item-peek={item.id}
    >
      <HowToGet item={item} onSearchAggregator={onSearchAggregator} />
      {colors.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <strong>{t('handbook.giftColors')}</strong>
          {colors.map(color => <span key={color} className="mp-badge mp-badge-neutral">{neighborText(color, language)}</span>)}
        </div>
      )}
      {flower && flower.uses.diy.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <strong>{t('handbook.uses')}</strong>
          {flower.uses.diy.map(name => <span key={name} className="mp-badge mp-badge-neutral">{label(name)}</span>)}
        </div>
      )}
      {fertilizer && <p className="text-sm">{fertilizerEffect(fertilizer, language)}</p>}
      {children}
    </PeekDialog>
  );
}
