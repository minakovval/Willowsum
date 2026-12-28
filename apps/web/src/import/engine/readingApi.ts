import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../../auth/api.ts";
import type { Json } from "../api.ts";

/**
 * ENG-08@engine FR 2, FR 5: the new engine's reading of one file and the answers to its open fields. Asked only about a
 * file whose parse says the engine left a field open (`checks.engine`), so with the engine off nothing is requested.
 */
type ServerReading = NonNullable<Json<operations["getImportEngineReading"]>["reading"]>;
export type OpenField = ServerReading["open"][number];
export type Answers = OpenField["variants"][number]["answers"];
export type Read = NonNullable<NonNullable<OpenField["variants"][number]["reads"]>[number]>;
/**
 * ENG-08@engine FR 8: what the account's memory holds about one table. A local shape until the memory thread (wave-20
 * rows 16–18) adds `remembered` to the reading; the generated type then replaces it.
 */
export interface Remembered {
  readonly table: number | null;
  readonly format: { readonly id: string; readonly version: number };
  readonly similarity: number;
  readonly changedColumns: readonly number[];
  readonly fields: readonly {
    readonly field: string;
    readonly answers: Answers;
    readonly mark: "as-previous" | "format-changed" | "conflict";
  }[];
}
export type Reading = ServerReading & { readonly remembered?: readonly Remembered[] };
export type Answered = Json<operations["answerImportEngineReading"]>;

export const loadReading = (
  api: ApiClient,
  batchId: string,
  fileId: string,
): Promise<Outcome<Json<operations["getImportEngineReading"]>>> =>
  outcome(
    api.GET("/v1/import/batches/{batchId}/files/{fileId}/reading", {
      params: { path: { batchId, fileId } },
    }),
  );

export const sendAnswer = (
  api: ApiClient,
  batchId: string,
  fileId: string,
  parseId: string,
  set: Answers,
): Promise<Outcome<Answered>> =>
  outcome(
    api.POST("/v1/import/batches/{batchId}/files/{fileId}/reading/answers", {
      params: { path: { batchId, fileId } },
      body: { parseId, set },
    }),
  );
