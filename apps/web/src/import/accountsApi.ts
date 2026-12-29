import { bounded } from "./useReviewStep.ts";
import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "./api.ts";
import type { DecisionInput } from "./reviewApi.ts";
import { noteReadAgain } from "./readAgain.ts";

/**
 * IMP-08@main-flows FR 6–8 (G14 part 1): what the step «Рахунки» reads and sends. The rows are the import-sessions
 * module's `GET …/accounts` (IMP-15 FR 2), the answers its `POST …/decisions` with `file-account` decisions (IMP-15
 * FR 3; «Створити рахунок» is `create`, IMP-08 FR 8). The screen computes nothing with money.
 */
export type AccountRows = Json<operations["listImportBatchAccounts"]>;
export type AccountRow = AccountRows["accounts"][number];
export type FileAccountDecision = Extract<DecisionInput, { kind: "file-account" }>;

export const loadAccountRows = (api: ApiClient, batchId: string): Promise<Outcome<AccountRows>> =>
  outcome(api.GET("/v1/import/batches/{batchId}/accounts", { params: { path: { batchId } } }));

/** Up to 200 decisions of one request (the API's ceiling); all or none. */
export const saveAccountDecisions = (
  api: ApiClient,
  batchId: string,
  decisions: readonly DecisionInput[],
): Promise<Outcome<unknown>> =>
  noteReadAgain(
    batchId,
    outcome(
      api.POST("/v1/import/batches/{batchId}/decisions", {
        params: { path: { batchId } },
        body: { decisions: [...decisions] },
      }),
    ),
  );

/**
 * The decision of one request the server refused (422 `IMPORT_DECISION_INVALID`, path `decisions[i]`): its index and the
 * issue's code; null — any other failure.
 */
export function refusedDecision(
  o: Outcome<unknown>,
  length: number,
): { readonly index: number; readonly issue: string } | null {
  if (o.ok || o.kind !== "problem" || o.problem.code !== "IMPORT_DECISION_INVALID") return null;
  for (const e of o.problem.errors ?? []) {
    const index = Number(/^decisions\[(\d+)\]$/.exec(e.path ?? "")?.[1] ?? NaN);
    if (index < length) return { index, issue: e.issue };
  }
  return null;
}

/**
 * IMP-08@main-flows FR 8 (owner, 2026-12-17): whether the member holds `accounts.create` — the import permission alone
 * does not make accounts within an import. Only a help for the screen (the server is the check, 403): when the read
 * fails, the option stays and the server's answer decides.
 */
export const loadCanCreateAccounts = async (api: ApiClient): Promise<boolean> => {
  const out = await bounded(outcome(api.GET("/v1/me/permissions")));
  return !out.ok || out.data.permissions.some((p) => p === "accounts.create");
};

/**
 * IMP-08@main-flows FR 7: the currency an account is made in when its file names none (a sheet or a column of a table
 * without a currency column) — the space's own (`GET /v1/space`, the caller's space). null when the read fails: the row
 * then has no currency and the server refuses «Створити рахунок» for it (the step shows the save error).
 */
export const loadSpaceCurrency = async (api: ApiClient): Promise<string | null> => {
  const out = await bounded(outcome(api.GET("/v1/space")));
  return out.ok ? out.data.reportingCurrency : null;
};
