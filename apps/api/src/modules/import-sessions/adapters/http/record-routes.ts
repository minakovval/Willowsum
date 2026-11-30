import { z } from "zod";
import { decodeCursor, encodeCursor, pageOf, pageQuery } from "../../../../platform/http/pagination.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import { batchRecords, RECONCILIATIONS, type BatchRecord } from "../../application/index.ts";
import { applicationsTx } from "../db/applications.ts";
import { batchesTx } from "../db/store.ts";
import { batchSchema, owner, presentBatch } from "./routes.ts";

/**
 * The history of imports (IMP-01@PoC FR 9; plan row 140): one record per applied batch, newest apply first — the date,
 * the author, each file's account, recipe with its version, engine and bank-profile-set versions, the counts by outcome
 * and the balance reconciliation state. A link to a file's original is asked for per file (`linkImportOriginal`). The
 * space is the session's; a scoped member sees none. Nothing of a row and no account number is in it.
 */
const position = z.object({ a: z.iso.datetime(), i: z.uuid() });
const extensible = { "x-extensible-enum": true } as const;

const recordSchema = z.object({
  batch: batchSchema.pick({ id: true, name: true, state: true, rollbackUntil: true }),
  appliedAt: z.string(),
  /** `you` — the session's user applied it; `member` — another member of the space. */
  author: z.enum(["you", "member"]),
  /** The same counts as the apply's response (IMP-04 outcomes, `excluded`, `zero`, `failed`). */
  counts: z.record(z.string(), z.number().int()),
  files: z.array(
    z.object({
      /** The batch file's id: the original's signed link is asked for by it. */
      fileId: z.uuid(),
      fileName: z.string(),
      accountId: z.uuid().nullable(),
      /** The recipe the file was parsed with; null — the engine's built-in bank profiles. */
      recipe: z.object({ id: z.uuid(), version: z.number().int().nullable() }).nullable(),
      engineVersion: z.string(),
      profileSetVersion: z.string().nullable(),
      reconciliation: z.enum(RECONCILIATIONS).meta(extensible),
    }),
  ),
});

const present = (r: BatchRecord, userId: string): z.input<typeof recordSchema> => ({
  batch: (({ id, name, state, rollbackUntil }) => ({ id, name, state, rollbackUntil }))(
    presentBatch(r.batch, []),
  ),
  appliedAt: r.application.appliedAt.toISOString(),
  author: r.application.appliedBy === userId ? "you" : "member",
  counts: { ...r.application.result.counts },
  files: r.files.map((f) => ({ ...f, recipe: f.recipe && { ...f.recipe } })),
});

export const listImportHistoryRoute = defineRoute({
  module: "import-sessions",
  method: "GET",
  path: "/v1/import/history",
  operationId: "listImportHistory",
  summary:
    "The history of imports (IMP-01 FR 9): the record of each applied batch, newest apply first — date, author, each file's account, recipe or profile with its version, engine version, counts by outcome and the balance reconciliation state",
  access: { permission: "household.data.read", feature: "data.import" },
  list: true,
  request: { query: pageQuery },
  response: { status: 200, description: "A page of batch records", schema: pageOf(recordSchema) },
  handler: async ({ query }, ctx) => {
    owner(ctx);
    const after = query.cursor ? decodeCursor(query.cursor, position) : null;
    const rows = await ctx.inHousehold((q) =>
      batchRecords(
        { ...batchesTx(q), ...applicationsTx(q) },
        query.limit,
        after ? { appliedAt: new Date(after.a), batchId: after.i } : undefined,
      ),
    );
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => present(r, ctx.principal.userId)),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({ a: last.application.appliedAt.toISOString(), i: last.batch.id })
          : null,
    };
  },
});

export const importHistoryRoutes = [listImportHistoryRoute];
