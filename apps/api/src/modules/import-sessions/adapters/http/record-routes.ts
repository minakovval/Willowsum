import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { inSpace } from "./space.ts";
import { z } from "zod";
import { decodeCursor, encodeCursor, pageOf, pageQuery } from "../../../../platform/http/pagination.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import {
  batchRecords,
  CHECK_STATES,
  errorRowCounts,
  RECONCILIATIONS,
  type BatchRecord,
} from "../../application/index.ts";
import { applicationsTx } from "../db/applications.ts";
import { createdAccountsTx } from "../db/created-accounts.ts";
import { createdCategoriesTx } from "../db/created-categories.ts";
import { applyTx, batchesTx } from "../db/store.ts";
import { batchSchema, owner, presentBatch } from "./routes.ts";
import { importSessionsServices } from "./services.ts";

/**
 * The history of imports (IMP-01@PoC FR 9; plan row 140): one record per applied batch, newest apply first — the date,
 * the author, each file's account, recipe with its version, engine and bank-profile-set versions, the counts by outcome
 * and the balance reconciliation state. A link to a file's original is asked for per file (`linkImportOriginal`). The
 * space is the session's; a scoped member sees none. Nothing of a row and no account number is in it.
 */
const position = z.object({ a: z.iso.datetime(), i: z.uuid() });
const extensible = { "x-extensible-enum": true } as const;

const recordSchema = z.object({
  batch: batchSchema.pick({ id: true, name: true, state: true, rollbackUntil: true, cancelAllowed: true }),
  appliedAt: z.string(),
  /** `you` — the session's user applied it; `member` — another member of the space. */
  author: z.enum(["you", "member"]),
  /** The same counts as the apply's response (IMP-04 outcomes, `excluded`, `zero`, `failed`). */
  counts: z.record(z.string(), z.number().int()),
  /** BUD-21@main-flows AC2: how many transactions the import wrote (its own number, shown with «Скасувати імпорт»). */
  transactions: z.number().int().min(0),
  /** IMP-01@main-flows FR 4: the accounts the import made from its files (ids; «Створити рахунок» decisions). */
  createdAccounts: z.array(z.object({ fileId: z.uuid(), accountId: z.uuid() })),
  /** IMP-01@main-flows FR 4: the categories the import made from its files; `groupMade` — its group is new too. */
  createdCategories: z.array(
    z.object({ fileId: z.uuid(), categoryId: z.uuid(), groupId: z.uuid(), groupMade: z.boolean() }),
  ),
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
      /**
       * IMP-01 FR 9, IMP-14 FR 1: how many rows of the file went into its error file — rows that did not become a
       * transaction because they cannot be written (not totals, headers or a carried-over balance, not duplicates, not
       * the bank's «Невдала» rows, which `counts.failed` holds). 0 — the file has no error file.
       */
      errorRows: z.number().int().min(0),
      /**
       * ENG-07 FR 6: the checks of the file's reading, each passed, failed or impossible (no figure to compare — not
       * passed); null — none were recorded.
       */
      checks: z
        .array(
          z.object({
            kind: z.string(),
            state: z.enum(CHECK_STATES).meta(extensible),
            currency: z.string().nullable(),
          }),
        )
        .nullable(),
    }),
  ),
});

const present = (
  r: BatchRecord,
  principal: ProtectedContext["principal"],
  errorRows: ReadonlyMap<string, number>,
): z.input<typeof recordSchema> => ({
  batch: (({ id, name, state, rollbackUntil, cancelAllowed }) => ({
    id,
    name,
    state,
    rollbackUntil,
    cancelAllowed,
  }))(presentBatch(r.batch, [], principal)),
  appliedAt: r.application.appliedAt.toISOString(),
  author: r.application.appliedBy === principal.userId ? "you" : "member",
  counts: { ...r.application.result.counts },
  transactions: r.transactions,
  createdAccounts: r.createdAccounts.map((a) => ({ ...a })),
  createdCategories: r.createdCategories.map((c) => ({ ...c })),
  files: r.files.map((f) => ({
    ...f,
    recipe: f.recipe && { ...f.recipe },
    errorRows: errorRows.get(f.fileId) ?? 0,
    checks: f.checks && f.checks.map((c) => ({ ...c })),
  })),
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
    const rows = await inSpace(ctx, (q) =>
      batchRecords(
        { ...batchesTx(q), ...applicationsTx(q), ...createdAccountsTx(q), ...createdCategoriesTx(q) },
        query.limit,
        after ? { appliedAt: new Date(after.a), batchId: after.i } : undefined,
      ),
    );
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const { parse } = importSessionsServices(ctx);
    const { householdId } = ctx.principal;
    const opener = parse && {
      open: (purpose: string, sealed: Uint8Array) => parse.keys.openBytes(householdId, purpose, sealed),
    };
    const errorRows = new Map<string, number>();
    if (opener)
      await inSpace(ctx, async (q) => {
        const tx = applyTx(q);
        // One read of each batch's parses for all its files.
        for (const r of page)
          for (const [fileId, n] of await errorRowCounts(
            tx,
            opener,
            r.batch.id,
            r.files.map((f) => f.fileId),
          ))
            errorRows.set(fileId, n);
      });
    return {
      items: page.map((r) => present(r, ctx.principal, errorRows)),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({ a: last.application.appliedAt.toISOString(), i: last.batch.id })
          : null,
    };
  },
});

export const importHistoryRoutes = [listImportHistoryRoute];
