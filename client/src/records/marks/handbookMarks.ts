/** The key under which this browser keeps the marks of a handbook, one list for all accounts. The neighbors and the islets have keys of their own */
export const marksKeyOf = (handbook: string): string => `maapetit-${handbook}-owned-v1`;

/** Whether a thing is in a list that shows all, only the missing, or only the collected ones */
export function matchesProgress(mode: 'all' | 'missing' | 'owned', owned: boolean): boolean {
  return mode === 'all' || (mode === 'owned' ? owned : !owned);
}
