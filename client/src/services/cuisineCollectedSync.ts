import { collectedIngredients } from '@/utils/albumProgress';
import { updateCuisineRecord } from './cuisineRecordService';

/**
 * 把万象收藏里已收集的食材写进当前账号的料理记录。
 * 料理库存扫描用它缩小识别候选：没收集到的食材不会出现在背包里。失败不影响调用方。
 */
export async function syncCollectedIngredients(): Promise<boolean> {
  try {
    const { items, categories } = collectedIngredients();
    if (!categories.length) return false;
    await updateCuisineRecord(null, { collected: { items, categories, source: 'album' } });
    return true;
  } catch {
    return false;
  }
}
