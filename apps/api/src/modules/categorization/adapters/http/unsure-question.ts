import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  answerUnsureQuestion,
  createLearningMemo,
  unsureQuestion,
  type LearningMemo,
  type UnsureQuestion,
  type UnsureQuestionPorts,
} from "../../application/index.ts";
import { RULES_MAX } from "../../domain/index.ts";
import { rulesTx } from "../db/rules.ts";
import { categorizationServices, rulesAuditNow } from "./services.ts";

/**
 * The question under a row of «До розбору» (BUD-21@main-flows FR 13, FR 14; G7 part 4): for a queued transaction whose
 * merchant has an unsure rule the person did not accept, the proposal and «в N з M минулих покупок»; its answer
 * «Створити правило» makes the rule «Мерчант дорівнює <назва>» once. Only «До розбору» shows it — there is no route of
 * the list «Транзакції» for it and no counter. The space is the session's (П-5): a transaction of another space has no
 * question. A scoped member: «Транзакції» are closed by the visibility policy's default — not found. Behind the release
 * flags `transactions.review` and `categorization.rules`.
 */
const MODULE = "categorization";
const FEATURE = "categorization.rules";

const params = z.object({ transactionId: z.uuid() });
/** AC18: the category the person put in the row; absent — the merchant's most frequent one. */
const chosenCategory = { categoryId: z.uuid().optional() };

const questionSchema = z.object({
  transactionId: z.uuid(),
  /** The merchant's shown name. */
  merchant: z.string(),
  /** The category asked about: the person's choice in the row, else the most frequent of the merchant's past purchases. */
  categoryId: z.uuid(),
  /** N of «в N з M»: past purchases with that category. */
  agreeing: z.number().int().min(1),
  /** M of «в N з M»: all the merchant's past purchases in the learning set. */
  matched: z.number().int().min(1),
});

const answerSchema = z.object({
  ruleId: z.uuid(),
  /** False: the space had the rule already (a second answer, or one at the same time). */
  created: z.boolean(),
});

const present = (q: UnsureQuestion): z.input<typeof questionSchema> => ({ ...q });

function refuseScoped(ctx: { principal: { scoped: boolean } }): void {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
}

async function enabled(ctx: ProtectedContext): Promise<void> {
  const services = categorizationServices(ctx);
  const householdId = ctx.principal.householdId;
  if (!(await services.reviewEnabled(householdId)) || !(await services.rulesEnabled(householdId)))
    throw new ApiProblem("NOT_FOUND");
}

/** One memory per wired review: the learning sets of the spaces it served, each under its own space id. */
const memos = new WeakMap<object, LearningMemo>();

/** The space's «з файлу» categories: how many and the last change — one aggregate query in the space's transaction. */
const learningVersion = (ctx: ProtectedContext) => (householdId: string) =>
  ctx.inHousehold(async (q) => {
    const { rows } = await q.query<{ n: string; last: string | null }>(
      `SELECT count(*)::text AS n, max(updated_at)::text AS last FROM transaction_categories
        WHERE household_id = $1 AND source = 'file' AND category_id IS NOT NULL`,
      [householdId],
    );
    return `${rows[0]!.n}|${rows[0]!.last ?? ""}`;
  });

function portsOf(ctx: ProtectedContext): UnsureQuestionPorts {
  const services = categorizationServices(ctx);
  const review = services.reviewRule;
  if (!services.rules || !review?.queue || !review.learning) throw new ApiProblem("INTERNAL");
  let memo = memos.get(review);
  if (!memo) memos.set(review, (memo = createLearningMemo()));
  return {
    memo: { cache: memo, version: learningVersion(ctx), now: () => Date.now() },
    queue: review.queue,
    facts: services.deps.transactions,
    deps: services.rules.deps,
    merchants: services.rules.deps.merchants,
    learning: review.learning,
    inTx: (run) => ctx.inHousehold((q) => run(rulesTx(q))),
    newId: review.newId ?? randomUUID,
  };
}

export const getUnsureQuestionRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transaction-review/transactions/{transactionId}/rule-question",
  operationId: "getTransactionReviewRuleQuestion",
  summary:
    "The question under a row of «До розбору»: whether to put the chosen (or the most frequent) category for the merchant always, with «в N з M» (BUD-21@main-flows FR 13)",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { params, query: z.object(chosenCategory) },
  response: { status: 200, description: "The question", schema: questionSchema },
  handler: async ({ params: p, query }, ctx) => {
    refuseScoped(ctx);
    await enabled(ctx);
    const question = await unsureQuestion(
      portsOf(ctx),
      ctx.principal.householdId,
      p.transactionId,
      query.categoryId ?? null,
    );
    if (question === null) throw new ApiProblem("NOT_FOUND");
    return present(question);
  },
});

export const answerUnsureQuestionRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/transaction-review/transactions/{transactionId}/rule-question/create-rule",
  operationId: "createTransactionReviewQuestionRule",
  summary:
    "«Створити правило» under the question: the rule «Мерчант дорівнює <назва>» → the category asked about, once (BUD-21@main-flows FR 13)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  problems: ["LIMIT_REACHED"],
  request: { params, body: z.object(chosenCategory).strict() },
  response: { status: 200, description: "The rule, made now or found", schema: answerSchema },
  handler: async ({ params: p, body }, ctx) => {
    refuseScoped(ctx);
    await enabled(ctx);
    const householdId = ctx.principal.householdId;
    const result = await answerUnsureQuestion(portsOf(ctx), {
      householdId,
      actorAccountId: ctx.principal.userId,
      transactionId: p.transactionId,
      categoryId: body.categoryId ?? null,
    });
    if (result.kind === "no-question") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "limit") throw new ApiProblem("LIMIT_REACHED", { extensions: { limit: RULES_MAX } });
    await rulesAuditNow(categorizationServices(ctx).rulesAudit, householdId, result.audit);
    return { ruleId: result.ruleId, created: result.created };
  },
});

export const unsureQuestionRoutes = [getUnsureQuestionRoute, answerUnsureQuestionRoute];
