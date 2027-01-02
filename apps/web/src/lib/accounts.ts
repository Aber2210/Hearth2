// Account names for operator ids (F12-03 / WU-279): the hub records who acknowledged an alert, revoked a token
// or withdrew a consent as an account id. Families read names.
import type { AccountSummary } from '@hearth/protocol';

/** Merge the names of `accounts` into `into`; true when something changed. Accounts without a name are skipped. */
export function mergeAccountNames(into: Record<string, string>, accounts: readonly AccountSummary[]): boolean {
  let changed = false;
  for (const account of accounts) {
    if (account.name !== undefined && into[account.id] !== account.name) {
      into[account.id] = account.name;
      changed = true;
    }
  }
  return changed;
}

/** The name to show for an operator id; the id itself when no name is known (caregivers cannot list accounts). */
export function accountLabel(names: Readonly<Record<string, string>>, id: string | undefined): string | undefined {
  if (id === undefined) return undefined;
  return names[id] ?? id;
}
