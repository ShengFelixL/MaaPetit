import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { uiLanguage } from '@/i18n';
import { cookingMaterialName } from '@/catalog/cookingMaterialName';
import { perfectSale, saleIngredients } from '@/catalog/cookingSale';
import { signed } from '@/utils/signed';
import { getSlotLabel, type Recipe } from '@/catalog/recipes';
import {
  getMaterialCookingCost,
  getMaterialSellPrice,
  getSlotCandidateMaterials,
  type MaterialStar,
  type SlotSelections,
} from '@/catalog/materialPrices';
import { CookingSlotIngredients, SlotQualityTag } from '@/components/items/CookingSlotIngredients';

const NO_PICKS: SlotSelections = {};

/** 完美熟练度售价试算：每格选一种食材和星级，按回收价算这道菜卖多少。`initial` 是打开时每格先选好的 */
export function CookingSale({ recipe, initial = NO_PICKS }: { recipe: Recipe; initial?: SlotSelections }) {
  const { t, i18n } = useTranslation();
  const lang = uiLanguage(i18n.resolvedLanguage ?? i18n.language);
  const [selections, setSelections] = useState(initial);
  const [stars, setStars] = useState<Record<string, MaterialStar>>({});
  // 回收价从低到高，同价按拼音
  const options = useMemo(
    () =>
      recipe.ingredients.map((slot) =>
        [...getSlotCandidateMaterials(slot, recipe.appliance)]
          .sort((a, b) => getMaterialSellPrice(a) - getMaterialSellPrice(b) || a.pinyin.localeCompare(b.pinyin))
          .map((item) => ({
            id: String(item.id),
            name: cookingMaterialName(item.id, item.name, lang),
            alias: item.name,
            note: t('cookingWorkbench.priceLabel', { price: getMaterialSellPrice(item) }),
            quality: item.quality === 3 ? ('gold' as const) : item.quality === 2 ? ('purple' as const) : undefined,
          })),
      ),
    [recipe, lang, t],
  );
  const items = saleIngredients(recipe, selections);
  const starOf = (slot: number) => stars[`${slot}:${items[slot]?.id}`] ?? 1;
  const prices = items.map((item, slot) => item && getMaterialSellPrice(item, starOf(slot)));
  const total = prices.reduce<number>((sum, price) => sum + (price ?? 0), 0);
  const { tenths, sale, adjustment } = perfectSale(total);
  const cost = items.reduce((sum, item, slot) => sum + (item ? getMaterialCookingCost(item, starOf(slot)) : 0), 0);
  // 要买的食材（肉、蛋、奶）买价和回收价不同：成本按买价，成菜的售价按回收价
  const bought = items.flatMap((item) => (item?.buyPrice === undefined ? [] : [item]));
  const pick = (slot: number, id: string | undefined) =>
    setSelections((previous) => {
      const next = { ...previous };
      if (id === undefined) delete next[slot];
      else next[slot] = Number(id);
      return next;
    });

  /** 搭配 2 碎钱食材时，鱼价尾数为 1 或 6 能多进一位 */
  const roundsUpFish = items.length === 2 && items.some((item, i) => item?.cookingTags?.includes('any_fish') && prices[1 - i] === 2);
  return (
    <div className="space-y-2 pt-2 tabular-nums">
      {recipe.ingredients.map((slot, index) => {
        const item = items[index];
        const label = getSlotLabel(slot);
        return (
          <div key={index} className="flex flex-wrap items-center gap-2" data-sale-slot={index}>
            <span className="inline-flex items-center gap-1">
              {index + 1} · {label}
              {slot.quality !== 'normal' && <SlotQualityTag quality={slot.quality} />}
            </span>
            <CookingSlotIngredients
              single
              value={item ? [String(item.id)] : []}
              options={options[index]}
              autoLabel={t('cookingWorkbench.salePick')}
              ariaLabel={t('cookingWorkbench.autoCookMaterial', { slot: label })}
              onChange={([id]) => pick(index, id)}
            />
            {item && item.sellPrices.length === 3 && (
              <div role="group" aria-label={`${index + 1} · ${cookingMaterialName(item.id, item.name, lang)}`} className="mp-segmented">
                {([1, 2, 3] as const).map((star) => (
                  <button key={star} type="button" aria-pressed={starOf(index) === star}
                    className={starOf(index) === star ? 'mp-seg-item active' : 'mp-seg-item'}
                    onClick={() => setStars((previous) => ({ ...previous, [`${index}:${item.id}`]: star }))}>
                    {star}★
                  </button>
                ))}
              </div>
            )}
            {item && <span className="ml-auto">{t('cookingWorkbench.priceLabel', { price: prices[index] })}</span>}
          </div>
        );
      })}
      {(selections !== initial || Object.keys(stars).length > 0) && (
        <button type="button" onClick={() => { setSelections(initial); setStars({}); }}
          className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
          <RotateCcw className="h-3 w-3" />
          {t('cookingWorkbench.resetDishCustom')}
        </button>
      )}
      {items.some((item) => !item) ? <p>{t('cookingWorkbench.saleSelect')}</p> : (
        <>
          <div aria-live="polite" className="flex flex-wrap items-baseline gap-2 rounded-lg bg-bg-elevated p-2">
            <span>{total} × 1.2 = {tenths / 10} →</span>
            <strong className="text-sm text-accent">{t('cookingWorkbench.priceLabel', { price: sale })}</strong>
            <span data-mp-tooltip={roundsUpFish ? t('cookingWorkbench.saleFish') : undefined}>{t('cookingWorkbench.saleRound', { delta: signed(adjustment) })}</span>
            <span data-sale-profit>{t('cookingWorkbench.saleProfit', { cost, profit: signed(sale - cost) })}</span>
          </div>
          {bought.length > 0 && (
            <p className="leading-relaxed" data-sale-bought>
              {t('cookingWorkbench.saleBought', {
                names: new Intl.ListFormat(lang).format([...new Set(bought.map(({ id, name }) => cookingMaterialName(id, name, lang)))]),
                buy: getMaterialCookingCost(bought[0]), sell: getMaterialSellPrice(bought[0]),
              })}
            </p>
          )}
          <p className="leading-relaxed text-text-muted">{t('cookingWorkbench.saleRule')}</p>
        </>
      )}
    </div>
  );
}
