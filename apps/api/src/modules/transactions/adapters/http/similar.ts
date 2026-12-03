import { Decimal, Money, isCurrencyCode } from "@willowsum/domain-kernel";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import { checkDate } from "../../domain/index.ts";
import { sameDayAndAmount } from "../db/store.ts";
import { refuseScoped } from "./routes.ts";
import { DUPLICATES_FLAG, transactionsServices } from "./services.ts";

/**
 * BUD-11@PoC FR 3, AC4, edge case 1 «Схожа витрата вже є»: while «Нова транзакція» is saved, the form asks whether the
 * space already has a transaction of the same date, the same signed amount in the same currency and the same category;
 * the answer is a hint only — saving is never blocked (the form saves either way). A merged duplicate, a hidden one, a
 * side of a transfer, a split one and a rolled-back one are no «схожа». The category is module categorization's (its
 * port `categoryOf`, no SQL across modules). Behind the release flag and feature key `transactions.duplicates` (requires
 * `transactions.manual`); no plan limit. Read only; the space is the session's (П-5); a scoped member: «Транзакції» are
 * closed (00-general «Область доступу») — not found. Errors name the field, never the value sent.
 */
const MODULE = "transactions";
/** How many transactions of one day and amount are compared at most (a day rarely has more than a few). */
export const SIMILAR_CANDIDATES_MAX = 50;
const SIGNED_DECIMAL = /^-?\d{1,24}(\.\d{1,18})?$/;

const queryIssue = (path: string, issue: string) =>
  new ApiProblem("VALIDATION_FAILED", { errors: [{ in: "query", path, issue }] });

export const similarTransactionRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transactions/similar",
  operationId: "checkSimilarTransaction",
  summary:
    "«Схожа витрата вже є»: whether the space has a transaction of the same date, amount and category (BUD-11 FR 3); a hint, never a refusal",
  access: { permission: "household.data.read", feature: DUPLICATES_FLAG },
  request: {
    query: z.object({
      date: z.string().max(10).meta({ description: "YYYY-MM-DD: the new transaction's «Дата»" }),
      amount: z.string().max(48).meta({ description: "A signed plain decimal, e.g. -25.00; not 0" }),
      currency: z.string().max(10).meta({ description: "ISO 4217 code of the amount" }),
      categoryId: z.uuid().meta({ description: "The new transaction's «Категорія»" }),
    }),
  },
  response: {
    status: 200,
    description:
      "`similar` — a transaction of that date, amount and category exists: the form shows the hint",
    schema: z.object({ similar: z.boolean() }),
  },
  handler: async ({ query }, ctx) => {
    refuseScoped(ctx);
    const { deps, categoryOf } = transactionsServices(ctx);
    const dateIssue = checkDate(query.date, await deps.today(ctx.principal.householdId));
    if (dateIssue !== null) throw queryIssue("date", dateIssue);
    if (!isCurrencyCode(query.currency)) throw queryIssue("currency", "invalid");
    if (!SIGNED_DECIMAL.test(query.amount) || new Decimal(query.amount).isZero())
      throw queryIssue("amount", "invalid");
    if (categoryOf === null) throw new ApiProblem("INTERNAL");
    const householdId = ctx.principal.householdId;
    const amount = Money.of(query.amount, query.currency);
    const ids = await ctx.inHousehold((q) =>
      sameDayAndAmount(q, householdId, query.date, amount, SIMILAR_CANDIDATES_MAX),
    );
    if (ids.length === 0) return { similar: false };
    const categories = await categoryOf.categoriesOf(householdId, ids);
    const wanted = query.categoryId.toLowerCase();
    return { similar: ids.some((id) => categories.get(id)?.toLowerCase() === wanted) };
  },
});

export const similarRoutes = [similarTransactionRoute];
