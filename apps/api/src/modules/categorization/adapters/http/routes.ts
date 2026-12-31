import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  categoryOf,
  checkChange,
  makeMerchantRule,
  merchantSubject,
  setCategory,
  type MerchantRuleOutcome,
  type SetResult,
  type StoredTransactionCategory,
} from "../../application/index.ts";
import { CATEGORY_SOURCES } from "../../domain/index.ts";
import { lockRulesWithin, rulesTx } from "../db/rules.ts";
import { categorizationTx } from "../db/store.ts";
import { derivationsRoutes } from "./derivations.ts";
import { reviewRuleRoutes } from "./review-rule.ts";
import { unsureQuestionRoutes } from "./unsure-question.ts";
import { rulesRoutes } from "./rules.ts";
import { ruleMergeRoutes } from "./rule-merge.ts";
import { runsRoutes } from "./runs.ts";
import { getCategorySuggestionsRoute } from "./suggestions.ts";
import { categorizationServices, handOffNow, rulesAuditNow } from "./services.ts";

/**
 * The category of a transaction (BUD-01@PoC FR 1, FR 4, FR 5, FR 9; AC8; wave 2 row 20): read it and change it by hand
 * in «Деталі транзакції» — only that transaction changes. The space is the session's (П-5): a transaction or a
 * category of another space is «not found». A scoped member: «Транзакції» are closed by the visibility policy's
 * default (00-general «Область доступу») — not found on reads, and changes need `household.data.write`, which a scoped
 * member never has. Behind the release flag `categories.tree` (ships off) under the feature key of the same name, as
 * the category tree (BUD-01 a); no plan limit (BUD-01 «Ліміти плану»).
 */
const MODULE = "categorization";
const FEATURE = "categories.tree";

const params = z.object({ transactionId: z.uuid() });

const categorySchema = z.object({
  transactionId: z.uuid(),
  /** A category of the space's tree (`GET /v1/categories`); null — «Без категорії» (FR 1). */
  categoryId: z.uuid().nullable(),
  /**
   * FR 4: «вручну» (`manual`), «з файлу» (`file`), «за правилом» (`rule`), «як раніше» (`merchant`), «з банку» (`bank`), «за словником»
   * (`dictionary`), «немає» (`none` — «Без категорії»).
   */
  source: z.enum(CATEGORY_SOURCES).meta({ "x-extensible-enum": true }),
  /**
   * BUD-14 FR 8, FR 13: «за правилом №…» — the rule that set the category (`source` «rule») and its place in the order
   * now; absent — no rule (or it is no longer there).
   */
  rule: z.object({ id: z.uuid(), position: z.number().int() }).optional(),
  /**
   * BUD-14 FR 8, AC3: «Застосовано правила: №…» — the rules that set the category and the tags, in priority order now;
   * absent — none (or no longer there).
   */
  appliedRules: z.array(z.object({ id: z.uuid(), position: z.number().int() })).optional(),
});

const present = (
  row: StoredTransactionCategory,
  position: number | null = null,
  applied: readonly { id: string; position: number }[] = [],
): z.input<typeof categorySchema> => ({
  transactionId: row.transactionId,
  categoryId: row.categoryId,
  source: row.source,
  ...(row.ruleId !== null && position !== null ? { rule: { id: row.ruleId, position } } : {}),
  ...(applied.length > 0 ? { appliedRules: [...applied] } : {}),
});

/** Scoped members: «Транзакції» are closed by the visibility policy's default (00-general «Область доступу»). */
function refuseScoped(ctx: { principal: { scoped: boolean } }): void {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
}

function value(result: Exclude<SetResult, { kind: "ok" }>): never {
  switch (result.kind) {
    case "not-found":
      throw new ApiProblem("NOT_FOUND");
    case "refused":
      throw new ApiProblem(
        result.issue === "in_transfer"
          ? "TRANSACTION_IN_TRANSFER"
          : result.issue === "merged"
            ? "TRANSACTION_MERGED"
            : "TRANSACTION_SPLIT",
      );
    case "invalid":
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: result.field, issue: result.issue }],
      });
    case "conflict":
      throw new ApiProblem("VERSION_CONFLICT");
  }
}

