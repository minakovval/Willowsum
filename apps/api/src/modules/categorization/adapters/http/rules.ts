import { currencyInfo, Money } from "@willowsum/domain-kernel";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  checkRule,
  createRule,
  deleteRule,
  hasFileCategories,
  listRules,
  MATCHES_LISTED,
  matchingTransactions,
  moveRule,
  updateRule,
  type AuditHandOff,
  type ListedRule,
  type RuleFields,
  type RuleInputRow,
  type StoredRule,
} from "../../application/index.ts";
import {
  AMOUNT_OPERATORS,
  isProtectedSource,
  isTransferCategory,
  RULE_ACCOUNTS_MAX,
  RULE_CONDITIONS_MAX,
  RULE_TAG_NAME_MAX,
  RULE_TAGS_MAX,
  RULES_MAX,
  ONE_OF,
  RULE_ONE_OF_MAX,
  TEXT_OPERATORS,
  type RuleCondition,
} from "../../domain/index.ts";
import { rulesTx } from "../db/rules.ts";
import { categorizationTx, fileCategoryPage } from "../db/store.ts";
import { categorizationServices, rulesAuditNow } from "./services.ts";

/**
 * «Правила категорій» (BUD-14@PoC FR 4, FR 5, FR 7 «Показати», FR 10, FR 11, FR 12; AC7, AC8, AC12, AC14; wave 2 row 23
 * — the server part): the space's rules in priority order, «Нове правило», «Змінити правило», «Увімкнено», the order
 * («#», «Вище» / «Нижче») and the existing transactions a rule's conditions match. The space is the session's (П-5): a
 * rule, a category or an account of another space is «not found». A scoped member: «Транзакції» are closed by the
 * visibility policy's default — not found on reads, and changes need `household.data.write`, which a scoped member never
 * has. Behind the release flag `categorization.rules` (ships off) under the feature key of the same name («правила»);
 * no plan limit in this release (BUD-14 «Ліміти плану»), a technical one of `RULES_MAX` rules.
 */
/** A rule body: up to RULE_ONE_OF_MAX values of 200 characters (4 bytes each at most) and the other fields. */
export const RULE_BODY_LIMIT = 128 * 1024;
const MODULE = "categorization";
const FEATURE = "categorization.rules";

/** A text of a condition: one line, 1–200 characters once trimmed. */
const text = z
  .string()
  .max(200)
  .refine((s) => s.trim().length > 0 && !/[\r\n]/.test(s), { message: "invalid" });

const moneySchema = z.object({
  /** A positive decimal, no more digits after the point than the currency has. */
  amount: z.string().regex(/^\d{1,15}(\.\d{1,8})?$/),
  currency: z.string().regex(/^[A-Z]{3,5}$/),
});

/** BUD-14@main-flows FR 1: «одне з» — 1…RULE_ONE_OF_MAX texts, each as a text of the other operators. */
const oneOfValues = z.array(text).min(1).max(RULE_ONE_OF_MAX);

const textCondition = <F extends "merchant" | "description">(field: F) =>
  z.discriminatedUnion("operator", [
    z.object({ field: z.literal(field), operator: z.enum(TEXT_OPERATORS), value: text }).strict(),
    z.object({ field: z.literal(field), operator: z.literal(ONE_OF), values: oneOfValues }).strict(),
  ]);

export const conditionSchema = z.discriminatedUnion("field", [
  textCondition("merchant"),
  textCondition("description"),
  z.object({ field: z.literal("amount"), operator: z.enum(AMOUNT_OPERATORS), value: moneySchema }).strict(),
  z.object({ field: z.literal("account"), operator: z.literal("equals"), value: z.uuid() }).strict(),
]);

/**
 * The conditions as sent (ARC-07 FR 3): a later release may add an operator, so a client must show an unknown one
 * safely; the request keeps its fixed list.
 */
export const extensibleOperator = (o: z.ZodType) => o.meta({ "x-extensible-enum": true });

