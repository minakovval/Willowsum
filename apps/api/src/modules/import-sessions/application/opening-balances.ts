import { OWN_ACCOUNT, createdAccountId } from "./account-ids.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * IMP-08@main-flows FR 8, FIN-01@main-flows FR 2 (G3 part 2): the balance for today the person gave an account of the
 * batch (one made by it, or one of the space's they picked), and the step that hands it to module accounts once the
 * batch's rows are written — accounts then dates «Початковий залишок» at the account's first transaction, for
 * `залишок на сьогодні − сума транзакцій`. Money is decimal text in the currency's units; nothing is rounded here.
 * Pure but for the port: no clock, no I/O of its own.
 */

/** One figure to hand over: the balance for today of one currency of one space account. */
export interface BalanceToSet {
  readonly accountId: string;
  readonly currency: string;
  /** Decimal text in the currency's units. */
  readonly amount: string;
}

/** What the accounts module answers a balance (`FileAccountCreation.setOpeningBalance`). */
export type BalanceOutcome = {
  readonly kind:
    | "set"
    | "postings-pending"
    | "not-found"
    | "closed"
    | "not-from-file"
    | "invalid"
    | "superseded"
    | "changed-since";
};

/** Counts the step leaves in the batch's result (names: lower-case words with hyphens). */
export interface BalanceCounts {
  /** Balances set. */
  readonly "balances-set"?: number;
  /** Balances the accounts module refused for good (an account of the space made by hand, a closed one). */
  readonly "balances-refused"?: number;
  /** Balances not set yet: the journal had not taken the rows; the account shows «Вказати залишок» until they are. */
  readonly "balances-pending"?: number;
  /** Accounts the batch made that were given no balance (FR 8: «неповний баланс» until the person types one). */
  readonly "accounts-without-balance"?: number;
}

/**
 * The balances the batch's decisions give, in the order of its files and the file's accounts: an account made by the
 * batch (`create`) or taken (`existing`), its figures by currency. The same account named twice (a file in two parts,
 * two files) takes the first figure of each currency. A column of a wide file counts only once its accounts are
 * confirmed (IMP-15 FR 7), as it does for the accounts made.
 */
export function balancesToSet(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
): readonly BalanceToSet[] {
  const at = new Map(decisions.map((d) => [d.slot, d.decision]));
  const out = new Map<string, BalanceToSet>();
  for (const f of reviews) {
    const id = f.batchFileId;
    const found = f.checks.accounts;
    const keys = found ? found.accounts.map((a) => a.key) : f.accountId === null ? [OWN_ACCOUNT] : [];
    const confirmed =
      !found ||
      found.source !== "wide" ||
      at.get(`file-accounts-confirm:${id}`)?.kind === "file-accounts-confirm";
    if (!confirmed) continue;
    for (const key of keys) {
      const d = at.get(`file-account:${id}:${key}`);
      if (d?.kind !== "file-account" || !d.balances) continue;
      const accountId =
        d.action === "create"
          ? createdAccountId(f.batchId, id, key, found, d.name)
          : d.action === "existing"
            ? d.accountId
            : undefined;
      if (!accountId) continue;
      // IMP-08@main-flows FR 7: a figure typed in another currency before the person chose the account's is not set.
      const choice = at.get(`account-currency:${id}:${key}`);
      const only =
        d.action === "create" && choice?.kind === "account-currency" && !choice.multiCurrency
          ? choice.currency
          : null;
      for (const b of d.balances) {
        if (only !== null && b.currency !== only) continue;
        const k = `${accountId}:${b.currency}`;
        if (!out.has(k)) out.set(k, { accountId, currency: b.currency, amount: b.amount });
      }
    }
  }
  return [...out.values()];
}

/** How many times a balance is tried while the journal has not taken the rows (each try settles them first). */
export const BALANCE_TRIES = 3;

/**
 * Hands each balance to module accounts. Idempotent by the accounts module: the same figure again corrects the one
 * event, never adds a second, so a retried apply does not double an opening balance. A refusal of one figure is counted
 * and never stops the others or the apply (rows are written; the person can still type the balance on the account).
 */
export async function setBalances(
  balances: readonly BalanceToSet[],
  set: (b: {
    readonly accountId: string;
    readonly amount: string;
    readonly currency: string;
  }) => Promise<BalanceOutcome>,
): Promise<BalanceCounts> {
  let done = 0;
  let refused = 0;
  let pending = 0;
  for (const b of balances) {
    let outcome: BalanceOutcome = { kind: "postings-pending" };
    for (let attempt = 0; attempt < BALANCE_TRIES && outcome.kind === "postings-pending"; attempt += 1) {
      try {
        outcome = await set(b);
      } catch {
        // A failure of the accounts module is not the apply's: the figure is left for the person (counted as pending).
        outcome = { kind: "postings-pending" };
      }
    }
    if (outcome.kind === "set") done += 1;
    else if (outcome.kind === "postings-pending") pending += 1;
    else refused += 1;
  }
  return {
    ...(done > 0 ? { "balances-set": done } : {}),
    ...(refused > 0 ? { "balances-refused": refused } : {}),
    ...(pending > 0 ? { "balances-pending": pending } : {}),
  };
}
