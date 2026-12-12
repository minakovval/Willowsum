import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import {
  addValuesToRule,
  affectedCounts,
  dismissGroup,
  groupId,
  listMergeGroups,
  listRules,
  mergeRules,
  offerFor,
  undoMerge,
  type RuleFields,
} from "../../application/index.ts";
import { RULES_MAX } from "../../domain/index.ts";
import { mergeTx } from "../db/rule-merge.ts";
import { rulesTx } from "../db/rules.ts";
import { categorizationServices, rulesAuditNow } from "./services.ts";
import {
  checked,
  conditionOutSchema,
  conditionsIn,
  conditionsOut,
  extensibleOperator,
  matcherFields,
  present,
  refuseScoped,
  RULE_BODY_LIMIT,
  ruleParams,
  ruleSchema,
  rulesDeps,
  saved,
  savedSchema,
  tagsSchema,
} from "./rules.ts";

/**
 * Merging rules (BUD-14@main-flows FR 2–FR 6; row G8 part 2, the server side): the groups to offer («Можна об'єднати:
 * N груп правил», «Переглянути»), «×», «Об'єднати» with «Відмінити», and the check on the creation of a rule («Додати до
 * правила»). The space is the session's (П-5): a rule or a merge of another space is «not found». A scoped member:
 * not found (as the rules); changes need `household.data.write`. Behind the same release flag and feature key as the
 * rules (`categorization.rules`); no plan limit.
 */
const MODULE = "categorization";
const FEATURE = "categorization.rules";

const ruleIds = z.array(z.uuid()).min(2).max(RULES_MAX);

const groupSchema = z.object({
  /** A stable id of the group: its rules, in no order. */
  id: z.string(),
  /** FR 2: `mergeable` («одне з»); FR 4: `duplicate` (the same condition and category), `conflict` (other categories). */
  kind: extensibleOperator(z.enum(["mergeable", "duplicate", "conflict"])),
  /** The rules of the group in priority order. */
  ruleIds: z.array(z.uuid()),
  /** The rule that stays; null for a conflict — the person chooses (`keepRuleId` of «Об'єднати»). */
  keepRuleId: z.uuid().nullable(),
  /** The conditions of the rule that stays, after «Об'єднати» (FR 4: «в яке правило»). */
  resultConditions: z.array(conditionOutSchema),
  /** The category the kept rule gives; a conflict's rules each have their own (`GET /v1/category-rules`). */
  categoryId: z.uuid().nullable(),
  /** FR 4: how many existing transactions the rules of the group match (among the newest the server looks at). */
  transactionCount: z.number().int(),
});

const itemsSchema = z.object({ items: z.array(ruleSchema) });

export const listCategoryRuleMergeGroupsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/category-rules/merge-groups",
  operationId: "listCategoryRuleMergeGroups",
  summary:
    "«Можна об'єднати: N груп правил» and «Переглянути»: the groups of rules to merge, the duplicates and the conflicts, without those closed with «×» (BUD-14@main-flows FR 2, FR 4, FR 5)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description: "The groups to offer, the highest rule first",
    schema: z.object({
      /** N of «Можна об'єднати: N груп правил». */
      count: z.number().int(),
      items: z.array(groupSchema),
      /** The space has more transactions than are matched at once: the counts are of the newest only. */
      truncated: z.boolean(),
    }),
  },
  handler: async (_input, ctx) => {
    refuseScoped(ctx);
    const { deps } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const { groups } = await ctx.inHousehold((q) => listMergeGroups(mergeTx(q), deps, householdId));
    const { counts, truncated } = await affectedCounts(
      deps,
      householdId,
      groups.map((g) => g.resulting),
      categorizationServices(ctx).scanMax,
    );
    return {
      count: groups.length,
      items: groups.map((g, i) => ({
        id: groupId(g.group.ruleIds),
        kind: g.group.kind,
        ruleIds: [...g.group.ruleIds],
        keepRuleId: g.group.keepRuleId,
        resultConditions: conditionsOut(g.resulting.conditions),
        categoryId: g.group.kind === "conflict" ? null : g.rules[0]!.categoryId,
        transactionCount: counts[i]!,
      })),
      truncated,
    };
  },
});

export const dismissCategoryRuleMergeGroupRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/category-rules/merge-groups/dismiss",
  operationId: "dismissCategoryRuleMergeGroup",
  summary: "«×» on a group: it is not offered again until one of its rules changes (BUD-14@main-flows FR 5)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 64 * 1024,
  request: { body: z.object({ ruleIds }).strict() },
  response: { status: 200, description: "Closed", schema: z.object({ dismissed: z.literal(true) }) },
  handler: async ({ body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const result = await ctx.inHousehold((q) =>
      dismissGroup(mergeTx(q), deps, { householdId, ruleIds: body.ruleIds }),
    );
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    return { dismissed: true as const };
  },
});