/**
 * «Теги» of a rule (FR 5): each a tag's name as a transaction's (BUD-13 FR 2) — one line, the spaces at its ends trimmed,
 * 1–60 characters; the same tag (without regard to case) once, in the order first given; at most 20.
 */
export const tagsSchema = z
  .array(z.string().max(RULE_TAG_NAME_MAX * 4))
  .max(RULE_TAGS_MAX * 4)
  .transform((names, ctx) => {
    const byKey = new Map<string, string>();
    for (const [i, raw] of names.entries()) {
      const name = raw.normalize("NFC").trim();
      if (name === "" || [...name].length > RULE_TAG_NAME_MAX || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) {
        ctx.addIssue({ code: "custom", path: [i], message: "invalid" });
        return z.NEVER;
      }
      if (!byKey.has(name.toLowerCase())) byKey.set(name.toLowerCase(), name);
    }
    if (byKey.size > RULE_TAGS_MAX) {
      ctx.addIssue({ code: "custom", message: "too_many" });
      return z.NEVER;
    }
    return [...byKey.values()];
  });

export const matcherFields = {
  /** «Умови*»: all must hold (FR 5). «Сума» is compared without its sign, in its own currency. */
  conditions: z
    .array(conditionSchema)
    .min(1)
    .max(RULE_CONDITIONS_MAX)
    // FR 1: the values of all «одне з» of a rule together are bounded — a rule is matched against every new transaction.
    .refine(
      (cs) =>
        cs.reduce((n, c) => n + (c.field !== "amount" && c.operator === ONE_OF ? c.values.length : 0), 0) <=
        RULE_ONE_OF_MAX,
      { message: "too_many" },
    ),
  /** «Додатково» → «Лише для рахунків»: empty — every account. */
  accountIds: z.array(z.uuid()).max(RULE_ACCOUNTS_MAX),
};

/**
 * A condition in a response (ARC-07 FR 3, backward-compatible within /v1): a text condition always carries `value` as
 * before; for «одне з» it is the first of `values`, which holds the whole list.
 */
const textConditionOut = <F extends "merchant" | "description">(field: F) =>
  z
    .object({
      field: z.literal(field),
      operator: extensibleOperator(z.enum([...TEXT_OPERATORS, ONE_OF])),
      value: text,
      values: oneOfValues.optional(),
    })
    .strict();

export const conditionOutSchema = z.discriminatedUnion("field", [
  textConditionOut("merchant"),
  textConditionOut("description"),
  z
    .object({
      field: z.literal("amount"),
      operator: extensibleOperator(z.enum(AMOUNT_OPERATORS)),
      value: moneySchema,
    })
    .strict(),
  z
    .object({
      field: z.literal("account"),
      operator: extensibleOperator(z.literal("equals")),
      value: z.uuid(),
    })
    .strict(),
]);

export const ruleSchema = z.object({
  id: z.uuid(),
  /** «#»: the priority, 1 — the highest (FR 4). */
  position: z.number().int(),
  conditions: z.array(conditionOutSchema),
  accountIds: z.array(z.uuid()),
  categoryId: z.uuid(),
  /** «Увімкнено»: a disabled rule is not applied to new transactions (AC12). */
  enabled: z.boolean(),
  /** FR 5: «Додатково» → «Теги» — the tags the rule adds after a transaction's own, by name. */
  tags: z.array(z.string()),
  /** FR 10, AC7: «Потребує уваги» — the category or an account is gone; skipped until edited. Null — fine. */
  needsAttention: z.enum(["category_deleted", "account_deleted"]).nullable(),
  /** «Застосовано: N транзакцій»: the transactions whose category this rule set and still holds. */
  appliedCount: z.number().int(),
  /** BUD-14 FR 16, BUD-21 FR 22: `history` — «з історії», accepted from a suggestion; null — made by hand. */
  origin: z.enum(["history"]).nullable(),
});

