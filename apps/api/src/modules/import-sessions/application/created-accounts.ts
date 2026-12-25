import { createdAccountId, OWN_ACCOUNT } from "./account-ids.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * IMP-08@main-flows FR 8, IMP-16@main-flows FR 3 (G3 part 1): the accounts a batch makes from its files' data. The
 * person's «Створити рахунок» is a decision (nothing is made before «Застосувати»); the apply makes the account under
 * an id derived from the batch, the file and what the account is in the file, so a retried apply finds it, and records it
 * as made by the batch (the record «створено цим пакетом» that «Скасувати імпорт» reads). Pure: no clock, no I/O.
 */

/** What the apply makes: one account of one file. */
export interface AccountToCreate {
  readonly fileId: string;
  /** The account's key in the file (`a0`…) or {@link OWN_ACCOUNT}. */
  readonly key: string;
  /** The id the account is made under (derived, never chosen by a client). */
  readonly accountId: string;
  readonly name: string;
  /** The bank as the file names it; null — none. */
  readonly bank: string | null;
  readonly currency: string;
  /** The last 4 characters of the number the file shows; null — none. */
  readonly number: string | null;
  /**
   * IMP-08@main-flows FR 8 (G3 part 2): the other currencies the account's rows hold (sorted); the account is then
   * multi-currency, one wallet each. Filled by the apply from the rows it is about to write; empty — one currency.
   */
  readonly otherCurrencies: readonly string[];
  /** IMP-08@main-flows FR 7: the person said the account is in several currencies. */
  readonly several?: true;
}

/** The last 4 characters of a masked number («…4417», «••4417»); null — it does not end in 4 of them. */
export function last4Of(mask: string | undefined): string | null {
  const m = /^[^A-Za-z0-9]*([A-Za-z0-9]{4})$/.exec(mask ?? "");
  return m ? m[1]! : null;
}

/**
 * The accounts the batch's decisions say to create, in the order of its files and the file's accounts. A column of a
 * wide file counts only once the person has confirmed the file's accounts (FR 7). A «Створити» whose account is not in
 * the file's checks any more (the file was read again) is not made.
 */
export function accountsToCreate(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
): readonly AccountToCreate[] {
  const at = new Map(decisions.map((d) => [d.slot, d.decision]));
  const out: AccountToCreate[] = [];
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
      if (d?.kind !== "file-account" || d.action !== "create" || !d.name || !d.currency) continue;
      // IMP-08@main-flows FR 7: the person's choice of the account's currency wins over the decision's.
      const choice = at.get(`account-currency:${id}:${key}`);
      const chosen = choice?.kind === "account-currency" ? choice : null;
      out.push({
        fileId: id,
        key,
        accountId: createdAccountId(f.batchId, id, key, found, d.name),
        name: d.name,
        bank: f.checks.detected?.bank ?? null,
        currency: chosen?.currency ?? d.currency,
        ...(chosen?.multiCurrency ? { several: true as const } : {}),
        // The detected number is the file's one account's (a file with several names none).
        number: found ? null : last4Of(f.checks.detected?.mask),
        otherCurrencies: [],
      });
    }
  }
  return out;
}

/** The ports the batch's record of made accounts needs in its transaction. */
export interface CreatedAccountsTx {
  /**
   * Writes what the apply is about to make, one row for each account id; a row already there stays (a retried apply).
   * Locks the batch, so two applies at once never take one key; an account with no key left is {@link ApplyAccountRefused}.
   */
  recordCreatedAccounts(
    batchId: string,
    rows: readonly { readonly fileId: string; readonly key: string; readonly accountId: string }[],
    at: Date,
  ): Promise<void>;
  /** The batch's made accounts, at most `limit`, in the order of file and key. */
  createdAccounts(batchId: string, limit: number): Promise<readonly CreatedAccount[]>;
}

export interface CreatedAccount {
  readonly fileId: string;
  readonly key: string;
  readonly accountId: string;
  readonly createdAt: Date;
}

/** A batch has at most this many made accounts the read answers (files × accounts of a file; far above any batch). */
export const CREATED_ACCOUNTS_MAX = 500;

/** The apply could not make an account of the batch: nothing of the batch is written. */
export class ApplyAccountRefused extends Error {
  readonly fileId: string;
  readonly key: string;
  /** `invalid` — the account module refuses the data; `duplicate` — the space has this account: take it instead. */
  readonly issue: "account-invalid" | "account-duplicate";

  constructor(fileId: string, key: string, issue: ApplyAccountRefused["issue"]) {
    super(`The account ${key} of file ${fileId} cannot be made: ${issue}`);
    this.name = "ApplyAccountRefused";
    this.fileId = fileId;
    this.key = key;
    this.issue = issue;
  }
}

/** Whether `error` is {@link ApplyAccountRefused}. */
export const isAccountRefused = (error: unknown): error is ApplyAccountRefused =>
  error instanceof ApplyAccountRefused;

export { createdAccountId, OWN_ACCOUNT } from "./account-ids.ts";
