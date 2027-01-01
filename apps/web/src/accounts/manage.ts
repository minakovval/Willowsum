import type { ApiClient, paths } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";

/**
 * FIN-12@PoC d) — what S-055 «Закрити рахунок» and S-055a «Оновити залишок» send (module `accounts`; API on `main`):
 * `GET /v1/accounts/{id}/closing` (the balance on the closing date), `POST /v1/accounts/{id}/close` (FR 7, FR 8) and
 * `POST /v1/accounts/{id}/balance` (FR 14, FR 15). The server decides every money movement; the screens only show it.
 */
export type Closing =
  paths["/v1/accounts/{accountId}/closing"]["get"]["responses"]["200"]["content"]["application/json"];
export type CloseBody = NonNullable<
  paths["/v1/accounts/{accountId}/close"]["post"]["requestBody"]
>["content"]["application/json"];
export type Settlement = NonNullable<CloseBody["settlement"]>;
export type BalanceResult =
  paths["/v1/accounts/{accountId}/balance"]["post"]["responses"]["200"]["content"]["application/json"];

export const readClosing = (api: ApiClient, accountId: string, closedOn: string): Promise<Outcome<Closing>> =>
  outcome(
    api.GET("/v1/accounts/{accountId}/closing", {
      params: { path: { accountId }, query: { closedOn } },
    }),
  );

export const closeAccount = (api: ApiClient, accountId: string, body: CloseBody): Promise<Outcome<unknown>> =>
  outcome(api.POST("/v1/accounts/{accountId}/close", { params: { path: { accountId } }, body }));

export const updateBalance = (
  api: ApiClient,
  accountId: string,
  balance: { readonly amount: string; readonly currency: string },
): Promise<Outcome<BalanceResult>> =>
  outcome(
    api.POST("/v1/accounts/{accountId}/balance", {
      params: { path: { accountId } },
      body: { balance: { amount: balance.amount, currency: balance.currency } },
    }),
  );

/** FIN-01@main-flows FR 2: `POST /v1/accounts/{id}/opening-balance` — the balance today of an account created from a file. */
export const setOpeningBalance = (
  api: ApiClient,
  accountId: string,
  balance: { readonly amount: string; readonly currency: string },
): Promise<Outcome<unknown>> =>
  outcome(
    api.POST("/v1/accounts/{accountId}/opening-balance", {
      params: { path: { accountId } },
      body: { balance: { amount: balance.amount, currency: balance.currency } },
    }),
  );

export type DetailsBody = NonNullable<
  paths["/v1/accounts/{accountId}/details"]["patch"]["requestBody"]
>["content"]["application/json"];

/** FIN-12@poc FR 4 «Реквізити» (`PATCH /v1/accounts/{id}/details`): only the fields sent are changed. */
export const updateDetails = (api: ApiClient, accountId: string, body: DetailsBody) =>
  outcome(api.PATCH("/v1/accounts/{accountId}/details", { params: { path: { accountId } }, body }));

/** The issue the server gave a field of the request (`VALIDATION_FAILED`: `errors[].path` and `issue`). */
export function fieldIssue(o: Outcome<unknown>, path: string): string | null {
  if (o.ok || o.kind !== "problem" || o.problem.code !== "VALIDATION_FAILED") return null;
  const errors = (o.problem as { errors?: readonly { path: string; issue: string }[] }).errors ?? [];
  return errors.find((e) => e.path === path)?.issue ?? null;
}

/**
 * S-055 «Об'єднати рахунки» (FIN-12@PoC FR 12, AC8, AC20; `POST /v1/accounts/{id}/merge`): the duplicate named in the
 * body is merged into `{id}`, which is kept. Without `openingBalance` and with different opening balances the server
 * answers `ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED`; the answer carries `warnings` (`internal_transfers_dissolved`).
 */
export type MergeBody = NonNullable<
  paths["/v1/accounts/{accountId}/merge"]["post"]["requestBody"]
>["content"]["application/json"];
export type MergeResult =
  paths["/v1/accounts/{accountId}/merge"]["post"]["responses"]["200"]["content"]["application/json"];
export type OpeningChoice = NonNullable<MergeBody["openingBalance"]>;

/** The opening balance each choice leaves (AC20), from the answer that asks for the choice. */
export type OpeningAmounts = readonly {
  readonly choice: string;
  readonly amounts: readonly { readonly amount: string; readonly currency: string }[];
}[];

export const mergeAccount = (
  api: ApiClient,
  accountId: string,
  body: MergeBody,
): Promise<Outcome<MergeResult>> =>
  outcome(api.POST("/v1/accounts/{accountId}/merge", { params: { path: { accountId } }, body }));

/**
 * The choices for the pair (owner decision 2026-11-28; the server's `openingChoicesFor`): a manual and an imported
 * account — «manual» (the default, FR 12), «import», «sum»; two of one source — «kept» (the default), «merged», «sum».
 */
export const openingChoicesFor = (
  kept: { readonly source: string },
  merged: { readonly source: string },
): readonly OpeningChoice[] =>
  kept.source === merged.source ? ["kept", "merged", "sum"] : ["manual", "import", "sum"];
