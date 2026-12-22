import { z } from "zod";
import { decodeCursor, pageOf, pageQuery, toPage } from "../../../../platform/http/pagination.ts";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  chooseTransaction,
  createReceipt,
  listReceipts,
  readReceipt,
  rejectCandidates,
  type Caller,
  type ReceiptView,
  type Result,
} from "../../application/index.ts";
import { MERCHANT_MAX } from "../../domain/index.ts";
import { receiptsTx } from "../db/store.ts";
import { receiptsServices } from "./services.ts";

/**
 * Receipts entered by hand and their matching with a transaction (BUD-15@import FR 3, FR 12; FLW-42@import FR 4; wave 19
 * row 13), behind the release flag `receipts.matching` (ships off) under the feature key of the same name. Reads need
 * `household.data.read`, changes `household.data.write`. A scoped member sees no «Транзакції» (00-general «Область
 * доступу»), so receipts — which show them — are «not found» for them, as another space's receipt and transaction are.
 */
const MODULE = "receipts";
const FEATURE = "receipts.matching";

const transactionSchema = z.object({
  id: z.uuid(),
  date: z.string(),
  accountId: z.uuid(),
  amount: z.string().meta({ description: "Signed decimal: an expense is below zero." }),
  currency: z.string(),
  counterparty: z.string().nullable(),
});

const receiptSchema = z.object({
  id: z.uuid(),
  amount: z.string(),
  currency: z.string(),
  date: z.string(),
  merchant: z.string(),
  restaurant: z.boolean(),
  status: z.enum(["matched", "choose", "unmatched"]).meta({
    description: "«choose» — «Оберіть транзакцію»; «choose» and «unmatched» are «Незіставлені чеки».",
  }),
  transaction: transactionSchema.nullable(),
  matchedAutomatically: z.boolean(),
  candidates: z.array(transactionSchema),
  createdAt: z.string(),
});

const transaction = (t: ReceiptView["candidates"][number]): z.input<typeof transactionSchema> => ({
  id: t.id,
  date: t.date,
  accountId: t.accountId,
  amount: t.amount.amount.toFixed(),
  currency: t.amount.currency,
  counterparty: t.counterparty,
});

const present = (view: ReceiptView): z.input<typeof receiptSchema> => ({
  id: view.receipt.id,
  amount: view.receipt.total.amount.toFixed(),
  currency: view.receipt.total.currency,
  date: view.receipt.purchasedOn,
  merchant: view.receipt.merchant,
  restaurant: view.receipt.restaurant,
  status: view.status,
  transaction: view.transaction === null ? null : transaction(view.transaction),
  matchedAutomatically: view.status === "matched" && view.receipt.matchedAutomatically,
  candidates: view.candidates.map(transaction),
  createdAt: view.receipt.createdAt,
});

function value<T>(result: Result<T>): T {
  switch (result.kind) {
    case "ok":
      return result.value;
    case "invalid":
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: result.field, issue: result.issue }],
      });
    case "not-found":
      throw new ApiProblem("NOT_FOUND");
    case "already-matched":
      throw new ApiProblem("RECEIPT_ALREADY_MATCHED");
    case "transaction-taken":
      throw new ApiProblem("RECEIPT_TRANSACTION_TAKEN");
  }
}

/** A scoped member sees no transactions, so no receipts either. */
function caller(ctx: ProtectedContext): Caller {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
  return { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
}

const receiptParams = z.object({ receiptId: z.uuid() });
const cursorPosition = z.object({ at: z.iso.datetime(), id: z.uuid() });

export const listReceiptsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/receipts",
  operationId: "listReceipts",
  summary: "The space's receipts, newest first; `status=unmatched` — «Незіставлені чеки» (BUD-15 FR 3)",
  access: { permission: "household.data.read", feature: FEATURE },
  list: true,
  request: { query: pageQuery.extend({ status: z.enum(["all", "unmatched"]).default("all") }) },
  response: { status: 200, description: "A page of receipts", schema: pageOf(receiptSchema) },
  handler: async ({ query }, ctx) => {
    const { householdId } = caller(ctx);
    const { deps } = receiptsServices(ctx);
    const after = query.cursor === undefined ? null : decodeCursor(query.cursor, cursorPosition);
    const views = await ctx.inHousehold((q) =>
      listReceipts(deps, receiptsTx(q), householdId, {
        after,
        limit: query.limit + 1,
        unmatchedOnly: query.status === "unmatched",
      }),
    );
    return toPage(views, query.limit, present, (v) => ({ at: v.receipt.createdAt, id: v.receipt.id }));
  },
});