export const savedSchema = ruleSchema.extend({
  /** FR 11, AC8: a rule with identical conditions that already exists — the warning links to it; null — none. */
  duplicateOf: z.uuid().nullable(),
});

export const conditionsOut = (conditions: readonly RuleCondition[]) =>
  conditions.map((c) =>
    c.field === "amount"
      ? {
          field: c.field,
          operator: c.operator,
          value: { amount: c.value.toDecimalString(), currency: c.value.currency },
        }
      : c.operator === ONE_OF
        ? { field: c.field, operator: c.operator, value: c.values[0] ?? "", values: [...c.values] }
        : c,
  );

export const present = (l: ListedRule): z.input<typeof ruleSchema> => ({
  id: l.rule.id,
  position: l.rule.position,
  conditions: conditionsOut(l.rule.conditions),
  accountIds: [...l.rule.accountIds],
  categoryId: l.rule.categoryId,
  enabled: l.rule.enabled,
  tags: [...l.rule.tags],
  needsAttention: l.attention,
  appliedCount: l.appliedCount,
  origin: l.rule.origin ?? null,
});

/** FR 1: the values trimmed, each once without regard to case, in the order first given (as the tags of a rule). */
function distinctValues(values: readonly string[]): string[] {
  const byKey = new Map<string, string>();
  for (const raw of values) {
    const v = raw.trim();
    if (!byKey.has(v.toLowerCase())) byKey.set(v.toLowerCase(), v);
  }
  return [...byKey.values()];
}

type ConditionInput = z.infer<typeof conditionSchema>;

export function conditionsIn(conditions: readonly ConditionInput[]): RuleCondition[] {
  return conditions.map((c, i) => {
    if (c.field === "account") return c;
    if (c.field !== "amount") {
      if (c.operator === ONE_OF) return { ...c, values: distinctValues(c.values) };
      return { ...c, value: c.value.trim() };
    }
    try {
      const value = Money.of(c.value.amount, c.value.currency);
      if (value.isZero() || value.amount.decimalPlaces() > currencyInfo(value.currency).minorUnits)
        throw new Error("scale");
      return { ...c, value };
    } catch {
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: `conditions.${i}.value`, issue: "invalid" }],
      });
    }
  });
}

export function refuseScoped(ctx: { principal: { scoped: boolean } }): void {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
}

export function rulesDeps(ctx: ProtectedContext) {
  const services = categorizationServices(ctx);
  if (!services.rules) throw new ApiProblem("INTERNAL");
  return { ...services.rules, audit: services.rulesAudit };
}

export async function checked(ctx: ProtectedContext, fields: Partial<RuleFields>): Promise<void> {
  const issue = await checkRule(rulesDeps(ctx).deps, ctx.principal.householdId, fields);
  if (issue) throw new ApiProblem("VALIDATION_FAILED", { errors: [{ in: "body", ...issue }] });
}

/** The saved rule as the list shows it, after the audit entry (right away; the worker writes it if this fails). */
export async function saved(
  ctx: ProtectedContext,
  rule: StoredRule,
  duplicateOf: string | null,
  audit: AuditHandOff | null,
): Promise<z.input<typeof savedSchema>> {
  const { deps, audit: log } = rulesDeps(ctx);
  const householdId = ctx.principal.householdId;
  await rulesAuditNow(log, householdId, audit);
  const listed = await ctx.inHousehold((q) => listRules(rulesTx(q), deps, householdId));
  return { ...present(listed.find((l) => l.rule.id === rule.id)!), duplicateOf };
}

export const ruleParams = z.object({ ruleId: z.uuid() });

