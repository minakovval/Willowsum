import type { ApiClient, operations } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../../auth/api.ts";
import type { Json } from "../api.ts";
import { noteReadAgain } from "../readAgain.ts";

/** ENG-08@engine FR 2, FR 5: a file's reading by the new engine and the answers to its open fields; asked only
 * for a parse the engine left a field open in (`checks.engine`), so with the engine off nothing is requested. */
type ServerReading = NonNullable<Json<operations["getImportEngineReading"]>["reading"]>;
export type OpenField = ServerReading["open"][number];
export type Answers = OpenField["variants"][number]["answers"];
export type Read = NonNullable<NonNullable<OpenField["variants"][number]["reads"]>[number]>;
export type Reading = ServerReading;
/** ENG-08@engine FR 8: the memory of one table. */
export type Remembered = NonNullable<Reading["remembered"]>[number];
/** ENG-09@engine FR 3: `afterHints` is not in the generated contract yet; this type goes once the contract has it. */
export type RememberedField = Remembered["fields"][number] & { readonly afterHints?: boolean };
/** One row of the reading: an operation or a row that is none (ENG-08@engine FR 11). */
export type EngineRow = Json<operations["listImportEngineRows"]>["items"][number];
/** The fields a person takes their answer back from. */
export type Cleared = readonly { readonly table: number | null; readonly field: string }[];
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
  clear?: Cleared,
): Promise<Outcome<Answered>> =>
  noteReadAgain(
    batchId,
    outcome(
      api.POST("/v1/import/batches/{batchId}/files/{fileId}/reading/answers", {
        params: { path: { batchId, fileId } },
        body: { parseId, ...(clear ? { clear: [...clear] } : { set }) },
      }),
    ),
  );

export const loadRows = (
  api: ApiClient,
  batchId: string,
  fileId: string,
  view: "operations" | "skipped",
  kind: string | null,
  cursor: string | null,
): Promise<Outcome<Json<operations["listImportEngineRows"]>>> =>
  noteReadAgain(
    batchId,
    outcome(
      api.GET("/v1/import/batches/{batchId}/files/{fileId}/reading/rows", {
        params: {
          path: { batchId, fileId },
          query: { view, limit: 50, ...(kind && { class: kind }), ...(cursor && { cursor }) },
        },
      }),
    ),
  );
