import { create } from 'zustand';
import i18n from '@/i18n';
import {
  fetchCuisineRecord,
  updateCuisineRecord,
  type CuisineRecordPatch,
  type CuisineRecordView,
  type RecipeStateChange,
} from '@/services/cuisineRecordService';
import { watchJournal } from '@/services/hostClient';
import type { DishProgressStorage } from '@/utils/albumProgress';
import {
  OWNED_MIGRATED_STORAGE_KEY,
  collectedRecipeChanges,
  readLegacyOwnedRecipes,
} from '@/utils/cuisineOwnedRecipes';
import { loggers } from '@/utils/logger';

const log = loggers.app;

interface CuisineRecordState {
  view: CuisineRecordView | null;
  /** 用户手动选的账号；null 表示跟随当前游戏账号 */
  chosenKey: string | null;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  selectAccount: (key: string) => Promise<void>;
  setCookingLevel: (level: number | null) => Promise<void>;
  setRecipeState: (recipeId: string, change: RecipeStateChange | null) => Promise<void>;
  /** 手动改一种材料各星级的数量；null 表示从库存里删掉 */
  setInventoryItem: (materialId: string, counts: number[] | null) => Promise<void>;
  /** 勾选或取消图鉴收集：菜谱 id -> 是否已收集 */
  setRecipesCollected: (changes: Record<string, boolean>) => Promise<void>;
}

let unwatch: (() => void) | null = null;
let loadSeq = 0;
/** 正在迁移旧勾选的账号，避免几处同时加载时重复迁移 */
const migrating = new Set<string>();

/** 把修改先套到本地视图上，界面立即响应；保存失败再按磁盘重新加载 */
export function applyPatch(view: CuisineRecordView, patch: CuisineRecordPatch): CuisineRecordView {
  const record = { ...view.record, recipes: { ...view.record.recipes } };
  if ('cooking_level' in patch) record.cooking_level = patch.cooking_level ?? null;
  for (const [id, change] of Object.entries(patch.recipes ?? {})) {
    if (change === null) delete record.recipes[id];
    else record.recipes[id] = {
      state: change.state,
      proficiency: change.state === 'unlocked' ? change.proficiency ?? null : null,
      source: 'manual',
      updated_at: null,
    };
  }
  if (patch.inventory_items) {
    const items = { ...(record.inventory?.items ?? {}) };
    for (const [id, counts] of Object.entries(patch.inventory_items)) {
      if (counts === null) delete items[id];
      else items[id] = [...counts];
    }
    // 库存里扫描写的其它字段原样保留，只改材料数量和来源；手动填的数量取代部分扫描沿用的旧数量和没读清的格子
    const edited = new Set(Object.keys(patch.inventory_items));
    const inventory = { ...record.inventory, items, source: 'manual' as const, updated_at: null };
    if (inventory.carried) {
      inventory.carried = Object.fromEntries(Object.entries(inventory.carried).filter(([id]) => !edited.has(id)));
    }
    if (inventory.unresolved) {
      inventory.unresolved = inventory.unresolved.filter((stack) => !stack.material || !edited.has(stack.material));
    }
    record.inventory = inventory;
  }
  if (patch.collected_recipes) {
    const items = new Set(record.collected_recipes?.items ?? []);
    for (const [id, collected] of Object.entries(patch.collected_recipes)) {
      if (collected) items.add(id);
      else items.delete(id);
    }
    record.collected_recipes = { items: [...items], updated_at: null };
  }
  return { ...view, record };
}

/** 要不要迁移本机旧勾选：记录里还没有图鉴收集，且没迁移过，或上次只迁进了 default 而现在是游戏账号 */
function shouldMigrateOwned(view: CuisineRecordView): boolean {
  if (view.record.collected_recipes != null) return false;
  let migratedTo: string | null;
  try {
    migratedTo = localStorage.getItem(OWNED_MIGRATED_STORAGE_KEY);
  } catch {
    return false;
  }
  return migratedTo === null || (migratedTo === 'default' && view.selected_key !== 'default');
}