export const listCategoryRulesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/category-rules",
  operationId: "listCategoryRules",
  summary:
    "«Правила категорій»: the space's rules in priority order, «Потребує уваги», «Застосовано: N» (BUD-14 FR 4)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description: "The rules, the highest priority first",
    schema: z.object({
      items: z.array(ruleSchema),
      /** BUD-14@main-flows AC 12: the space has transactions with the category «з файлу» (empty state: «Навчити з історії»). */
      hasFileCategories: z.boolean(),
    }),
  },
  handler: async (_input, ctx) => {
    refuseScoped(ctx);
    const { deps } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const listed = await ctx.inHousehold((q) => listRules(rulesTx(q), deps, householdId));
    const fromFile = await hasFileCategories(
      (after, limit) => ctx.inHousehold((q) => fileCategoryPage(q, householdId, after, limit)),
      categorizationServices(ctx).deps.transactions,
      householdId,
    );
    return { items: listed.map(present), hasFileCategories: fromFile };
  },
});

export const createCategoryRuleRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/category-rules",
  operationId: "createCategoryRule",
  summary:
    "«Зберегти правило» of «Нове правило»: the lowest priority; applies to new transactions only (BUD-14 FR 4, FR 7)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: RULE_BODY_LIMIT,
  problems: ["LIMIT_REACHED"],
  request: {
    body: z
      .object({
        ...matcherFields,
        accountIds: matcherFields.accountIds.default([]),
        /** «Категорія*»: of the space's tree in use, not a service one. */
        categoryId: z.uuid(),
        enabled: z.boolean().default(true),
        tags: tagsSchema.default([]),
      })
      .strict(),
  },
  response: { status: 201, description: "The rule", schema: savedSchema },
  handler: async ({ body }, ctx) => {
    refuseScoped(ctx);
    const fields: RuleFields = { ...body, conditions: conditionsIn(body.conditions) };
    await checked(ctx, fields);
    const householdId = ctx.principal.householdId;
    const result = await ctx.inHousehold((q) =>
      createRule(rulesTx(q), { householdId, actorAccountId: ctx.principal.userId, id: randomUUID(), fields }),
    );
    if (result.kind === "limit") throw new ApiProblem("LIMIT_REACHED", { extensions: { limit: RULES_MAX } });
    if (result.kind !== "ok") throw new ApiProblem("INTERNAL");
    return saved(ctx, result.rule, result.duplicateOf, result.audit);
  },
});

export const updateCategoryRuleRoute = defineRoute({
  module: MODULE,
  method: "PATCH",
  path: "/v1/category-rules/{ruleId}",
  operationId: "updateCategoryRule",
  summary:
    "«Змінити правило» and «Увімкнено»: new transactions follow the change, past ones keep their categories (BUD-14 FR 4, FR 7)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: RULE_BODY_LIMIT,
  problems: ["VERSION_CONFLICT"],
  request: {
    params: ruleParams,
    body: z
      .object({
        conditions: matcherFields.conditions.optional(),
        accountIds: matcherFields.accountIds.optional(),
        categoryId: z.uuid().optional(),
        enabled: z.boolean().optional(),
        tags: tagsSchema.optional(),
        /** FR 20: change the rule only while it is at this version; otherwise 409. */
        ifVersion: z.number().int().min(1).optional(),
      })
      .strict(),
  },
  response: { status: 200, description: "The rule", schema: savedSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const fields: Partial<RuleFields> = {
      ...(body.conditions !== undefined ? { conditions: conditionsIn(body.conditions) } : {}),
      ...(body.accountIds !== undefined ? { accountIds: body.accountIds } : {}),
      ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.tags !== undefined ? { tags: body.tags } : {}),
    };
    const householdId = ctx.principal.householdId;
    // BUD-21 FR 22: a rule «категорія „Переказ“» from history is changed like any rule — its own «Переказ» sent back
    // unchanged is no new choice of a service category (which the editor never offers). Any other category is checked.
    const stored =
      body.categoryId === undefined
        ? undefined
        : (await ctx.inHousehold((q) => rulesTx(q).rules(householdId))).find((r) => r.id === params.ruleId);
    const unchanged =
      stored !== undefined &&
      stored.categoryId === body.categoryId &&
      isTransferCategory(await rulesDeps(ctx).deps.categories.category(householdId, stored.categoryId));
    await checked(
      ctx,
      unchanged ? Object.fromEntries(Object.entries(fields).filter(([k]) => k !== "categoryId")) : fields,
    );
    const result = await ctx.inHousehold((q) =>
      updateRule(rulesTx(q), {
        householdId,
        actorAccountId: ctx.principal.userId,
        id: params.ruleId,
        fields,
        ifVersion: body.ifVersion,
      }),
    );
    if (result.kind === "conflict") throw new ApiProblem("VERSION_CONFLICT");
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind !== "ok") throw new ApiProblem("INTERNAL");
    return saved(ctx, result.rule, result.duplicateOf, result.audit);
  },
});

