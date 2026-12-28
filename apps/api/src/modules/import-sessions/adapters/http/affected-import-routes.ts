import { z } from "zod";

import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import { ACCOUNT_FORMAT_FIELDS } from "../../../import-recipes/index.ts";
import {
  AFFECTED_IMPORTS_MAX,
  AFFECTED_IMPORTS_READ,
  affectedImports,
  type AffectedImport,
  type AppliedUse,
  type Correction,
} from "../../application/index.ts";
import { applicationsTx } from "../db/applications.ts";
import { formatUsesTx } from "../db/format-uses.ts";
import { batchesTx } from "../db/store.ts";
import { owner } from "./routes.ts";
import { importSessionsServices } from "./services.ts";
import { inSpace } from "./space.ts";

/**
 * The applied imports a corrected rule of an account's memory may have affected (ENG-09@engine FR 7, FR 13): after an
 * edit in memory, and after a correction given in the card of a later file. Behind the new engine's flag. A scoped
 * member, another space's account or batch and an unknown one are «not found»; nothing is counted beyond what is listed.
 */
const READ = { permission: "household.data.read", feature: "data.import" } as const;
const MODULE = "import-sessions";

const response = {
  status: 200 as const,
  description: "The affected imports, newest apply first",
  schema: z.object({
    items: z
      .array(
        z.object({
          batchId: z.uuid(),
          fileId: z.uuid(),
          fileName: z.string(),
          accountId: z.uuid(),
          appliedAt: z.string(),
          transactions: z
            .number()
            .int()
            .min(0)
            .describe("The count of the whole import (batch), also when the row is one of its files"),
          /** Whether the caller may cancel the import now; only then can the file be read again. */
          cancellable: z.boolean(),
        }),
      )
      .max(AFFECTED_IMPORTS_MAX),
    /** Whether older affected imports are left out of the list. */
    more: z.boolean(),
  }),
};

const present = ({ items, more }: { items: readonly AffectedImport[]; more: boolean }) => ({
  more,
  items: items.map((i) => ({ ...i, appliedAt: i.appliedAt.toISOString() })),
});

/** «Not found» for a scoped member and off the new engine, before anything of the batch or account is read. */
async function memoryOf(ctx: ProtectedContext) {
  owner(ctx);
  const { apply, parse, deps } = importSessionsServices(ctx);
  const { householdId } = ctx.principal;
  if (!apply?.accountMemory || !parse || !(await apply.newEngine?.(householdId)))
    throw new ApiProblem("NOT_FOUND");
  return {
    memory: apply.accountMemory,
    seen: async (accountId: string) => !!(await parse.accounts.postingAccount(householdId, accountId)),
    now: deps.now(),
  };
}

export const listAffectedImportsByFormatRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/accounts/{accountId}/formats/{formatId}/affected-imports",
  operationId: "listImportsAffectedByAccountFormat",
  summary:
    "The applied imports a change of one remembered field may have affected (ENG-09 FR 13): those that confirmed `field` of this format by a version before `version`, the one the change answered",
  access: READ,
  request: {
    params: z.object({ accountId: z.uuid(), formatId: z.uuid() }),
    query: z.object({
      field: z.enum(ACCOUNT_FORMAT_FIELDS),
      /** Within the column's type: a greater one is refused before the database. */
      version: z.coerce.number().int().min(1).max(2_147_483_647),
    }),
  },
  response,
  handler: async ({ params, query }, ctx) => {
    const { memory, seen, now } = await memoryOf(ctx);
    const { accountId, formatId } = params;
    if (!(await seen(accountId)) || !(await memory.has?.(ctx.principal.householdId, accountId, formatId)))
      throw new ApiProblem("NOT_FOUND");
    const correction = { formatId, fields: [query.field], version: query.version };
    const uses = await inSpace(ctx, (q) => formatUsesTx(q).affectedUses(correction, AFFECTED_IMPORTS_READ));
    return present(affectedImports(uses, [correction], ctx.principal, now));
  },
});

export const listAffectedImportsByBatchRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/import/batches/{batchId}/affected-imports",
  operationId: "listImportsAffectedByBatch",
  summary:
    "The earlier applied imports affected by the rules corrected in this batch's card (ENG-09 FR 7); never the batch itself, so none of its own files is listed",
  access: READ,
  request: { params: z.object({ batchId: z.uuid() }) },
  response,
  handler: async ({ params: { batchId } }, ctx) => {
    const { seen, now } = await memoryOf(ctx);
    const own = await inSpace(ctx, async (q) =>
      (await batchesTx(q).findBatch(batchId))
        ? {
            uses: await formatUsesTx(q).usesOfBatch(batchId),
            appliedAt: (await applicationsTx(q).find(batchId))?.appliedAt,
          }
        : null,
    );
    if (!own) throw new ApiProblem("NOT_FOUND");
    const corrections: Correction[] = [];
    for (const u of own.uses)
      if (u.corrected.length > 0 && (await seen(u.accountId)))
        corrections.push({ formatId: u.formatId, fields: u.corrected, version: u.formatVersion });
    // Earlier ones only: what was applied after this batch was read with its correction in memory.
    const than = own.appliedAt && { batchId, appliedAt: own.appliedAt };
    const uses: AppliedUse[] = [];
    if (than)
      await inSpace(ctx, async (q) => {
        for (const c of corrections)
          uses.push(...(await formatUsesTx(q).affectedUses(c, AFFECTED_IMPORTS_READ, than)));
      });
    return present(affectedImports(uses, corrections, ctx.principal, now));
  },
});

export const affectedImportRoutes = [listAffectedImportsByFormatRoute, listAffectedImportsByBatchRoute];
