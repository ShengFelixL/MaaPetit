/**
 * 家具、服饰的轻量卡：友邻手册里看到喜欢的家具或衣服时原地弹出，和 RecipePeekCard 一样不销毁友邻手册。
 * 只答最常问的三件事：怎么获得、哪里买、收集了没有；完整资料在家具、服饰页面。
 */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { loadBagShelves } from '@/services/bagService';
import { useHandbookProgress } from '@/hooks/useHandbookProgress';
import { livingItemName, livingLabel } from '@/utils/livingCatalog';
import type { LivingEntry } from '@/utils/livingLookup';
import { neighborVersionId } from '@/utils/neighborVersion';
import { HandbookItemIcon } from '../handbook/HandbookItemIcon';
import { PeekDialog } from '../handbook/PeekDialog';
import { BagBadge, useBagEntry } from './BagControls';
import { neighborWay } from './livingCardInfo';
import { LivingThumb } from './LivingThumb';
import { LivingWays } from './LivingWays';

interface Props {
  /** 要看的物品；传 null 表示不显示 */
  entry: LivingEntry | null;
  onClose: () => void;
  onSearchAggregator?: (query: string) => void;
  /** 当作送友邻的礼物来看：服饰写友邻版的，不写普通款的 */
  gift?: boolean;
}

export function LivingPeekCard({ entry, ...props }: Props) {
  return entry && <PeekCard key={entry.item.id} entry={entry} {...props} />;
}

function PeekCard({ entry: { catalog, item }, onClose, onSearchAggregator, gift = false }: Props & { entry: LivingEntry }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const { owned, saveFailed, toggle } = useHandbookProgress(catalog.progressKey, catalog.ids, true);
  const id = String(item.id);
  const name = livingItemName(item, language);
  const text = (value: string) => livingLabel(value, language);
  const members = item.set ? catalog.sets.get(item.set) ?? [] : [];
  const traits = [
    [text(catalog.kindName(item.kind)), ...(item.sub ? [text(item.sub)] : [])].join(' · '),
    ...(item.size ? [t('handbook.living.sizeValue', { width: item.size[0], depth: item.size[1] })] : []),
    ...(item.dye ? [t('handbook.living.dye')] : []),
  ];

  const neighborVersion = gift && catalog.id === 'clothing';
  const inBag = useBagEntry(neighborVersion ? neighborVersionId(id) : null);
  useEffect(() => {
    if (neighborVersion) void loadBagShelves();
  }, [neighborVersion]);

  return (
    <PeekDialog
      name={name}
      icon={neighborVersion
        ? <BagBadge entry={inBag}><HandbookItemIcon name={item.name} size={56} /></BagBadge>
        : <LivingThumb item={item} size={56} checked={owned.has(id)} onToggle={() => toggle(id)} />}
      note={t(neighborVersion ? 'handbook.living.neighborOutfits' : owned.has(id) ? 'handbook.labels.owned' : 'handbook.labels.missing')}
      onClose={onClose}
      data-living-peek={id}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {traits.map((trait) => (
          <span key={trait} className="mp-badge mp-badge-neutral">{trait}</span>
        ))}
      </div>

      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-text-secondary">{t('handbook.living.howToGet')}</p>
        {neighborVersion ? (
          <p className="text-sm font-semibold tabular-nums" data-living-way="neighbor">{neighborWay(item, t)}</p>
        ) : <LivingWays catalog={catalog} item={item} onSearchAggregator={onSearchAggregator} />}
      </div>

      {!neighborVersion && item.set && members.length > 1 && (
        <p className="text-sm text-text-secondary">
          {t('handbook.living.set')} · {text(item.set)} · {t('handbook.collectedCount', {
            count: members.filter((member) => owned.has(String(member.id))).length,
            total: members.length,
          })}
        </p>
      )}
      {saveFailed && <p role="alert" className="text-xs text-warning">{t('common.workbenchSaveFailed')}</p>}
    </PeekDialog>
  );
}
