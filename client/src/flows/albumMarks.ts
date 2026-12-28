/**
 * 「同步万象收藏」照着读到的改收集标记，都是扫描时登录的那个账号的。几本图鉴的在它的标记记录里，一次写完；菜品的在它的料理记录里，做菜的任务
 * 也往那里加。该补哪些、能问哪些在 `records/album` 里算。
 */
import {
  CREATURE_KINDS, CREATURE_TABS, creatureCounts, formatAlbumSyncMessage, handbookOf, inHandbook, planOfSync,
  type AlbumGroup, type AlbumOwner, type AlbumResults, type AlbumStale, type AlbumSyncPlan,
} from '@/records/album';
import { askableMarks } from '@/records/album/store';
import { readDishMarks, saveDishMarks } from '@/records/cooking/store';
import type { MarkId, Marks, MarksToSave } from '@/records/marks';
import { allMarked, marked, readMarks, saveMarks, type AccountMarks } from '@/records/marks/store';
import { creatureHandbook } from '@/catalog/handbookCreatures';

/** 照这个账号现在的标记算，一样也不改；报告没说是谁的，就是客户端当前的账号。读不出来就 reject。先调用 `loadLivingNames(results)` */
export async function planAlbumSync(results: AlbumResults, owner: AlbumOwner): Promise<{ account: string; plan: AlbumSyncPlan }> {
  const { account, of } = await readMarks(owner.account ?? null);
  const dishes = results.dishes && await readDishMarks(account);
  const plan = planOfSync(results, (group) => {
    const marks: Marks = inHandbook(group) ? of(handbookOf(group)) : dishes!;
    return { ...marks, askable: askableMarks(owner, group, marks) };
  });
  // 没认准是谁的图鉴，读全了也说不准这个账号没标的是不是没收集
  return { account, plan: owner.account_certain ? plan : { ...plan, whole: {} } };
}

/** 生物图鉴各页现在收集了几种，给扫描跳过没变的页。说不准标全了没有的页不在里面，那样的要再读一遍；还没读到时是 null */
export function readCreatureCounts() {
  const caught = marked(creatureHandbook);
  const counts = caught && creatureCounts(caught);
  return counts && Object.fromEntries(CREATURE_TABS.filter((tab) => allMarked(creatureHandbook, [CREATURE_KINDS[tab]])).map((tab) => [tab, counts[tab]]));
}

/** 标上或者取消。菜品先写：它没写进去，别的也不写；几本图鉴的没写进去，再来一次只补没写的那些 */
async function save(account: string, groups: readonly { group: AlbumGroup; ids: readonly MarkId[] }[], on: boolean, whole: MarksToSave['whole'] = {}): Promise<AccountMarks> {
  const dishes = groups.flatMap(({ group, ids }) => (inHandbook(group) ? [] : ids.map(String)));
  if (dishes.length) await saveDishMarks(account, { add: on ? dishes : [], remove: on ? [] : dishes });
  const books = groups.flatMap(({ group, ids }) => (inHandbook(group) ? [{ handbook: handbookOf(group), ids }] : []));
  return saveMarks(account, on ? { seen: books, whole } : { ticked: books.map(({ handbook, ids }) => ({ handbook, add: [], remove: ids })) });
}

/** 补上计划里的，返回补好以后的标记和给玩家看的话。已经标着的不变；没存下就 reject，原因在里面 */
export async function commitAlbumSync(account: string, plan: AlbumSyncPlan): Promise<{ marks: AccountMarks; message: string }> {
  const marks = await save(account, plan.changes.map(({ group, add }) => ({ group, ids: add })), true, plan.whole);
  return { marks, message: formatAlbumSyncMessage(plan) };
}

/** 取消这些标记，没存下就 reject。确认之前手动改过的其他标记不受影响 */
export const unmarkStale = (account: string, stale: readonly AlbumStale[]): Promise<AccountMarks> => save(account, stale, false);
