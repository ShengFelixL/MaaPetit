import type { OptionValue } from '@/types/interface';

const OLD_TASK = 'auto_cook_next';
const OLD_PREFIX = 'AutoCookNext_';
const PREFIX = 'AutoCook_';

/**
 * 分享的自动流里，实验期的「自动做菜（重构版）」并入了「自动做菜」：换成新的任务名和选项名，设置照旧。
 * 做菜份数原来是单独一项（0 表示不限），现在是「制作上限」里的一种。
 * 本机存档由后台在读文件时换好（maapetit-config 的 renamed_tasks.rs），两边规则相同。
 */
export function migrateAutoCookTask<T extends { taskName: string; optionValues?: Record<string, OptionValue> }>(task: T): T {
  if (task.taskName !== OLD_TASK) return task;
  const values: Record<string, OptionValue> = {};
  for (const [key, value] of Object.entries(task.optionValues ?? {})) {
    values[key.startsWith(OLD_PREFIX) ? PREFIX + key.slice(OLD_PREFIX.length) : key] = value;
  }
  const portions = values.AutoCook_SelectedPortions;
  if (portions?.type === 'input' && Number(portions.values.portions) > 0) {
    values.AutoCook_MaxRounds = { type: 'select', caseName: 'portions' };
  } else {
    delete values.AutoCook_SelectedPortions;
  }
  return { ...task, taskName: 'auto_cook', optionValues: values };
}
