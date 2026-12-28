import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { uiLanguage } from '@/i18n';
import { CollectIcon, CollectIconHint } from '@/components/items/CollectIcon';
import { HandbookBatchMarkButton } from '@/components/items/HandbookBatchMarkButton';
import { lastRead } from '@/records/account';
import { isMarked, matchesProgress } from '@/records/marks';
import { together, useAccountChoice, useRecordNotice } from '@/records/account/store';
import { useCookingRecordStore } from '@/records/cooking/store';
import { useBackpack } from '@/records/inventory/store';
import { useHandbookMarks } from '@/records/marks/store';
import { daysUntilBirthday, handbookName, hasNeighborText, neighborBondUnlock, neighborText } from '@/catalog/gameNames';
import { recipeByName } from '@/catalog/handbookCooking';
import { filterNeighbors, neighborById, neighborHandbook, neighbors, type Gift } from '@/catalog/handbookNeighbors';
import { isletById } from '@/catalog/handbookStarsea';
import { AccountPicker } from '@/components/ui/AccountPicker';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { PageHeaderTabs } from '@/components/ui/PageFrame';
import { HandbookItemIcon } from '@/components/items/HandbookItemIcon';
import { RecipePeekCard } from '@/components/items/RecipePeekCard';
import { GiftItemPeek } from '@/components/items/GiftItemPeek';
import { GiftTagPeek } from './GiftTagPeek';
import { GiftPlanPanel } from './GiftPlanPanel';
import { NeighborGifts } from './NeighborGifts';
import { NeighborScanControls } from './NeighborScanControls';
import { useLivingEntries } from './useLivingEntries';
import { BackpackControls } from '@/components/items/BackpackControls';
import { LivingPeekCard } from '@/components/items/LivingPeekCard';
import { marketItemName } from '@/components/aggregator/aggregatorLocale';
import type { SearchMarket } from '@/components/items/ShopSearchButton';
import { giftItem } from '@/catalog/handbookGiftItems';
import { BACKPACK_SECTIONS } from '@/catalog/backpackTabs';
import type { GiftReaction } from '@/catalog/neighborGifts';
import { countText } from '@/utils/uiText';
import { foundCount, foundState, giftKey, metNeighbors, NEXT_FOUND, type MetNeighbors, type NeighborsFound } from '@/records/neighbors';
import { useNeighborRecord } from '@/records/neighbors/store';
import {
  HandbookChoice,
  HandbookHero,
  HandbookLayoutToggle,
  HandbookLink,
  HandbookModal,
  HandbookProgressPill,
  HandbookSearch,
  HandbookSection,
  HandbookTabLabel,
  handbookControl,
  type HandbookLayout,
  type ProgressFilter,
} from '@/components/ui/HandbookUI';
import { RecordLine } from '@/components/items/RecordLine';

const TABS = ['browse', 'gifts'] as const;

type NeighborItem = (typeof neighbors)[number];

interface NeighborCollectionViewProps {
  items: readonly NeighborItem[];
  known: MetNeighbors;
  language: string;
  /** 解锁过哪些喜好；还没读到记录时没有 */
  found: NeighborsFound | undefined;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
}

/** 解锁了几条喜好；没有记录的不写 */
function FoundBadge({ neighbor, found }: { neighbor: NeighborItem; found: NeighborsFound | undefined }) {
  const { t } = useTranslation();
  const counted = foundCount(neighbor, found?.[neighbor.id]);
  return counted && (
    <span className="mp-badge mp-badge-neutral shrink-0 font-medium text-text-secondary tabular-nums" data-neighbor-found={neighbor.id}>
      {t('handbook.giftsFound', counted)}
    </span>
  );
}

