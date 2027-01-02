import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import { Money } from "@willowsum/domain-kernel";
import {
  planBankMerge,
  planSheetReimport,
  listDuplicates,
  PlanTooLargeError,
} from "../../application/index.ts";
import type { DuplicateSide } from "../../domain/index.ts";
import { duplicateMatchingServices } from "./services.ts";

/**
 * «Можливий дубль» in «До розбору» of the page «Транзакції» (FIN-03@PoC FR 12, FR 25; wave 2 row 16c): the pairs that
 * may be one operation entered twice. The space is the session's (П-5). A scoped member: «Транзакції» are closed by the
 * visibility policy's default — not found. Behind the release flag and feature key `transactions.duplicates` (requires
 * `transactions.manual`); no plan limit.
 */
const MODULE = "duplicate-matching";
const FEATURE = "transactions.duplicates";

const sideSchema = z.object({
  transactionId: z.uuid(),
  accountId: z.uuid(),
  /** Signed, in the account's currency; the same in both sides. */
  amount: z.object({ amount: z.string(), currency: z.string() }),
  date: z.string(),
  /** FIN-03@main-flows FR 5: the text of the record, as the transaction list shows it. */
  counterparty: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  /** Where the record came from; absent when unknown (no file, or the file is gone). */
  origin: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("manual") }),
      z.object({ kind: z.literal("file"), fileName: z.string(), row: z.number().int() }),
    ])
    .optional(),
});

const originOf = (s: DuplicateSide, fileNames: ReadonlyMap<string, string>) => {
  if (s.source === "manual") return { kind: "manual" as const };
  const fileName = s.importFileId ? fileNames.get(s.importFileId) : undefined;
  return fileName !== undefined && s.importRow != null
    ? { kind: "file" as const, fileName, row: s.importRow }
    : undefined;
};

const side = (s: DuplicateSide, fileNames: ReadonlyMap<string, string>): z.input<typeof sideSchema> => ({
  transactionId: s.transactionId,
  accountId: s.accountId,
  amount: s.amount.toJSON(),
  date: s.date,
  counterparty: s.counterparty ?? null,
  description: s.description ?? null,
  ...(originOf(s, fileNames) ? { origin: originOf(s, fileNames) } : {}),
});

/** Whether two records of files came from one file (a name may repeat); no answer unless both sides say a file. */
const sameFileOf = (first: DuplicateSide, second: DuplicateSide, fileNames: ReadonlyMap<string, string>) =>
  originOf(first, fileNames)?.kind === "file" && originOf(second, fileNames)?.kind === "file"
    ? { sameFile: first.importFileId === second.importFileId }
    : {};

export const listDuplicatesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/duplicate-proposals",
  operationId: "listDuplicateProposals",
  summary:
    "«Можливий дубль»: two transactions on one account with the same amount and currency within 3 days; never merged or hidden by the system",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description:
      "The pairs, newest first; «Об'єднати» is POST /v1/transactions/{first}/merge with the second as the duplicate, «Не дубль» POST /v1/transactions/{first}/not-duplicate",
    schema: z.object({
      items: z.array(
        z.object({
          first: sideSchema,
          second: sideSchema,
          /** FIN-03@main-flows FR 5: both sides are of a file — whether it is one file (the names may repeat). */
          sameFile: z.boolean().optional(),
          /** IMP-04@main-flows AC12: an import stored the pair as doubtful — why (the sides' amounts may differ). */
          reason: z.enum(["date", "amount", "ambiguous", "refund", "transfer"]).optional(),
          /** `amount`: the second's amount minus the first's. */
          amountDifference: z.object({ amount: z.string(), currency: z.string() }).optional(),
        }),
      ),
      count: z.number().int(),
      /** The search looked at its most pairs; older ones come once these are decided. */
      more: z.boolean(),
    }),
  },
  request: {
    // FIN-03@main-flows FR 5: the import's «Лишилось вирішити» is this same list narrowed to the batch.
    query: z.object({ batchId: z.uuid().optional() }).strict(),
  },
  handler: async ({ query }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { deps, batches } = duplicateMatchingServices(ctx);
    // FIN-03@main-flows FR 5: a batch of another space is «not found», like one that does not exist.
    // FIN-03@main-flows FR 5: a batch is listed only when the directory says it is the space's; without the directory
    // (a wiring that forgot it) a batch is «not found» rather than unchecked.
    if (query.batchId && !(batches && (await batches.known(ctx.principal.householdId, query.batchId))))
      throw new ApiProblem("NOT_FOUND");
    const { pairs, more } = await listDuplicates(deps, ctx.principal.householdId, query.batchId);
    const fileIds = [
      ...new Set(
        pairs.flatMap((p) => [p.first.importFileId, p.second.importFileId]).filter((id) => id != null),
      ),
    ];
    const fileNames =
      (fileIds.length > 0 ? await batches?.fileNames?.(ctx.principal.householdId, fileIds) : undefined) ??
      new Map<string, string>();
    return {
      items: pairs.map((p) => ({
        first: side(p.first, fileNames),
        second: side(p.second, fileNames),
        ...sameFileOf(p.first, p.second, fileNames),
        ...(p.doubt
          ? {
              reason: p.doubt.reason,
              ...(p.doubt.amountDifference ? { amountDifference: p.doubt.amountDifference.toJSON() } : {}),
            }
          : {}),
      })),
      count: pairs.length,
      more,
    };
  },
});

