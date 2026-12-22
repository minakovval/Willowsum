import type { ApiClient } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { AccountRow } from "./accountsApi.ts";
import type { DecisionInput } from "./reviewApi.ts";

/**
 * IMP-08@main-flows FR 7: the currency of an account of a file — how the server read it, the preview of another choice
 * and the choice itself. The server part is a separate PR and is not in the contract yet: every field name, address and
 * code of it is in this file only, so that renaming is one edit.
 */
export type CurrencyBasis = "chosen" | "column" | "header" | "equal-amounts" | "account" | "unknown";

export interface CurrencyReading {
  readonly currency: string | null;
  readonly multiCurrency: boolean;
  readonly currencyBasis: CurrencyBasis;
  readonly currencyBasisColumn: string | null;
}

export interface CurrencyChoiceInput {
  readonly currency: string | null;
  readonly multiCurrency: boolean;
}

export interface MoneyText {
  readonly amount: string;
  readonly currency: string;
}

export interface CurrencyExample {
  readonly date: string;
  readonly description: string;
  readonly before: MoneyText;
  /** null: the row has no amount in the account's currency and becomes a question. */
  readonly after: MoneyText | null;
  readonly purchase: MoneyText | null;
}

export interface CurrencyPreview {
  readonly previous: CurrencyReading;
  readonly next: CurrencyReading;
  readonly rowsChanged: number;
  readonly rowsToAsk: number;
  readonly examples: readonly CurrencyExample[];
  readonly balanceCheck: "matches" | "differs" | "unknown";
}

/** The refusal of a row whose existing account has another currency. */
export const CURRENCY_OF_ACCOUNT = "ACCOUNT_CURRENCY_MISMATCH";

/** The reading of a row; null — the server does not send it, so the choice is not offered. */
export function readingOf(row: AccountRow): CurrencyReading | null {
  const r = row as AccountRow & Partial<CurrencyReading>;
  return r.currencyBasis === undefined
    ? null
    : {
        currency: r.currency,
        multiCurrency: r.multiCurrency === true,
        currencyBasis: r.currencyBasis,
        currencyBasisColumn: r.currencyBasisColumn ?? null,
      };
}

export interface FileAccountKey {
  readonly fileId: string;
  readonly account: string;
}

/** The effect of a choice on one account of one file; stores nothing. */
export const previewAccountCurrency = (
  api: ApiClient,
  batchId: string,
  key: FileAccountKey,
  choice: CurrencyChoiceInput,
): Promise<Outcome<CurrencyPreview>> => {
  const post = api.POST as unknown as (path: string, init: object) => ReturnType<ApiClient["POST"]>;
  return outcome(
    post("/v1/import/batches/{batchId}/account-currency/preview", {
      params: { path: { batchId } },
      body: { ...key, ...choice },
    }),
  ) as Promise<Outcome<CurrencyPreview>>;
};

/** The decisions «account currency» of one row, one per file it comes from. */
export const currencyDecisions = (
  keys: readonly FileAccountKey[],
  choice: CurrencyChoiceInput,
): readonly DecisionInput[] =>
  keys.map((k) => ({ kind: "account-currency", ...k, ...choice }) as unknown as DecisionInput);
