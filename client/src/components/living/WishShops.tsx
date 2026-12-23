/** 愿望单「格连商店」一段下面的「去哪几家买」：点了才查，列出今天跑得最少的几家店 */
import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Loader2, Navigation, Shuffle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { aggregatorWindowStartMs } from '@/services/aggregatorService';
import {
  getStarVisitAvailability,
  getStarVisitUnavailableHintKey,
  startOneClickStarVisit,
  stopStarVisit,
  useStarVisitStore,
} from '@/services/starVisitService';
import {
  findShops,
  markBought,
  purchasesLeft,
  setPurchasesLeft,
  shopDay,
  skipShop,
  useWishShops,
  type ShopSearch,
} from '@/services/wishShopsService';
import { useAppStore } from '@/stores/appStore';
import { useWishlistStore } from '@/stores/wishlistStore';
import { livingItemName } from '@/utils/livingCatalog';
import { isTauri } from '@/utils/paths';
import { DAILY_PURCHASES, planShopStops, type ShopStop } from '@/utils/wishShops';
import { NumberInput } from '../FormControls';
import { HandbookItemIcon } from '../handbook/HandbookItemIcon';

const CODE_CLASS = 'inline-flex items-center gap-1 h-6 px-2 rounded-sm bg-[var(--mp-accent-soft)] text-accent text-xs font-semibold hover:brightness-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0';
const DAY_MS = 86_400_000;

export function WishShops() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const wishes = useWishlistStore((state) => state.wishes);
  const source = useAppStore((state) => state.aggregatorSource);
  const { progress, search, skipped, quota } = useWishShops();
  const left = purchasesLeft({ quota });
  const today = search?.day === shopDay() ? search : null;
  useNextDay(Boolean(search));

  /** 查过的里面现在还想要的 */
  const wants = useMemo(
    () => new Map([...today?.items.keys() ?? []].flatMap((id) => (wishes[id] ? [[id, wishes[id].count] as const] : []))),
    [today, wishes],
  );
  const stops = useMemo(() => {
    if (!today) return [];
    return planShopStops(wants, new Map([...today.offers].filter(([star]) => !skipped.has(star))), left);
  }, [today, wants, skipped, left]);
  // 国际服的数据源结构不同，还没有做
  if (source && source !== 'cn') return null;

  const names = (ids: readonly string[]) => ids.map((id) => livingItemName(today!.items.get(id)!, language)).join(t('handbook.living.shops.separator'));
  const sold = new Set([...today?.offers.values() ?? []].flatMap((ids) => [...ids]));
  const failed = (today?.failed ?? []).filter((id) => wants.has(id));
  const unsold = [...wants.keys()].filter((id) => !sold.has(id) && !failed.includes(id));
  const pieces = stops.reduce((sum, { items }) => sum + items.reduce((count, item) => count + item.count, 0), 0);

  return (
    <div className="mt-3 space-y-2 border-t border-border/60 pt-3" data-wish-shops>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button type="button" className="mp-btn mp-btn-sm" disabled={progress !== null} onClick={() => void findShops()} data-wish-shops-find>
          {progress && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t(progress ? 'handbook.living.shops.searching' : today ? 'handbook.living.shops.again' : 'handbook.living.shops.find', progress ?? {})}
        </button>
        <label className="inline-flex items-center gap-1.5 text-caption text-text-secondary">
          {t('handbook.living.shops.left')}
          <NumberInput value={left} min={0} max={DAILY_PURCHASES} onChange={setPurchasesLeft}
            className="!w-12 !px-1 text-center tabular-nums" />
        </label>
        <p className="text-caption text-text-secondary">{t('handbook.living.shops.rule', { max: DAILY_PURCHASES })}</p>
      </div>
      {search && !today && !progress && (
        <p role="note" className="text-sm text-text-secondary" data-wish-shops-expired>{t('handbook.living.shops.expired')}</p>
      )}
      {today && !progress && (
        <>
          <p className="text-sm font-semibold text-text-primary" data-wish-shops-summary>
            {stops.length
              ? t('handbook.living.shops.summary', { pieces, shops: stops.length })
              : t(!left ? 'handbook.living.shops.usedUp' : 'handbook.living.shops.none')}
          </p>
          {stops.length > 0 && (
            <ol className="divide-y divide-border/60">
              {stops.map((stop) => <Stop key={stop.star} stop={stop} search={today} language={language} />)}
            </ol>
          )}
          <p className="text-caption text-text-secondary">
            {t('handbook.living.shops.checked', { time: new Date(today.at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' }), kinds: today.items.size })}
            {unsold.length > 0 && ` ${t('handbook.living.shops.unsold', { names: names(unsold) })}`}
            {failed.length > 0 && ` ${t('handbook.living.shops.failed', { names: names(failed) })}`}
          </p>
        </>
      )}
    </div>
  );
}

/** 过了刷新时间，把昨天的结果收起来 */
function useNextDay(waiting: boolean): void {
  const [, wake] = useState(0);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setTimeout(() => wake((count) => count + 1), aggregatorWindowStartMs('shop_items') + DAY_MS - Date.now() + 1000);
    return () => window.clearTimeout(timer);
  }, [waiting]);
}

function Stop({ stop: { star, items }, search, language }: { stop: ShopStop; search: ShopSearch; language: string }) {
  const { t } = useTranslation();
  const copy = async () => {
    const { copyTextToClipboard } = await import('../aggregator/aggregatorUtils');
    if (await copyTextToClipboard(star)) toast.success(t('aggregator.copied'));
    else toast.error(t('aggregator.copyFailed'));
  };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2" data-wish-shop={star}>
      <button type="button" className={`${CODE_CLASS} font-mono`} onClick={() => void copy()} data-mp-tooltip={t('aggregator.copyIdentity')}>
        <Copy className="h-3 w-3 shrink-0" />{star}
      </button>
      <VisitButton star={star} />
      <ul className="flex min-w-[180px] flex-1 flex-wrap items-center gap-x-3 gap-y-1">
        {items.map(({ id, count }) => {
          const item = search.items.get(id);
          return item && (
            <li key={id} className="inline-flex items-center gap-1 text-sm text-text-primary">
              <HandbookItemIcon name={item.name} size={24} />
              {livingItemName(item, language)}{count > 1 && ` ×${count}`}
            </li>
          );
        })}
      </ul>
      <button type="button" className="mp-btn mp-btn-sm" onClick={() => markBought(items)} data-wish-shop-bought
        data-mp-tooltip={t('handbook.living.shops.boughtHint')}>
        <Check className="h-3.5 w-3.5" />{t('handbook.living.shops.bought')}
      </button>
      <button type="button" className="mp-btn mp-btn-sm" onClick={() => skipShop(star)} data-wish-shop-skip
        data-mp-tooltip={t('handbook.living.shops.skipHint')}>
        <Shuffle className="h-3.5 w-3.5" />{t('handbook.living.shops.skip')}
      </button>
    </li>
  );
}

