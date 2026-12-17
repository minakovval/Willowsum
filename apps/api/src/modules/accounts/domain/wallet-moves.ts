import type { AccountKind } from "./accounts.ts";
import { CURRENCIES_MAX } from "./accounts.ts";
import type { FieldIssue } from "./accounts.ts";

/**
 * «Винести в окремий рахунок» and «Приєднати рахунок як гаманець» (IMP-02@main-flows FR 2, AC2): a wallet of a
 * multi-currency account becomes an account of its own and back. Pure rules; the application reads the rows.
 */

/** «Дію можна скасувати протягом 7 днів» (IMP-02@main-flows FR 2). */
export const WALLET_MOVE_UNDO_MS = 7 * 24 * 60 * 60 * 1000;

const NAME_MAX = 80;

/** «<рахунок> · <валюта>» (AC2); the account's name is cut so the whole fits the 80 characters of a name. */
export function splitAccountName(accountName: string, currency: string): string {
  const suffix = ` · ${currency}`;
  return `${accountName.slice(0, NAME_MAX - suffix.length).trimEnd()}${suffix}`;
}

/** Whether a move made at `createdAtMs` may still be undone at `nowMs`: the 7th day is the last one. */
export function undoable(createdAtMs: number, nowMs: number): boolean {
  return nowMs - createdAtMs <= WALLET_MOVE_UNDO_MS;
}

/** The moment the undo ends, for the answer. */
export const undoableUntil = (createdAtMs: number): string =>
  new Date(createdAtMs + WALLET_MOVE_UNDO_MS).toISOString();

/**
 * Whether the wallet may go out: only a current account has wallets, the main currency (position 0) stays with its
 * account, so an account always keeps one.
 */
export function splitIssue(
  account: { readonly kind: AccountKind },
  wallet: { readonly position: number },
): "not_current" | "main_currency" | null {
  if (account.kind !== "current") return "not_current";
  return wallet.position === 0 ? "main_currency" : null;
}

/**
 * Whether `other` (one wallet) may join `target` as a wallet: both current accounts, different accounts, the other
 * with one currency the target has not, room for one more, and the same owners with the same shares.
 */
export function joinIssues(
  target: { readonly id: string; readonly kind: AccountKind; readonly currencies: readonly string[] },
  other: {
    readonly id: string;
    readonly kind: AccountKind;
    readonly currencies: readonly string[];
  },
  sameOwners: boolean,
): FieldIssue[] {
  if (target.id === other.id) return [{ field: "accountId", issue: "same_account" }];
  if (target.kind !== "current") return [{ field: "accountId", issue: "not_current" }];
  if (other.kind !== "current") return [{ field: "accountId", issue: "not_current" }];
  if (other.currencies.length !== 1) return [{ field: "accountId", issue: "multi_currency" }];
  if (target.currencies.includes(other.currencies[0]!))
    return [{ field: "accountId", issue: "same_currency" }];
  if (target.currencies.length + 1 > CURRENCIES_MAX) return [{ field: "accountId", issue: "too_many" }];
  if (!sameOwners) return [{ field: "accountId", issue: "owners_differ" }];
  return [];
}