async function existing(ctx: ProtectedContext, transactionId: string): Promise<void> {
  const { deps } = categorizationServices(ctx);
  const facts = await deps.transactions.facts(ctx.principal.householdId, [transactionId]);
  if (!facts.has(transactionId)) throw new ApiProblem("NOT_FOUND");
}

/** BUD-14 FR 20: what happened to the merchant's rule. */
const autoRuleSchema = z.object({
  result: z.enum(["created", "updated", "none", "limit"]),
  /** The merchant's rule; null — there is none («limit», no merchant, another rule of the user decides). */
  ruleId: z.uuid().nullable(),
  /** «created», «updated»: the message and its «Відмінити». */
  change: z
    .object({
      version: z.number().int(),
      merchant: z.string(),
      categoryId: z.uuid(),
      previousCategoryId: z.uuid().nullable(),
      previousEnabled: z.boolean().nullable(),
    })
    .nullable(),
});

function autoRuleOut(rule: MerchantRuleOutcome | null): z.input<typeof autoRuleSchema> {
  if (rule === null) return { result: "none", ruleId: null, change: null };
  if (rule.result === "limit") return { result: "limit", ruleId: null, change: null };
  if (rule.result === "none") return { result: "none", ruleId: rule.ruleId, change: null };
  return {
    result: rule.result,
    ruleId: rule.ruleId,
    change: {
      version: rule.version,
      merchant: rule.merchant,
      categoryId: rule.categoryId,
      previousCategoryId: rule.previous?.categoryId ?? null,
      previousEnabled: rule.previous?.enabled ?? null,
    },
  };
}

export const getTransactionCategoryRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transactions/{transactionId}/category",
  operationId: "getTransactionCategory",
  summary:
    "The category of a transaction and its source (BUD-01 FR 4); «Без категорії» — no category, source «none»",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { params },
  response: { status: 200, description: "The transaction's category", schema: categorySchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    await existing(ctx, params.transactionId);
    const householdId = ctx.principal.householdId;
    const { row, position, applied } = await ctx.inHousehold(async (q) => {
      const found = await categoryOf(categorizationTx(q), householdId, params.transactionId);
      const refs = [found.ruleId, found.tagRuleId ?? null].filter((id): id is string => id !== null);
      const rules = refs.length === 0 ? [] : await rulesTx(q).rules(householdId);
      const rule = rules.find((r) => r.id === found.ruleId);
      const applied = rules
        .filter((r) => refs.includes(r.id))
        .map((r) => ({ id: r.id, position: r.position }));
      return { row: found, position: rule?.position ?? null, applied };
    });
    return present(row, position, applied);
  },
});