export const moveCategoryRuleRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/category-rules/{ruleId}/move",
  operationId: "moveCategoryRule",
  summary:
    "«#» drag, «Вище» / «Нижче»: the rule takes the position, 1 — the highest priority; past categories stay (BUD-14 FR 4, AC14)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  request: {
    params: ruleParams,
    body: z.object({ position: z.number().int().min(1).max(RULES_MAX) }).strict(),
  },
  response: {
    status: 200,
    description: "The rules in their new order",
    schema: z.object({ items: z.array(ruleSchema) }),
  },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps, audit } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const result = await ctx.inHousehold((q) =>
      moveRule(rulesTx(q), {
        householdId,
        actorAccountId: ctx.principal.userId,
        id: params.ruleId,
        position: body.position,
      }),
    );
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "invalid")
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: result.path, issue: result.issue }],
      });
    await rulesAuditNow(audit, householdId, result.audit);
    const listed = await ctx.inHousehold((q) => listRules(rulesTx(q), deps, householdId));
    return { items: listed.map(present) };
  },
});

export const deleteCategoryRuleRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/category-rules/{ruleId}",
  operationId: "deleteCategoryRule",
  summary:
    "«Видалити» after the confirmation: the rule goes, the others keep their order; transactions keep their category and tags without «за правилом №…» (BUD-14 FR 15, AC17)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["VERSION_CONFLICT"],
  request: {
    params: ruleParams,
    /** FR 20: delete the rule only while it is at this version; otherwise 409. */
    query: z.object({ ifVersion: z.coerce.number().int().min(1).optional() }).strict(),
  },
  response: { status: 200, description: "Deleted", schema: z.object({ deleted: z.literal(true) }) },
  handler: async ({ params, query }, ctx) => {
    refuseScoped(ctx);
    const { audit } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const result = await ctx.inHousehold((q) =>
      deleteRule(rulesTx(q), {
        householdId,
        actorAccountId: ctx.principal.userId,
        id: params.ruleId,
        ifVersion: query.ifVersion,
      }),
    );
    if (result.kind === "conflict") throw new ApiProblem("VERSION_CONFLICT");
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    await rulesAuditNow(audit, householdId, result.audit);
    return { deleted: true as const };
  },
});

const moneyOut = (m: Money) => ({ amount: m.toDecimalString(), currency: m.currency });