/** 和聚合站卡片上的「一键前往」相同：用不了时变灰，悬停说明原因（例如网页端） */
function VisitButton({ star }: { star: string }) {
  const { t } = useTranslation();
  const visit = useStarVisitStore();
  const backendOS = useAppStore((state) => state.backendOS);
  const projectInterface = useAppStore((state) => state.projectInterface);
  const hasRunningInstance = useAppStore((state) => state.instances.some((instance) => instance.isRunning));
  const preferredControllerName = useAppStore((state) => {
    const active = state.instances.find((instance) => instance.id === state.activeInstanceId);
    return (state.activeInstanceId ? state.selectedController[state.activeInstanceId] : undefined) || active?.controllerName;
  });
  const here = visit.phase !== 'idle' && visit.targetCode === star;
  const availability = getStarVisitAvailability({
    isDesktopRuntime: isTauri(), backendOS, projectInterface, preferredControllerName, hasRunningInstance, visitPhase: visit.phase,
  });
  const hint = here ? t('aggregator.starVisit.cancelAction')
    : availability.available ? t('aggregator.starVisit.buttonTitle', { code: star })
      : t(getStarVisitUnavailableHintKey(availability.reason));
  return (
    <button type="button" className={`${CODE_CLASS} border border-[var(--mp-selected-border)]`} data-wish-shop-visit={star}
      data-mp-tooltip={hint} aria-label={`${t('aggregator.starVisit.action')} ${star}`}
      disabled={here ? visit.phase === 'stopping' : !availability.available}
      onClick={() => (here ? stopStarVisit() : void startOneClickStarVisit(star))}>
      {here ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> : <Navigation className="h-3 w-3 shrink-0" />}
      {t(!here ? 'aggregator.starVisit.action' : visit.phase === 'stopping' ? 'aggregator.starVisit.stoppingShort' : 'aggregator.starVisit.visitingShort')}
    </button>
  );
}