export const setTransactionCategoryRoute = defineRoute({
  module: MODULE,
  method: "PUT",
  path: "/v1/transactions/{transactionId}/category",
  operationId: "setTransactionCategory",
  summary:
    "«Категорія» in «Деталі транзакції»: the user's category of this one transaction — «вручну»; null — «Без категорії» (BUD-01 FR 5, AC8)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  problems: ["TRANSACTION_IN_TRANSFER", "TRANSACTION_MERGED", "TRANSACTION_SPLIT", "VERSION_CONFLICT"],
  request: {
    params,
    body: z
      .object({
        /** A category of the space's tree in use, not a service one (FR 9); null — «Без категорії». */
        categoryId: z.uuid().nullable(),
        /**
         * BUD-14 FR 20: ask for the merchant's rule. `auto` — after a change of the category; `always` — «Застосувати до
         * всіх транзакцій цього мерчанта». Absent — no rule (an undo, a new transaction).
         */
        merchantRule: z.enum(["auto", "always"]).optional(),
      })
      .strict(),
  },
  response: {
    status: 200,
    description: "The transaction's category, and what happened to the merchant's rule when it was asked for",
    schema: categorySchema.extend({ autoRule: autoRuleSchema.optional() }),
  },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const services = categorizationServices(ctx);
    const { deps, audit } = services;
    const householdId = ctx.principal.householdId;
    const rules =
      body.merchantRule !== undefined &&
      body.categoryId !== null &&
      (await services.rulesEnabled(householdId))
        ? services.rules
        : null;
    // Before the hold: it reads through module transactions, and a change that holds a connection of that pool while it
    // waits for another one would, with a few at once, leave every space without connections until the timeout.
    const about = rules && (await merchantSubject(rules.deps, householdId, params.transactionId));
    // Decision 9 of #674: the transaction's row is held while the change is checked and written, so a rollback of its
    // import batch either waits for the change (and keeps it as «змінено після імпорту») or runs first (404 here).
    const result = await deps.transactions.holding(householdId, [params.transactionId], async (facts) => {
      const refused = await checkChange(deps, householdId, facts.get(params.transactionId), body.categoryId);
      if (refused !== null) return refused;
      return ctx.inHousehold(async (q) => {
        // The rules' lock first: the category and the rule are one change, and two requests at once make one rule.
        if (about) await lockRulesWithin(q);
        const set = await setCategory(categorizationTx(q), {
          householdId,
          actorAccountId: ctx.principal.userId,
          transactionId: params.transactionId,
          categoryId: body.categoryId,
        });
        if (set.kind !== "ok") return set;
        const changed = set.handOff !== null && set.handOff.before.categoryId !== body.categoryId;
        const rule =
          rules && about && body.categoryId !== null && (body.merchantRule === "always" || changed)
            ? await makeMerchantRule(rulesTx(q), rules.deps, {
                ...about,
                householdId,
                actorAccountId: ctx.principal.userId,
                id: randomUUID(),
                categoryId: body.categoryId,
                mode: body.merchantRule!,
              })
            : null;
        return { ...set, rule };
      });
    });
    if (result.kind !== "ok") return value(result);
    await handOffNow(audit, householdId, result.handOff);
    const rule = "rule" in result ? result.rule : null;
    if (rule && "audit" in rule) await rulesAuditNow(services.rulesAudit, householdId, rule.audit);
    return {
      ...present(result.row),
      ...(body.merchantRule === undefined ? {} : { autoRule: autoRuleOut(rule) }),
    };
  },
});

/**
 * BUD-14 FR 20: a change of the category of several transactions of one merchant at once (the group of «До розбору»,
 * a bulk action) makes the merchant's rule too — from the category one of them was given by hand.
 */
export const makeTransactionMerchantRuleRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/transactions/{transactionId}/category-rule",
  operationId: "makeTransactionMerchantRule",
  summary:
    "The merchant's rule by itself from the category set by hand on this transaction, as after a change of one transaction (BUD-14 FR 20)",
  access: { permission: "household.data.write", feature: "categorization.rules" },
  bodyLimitBytes: 1024,
  request: { params, body: z.object({}).strict() },
  response: {
    status: 200,
    description: "What happened to the merchant's rule",
    schema: z.object({ autoRule: autoRuleSchema }),
  },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const services = categorizationServices(ctx);
    const rules = services.rules;
    if (!rules) throw new ApiProblem("INTERNAL");
    const householdId = ctx.principal.householdId;
    const facts = await services.deps.transactions.facts(householdId, [params.transactionId]);
    if (!facts.has(params.transactionId)) throw new ApiProblem("NOT_FOUND");
    const about = await merchantSubject(rules.deps, householdId, params.transactionId);
    const rule = about
      ? await ctx.inHousehold(async (q) => {
          // The lock first: the category is read as it is when the rule is made.
          await rulesTx(q).lockRules(householdId);
          const current = await categoryOf(categorizationTx(q), householdId, params.transactionId);
          return current.source === "manual" && current.categoryId !== null
            ? makeMerchantRule(rulesTx(q), rules.deps, {
                ...about,
                householdId,
                actorAccountId: ctx.principal.userId,
                id: randomUUID(),
                categoryId: current.categoryId,
                mode: "auto",
              })
            : null;
        })
      : null;
    if (rule && "audit" in rule) await rulesAuditNow(services.rulesAudit, householdId, rule.audit);
    return { autoRule: autoRuleOut(rule) };
  },
});

export const categorizationRoutes = [
  getTransactionCategoryRoute,
  setTransactionCategoryRoute,
  makeTransactionMerchantRuleRoute,
  ...rulesRoutes,
  ...ruleMergeRoutes,
  ...runsRoutes,
  ...reviewRuleRoutes,
  ...unsureQuestionRoutes,
  getCategorySuggestionsRoute,
  ...derivationsRoutes,
];