/** Rows a plan takes at once: a table's page of the review (IMP-19 ceilings are the apply's, not this read's). */
const PLAN_ROWS_MAX = 5_000;
const moneySchema = z.object({
  amount: z.string().regex(/^-?\d{1,18}(\.\d{1,18})?$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
const day = z.iso.date();
const money = (m: z.infer<typeof moneySchema>) => Money.of(m.amount, m.currency);
/** The account's window or the pairs are too many for one plan: 422, nothing planned (as the import's own plan). */
const tooLarge = (error: unknown) =>
  error instanceof PlanTooLargeError ? new ApiProblem("IMPORT_PLAN_TOO_LARGE") : error;

export const bankMergePlanRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/bank-merge-plan",
  operationId: "planImportBankMerge",
  summary:
    "The merge of a statement with the user's table or a manual record, planned and nothing written: pairs merged automatically (one account, one amount and currency, ±3 days, a single candidate on both sides), doubtful pairs with the reason and the default «Обидві», and rows without a pair (IMP-04@main-flows FR 5–7)",
  access: { permission: "household.data.write", feature: "data.import" },
  problems: ["IMPORT_PLAN_TOO_LARGE"],
  request: {
    body: z
      .object({
        accountId: z.uuid(),
        kind: z.enum(["statement", "table"]),
        rows: z
          .array(z.object({ row: z.number().int().min(1), date: day, amount: moneySchema }).strict())
          .max(PLAN_ROWS_MAX),
      })
      .strict(),
  },
  response: {
    status: 200,
    description:
      "The plan: `auto` pairs, `doubtful` pairs and `unpaired` rows (`row:<n>` for a row of the request)",
    schema: z.object({
      auto: z.array(z.object({ first: z.string(), second: z.string() })),
      doubtful: z.array(
        z.object({
          first: z.string(),
          second: z.string(),
          reason: z.enum(["date", "amount", "ambiguous", "refund", "transfer"]),
          amountDifference: moneySchema.optional(),
          defaultKeep: z.literal("both"),
        }),
      ),
      unpaired: z.array(z.string()),
    }),
  },
  handler: async ({ body }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { sheetDeps } = duplicateMatchingServices(ctx);
    if (!sheetDeps) throw new ApiProblem("INTERNAL");
    const plan = await planBankMerge(sheetDeps, ctx.principal.householdId, {
      accountId: body.accountId,
      kind: body.kind,
      rows: body.rows.map((r) => ({ row: r.row, date: r.date, amount: money(r.amount) })),
    }).catch((error: unknown) => {
      throw tooLarge(error);
    });
    return {
      auto: [...plan.auto],
      doubtful: plan.doubtful.map((d) => ({
        first: d.first,
        second: d.second,
        reason: d.reason,
        ...(d.amountDifference ? { amountDifference: d.amountDifference.toJSON() } : {}),
        defaultKeep: d.defaultKeep,
      })),
      unpaired: [...plan.unpaired],
    };
  },
});

export const sheetComparisonRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/import/sheet-comparison",
  operationId: "planImportSheetComparison",
  summary:
    "The re-import of a table, planned and nothing written: each row «Без змін», «Змінені» (the one field, the default of «Взяти»), or «Нові», and the known rows «Зниклі з таблиці» (default «Лишити»), recognised by fingerprints, not by file name (IMP-04@main-flows FR 3; IMP-18@main-flows FR 1)",
  access: { permission: "household.data.write", feature: "data.import" },
  problems: ["IMPORT_PLAN_TOO_LARGE"],
  request: {
    body: z
      .object({
        accountId: z.uuid(),
        rows: z
          .array(
            z
              .object({
                row: z.number().int().min(1),
                date: day,
                amount: moneySchema,
                description: z.string().max(500).nullable(),
                category: z.string().max(200).nullable(),
                parts: z
                  .array(z.object({ category: z.string().max(200).nullable(), amount: moneySchema }).strict())
                  .max(50)
                  .optional(),
              })
              .strict(),
          )
          .max(PLAN_ROWS_MAX),
      })
      .strict(),
  },
  response: {
    status: 200,
    description: "The groups of the new rows, the missing ones and the counts of the pills",
    schema: z.object({
      rows: z.array(
        z.object({
          row: z.number().int(),
          /** IMP-04@main-flows FR 4: the row's new fingerprint — what «Взяти» of a changed row sends back to be stored. */
          fingerprint: z.string(),
          kind: z.enum(["unchanged", "new", "changed"]),
          of: z.uuid().optional(),
          field: z.enum(["date", "amount", "description", "category"]).optional(),
          take: z.enum(["sheet", "as-is", "bank"]).optional(),
          yourChange: z.boolean().optional(),
        }),
      ),
      missing: z.array(z.object({ transactionId: z.uuid(), decision: z.literal("keep") })),
      counts: z.object({
        all: z.number().int(),
        changed: z.number().int(),
        new: z.number().int(),
        missing: z.number().int(),
        unchanged: z.number().int(),
      }),
    }),
  },
  handler: async ({ body }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { sheetDeps } = duplicateMatchingServices(ctx);
    if (!sheetDeps) throw new ApiProblem("INTERNAL");
    const result = await planSheetReimport(sheetDeps, ctx.principal.householdId, {
      accountId: body.accountId,
      rows: body.rows.map((r) => ({
        row: r.row,
        accountId: body.accountId,
        date: r.date,
        amount: money(r.amount),
        description: r.description,
        category: r.category,
        ...(r.parts
          ? { parts: r.parts.map((p) => ({ category: p.category, amount: money(p.amount) })) }
          : {}),
      })),
    }).catch((error: unknown) => {
      throw tooLarge(error);
    });
    return {
      rows: result.rows.map((r) => ({ ...r, fingerprint: result.fingerprintOfRow.get(r.row) ?? "" })),
      missing: [...result.missing],
      counts: result.counts,
    };
  },
});

export const duplicateMatchingRoutes = [listDuplicatesRoute, bankMergePlanRoute, sheetComparisonRoute];
