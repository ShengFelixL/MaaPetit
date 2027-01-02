import { useState } from 'react';
import { slotIngredients } from '@/catalog/handbookCooking';
import type { Recipe } from '@/catalog/recipes';
import { IngredientPeek } from '@/components/items/IngredientPeek';
import type { SearchAggregator } from '@/components/items/ShopSearchButton';
import { SlotIngredientsPeek } from '@/components/items/SlotIngredientsPeek';
import { RecipeSalePeek } from './RecipeSalePeek';

/** 菜谱卡片上点食材、点价格时打开什么 */
export interface RecipePeeks {
  openSlot: (recipe: Recipe, index: number) => void;
  openSale: (recipe: Recipe) => void;
}

/** 料理页面上原地弹出的小卡：一格能放的食材、一种食材、售价试算。底下的列表和菜谱详情不关；peeks 要放进页面里 */
export function useCookingPeeks({ onShowRecipes, onSearchAggregator }: {
  /** 去看能用这种食材做的菜 */
  onShowRecipes: (ingredient: string) => void;
  onSearchAggregator?: SearchAggregator;
}) {
  const [slot, setSlot] = useState<{ recipe: Recipe; index: number } | null>(null);
  const [ingredient, setIngredient] = useState<string | null>(null); // 压在 slot 上面，关掉后回到它
  const [sale, setSale] = useState<Recipe | null>(null);
  const leave = (go: () => void) => {
    setSlot(null);
    setIngredient(null);
    go();
  };
  const open: RecipePeeks & { openIngredient: (id: string) => void } = {
    openSlot: (recipe, index) => {
      const ids = slotIngredients(recipe, index);
      if (ids.length === 1) setIngredient(ids[0]);
      else if (ids.length) setSlot({ recipe, index });
    },
    openIngredient: setIngredient,
    openSale: setSale,
  };
  const peeks = (
    <>
      {slot && <SlotIngredientsPeek key={`${slot.recipe.id}:${slot.index}`} {...slot} onPick={setIngredient} onClose={() => setSlot(null)} />}
      <IngredientPeek
        id={ingredient}
        onClose={() => setIngredient(null)}
        onShowRecipes={(id) => leave(() => onShowRecipes(id))}
        onSearchAggregator={onSearchAggregator && ((query, channel) => leave(() => onSearchAggregator(query, channel)))}
      />
      {sale && <RecipeSalePeek key={sale.id} recipe={sale} onClose={() => setSale(null)} />}
    </>
  );
  return { ...open, peeks };
}
