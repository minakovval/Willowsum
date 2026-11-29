import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "../import/api.ts";

/**
 * IMP-07@PoC FR 13 (wave 2, row 143): what the «Шаблони» tab (S-294) and the re-parse dialog read and send. The routes are
 * the import-recipes module's list (IMP-07 FR 1–5) and the import-sessions module's re-parse (FR 8–12, #803). The screen
 * counts nothing but what it shows: the numbers of a preview are the server's.
 */
export type Template = Json<operations["listImportRecipes"]>["items"][number];
export type ReparsePreview = Json<operations["previewImportReparse"]>;
export type Reparsed = Json<operations["reparseImportFile"]>;
export type RowChange = ReparsePreview["changes"][number];
export type Failed = Exclude<Outcome<unknown>, { ok: true }>;

/** A space has at most 100 templates (IMP-07 FR 2): one page of 100 holds them all; a next page is read all the same. */
const MAX_PAGES = 5;

export async function loadTemplates(api: ApiClient): Promise<Outcome<readonly Template[]>> {
  const items: Template[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const o = await outcome(
      api.GET("/v1/import/recipes", { params: { query: { limit: 100, ...(cursor ? { cursor } : {}) } } }),
    );
    if (!o.ok) return o;
    items.push(...o.data.items);
    cursor = o.data.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return { ok: true, data: items };
}

export const previewReparse = (
  api: ApiClient,
  batchId: string,
  fileId: string,
  recipeId: string,
): Promise<Outcome<ReparsePreview>> =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/files/{fileId}/reparse/preview", {
      params: { path: { batchId, fileId } },
      body: { recipeId },
    }),
  );

export const reparse = (
  api: ApiClient,
  batchId: string,
  fileId: string,
  recipeId: string,
  formatChangeReviewed: boolean,
): Promise<Outcome<Reparsed>> =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/files/{fileId}/reparse", {
      params: { path: { batchId, fileId } },
      body: { recipeId, confirmed: true, formatChangeReviewed },
    }),
  );