export const matchCategoryRuleRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/category-rules/matches",
  operationId: "matchCategoryRule",
  summary:
    "«Показати» and «Застосувати до N наявних транзакцій, що підходять»: the existing transactions the conditions match; nothing changes (BUD-14 FR 7)",
  access: { permission: "household.data.read", feature: FEATURE },
  bodyLimitBytes: RULE_BODY_LIMIT,
  request: {
    query: z
      .object({
        /**
         * BUD-01@main-flows FR 3: «Змінити категорію» of this transaction — the answer adds `applicableCategories`,
         * its `items` are only the applicable matches other than it, each with `categoryId` and `bankDescription`.
         */
        otherThan: z.uuid().optional(),
      })
      .strict(),
    body: z.object({ ...matcherFields, accountIds: matcherFields.accountIds.default([]) }).strict(),
  },
  response: {
    status: 200,
    description: "The matching transactions",
    schema: z.object({
      /** N of «Застосувати до N наявних транзакцій, що підходять». */
      count: z.number().int(),
      /**
       * BUD-01@main-flows FR 3: how many of them a run would change — those whose category is «вручну» or «з файлу» stay
       * (the same `isProtectedSource` the run skips by).
       */
      applicable: z.number().int(),
      /**
       * BUD-01@main-flows FR 3, with `otherThan` only: the current category of every applicable match but that one
       * (not only of the listed ones), null — «Без категорії»; the largest first.
       */
      applicableCategories: z
        .array(z.object({ categoryId: z.uuid().nullable(), count: z.number().int() }))
        .optional(),
      /** The sum of their signed amounts per currency (no conversion). */
      totals: z.array(moneySchema.extend({ amount: z.string() })),
      /** The newest of them (at most 100): the list «Показати» opens. */
      items: z.array(
        z.object({
          transactionId: z.uuid(),
          accountId: z.uuid(),
          date: z.string(),
          amount: moneySchema.extend({ amount: z.string() }),
          counterparty: z.string().nullable(),
          /** With `otherThan` only: the statement's text besides the counterparty; null — none. */
          bankDescription: z.string().nullable().optional(),
          /** With `otherThan` only: the current category, null — «Без категорії». */
          categoryId: z.uuid().nullable().optional(),
        }),
      ),
      /** The space has more transactions than are matched at once: only the newest were looked at. */
      truncated: z.boolean(),
    }),
  },
  handler: async ({ query, body }, ctx) => {
    refuseScoped(ctx);
    const services = categorizationServices(ctx);
    const { deps } = rulesDeps(ctx);
    const matches = await matchingTransactions(
      deps,
      ctx.principal.householdId,
      { conditions: conditionsIn(body.conditions), accountIds: body.accountIds },
      services.scanMax,
    );
    const householdId = ctx.principal.householdId;
    const current = await ctx.inHousehold((q) => categorizationTx(q).read(householdId, matches.ids));
    const kept = [...current.values()].filter((c) => isProtectedSource(c.source)).length;
    const answer = {
      count: matches.count,
      applicable: matches.count - kept,
      totals: matches.totals.map(moneyOut),
      truncated: matches.truncated,
    };
    const item = (r: RuleInputRow) => ({
      transactionId: r.id,
      accountId: r.accountId,
      date: r.date,
      amount: { amount: r.amount, currency: r.currency },
      counterparty: r.counterparty,
    });
    if (query.otherThan === undefined) return { ...answer, items: matches.items.map(item) };
    // What a run would change (`applyItem` skips by the same `isProtectedSource`); a match is already eligible.
    const self = query.otherThan.toLowerCase(); // a uuid is valid in either case; ids are read in lower
    const applicable = matches.rows.filter(
      (r) => r.id !== self && !isProtectedSource(current.get(r.id)?.source ?? "none"),
    );
    const categoryOf = (r: RuleInputRow) => current.get(r.id)?.categoryId ?? null;
    const byCategory = new Map<string | null, number>();
    for (const r of applicable) byCategory.set(categoryOf(r), (byCategory.get(categoryOf(r)) ?? 0) + 1);
    return {
      ...answer,
      applicableCategories: [...byCategory]
        .map(([categoryId, count]) => ({ categoryId, count }))
        .sort((a, b) => b.count - a.count),
      items: applicable.slice(0, MATCHES_LISTED).map((r) => ({
        ...item(r),
        bankDescription: r.bankDescription ?? null,
        categoryId: categoryOf(r),
      })),
    };
  },
});

export const rulesRoutes = [
  listCategoryRulesRoute,
  matchCategoryRuleRoute,
  createCategoryRuleRoute,
  updateCategoryRuleRoute,
  moveCategoryRuleRoute,
  deleteCategoryRuleRoute,
];