export const getReceiptRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/receipts/{receiptId}",
  operationId: "getReceipt",
  summary: "One receipt with its transaction or, while unmatched, the candidates with their date and account",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { params: receiptParams },
  response: { status: 200, description: "The receipt", schema: receiptSchema },
  handler: async ({ params }, ctx) => {
    const { householdId } = caller(ctx);
    const { deps } = receiptsServices(ctx);
    return present(
      value(await ctx.inHousehold((q) => readReceipt(deps, receiptsTx(q), householdId, params.receiptId))),
    );
  },
});

export const createReceiptRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/receipts",
  operationId: "createReceipt",
  summary:
    "A receipt entered by hand; bound at once when exactly one transaction matches it (BUD-15 FR 3, FR 12)",
  access: { permission: "household.data.write", feature: FEATURE },
  create: true,
  idempotencyScope: "account",
  request: {
    body: z
      .object({
        amount: z.string().max(40),
        currency: z.string().max(10),
        date: z.string().max(10),
        merchant: z.string().max(MERCHANT_MAX * 4),
        /** A restaurant's receipt: its transaction may include a tip of up to 25 %. */
        restaurant: z.boolean().optional(),
      })
      .strict(),
  },
  response: { status: 201, description: "The receipt", schema: receiptSchema },
  handler: async ({ body }, ctx) => {
    const who = caller(ctx);
    const { deps } = receiptsServices(ctx);
    return present(
      value(
        await ctx.inHousehold((q) =>
          createReceipt(deps, receiptsTx(q), who, {
            amount: body.amount,
            currency: body.currency,
            date: body.date,
            merchant: body.merchant,
            restaurant: body.restaurant ?? false,
          }),
        ),
      ),
    );
  },
});

export const chooseReceiptTransactionRoute = defineRoute({
  module: MODULE,
  method: "PUT",
  path: "/v1/receipts/{receiptId}/transaction",
  operationId: "chooseReceiptTransaction",
  summary: "The user binds an unmatched receipt to a transaction (BUD-15 FR 3 «прив'язує чек вручну»)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["RECEIPT_ALREADY_MATCHED", "RECEIPT_TRANSACTION_TAKEN"],
  request: { params: receiptParams, body: z.object({ transactionId: z.uuid() }).strict() },
  response: { status: 200, description: "The receipt", schema: receiptSchema },
  handler: async ({ params, body }, ctx) => {
    const who = caller(ctx);
    const { deps } = receiptsServices(ctx);
    return present(
      value(
        await ctx.inHousehold((q) =>
          chooseTransaction(deps, receiptsTx(q), who, params.receiptId, body.transactionId),
        ),
      ),
    );
  },
});

export const rejectReceiptCandidatesRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/receipts/{receiptId}/reject-candidates",
  operationId: "rejectReceiptCandidates",
  summary: "«Жодна з них»: the offered transactions are never bound automatically (BUD-15 AC 2)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["RECEIPT_ALREADY_MATCHED"],
  request: { params: receiptParams },
  response: { status: 200, description: "The receipt", schema: receiptSchema },
  handler: async ({ params }, ctx) => {
    const who = caller(ctx);
    const { deps } = receiptsServices(ctx);
    return present(
      value(await ctx.inHousehold((q) => rejectCandidates(deps, receiptsTx(q), who, params.receiptId))),
    );
  },
});

export const receiptsRoutes = [
  listReceiptsRoute,
  getReceiptRoute,
  createReceiptRoute,
  chooseReceiptTransactionRoute,
  rejectReceiptCandidatesRoute,
];
