/** 每天在别人的格连商店里最多买几件，所有店加起来算：愿望单里买的，和买来送友邻的 */
export const DAILY_PURCHASES = 5;

/** 不算买来送友邻的，还能买几件，和它是哪一天的 */
export interface Quota {
  day: string;
  left: number;
}

const pieces = (count: number) => Math.min(DAILY_PURCHASES, Math.max(0, Math.round(count)));

/** `today` 还能买几件；换了一天就重新是全部。`gifts` 是这一天买来送友邻的 */
export const leftOf = ({ day, left }: Quota, today: string, gifts: number): number => pieces((day === today ? left : DAILY_PURCHASES) - gifts);

/** `today` 还能买 `left` 件时，记下的是什么 */
export const quotaOf = (left: number, today: string, gifts: number): Quota => ({ day: today, left: pieces(left) + gifts });
