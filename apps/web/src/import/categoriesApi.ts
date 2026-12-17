import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "./api.ts";
import type { DecisionInput } from "./reviewApi.ts";

/**
 * IMP-08@main-flows FR 9–11 (G15 part 2): what the step «Категорії» reads and sends. The list of one file is the
 * import-sessions module's `GET …/files/{fileId}/categories` (G15 part 1, #1732): the labels with their rows, the system's
 * match and suggestion, the person's decisions, the duplicates and the summary. The answers go to `POST …/decisions`
 * (`file-category`: map, create, skip; `file-categories`: carry, none). The screen computes no match and no count.
 */
export type FileCategories = Json<operations["getImportFileCategories"]>;
export type CategoryItem = FileCategories["items"][number];
export type CategoryTarget = NonNullable<Extract<CategoryItem["decision"], { action: "map" }>["category"]>;
export type CategoryTree = Json<operations["listCategories"]>;
export type FileCategoryDecision = Extract<DecisionInput, { kind: "file-category" }>;
export type FileCategoriesDecision = Extract<DecisionInput, { kind: "file-categories" }>;

export const loadFileCategories = (
  api: ApiClient,
  batchId: string,
  fileId: string,
): Promise<Outcome<FileCategories>> =>
  outcome(
    api.GET("/v1/import/batches/{batchId}/files/{fileId}/categories", {
      params: { path: { batchId, fileId } },
    }),
  );

export const loadCategoryTree = (api: ApiClient): Promise<Outcome<CategoryTree>> =>
  outcome(api.GET("/v1/categories"));
