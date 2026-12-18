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

/**
 * IMP-14@main-flows AC1: the rows of this batch that are in the error files — `errorRows` of its files in the record of
 * `GET /v1/import/history` (the newest page; a batch of «Готово» was applied just now). `null`: the record is not there.
 */
export async function loadErrorRows(api: ApiClient, batchId: string): Promise<number | null> {
  const o = await outcome(api.GET("/v1/import/history", { params: { query: { limit: 20 } } }));
  if (!o.ok) throw new Error("history unreadable");
  const own = o.data.items.find((r) => r.batch.id === batchId);
  return own ? own.files.reduce((n, f) => n + f.errorRows, 0) : null;
}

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