/** 头像，点它切换已结识；肯定已经结识的只显示 */
function MetIcon({ id, label, known: { met, certain }, onToggle, className, children }: Pick<NeighborCollectionViewProps, 'known' | 'onToggle'> & {
  id: string;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (certain.has(id)) return <span role="img" aria-label={`${t('handbook.met')} · ${label}`} className={className}>{children}</span>;
  return (
    <CollectIcon checked={isMarked(met, id)} label={`${t('handbook.markMet')} · ${label}`} onToggle={() => onToggle(id)} className={className}>
      {children}
    </CollectIcon>
  );
}

function NeighborListView({ items, known, language, found, onSelect, onToggle }: NeighborCollectionViewProps) {
  const { t } = useTranslation();
  return (
    <div className="@container w-full" data-neighbor-list-stage="true">
      <div className="hidden @[940px]:grid @[940px]:grid-cols-[240px_minmax(0,1fr)_200px_116px] @[1120px]:grid-cols-[268px_minmax(0,1fr)_224px_128px] @[1400px]:grid-cols-[300px_minmax(0,1fr)_252px_142px] items-center gap-3 @[1120px]:gap-3.5 @[1400px]:gap-5 px-3.5 @[1120px]:px-4 @[1400px]:px-5 pt-0.5 pb-1.5 text-caption font-semibold text-text-muted">
        <span>{t('handbook.neighborColNeighbor')}</span>
        <span>{t('handbook.neighborColHobbies')}</span>
        <span>{t('handbook.signatureRecipe')}</span>
        <span className="text-right">{t('handbook.neighborColBirthday')}</span>
      </div>
      <div className="flex flex-col gap-3.5 @[940px]:gap-2 pt-2 pr-2 @[940px]:pt-0 @[940px]:pr-0">
        {items.map((item) => {
          const displayName = handbookName(item.names, language);
          const recipeName = handbookName(item.recipe.names, language);
          const hobbiesText = item.hobbies.slice(0, 2).map((hobby) => neighborText(hobby, language)).join(' · ');
          const daysLeft = daysUntilBirthday(item.birthday.month, item.birthday.day);
          return (
            <article
              key={item.id}
              data-neighbor-list-row={item.id}
              className="relative min-w-0 mp-surface hover:border-border-strong transition-colors py-3.5 px-4 @[940px]:py-2.5 @[940px]:px-3.5 @[1120px]:px-4 @[1400px]:px-5 flex flex-col gap-3 @[940px]:grid @[940px]:grid-cols-[240px_minmax(0,1fr)_200px_116px] @[1120px]:grid-cols-[268px_minmax(0,1fr)_224px_128px] @[1400px]:grid-cols-[300px_minmax(0,1fr)_252px_142px] @[940px]:items-center @[940px]:gap-3 @[1120px]:gap-3.5 @[1400px]:gap-5"
            >
              <div className="flex items-start gap-4 @[940px]:gap-3 min-w-0">
                <MetIcon
                  id={item.id}
                  label={displayName}
                  known={known}
                  onToggle={onToggle}
                  className="w-[72px] h-[72px] p-1 @[940px]:w-[50px] @[940px]:h-[50px] @[1120px]:w-[54px] @[1120px]:h-[54px] @[1400px]:w-[58px] @[1400px]:h-[58px] @[940px]:p-[3px] rounded-full shrink-0 bg-bg-panel border border-border/70 inline-flex items-center justify-center overflow-hidden"
                >
                  <HandbookItemIcon name={item.names['zh-CN']} size={64} rounded className="!w-full !h-full" />
                </MetIcon>
                <div className="flex-1 min-w-0 pt-[1px] flex flex-col gap-[5px]">
                  <button
                    type="button"
                    onClick={() => onSelect(item.id)}
                    className="text-heading @[940px]:text-heading font-bold @[940px]:leading-5 text-text-primary pr-3.5 @[940px]:pr-0 truncate text-left after:absolute after:inset-0 after:rounded-panel"
                  >
                    {displayName}
                  </button>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="mp-badge mp-badge-neutral font-medium text-text-secondary">
                      {neighborText(item.nickname, language)}
                    </span>
                    <FoundBadge neighbor={item} found={found} />
                    <span className="inline-flex @[940px]:hidden items-center px-[5px] py-[1.5px] rounded-xs bg-bg-panel text-caption font-medium text-text-secondary tabular-nums">
                      {t('handbook.birthday', item.birthday)}
                    </span>
                    <span
                      data-neighbor-l2-countdown={item.id}
                      className="inline-flex @[940px]:hidden items-center px-[5px] py-[1.5px] rounded-xs bg-[var(--mp-accent-soft)] text-caption font-medium text-accent tabular-nums"
                    >
                      {daysLeft ? t('handbook.daysUntil', { count: daysLeft }) : t('handbook.today')}
                    </span>
                  </div>
                </div>
              </div>

              <div className="hidden @[940px]:flex items-center min-w-0">
                <span className="mp-pill neutral !rounded-xs !h-6 !px-2 !text-caption truncate max-w-full">
                  {hobbiesText}
                </span>
              </div>

              <div className="hidden @[940px]:flex items-center gap-1.5 min-w-0">
                <span className="inline-flex items-center gap-1.5 h-6 px-2 rounded-xs border border-border bg-bg-canvas text-caption font-medium text-text-primary max-w-full">
                  <HandbookItemIcon name={item.recipe.names['zh-CN']} size={16} />
                  <span className="truncate">{recipeName}</span>
                </span>
              </div>

              <div className="hidden @[940px]:flex flex-col items-end gap-0.5 tabular-nums whitespace-nowrap">
                <span className="text-body font-semibold text-text-primary">{t('handbook.birthday', item.birthday)}</span>
                <span className="text-caption text-text-muted">
                  {daysLeft ? t('handbook.daysUntil', { count: daysLeft }) : t('handbook.today')}
                </span>
              </div>

              <div className="mt-auto pt-1.5 flex @[940px]:hidden items-center justify-between gap-2 text-caption leading-4 text-text-muted">
                <span className="inline-flex items-center gap-1.5 min-w-0 text-text-primary font-medium">
                  <HandbookItemIcon name={item.recipe.names['zh-CN']} size={16} />
                  <span className="truncate">{recipeName}</span>
                </span>
                <span className="mp-pill neutral !rounded-xs !h-6 !px-2 !text-caption truncate max-w-[55%]">
                  {hobbiesText}
                </span>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

function NeighborGridView({ items, known, language, found, onSelect, onToggle }: NeighborCollectionViewProps) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(285px,1fr))] gap-4 pt-2 pr-2 items-stretch" data-neighbor-grid="true">
      {items.map((item) => {
        const displayName = handbookName(item.names, language);
        const recipeName = handbookName(item.recipe.names, language);
        const hobbiesText = item.hobbies.slice(0, 2).map((hobby) => neighborText(hobby, language)).join(' · ');
        const daysLeft = daysUntilBirthday(item.birthday.month, item.birthday.day);
        return (
          <article
            key={item.id}
            data-neighbor-card={item.id}
            className="relative @container min-w-0 mp-surface py-3.5 px-[clamp(14px,5cqi,18px)] hover:border-border-strong transition-colors flex flex-col gap-3"
          >
            <div className="flex items-start gap-[clamp(16px,5.5cqi,20px)] min-w-0">
              <MetIcon
                id={item.id}
                label={displayName}
                known={known}
                onToggle={onToggle}
                className="w-[72px] h-[72px] rounded-full p-1 bg-bg-panel border border-border/70 shrink-0 inline-flex items-center justify-center overflow-hidden"
              >
                <HandbookItemIcon name={item.names['zh-CN']} size={64} rounded />
              </MetIcon>
              <div className="flex-1 min-w-0 min-h-[72px] pt-[1px] flex flex-col gap-[5px]">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelect(item.id)}
                    className="min-w-0 text-heading font-bold text-text-primary truncate text-left after:absolute after:inset-0 after:rounded-panel"
                  >
                    {displayName}
                  </button>
                  <FoundBadge neighbor={item} found={found} />
                </div>
                <div className="flex items-center gap-1 whitespace-nowrap overflow-hidden min-w-0">
                  <span className="mp-badge mp-badge-neutral font-medium text-text-secondary min-w-0 truncate">
                    {neighborText(item.nickname, language)}
                  </span>
                  <span className="mp-badge mp-badge-neutral font-medium text-text-secondary shrink-0 tabular-nums">
                    {t('handbook.birthday', item.birthday)}
                  </span>
                </div>
                <div className="flex items-center min-h-[22px]">
                  <span className="mp-pill neutral !h-[22px] !rounded-xs !px-2 !text-caption truncate max-w-full">
                    {hobbiesText}
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-auto pt-1.5 flex items-center justify-between gap-2 text-caption leading-4 text-text-muted">
              <span className="inline-flex items-center gap-1.5 min-w-0 text-text-primary font-medium">
                <HandbookItemIcon name={item.recipe.names['zh-CN']} size={18} />
                <span className="truncate">{recipeName}</span>
              </span>
              <span className="shrink-0 tabular-nums whitespace-nowrap">
                {daysLeft ? t('handbook.daysUntil', { count: daysLeft }) : t('handbook.today')}
              </span>
            </div>
          </article>
        );
      })}
    </div>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  navigationBack?: () => void;
  variant?: 'modal' | 'page';
  backBanner?: ReactNode;
  initialNeighborId?: string | null;
  jumpSeq?: number;
  onJumpToRecipe?: (recipeId: string) => void;
  onJumpToStarsea?: (isletId: string) => void;
  onSearchAggregator?: SearchMarket;
}

export function NeighborWorkbenchModal({
  open,
  onClose,
  navigationBack,
  variant = 'modal',
  backBanner,
  initialNeighborId,
  jumpSeq,
  onJumpToRecipe,
  onJumpToStarsea,
  onSearchAggregator,
}: Props) {
  const { t, i18n } = useTranslation();
  const language = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
  const isPage = variant === 'page';
  const [id, setId] = useState(initialNeighborId);
  const [tab, setTab] = useState<(typeof TABS)[number]>('browse');
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<ProgressFilter>('all');
  const [layout, setLayout] = useState<HandbookLayout>('grid');
  const [peekRecipeId, setPeekRecipeId] = useState<string | null>(null);
  const [peekTag, setPeekTag] = useState<(Gift & { reaction: GiftReaction }) | null>(null);
  const [peekLiving, setPeekLiving] = useState<{ name: string; gift: boolean } | null>(null);
  const [peekItem, setPeekItem] = useState<string | null>(null);
  const { load: loadRecord, change: changeRecord, ...recordState } = useNeighborRecord();
  const record = lastRead(recordState);
  const recordNotice = useRecordNotice(useNeighborRecord);
  // 礼物推荐照这两份挑
  const [backpackNotice, cookingNotice] = [useRecordNotice(useBackpack), useRecordNotice(useCookingRecordStore)];
  const { marked, notice, toggle, mark } = useHandbookMarks(
    neighborHandbook,
    open,
    (neighborId) => {
      const neighbor = neighborById.get(neighborId);
      return neighbor ? handbookName(neighbor.names, language) : undefined;
    },
  );
  const accountChoice = useAccountChoice(record?.accounts);
  const accountPicker = accountChoice && accountChoice.accounts.length > 1 && <AccountPicker {...accountChoice} />;
  useEffect(() => {
    if (open) void loadRecord();
  }, [open, loadRecord]);
  const knownMet = useMemo(() => metNeighbors(marked, record), [marked, record]);
  const { met: owned, certain, count: metCount } = knownMet;

  const lastAppliedJumpSeqRef = useRef<number>(0);
  const initializedModalRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (isPage && jumpSeq !== undefined) {
      if (jumpSeq === 0 || jumpSeq === lastAppliedJumpSeqRef.current) return;
      lastAppliedJumpSeqRef.current = jumpSeq;
    } else if (!isPage) {
      if (initializedModalRef.current) return;
      initializedModalRef.current = true;
    }
    if (initialNeighborId !== undefined) {
      setId(initialNeighborId);
    }
  }, [open, isPage, jumpSeq, initialNeighborId]);

  const neighbor = id ? neighborById.get(id) : undefined;
  const choosing = isPage && tab === 'gifts';
  const living = useLivingEntries(open && (neighbor !== undefined || choosing));
  const met = useMemo(() => neighbors.filter(({ id: known }) => (owned ?? certain).has(known)), [owned, certain]);
  const counted = neighbor && foundCount(neighbor, record?.found[neighbor.id]);
  /** 手动改一条喜好解锁了没有 */
  const toggleFound = (reaction: GiftReaction, gift: Gift) => {
    if (!neighbor || !record) return;
    const next = NEXT_FOUND[foundState(record.found[neighbor.id], reaction, gift)];
    void changeRecord({ found: { [neighbor.id]: { [reaction]: { [giftKey(gift)]: next } } } });
  };
  const outfit = neighbor?.bestieOutfit?.names['zh-CN'];
  const visible = filterNeighbors(query).filter(({ id: known }) => matchesProgress(mode, certain.has(known) || isMarked(owned, known)));
  const name = neighbor && handbookName(neighbor.names, language);
  const nt = (text: string) => neighborText(text, language);
  /** 物品的名字：友邻资料的译名只覆盖一部分，没有的用聚合站的物品译名 */
  const itemLabel = (text: string) => {
    const own = nt(text);
    return own !== text ? own : marketItemName(text, language);
  };
  /** 点开一样礼物：料理弹食谱，家具和服饰、材料和生物弹各自的小卡，不销毁友邻手册；没有资料的返回 undefined，不做假链接 */
  const openGift = (gift: string): (() => void) | undefined => {
    const dish = recipeByName.get(gift);
    if (dish) return () => setPeekRecipeId(dish.id);
    if (living.has(gift)) return () => setPeekLiving({ name: gift, gift: true });
    return giftItem(gift) ? () => setPeekItem(gift) : undefined;
  };
  /** 去聚合站或料理页面前，把弹出来的都关掉 */
  const leave = (go: () => void) => {
    setPeekRecipeId(null);
    setPeekTag(null);
    setPeekLiving(null);
    setPeekItem(null);
    go();
  };
  const searchMarket: SearchMarket | undefined = onSearchAggregator && ((query, channel) => leave(() => onSearchAggregator(query, channel)));
  const isZh = language.toLowerCase().startsWith('zh');
  // Player nicknames have no official non-Chinese source; show only translated ones for non-zh locales.
  const playerNicknames = neighbor ? (isZh ? neighbor.playerNicknames : neighbor.playerNicknames.filter((nick) => hasNeighborText(nick, language))).map(nt) : [];
  const recipe = neighbor && recipeByName.get(neighbor.recipe.names['zh-CN']);
  const friend = neighbor?.friendId ? neighborById.get(neighbor.friendId) : undefined;
  const birthday = neighbor ? daysUntilBirthday(neighbor.birthday.month, neighbor.birthday.day) : 0;

  const detailContent = neighbor && name && (
    <div key={neighbor.id} className="space-y-4">
      <HandbookHero
        name={name}
        icon={neighbor.names['zh-CN']}
        caption={nt(neighbor.nickname)}
      >
        <p className="text-sm">
          {neighbor.hobbies
            .map((hobby) => (hobby.endsWith('高手') ? `☆ ${nt(hobby)}` : nt(hobby)))
            .join(' · ')}
        </p>
        {playerNicknames.length > 0 && <p className="text-sm text-text-secondary">{playerNicknames.join(' · ')}</p>}
        {certain.has(neighbor.id) ? <p className="text-sm text-text-secondary">{t('handbook.met')}</p> : (
          <button
            type="button"
            onClick={() => toggle(neighbor.id, name)}
            aria-pressed={isMarked(owned, neighbor.id) ?? undefined}
            disabled={!owned}
            className={handbookControl}
          >
            {t(isMarked(owned, neighbor.id) ? 'handbook.met' : 'handbook.markMet')}
          </button>
        )}
      </HandbookHero>

      <HandbookSection
        title={t('handbook.gifts')}
        actions={counted && <span className="text-xs tabular-nums text-text-secondary" data-gifts-found>{t('handbook.giftsFound', counted)}</span>}
      >
        <p className="text-xs text-text-secondary" data-gifts-hint>
          {t('handbook.giftsOpen')}
        </p>
        {/* 页面上的详情是另一个窗口，盖住了页头下面的那句 */}
        {isPage && <RecordLine notice={recordNotice} />}
        <NeighborGifts
          neighbor={neighbor}
          living={living}
          found={record?.found[neighbor.id]}
          tagLabel={nt}
          itemLabel={itemLabel}
          opener={openGift}
          onOpenTag={(reaction, tag) => setPeekTag({ ...tag, reaction })}
          onToggle={record ? toggleFound : undefined}
        />
      </HandbookSection>

      <HandbookSection title={t('handbook.signatureRecipe')}>
        <HandbookLink
          icon={neighbor.recipe.names['zh-CN']}
          onClick={recipe ? () => setPeekRecipeId(recipe.id) : undefined}
        >
          {handbookName(neighbor.recipe.names, language)}
          {recipe ? ' ›' : ''}
        </HandbookLink>
      </HandbookSection>

      <HandbookSection title={t('handbook.birthdaySchedule')}>
        <div className="flex flex-wrap gap-3 text-sm">
          <span>
            {t('handbook.birthday', neighbor.birthday)} ·{' '}
            {birthday ? t('handbook.daysUntil', { count: birthday }) : t('handbook.today')}
          </span>
          {neighbor.schedule ? (
            <>
              <span>{t('handbook.out', { time: neighbor.schedule.out })}</span>
              <span>{t('handbook.home', { time: neighbor.schedule.home })}</span>
            </>
          ) : (
            <span className="text-text-secondary">{t('handbook.scheduleUnknown')}</span>
          )}
        </div>
        {neighbor.bestieOutfit && (
          <HandbookLink
            icon={neighbor.bestieOutfit.names['zh-CN']}
            onClick={outfit && living.has(outfit) ? () => setPeekLiving({ name: outfit, gift: false }) : undefined}
          >
            {handbookName(neighbor.bestieOutfit.names, language)}
            {outfit && living.has(outfit) ? ' ›' : ''}
          </HandbookLink>
        )}
      </HandbookSection>

      <HandbookSection title={t('handbook.abilities')}>
        <ul className="grid gap-2 sm:grid-cols-2">
          {neighbor.abilities.map((ability) => (
            <li
              key={ability.name}
              className={`rounded-md border p-2.5 text-sm ${ability.common ? 'border-border bg-bg-canvas' : 'border-accent/40 bg-[var(--mp-accent-soft)]'}`}
            >
              <strong>
                Lv.{ability.level} · {nt(ability.name)}
              </strong>
              <p className="mt-0.5 text-xs text-text-secondary">{nt(ability.desc)}</p>
            </li>
          ))}
        </ul>
      </HandbookSection>

      <HandbookSection title={t('handbook.bond')}>
        <ul className="divide-y divide-border rounded-md border border-border bg-bg-canvas">
          {neighbor.bond.map(({ level, unlock }) => {
            const reward = neighbor.rewards.find((r) => r.level === level);
            return (
              <li
                key={level}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex w-11 shrink-0 font-semibold tabular-nums text-accent">
                    Lv.{level}
                  </span>
                  <span className="text-text-primary">{neighborBondUnlock(unlock, t, language)}</span>
                </div>
                {reward && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary shrink-0">
                    <HandbookItemIcon name={reward.name} size={22} />
                    <span>{nt(reward.name)}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {friend && (
          <HandbookLink icon={friend.names['zh-CN']} onClick={() => setId(friend.id)}>
            {t('handbook.friend')} · {handbookName(friend.names, language)} ›
          </HandbookLink>
        )}
      </HandbookSection>

      <HandbookSection title={t('handbook.encounters')}>
        <div className="flex flex-wrap gap-2">
          {neighbor.encounterIsletIds.length ? (
            neighbor.encounterIsletIds.map((isletId) => {
              const islet = isletById.get(isletId);
              return (
                islet && (
                  <HandbookLink
                    key={isletId}
                    onClick={onJumpToStarsea && (() => onJumpToStarsea(isletId))}
                  >
                    {handbookName(islet.names, language)} ›
                  </HandbookLink>
                )
              );
            })
          ) : (
            <p className="text-sm text-text-secondary">{t('handbook.noResults')}</p>
          )}
        </div>
      </HandbookSection>
    </div>
  );

  return (
    <HandbookModal
      open={open}
      onClose={onClose}
      variant={variant}
      backBanner={backBanner}
      navigationBack={navigationBack}
      onBack={!isPage && neighbor ? () => setId(null) : undefined}
      title={isPage ? t('handbook.neighbors', '友邻手册') : t('handbook.neighborsTitle')}
      notices={together([notice, recordNotice, ...(choosing ? [backpackNotice, cookingNotice] : [])])}
      tabKey={tab}
      navigation={isPage ? (
        <PageHeaderTabs
          overflowLabel={t('common.more')}
          ariaLabel={t('handbook.neighbors', '友邻手册')}
          activeId={tab}
          items={TABS.map((name) => ({ id: name, content: <HandbookTabLabel label={t(`giftPlan.tabs.${name}`)} /> }))}
          layoutKey={TABS.map((name) => t(`giftPlan.tabs.${name}`)).join('|')}
          onSelect={setTab}
        />
      ) : undefined}
      account={accountPicker}
      context={isPage && !choosing ? <HandbookProgressPill label={t('handbook.met')} current={metCount} total={neighbors.length} tone="ok" /> : undefined}
      actions={isPage ? <>{choosing && <BackpackControls section={BACKPACK_SECTIONS} />}<NeighborScanControls /></> : undefined}
    >
      {!isPage && accountPicker && <div className="mb-3">{accountPicker}</div>}
      {!isPage && detailContent ? (
        detailContent
      ) : choosing ? (
        <GiftPlanPanel
          met={met}
          whole={metCount !== null}
          living={living}
          neighborLabel={(item) => handbookName(item.names, language)}
          tagLabel={nt}
          itemLabel={itemLabel}
          opener={openGift}
          onSearch={searchMarket}
        />
      ) : (
        <div className="space-y-3">
          <div className="mp-surface px-3.5 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
              <HandbookSearch
                value={query}
                onChange={setQuery}
                placeholder={isPage ? t('handbook.neighborSearchPlaceholder') : undefined}
              />
              <HandbookChoice
                value={mode}
                label={t('handbook.progress')}
                onChange={setMode}
                options={[
                  { id: 'all', label: `${t('handbook.all')} ${neighbors.length}` },
                  { id: 'missing', label: `${t('handbook.unmet')} ${countText(metCount === null ? null : neighbors.length - metCount)}` },
                  { id: 'owned', label: `${t('handbook.met')} ${countText(metCount)}` },
                ]}
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <HandbookBatchMarkButton
                ids={visible.map((item) => item.id).filter((known) => !certain.has(known))}
                owned={owned}
                onApply={mark}
              />
              <HandbookLayoutToggle value={layout} onChange={setLayout} />
            </div>
          </div>

          <CollectIconHint known={owned !== null}>{t('handbook.collectIconHint', { state: t('handbook.met') })}</CollectIconHint>

          {visible.length ? (
            layout === 'list' ? (
              <NeighborListView
                items={visible}
                known={knownMet}
                language={language}
                found={record?.found}
                onSelect={setId}
                onToggle={(neighborId) => toggle(neighborId, handbookName(neighborById.get(neighborId)!.names, language))}
              />
            ) : (
              <NeighborGridView
                items={visible}
                known={knownMet}
                language={language}
                found={record?.found}
                onSelect={setId}
                onToggle={(neighborId) => toggle(neighborId, handbookName(neighborById.get(neighborId)!.names, language))}
              />
            )
          ) : (
            <p className="py-10 text-center text-sm text-text-secondary">{t('handbook.noResults')}</p>
          )}
        </div>
      )}

      {isPage && detailContent && name && (
        <DialogFrame
          open
          onClose={() => setId(null)}
          title={name}
          width={760}
          closeLabel={t('common.close')}
        >
          {detailContent}
        </DialogFrame>
      )}
      <RecipePeekCard
        recipeId={peekRecipeId}
        onClose={() => setPeekRecipeId(null)}
        onOpenWorkbench={onJumpToRecipe && ((recipeId) => leave(() => onJumpToRecipe(recipeId)))}
      />
      <GiftTagPeek
        tag={peekTag}
        neighborId={id ?? ''}
        label={itemLabel}
        onClose={() => setPeekTag(null)}
        living={living}
        opener={openGift}
        market={Boolean(onSearchAggregator)}
        found={neighbor && peekTag ? foundState(record?.found[neighbor.id], peekTag.reaction, peekTag) : 'unknown'}
        onToggleFound={record ? () => peekTag && toggleFound(peekTag.reaction, peekTag) : undefined}
      />
      <LivingPeekCard
        entry={(peekLiving && living.get(peekLiving.name)) || null}
        gift={peekLiving?.gift}
        onClose={() => setPeekLiving(null)}
        onSearchAggregator={searchMarket}
      />
      <GiftItemPeek
        item={peekItem === null ? null : giftItem(peekItem)}
        label={itemLabel}
        onClose={() => setPeekItem(null)}
        onSearchAggregator={searchMarket}
      />
    </HandbookModal>
  );
}
