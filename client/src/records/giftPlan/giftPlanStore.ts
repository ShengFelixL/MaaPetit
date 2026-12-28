/** 「礼物推荐」里点过「换一个」的，只管当天，不存 */
import { create } from 'zustand';

interface GiftPlanState {
  /** 游戏里的哪一天 → 友邻 id → 不要的东西 */
  skipped: { day: string; items: Readonly<Record<string, readonly string[]>> };
  skip: (day: string, neighbor: string, item: string) => void;
}

export const useGiftPlanStore = create<GiftPlanState>((set) => ({
  skipped: { day: '', items: {} },
  skip: (day, neighbor, item) => set(({ skipped }) => {
    const items = skipped.day === day ? skipped.items : {};
    return { skipped: { day, items: { ...items, [neighbor]: [...(items[neighbor] ?? []), item] } } };
  }),
}));

/** 当天对这位友邻点过「换一个」的 */
export const skippedToday = ({ skipped }: Pick<GiftPlanState, 'skipped'>, day: string, neighbor: string): readonly string[] =>
  (skipped.day === day ? skipped.items[neighbor] ?? [] : []);
