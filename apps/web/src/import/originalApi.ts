import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { Json } from "./api.ts";

/**
 * IMP-08@PoC FR 4, AC2, AC15: the pane «оригінал» of the step «Перевірка розпізнавання» reads one page of the file's
 * lines as text cells (`getImportFileOriginal`, the import-sessions module's route; read in the isolated parse worker).
 * The rows are numbered as the review's rows. The screen shows the cells as they come: it reads no bytes of the file.
 */
export type OriginalPage = Json<operations["getImportFileOriginal"]>;

/** The API's page: 50 rows of the original (`ORIGINAL_LIMITS.pageRows`); a row's page is `ceil(row / 50)`. */
export const ORIGINAL_PAGE_ROWS = 50;

export const loadOriginal = (
  api: ApiClient,
  batchId: string,
  fileId: string,
  page: number,
): Promise<Outcome<OriginalPage>> =>
  outcome(
    api.GET("/v1/import/batches/{batchId}/files/{fileId}/review/original", {
      params: { path: { batchId, fileId }, query: { page } },
    }),
  );
