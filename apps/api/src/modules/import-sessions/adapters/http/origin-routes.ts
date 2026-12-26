import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import { operationOrigin, ORIGIN_UNAVAILABLE } from "../../application/index.ts";
import { batchesTx } from "../db/store.ts";
import { owner } from "./routes.ts";
import { importSessionsServices } from "./services.ts";
import { inSpace } from "./space.ts";

/**
 * The origin of an imported operation (ENG-07@engine FR 6, AC7). The space is the session's; a scoped member, another
 * space's operation and one that does not exist are the same «not found». No amount or cell is logged or audited.
 */
const originSchema = z.object({
  status: z.enum(["available", "unavailable"]),
  /**
   * Why there are no cells: `manual` — entered by hand; `not-recorded` — the record keeps no batch, file and row, or
   * the batch keeps no reading of it; `original-gone` — the original is no longer stored; `row-not-found` — the stored
   * original has no such row; `row-unverified` — the reading was kept without its read options and the row read now does
   * not show the operation's date and amount. Null with `available`.
   */
  reason: z.enum(ORIGIN_UNAVAILABLE).meta({ "x-extensible-enum": true }).nullable(),
  batchId: z.uuid().nullable(),
  /** The batch file's id (the original's signed link is asked for by it). */
  fileId: z.uuid().nullable(),
  /**
   * The row of the file, from 1. With `available`, null when the reading was of a table rebuilt from the file (a book of
   * several sheets, a corrected error file): its numbers are not the file's.
   */
  row: z.number().int().min(1).nullable(),
  /** The row's cells; an IBAN, a card or an account number shows its last 4 characters only. */
  cells: z.array(z.string()).nullable(),
  /** The widest row of the file: more than `cells` holds — the rest is cut. */
  width: z.number().int().min(0).nullable(),
  /** The version of the rules that read the row (the batch's record holds the checks). */
  rules: z
    .object({
      engineVersion: z.string(),
      profileSetVersion: z.string().nullable(),
      recipe: z.object({ id: z.uuid(), version: z.number().int().nullable() }).nullable(),
    })
    .nullable(),
});

export const getOperationOriginRoute = defineRoute({
  module: "import-sessions",
  method: "GET",
  path: "/v1/import/transactions/{transactionId}/origin",
  operationId: "getImportedOperationOrigin",
  summary:
    "The origin of an imported operation (ENG-07 FR 6, AC7): the row of the file, its source cells with numbers masked and the version of the rules — or why there is no source",
  access: { permission: "household.data.read", feature: "data.import" },
  request: { params: z.object({ transactionId: z.uuid() }) },
  response: { status: 200, description: "The operation's origin", schema: originSchema },
  problems: ["NOT_FOUND"],
  handler: async ({ params }, ctx) => {
    owner(ctx);
    const { parse, origin } = importSessionsServices(ctx);
    if (!parse?.original || !origin) throw new Error("the origin of an operation is not wired");
    const { householdId } = ctx.principal;
    const operation = await origin.transactions.originOf(householdId, params.transactionId);
    if (!operation) throw new ApiProblem("NOT_FOUND");
    const found = await operationOrigin(
      {
        read: (work) => inSpace(ctx, (q) => work(batchesTx(q))),
        open: (purpose, sealed) => parse.keys.openBytes(householdId, purpose, sealed),
        original: parse.original,
      },
      householdId,
      operation,
    );
    return {
      status: found.reason === null ? ("available" as const) : ("unavailable" as const),
      ...found,
      cells: found.cells && [...found.cells],
      rules: found.rules && { ...found.rules, recipe: found.rules.recipe && { ...found.rules.recipe } },
    };
  },
});

export const importOriginRoutes = [getOperationOriginRoute];
