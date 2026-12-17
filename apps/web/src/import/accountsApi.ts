import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "./api.ts";
import type { DecisionInput } from "./reviewApi.ts";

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
  outcome(
    api.POST("/v1/import/batches/{batchId}/decisions", {
      params: { path: { batchId } },
      body: { decisions: [...decisions] },
    }),
  );

/**
 * IMP-08@main-flows FR 8 (owner, 2026-12-17): whether the member holds `accounts.create` — the import permission alone
 * does not make accounts within an import. Only a help for the screen (the server is the check, 403): when the read
 * fails, the option stays and the server's answer decides.
 */
export const loadCanCreateAccounts = async (api: ApiClient): Promise<boolean> => {
  const out = await outcome(api.GET("/v1/me/permissions"));
  return !out.ok || out.data.permissions.some((p) => p === "accounts.create");
};