export const mergeCategoryRulesRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/category-rules/merge",
  operationId: "mergeCategoryRules",
  summary:
    "«Об'єднати» a group: the highest rule takes the merged list (a duplicate keeps one rule, a conflict keeps the chosen one); no transaction changes its category; «Відмінити» takes it back (BUD-14@main-flows FR 4, FR 6)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 64 * 1024,
  problems: ["RULE_MERGE_CHANGED"],
  request: {
    body: z
      .object({
        /** The rules of the group exactly as `GET …/merge-groups` gave them. */
        ruleIds,
        /** A conflict: the rule that stays (one of `ruleIds`); the others are deleted. Required for a conflict only. */
        keepRuleId: z.uuid().optional(),
      })
      .strict(),
  },
  response: {
    status: 200,
    description: "Merged",
    schema: z.object({
      /** For «Відмінити» in «Об'єднано N правил». */
      mergeId: z.uuid(),
      /** N of «Об'єднано N правил»: the rules of the group. */
      mergedCount: z.number().int(),
      rule: ruleSchema,
      items: itemsSchema.shape.items,
    }),
  },
  handler: async ({ body }, ctx) => {
    refuseScoped(ctx);
    const { deps, audit } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const result = await ctx.inHousehold((q) =>
      mergeRules(mergeTx(q), deps, {
        householdId,
        actorAccountId: ctx.principal.userId,
        mergeId: randomUUID(),
        ruleIds: body.ruleIds,
        keepRuleId: body.keepRuleId ?? null,
      }),
    );
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "stale") throw new ApiProblem("RULE_MERGE_CHANGED");
    if (result.kind === "choose")
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: "keepRuleId", issue: "required" }],
      });
    for (const a of result.audits) await rulesAuditNow(audit, householdId, a);
    const listed = await ctx.inHousehold((q) => listRules(rulesTx(q), deps, householdId));
    return {
      mergeId: result.mergeId,
      mergedCount: result.mergedCount,
      rule: present(listed.find((l) => l.rule.id === result.rule.id)!),
      items: listed.map(present),
    };
  },
});

export const undoCategoryRuleMergeRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/category-rules/merges/{mergeId}/undo",
  operationId: "undoCategoryRuleMerge",
  summary:
    "«Відмінити» in «Об'єднано N правил»: the separate rules come back with their order, «Увімкнено» and «Лише для рахунків», while the rules are as the merge left them (BUD-14@main-flows FR 6)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["RULE_MERGE_CHANGED"],
  request: { params: z.object({ mergeId: z.uuid() }) },
  response: { status: 200, description: "The rules as before the merge", schema: itemsSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { deps, audit } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const result = await ctx.inHousehold((q) =>
      undoMerge(mergeTx(q), { householdId, actorAccountId: ctx.principal.userId, mergeId: params.mergeId }),
    );
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "changed") throw new ApiProblem("RULE_MERGE_CHANGED");
    for (const a of result.audits) await rulesAuditNow(audit, householdId, a);
    const listed = await ctx.inHousehold((q) => listRules(rulesTx(q), deps, householdId));
    return { items: listed.map(present) };
  },
});

/** The new rule as the form sends it: as «Нове правило», nothing is saved. */
const newRuleBody = z
  .object({
    ...matcherFields,
    accountIds: matcherFields.accountIds.default([]),
    categoryId: z.uuid(),
    enabled: z.boolean().default(true),
    tags: tagsSchema.default([]),
  })
  .strict();

export const offerCategoryRuleMergeRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/category-rules/merge-offer",
  operationId: "offerCategoryRuleMerge",
  summary:
    "The check on the creation of a rule: whether its values can be added to an existing rule (offer), none when the conditions are identical (the warning about a duplicate stays) or differ otherwise; nothing is saved (BUD-14@main-flows FR 3)",
  access: { permission: "household.data.read", feature: FEATURE },
  bodyLimitBytes: RULE_BODY_LIMIT,
  request: { body: newRuleBody },
  response: {
    status: 200,
    description: "The offer, or null",
    schema: z.object({
      offer: z
        .object({
          /** The rule the values would go into. */
          ruleId: z.uuid(),
          field: extensibleOperator(z.enum(["merchant", "description"])),
          /** The values the new rule adds. */
          addedValues: z.array(z.string()),
          /** The whole list of the rule after it. */
          values: z.array(z.string()),
        })
        .nullable(),
    }),
  },
  handler: async ({ body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const fields: RuleFields = { ...body, conditions: conditionsIn(body.conditions) };
    await checked(ctx, fields);
    const offer = await ctx.inHousehold((q) => offerFor(rulesTx(q), deps, householdId, fields));
    return {
      offer:
        offer === null ? null : { ...offer, addedValues: [...offer.addedValues], values: [...offer.values] },
    };
  },
});

export const addToCategoryRuleRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/category-rules/{ruleId}/add-values",
  operationId: "addValuesToCategoryRule",
  summary:
    "«Додати до правила»: the values of the new rule go into the existing rule (as offered by `merge-offer`); no separate rule is created (BUD-14@main-flows FR 3)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: RULE_BODY_LIMIT,
  problems: ["RULE_MERGE_CHANGED"],
  request: { params: ruleParams, body: newRuleBody },
  response: { status: 200, description: "The rule with the added values", schema: savedSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = rulesDeps(ctx);
    const householdId = ctx.principal.householdId;
    const fresh: RuleFields = { ...body, conditions: conditionsIn(body.conditions) };
    await checked(ctx, fresh);
    const result = await ctx.inHousehold((q) =>
      addValuesToRule(rulesTx(q), deps, {
        householdId,
        actorAccountId: ctx.principal.userId,
        ruleId: params.ruleId,
        fresh,
      }),
    );
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "stale") throw new ApiProblem("RULE_MERGE_CHANGED");
    return saved(ctx, result.rule, null, result.audit);
  },
});

export const ruleMergeRoutes = [
  listCategoryRuleMergeGroupsRoute,
  dismissCategoryRuleMergeGroupRoute,
  mergeCategoryRulesRoute,
  undoCategoryRuleMergeRoute,
  offerCategoryRuleMergeRoute,
  addToCategoryRuleRoute,
];
