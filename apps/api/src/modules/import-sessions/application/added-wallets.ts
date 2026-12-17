/**
 * IMP-16@main-flows FR 3 (owner, 2026-12-14, #1782): the currencies (wallets) a batch adds to accounts that already
 * existed. The wallet is made by module accounts in its own transaction inside the batch's write (another database), so
 * a write that fails afterwards leaves it. The apply therefore records the wallet BEFORE the rows are written, the way
 * it records the accounts it makes; a retried apply finds the row (and the wallet) and adds nothing. «Скасувати імпорт»
 * reads the rows. Pure: no clock, no I/O.
 */

/** A wallet the batch adds (or added) to an existing account. */
export interface AddedWallet {
  readonly accountId: string;
  readonly currency: string;
}

/** The ports the batch's record of added wallets needs in its transaction. */
export interface AddedWalletsTx {
  /** Writes what the apply is about to add; a row already there stays (a retried apply). */
  recordAddedWallets(batchId: string, rows: readonly AddedWallet[], at: Date): Promise<void>;
  /** The batch's added wallets, at most `limit`, in the order of account and currency. */
  addedWallets(batchId: string, limit: number): Promise<readonly AddedWallet[]>;
}

/** A batch adds at most this many wallets (10 currencies of an account, the files' accounts; far above any batch). */
export const ADDED_WALLETS_MAX = 500;

/**
 * The wallets the rows `currencies` of the account would add, as module accounts' `ensureWallets` decides: an account
 * with one wallet takes only the currencies the person decided to add (`decided`), one with more — every currency of
 * its rows (IMP-02@main-flows FR 3). `have` — the currencies the account has now; null — not an account of the space.
 */
export function walletsAdded(
  accountId: string,
  have: readonly string[] | null,
  currencies: readonly string[],
  decided: readonly string[],
): readonly AddedWallet[] {
  if (have === null) return [];
  const present = new Set(have);
  const taken = have.length < 2 ? new Set(decided) : null;
  return [...new Set(currencies)]
    .filter((c) => !present.has(c) && (taken === null || taken.has(c)))
    .sort()
    .map((currency) => ({ accountId, currency }));
}
