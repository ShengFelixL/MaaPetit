import { useRef } from 'react';
import { showAccount, useAccounts, type RecordAccount } from './shownAccount';

/** What the picker of a page takes (`components/ui/AccountPicker.tsx`) */
export interface AccountChoice {
  accounts: readonly RecordAccount[];
  selected: string;
  onSelect: (account: string) => void;
}

/** Whose things this page shows, and who else there is, as its record says (`accounts`). Whoever is picked is shown by all pages. Null before anything was read */
export function useAccountChoice(accounts: readonly RecordAccount[] | undefined): AccountChoice | null {
  const { shown } = useAccounts();
  // The record of the one just picked is still to be read, and the picker stays all the same
  const last = useRef(accounts);
  last.current = accounts ?? last.current;
  if (shown === null || !last.current?.length) return null;
  return { accounts: last.current, selected: shown, onSelect: showAccount };
}

/** For a page where nobody has to pick an account: null as long as it shows the one in use, for then it is not worth a word */
export function useOtherAccount(accounts: readonly RecordAccount[] | undefined): AccountChoice | null {
  const choice = useAccountChoice(accounts);
  const inUse = useAccounts((state) => state.inUse);
  return choice && choice.selected !== inUse ? choice : null;
}
