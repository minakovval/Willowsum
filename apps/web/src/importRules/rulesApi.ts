import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "../import/api.ts";
import type { Recipe } from "./recipeModel.ts";

/**
 * IMP-09@PoC (wave 2, row 141): what the rule editor (S-172) reads and sends. The routes are the import-sessions
 * module's: the raw table window of an XLSX or XLS file (#878), the live preview of an unsaved recipe (#882), the whole-file
 * check and the re-read with a `recipe` body (IMP-07), and the import-recipes module's «Зберегти як шаблон». The screen
 * counts nothing but the valid values of a date or number format in the cells it shows.
 */
export type RawTable = Json<operations["getImportFileTable"]>;
export type LiveRows = Json<operations["previewImportReparseRows"]>;
export type LiveRow = LiveRows["rows"][number];
export type SavedTemplate = Json<operations["createImportRecipe"]>;
/** FR 8, AC5: the file's format signature as the parse view gives it; sent as it came, never computed here. */
export type FormatSignature = NonNullable<
  NonNullable<Json<operations["getImportBatchParse"]>["files"][number]["format"]>
>["signature"];
export type Failed = Exclude<Outcome<unknown>, { ok: true }>;

/** The API's window: 200 rows by default, at most 500 (FR 2); the editor reads 50 rows, like the board's «показано 50 з 312». */
export const TABLE_ROWS = 50;
export const LIVE_ROWS = 50;

export const loadTable = (
  api: ApiClient,
  batchId: string,
  fileId: string,
  from: number,
  sheet: string | undefined,
): Promise<Outcome<RawTable>> =>
  outcome(
    api.GET("/v1/import/batches/{batchId}/files/{fileId}/review/table", {
      params: {
        path: { batchId, fileId },
        query: { from, rows: TABLE_ROWS, ...(sheet ? { sheet } : {}) },
      },
    }),
  );

export const loadLiveRows = (
  api: ApiClient,
  batchId: string,
  fileId: string,
  recipe: Recipe,
  from: number,
): Promise<Outcome<LiveRows>> =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/files/{fileId}/reparse/rows", {
      params: { path: { batchId, fileId } },
      body: { recipe, from, rows: LIVE_ROWS },
    }),
  );

export const checkWholeFile = (api: ApiClient, batchId: string, fileId: string, recipe: Recipe) =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/files/{fileId}/reparse/preview", {
      params: { path: { batchId, fileId } },
      body: { recipe },
    }),
  );

export const applyRecipe = (
  api: ApiClient,
  batchId: string,
  fileId: string,
  recipe: Recipe,
  formatChangeReviewed: boolean,
) =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/files/{fileId}/reparse", {
      params: { path: { batchId, fileId } },
      body: { recipe, confirmed: true, formatChangeReviewed },
    }),
  );

export const loadTemplate = (api: ApiClient, recipeId: string) =>
  outcome(api.GET("/v1/import/recipes/{recipeId}", { params: { path: { recipeId } } }));

/**
 * IMP-09 FR 8: the scope «рахунок» binds the template to the file's account, «простір» to none. The file's format
 * signature (AC5) makes the server keep the fingerprint the next file of the format is matched by; none — left out.
 */
export const saveTemplate = (
  api: ApiClient,
  input: { name: string; recipe: Recipe; accountId: string | null; signature: FormatSignature | null },
): Promise<Outcome<SavedTemplate>> =>
  outcome(
    api.POST("/v1/import/recipes", {
      body: {
        name: input.name,
        recipe: input.recipe,
        accountId: input.accountId,
        ...(input.signature ? { signature: input.signature } : {}),
      },
    }),
  );
