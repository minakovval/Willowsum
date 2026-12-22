import type { ExchangeRate, Money } from "@willowsum/domain-kernel";
import type { NewReceipt } from "../domain/index.ts";

export interface Caller {
  readonly householdId: string;
  readonly accountId: string;
}

export interface StoredReceipt extends NewReceipt {
  readonly id: string;
  readonly createdBy: string;
  readonly createdAt: string;
  /** null: not bound. A bound transaction may be gone since (deleted, rolled back) — then the receipt is not matched. */
  readonly transactionId: string | null;
  /** The system bound it (FR 3), not the user. */
  readonly matchedAutomatically: boolean;
  /** «Жодна з них»: never bound automatically to this receipt again. */
  readonly rejectedTransactionIds: readonly string[];
}

export interface ReceiptPage {
  readonly after: { readonly at: string; readonly id: string } | null;
  readonly limit: number;
  /** Only the unbound receipts and those of `gone` transactions («Незіставлені чеки»); null — every receipt. */
  readonly unmatchedWith: readonly string[] | null;
}

export interface ReceiptsTx {
  /** One change of the space's bindings at a time, until the transaction ends. */
  lock(householdId: string): Promise<void>;
  insert(householdId: string, receipt: StoredReceipt): Promise<void>;
  find(householdId: string, id: string): Promise<StoredReceipt | null>;
  /** Newest first. */
  page(householdId: string, page: ReceiptPage): Promise<StoredReceipt[]>;
  /** The transaction of every bound receipt. */
  boundTransactionIds(householdId: string): Promise<string[]>;
  createdSince(householdId: string, since: string): Promise<StoredReceipt[]>;
  bind(householdId: string, id: string, transactionId: string, automatically: boolean): Promise<void>;
  reject(householdId: string, id: string, transactionIds: readonly string[]): Promise<void>;
}

export interface CandidateTransaction {
  readonly id: string;
  readonly accountId: string;
  readonly date: string;
  readonly amount: Money;
  readonly counterparty: string | null;
  readonly expense: boolean;
}

export interface ReceiptTransactionsPort {
  expensesNear(householdId: string, dates: readonly string[], days: number): Promise<CandidateTransaction[]>;
  standingFor(
    householdId: string,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, CandidateTransaction>>;
}

export interface ReceiptRates {
  rates(requests: readonly { from: string; to: string; date: string }[]): Promise<(ExchangeRate | null)[]>;
  /** Whether a rate of `rateDate` is the rate of `date` (a weekend takes the previous working day's). */
  covers(rateDate: string, date: string): boolean;
}

export interface ReceiptsAudit {
  changed(
    householdId: string,
    /** null: the system bound it in the background. */
    accountId: string | null,
    receiptId: string,
    action: "create" | "update",
    before: Readonly<Record<string, string | null>> | null,
    after: Readonly<Record<string, string | null>>,
  ): Promise<void>;
}

export interface ReceiptsDeps {
  readonly transactions: ReceiptTransactionsPort;
  readonly rates: ReceiptRates;
  readonly audit: ReceiptsAudit;
  readonly newId: () => string;
  readonly now: () => Date;
}
