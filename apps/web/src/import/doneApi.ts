import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "./api.ts";

/**
 * IMP-08@main-flows FR 14 (G17): what the step «Готово» reads beyond the result — the accounts and categories this
 * import made (`GET …/created-accounts`, `…/created-categories`, G3), the doubtful pairs it stored (`GET
 * /v1/duplicate-proposals?batchId=`, G5) and the space's accounts (their balances). Counts only; no money is added up.
 */
export type CreatedAccounts = Json<operations["listImportCreatedAccounts"]>["accounts"];
export type CreatedCategories = Json<operations["listImportCreatedCategories"]>["categories"];
export type DoubtfulProposals = Json<operations["listDuplicateProposals"]>;
export type SpaceAccounts = Json<operations["listAccounts"]>["items"];

export const loadCreatedAccounts = (
  api: ApiClient,
  batchId: string,
): Promise<Outcome<Json<operations["listImportCreatedAccounts"]>>> =>
  outcome(api.GET("/v1/import/batches/{batchId}/created-accounts", { params: { path: { batchId } } }));

export const loadCreatedCategories = (
  api: ApiClient,
  batchId: string,
): Promise<Outcome<Json<operations["listImportCreatedCategories"]>>> =>
  outcome(api.GET("/v1/import/batches/{batchId}/created-categories", { params: { path: { batchId } } }));

/** The pairs stored as doubtful by this batch's apply (IMP-04@main-flows AC12): the proposals of the batch with a `reason`. */
export const loadBatchProposals = (api: ApiClient, batchId: string): Promise<Outcome<DoubtfulProposals>> =>
  outcome(api.GET("/v1/duplicate-proposals", { params: { query: { batchId } } }));

export const loadSpaceAccounts = (api: ApiClient): Promise<Outcome<Json<operations["listAccounts"]>>> =>
  outcome(api.GET("/v1/accounts", { params: { query: { limit: 100 } } }));
