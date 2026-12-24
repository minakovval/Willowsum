import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { AccountRow } from "./accountsApi.ts";
import type { DecisionInput } from "./reviewApi.ts";

type PreviewAnswer =
  operations["previewImportAccountCurrency"]["responses"][200]["content"]["application/json"];

/** IMP-08@main-flows FR 7: how the server read the currency of an account of a file. */
export type CurrencyReading = Readonly<PreviewAnswer["next"]>;

export interface CurrencyChoiceInput {
  readonly currency: string | null;
  readonly multiCurrency: boolean;
}

/** An example of the preview; `after` is null when the row has no amount in the account's currency: it is asked. */
export type CurrencyExample = Readonly<PreviewAnswer["examples"][number]>;
export type MoneyText = CurrencyExample["before"];

/** What another choice would change; nothing is stored. */
export interface CurrencyPreview extends Readonly<Omit<PreviewAnswer, "examples">> {
  readonly examples: readonly CurrencyExample[];
}

/** The refusal of a row whose existing account has another currency. */
export const CURRENCY_OF_ACCOUNT = "ACCOUNT_CURRENCY_MISMATCH";

/** The reading of a row; null — the server read no currency for it, so the choice is not offered. */
export function readingOf(row: AccountRow): CurrencyReading | null {
  return row.currencyBasis === undefined
    ? null
    : {
        currency: row.currency,
        multiCurrency: row.multiCurrency === true,
        currencyBasis: row.currencyBasis,
        currencyBasisColumn: row.currencyBasisColumn ?? null,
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
): Promise<Outcome<CurrencyPreview>> =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/account-currency/preview", {
      params: { path: { batchId } },
      body: { ...key, ...choice },
    }),
  );

/** The decisions «account currency» of one row, one per file it comes from. */
export const currencyDecisions = (
  keys: readonly FileAccountKey[],
  choice: CurrencyChoiceInput,
): readonly DecisionInput[] => keys.map((k) => ({ kind: "account-currency", ...k, ...choice }));