export const useCuisineRecordStore = create<CuisineRecordState>((set, get) => {
  const save = async (patch: CuisineRecordPatch) => {
    const { view } = get();
    if (!view) return;
    set({ view: applyPatch(view, patch), error: null });
    try {
      const next = await updateCuisineRecord(view.selected_key, patch);
      set({ view: next });
    } catch (error) {
      log.warn('保存料理记录失败:', error);
      set({ error: String(error) });
      await get().load();
    }
  };

  /** 本机旧版本的图鉴勾选迁进当前账号的记录，只迁一次；失败时下次加载再试 */
  const migrateLegacyOwned = async (view: CuisineRecordView) => {
    const key = view.selected_key;
    if (migrating.has(key) || !shouldMigrateOwned(view)) return;
    const legacy = readLegacyOwnedRecipes();
    if (!legacy.length) return;
    migrating.add(key);
    try {
      const next = await updateCuisineRecord(key, {
        collected_recipes: Object.fromEntries(legacy.map((id) => [id, true])),
      });
      try {
        localStorage.setItem(OWNED_MIGRATED_STORAGE_KEY, key);
      } catch {
        // 记不下标记也没关系：这个账号的记录里已经有图鉴收集，不会再迁移
      }
      if (get().view?.selected_key === key) set({ view: next });
    } catch (error) {
      log.warn('迁移本机图鉴收集失败:', error);
    } finally {
      migrating.delete(key);
    }
  };

  return {
    view: null,
    chosenKey: null,
    loading: false,
    error: null,
    load: async () => {
      unwatch ??= watchJournal('cuisine-record-changed', () => void get().load());
      const seq = ++loadSeq;
      set({ loading: true });
      try {
        const view = await fetchCuisineRecord(get().chosenKey);
        if (seq === loadSeq) {
          set({ view, error: null });
          await migrateLegacyOwned(view);
        }
      } catch (error) {
        if (seq === loadSeq) set({ error: String(error) });
      } finally {
        if (seq === loadSeq) set({ loading: false });
      }
    },
    selectAccount: async (key) => {
      set({ chosenKey: key });
      await get().load();
    },
    setCookingLevel: (level) => save({ cooking_level: level }),
    setRecipeState: (recipeId, change) => save({ recipes: { [recipeId]: change } }),
    setInventoryItem: (materialId, counts) => save({ inventory_items: { [materialId]: counts } }),
    setRecipesCollected: async (changes) => {
      if (Object.keys(changes).length) await save({ collected_recipes: changes });
    },
  };
});

/**
 * 「同步万象收藏」读写菜品收集的接口。万象收藏读的是游戏里当前账号的图鉴，所以同步前让
 * 料理记录 store 回到跟随游戏账号（和食材收集的同步写同一个账号），两个工作台看到的是同一份。
 * 值是菜谱 id 数组的 JSON，写入时换成增量修改。
 */
export const cuisineDishProgressStorage: DishProgressStorage = {
  prepare: () => {
    const store = useCuisineRecordStore.getState();
    if (store.chosenKey === null) return store.load();
    useCuisineRecordStore.setState({ chosenKey: null });
    return store.load();
  },
  getItem: () => {
    // 排好序，服务端重排顺序不会被当成别处改过
    const items = useCuisineRecordStore.getState().view?.record.collected_recipes?.items;
    return items ? JSON.stringify([...items].sort()) : null;
  },
  setItem: (_key, value) => {
    const { view, setRecipesCollected } = useCuisineRecordStore.getState();
    if (!view) throw new Error(i18n.t('album.dishRecordUnavailable'));
    const parsed: unknown = JSON.parse(value);
    const next = Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    void setRecipesCollected(collectedRecipeChanges(view.record.collected_recipes?.items ?? [], next));
  },
  removeItem: () => {
    const { view, setRecipesCollected } = useCuisineRecordStore.getState();
    if (view) void setRecipesCollected(collectedRecipeChanges(view.record.collected_recipes?.items ?? [], []));
  },
};
