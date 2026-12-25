import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "./api.ts";
import { errorFilesOf } from "./useErrorFiles.ts";

/**
 * IMP-08@main-flows FR 14 (G17): what the step «Готово» reads beyond the result — the accounts and categories this
 * import made (`GET …/created-accounts`, `…/created-categories`, G3), the doubtful pairs it stored (`GET
 * /v1/duplicate-proposals?batchId=`, G5), the transactions it wrote and its waiting pairs (`…/transactions`, `…/pairs`)
 * and the space's accounts (their balances). No money is added up.
 */
export type CreatedAccounts = Json<operations["listImportCreatedAccounts"]>["accounts"];
export type CreatedCategories = Json<operations["listImportCreatedCategories"]>["categories"];
export type DoubtfulProposals = Json<operations["listDuplicateProposals"]>;
export type ImportTransactions = Json<operations["listImportTransactions"]>;
export type ImportPairs = Json<operations["listImportPairs"]>;
export type SpaceAccounts = Json<operations["listAccounts"]>["items"];
export type CategoryGroups = Json<operations["listCategories"]>["groups"];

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

/**
 * IMP-14@main-flows AC1: the rows of this batch that are in the error files — `errorRows` of its files in the record of
 * `GET /v1/import/history`, found the same way as the buttons «Завантажити файл помилок» of this step (`errorFilesOf`:
 * up to three pages). `null`: the record is not found, so the count is not known.
 */
export async function loadErrorRows(api: ApiClient, batchId: string): Promise<number | null> {
  const files = await errorFilesOf(api, batchId);
  if (files.some((f) => f.rows === null)) return null;
  return files.reduce((n, f) => n + (f.rows ?? 0), 0);
}

/** The names of the categories and groups: `created-categories` gives ids only. */
export const loadCategoryGroups = (api: ApiClient): Promise<Outcome<Json<operations["listCategories"]>>> =>
  outcome(api.GET("/v1/categories"));

export const loadSpaceAccounts = (api: ApiClient): Promise<Outcome<Json<operations["listAccounts"]>>> =>
  outcome(api.GET("/v1/accounts", { params: { query: { limit: 100 } } }));

/**
 * BUD-21@main-flows FR 8 (G18): the rules the learning from this import's history left to accept — the unaccepted
 * suggestions of the batch's derivation (`GET /v1/category-rule-derivations`, `pending`). `undefined`: not read; `null`: this batch has no
 * finished derivation, so «Правила з історії» is not in its list; `0`: all of them were accepted (the item is «вирішено»).
 */
export async function loadHistoryPending(
  api: ApiClient,
  batchId: string,
): Promise<number | null | undefined> {
  const o = await outcome(api.GET("/v1/category-rule-derivations"));
  if (!o.ok) return undefined;
  const own = o.data.items.find(
    (i) => i.derivation.batchId === batchId && i.derivation.status === "completed",
  );
  return own ? own.pending : null;
}

/** One page of the transactions this import wrote, newest first; the first page also has the counts. */
export const loadImportTransactions = (
  api: ApiClient,
  batchId: string,
  cursor?: string,
): Promise<Outcome<ImportTransactions>> =>
  outcome(
    api.GET("/v1/import/batches/{batchId}/transactions", {
      params: { path: { batchId }, ...(cursor ? { query: { cursor } } : {}) },
    }),
  );

export const loadImportPairs = (api: ApiClient, batchId: string): Promise<Outcome<ImportPairs>> =>
  outcome(api.GET("/v1/import/batches/{batchId}/pairs", { params: { path: { batchId } } }));
