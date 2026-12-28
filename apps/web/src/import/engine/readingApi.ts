import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../../auth/api.ts";
import type { Json } from "../api.ts";

/** ENG-08@engine FR 2, FR 5: a file's reading by the new engine and the answers to its open fields; asked only
 * for a parse the engine left a field open in (`checks.engine`), so with the engine off nothing is requested. */
type ServerReading = NonNullable<Json<operations["getImportEngineReading"]>["reading"]>;
export type OpenField = ServerReading["open"][number];
export type Answers = OpenField["variants"][number]["answers"];
export type Read = NonNullable<NonNullable<OpenField["variants"][number]["reads"]>[number]>;
export type Reading = ServerReading;
/** ENG-08@engine FR 8: the memory of one table. */
export type Remembered = NonNullable<Reading["remembered"]>[number];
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
