import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../../auth/api.ts";
import type { Json } from "../api.ts";

/**
 * ENG-08@engine FR 2, FR 5: the new engine's reading of one file and the answers to its open fields. Asked only about a
 * file whose parse says the engine left a field open (`checks.engine`), so with the engine off nothing is requested.
 */
export type Reading = NonNullable<Json<operations["getImportEngineReading"]>["reading"]>;
export type OpenField = Reading["open"][number];
export type Answers = OpenField["variants"][number]["answers"];
export type Read = NonNullable<NonNullable<OpenField["variants"][number]["reads"]>[number]>;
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
