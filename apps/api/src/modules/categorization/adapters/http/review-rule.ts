import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  readReviewRule,
  rememberGroupRule,
  undoOf,
  undoReviewRule,
  type ReviewRulePorts,
  type ReviewRuleRun,
} from "../../application/index.ts";
import { RULES_MAX } from "../../domain/index.ts";
import { rulesTx } from "../db/rules.ts";
import { reviewRulesTx } from "../db/review-rules.ts";
import { categorizationServices, rulesAuditNow } from "./services.ts";

/**
 * «Запам'ятати: <мерчант> → <категорія>» in «До розбору» (BUD-12@PoC FR 14, FR 6, AC8, AC12; row D4 part 2): one
 * request makes the rule «Мерчант дорівнює <назва>» → the category, sets the category on the group's queued
 * transactions and confirms them all, and answers with their count; «Скасувати» (24 hours, once) puts them back
 * together. The space is the session's (П-5): a group or a run of another space is «not found». A scoped member:
 * «Транзакції» are closed by the visibility policy's default — not found. Behind the release flags
 * `transactions.review` and `categorization.rules` (feature key `categorization.rules`).
 */
const MODULE = "categorization";
const FEATURE = "categorization.rules";

const groupParams = z.object({ groupId: z.uuid() });
const runParams = z.object({ runId: z.uuid() });

const runSchema = z.object({
  id: z.uuid(),
  status: z.enum(["completed", "undone"]),
  rule: z.object({
    id: z.uuid(),
    /** The rule was made by this run (false: the space had the same rule). */
    created: z.boolean(),
    /** «Скасувати» removed the rule (it was made by the run and nobody had changed it). */
    removed: z.boolean().nullable(),
  }),
  categoryId: z.uuid(),
  /** «Підтверджено N»: the queued transactions of the group confirmed by the run (FR 14, AC8). */
  confirmed: z.number().int().min(0),
  /** How many of them got the rule's category (a transaction categorized by hand keeps its category). */
  categorized: z.number().int().min(0),
  /** After «Скасувати»: how many came back to the queue, how many changed since (BUD-12 FR 6 «не відновлено»). */
  restored: z.number().int().nullable(),
  notRestored: z.number().int().nullable(),
  createdAt: z.iso.datetime(),
  undo: z.object({ available: z.boolean(), until: z.iso.datetime() }),
});

const present = (run: ReviewRuleRun, now: number): z.input<typeof runSchema> => {
  const undo = undoOf(run, now);
  return {
    id: run.id,
    status: run.status,
    rule: { id: run.ruleId, created: run.ruleCreated, removed: run.ruleRemoved },
    categoryId: run.categoryId,
    confirmed: run.confirmed,
    categorized: run.categorized,
    restored: run.restored,
    notRestored: run.notRestored,
    createdAt: new Date(run.createdAt).toISOString(),
    undo: { available: undo.available, until: new Date(undo.until).toISOString() },
  };
};

/** Scoped members: «Транзакції» are closed by the visibility policy's default (00-general «Область доступу»). */
function refuseScoped(ctx: { principal: { scoped: boolean } }): void {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
}

/** The release flag `transactions.review` of the space; off — not found. */
async function enabled(ctx: ProtectedContext): Promise<void> {
  const services = categorizationServices(ctx);
  if (!(await services.reviewEnabled(ctx.principal.householdId))) throw new ApiProblem("NOT_FOUND");
}

function portsOf(ctx: ProtectedContext): ReviewRulePorts {
  const services = categorizationServices(ctx);
  if (!services.rules || !services.reviewRule) throw new ApiProblem("INTERNAL");
  return {
    groups: services.reviewRule.groups,
    confirmations: services.reviewRule.confirmations,
    facts: services.deps.transactions,
    deps: services.rules.deps,
    inTx: (run) => ctx.inHousehold((q) => run({ rules: rulesTx(q), runs: reviewRulesTx(q) })),
    now: () => services.clock.now(),
    newId: services.reviewRule.newId ?? randomUUID,
  };
}

export const rememberReviewGroupRuleRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/transaction-review/merchant-groups/{groupId}/remember",
  operationId: "rememberTransactionReviewGroupRule",
  summary:
    "«Запам'ятати: <мерчант> → <категорія>»: the rule, the category and the confirmation of all queued transactions of the group, with their count (BUD-12 FR 14, AC8)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  problems: ["LIMIT_REACHED"],
  request: {
    params: groupParams,
    body: z
      .object({
        /** A category of the space's tree in use, not a service one. */
        categoryId: z.uuid(),
      })
      .strict(),
  },
  response: {
    status: 201,
    description: "The run: the rule and how many transactions it confirmed",
    schema: runSchema,
  },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    await enabled(ctx);
    const services = categorizationServices(ctx);
    const householdId = ctx.principal.householdId;
    const ports = portsOf(ctx);
    const result = await rememberGroupRule(ports, {
      householdId,
      actorAccountId: ctx.principal.userId,
      groupId: params.groupId,
      categoryId: body.categoryId,
    });
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "limit") throw new ApiProblem("LIMIT_REACHED", { extensions: { limit: RULES_MAX } });
    if (result.kind === "category-not-found")
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body", path: "categoryId", issue: "not_found" }],
      });
    for (const entry of result.audit) await rulesAuditNow(services.rulesAudit, householdId, entry);
    if (result.run === null) {
      // Nothing was queued and the rule exists: no run; the answer says so (a second, simultaneous request).
      return {
        id: randomUUID(),
        status: "completed" as const,
        rule: { id: result.ruleId, created: false, removed: null },
        categoryId: body.categoryId,
        confirmed: 0,
        categorized: 0,
        restored: null,
        notRestored: null,
        createdAt: new Date(services.clock.now()).toISOString(),
        undo: { available: false, until: new Date(services.clock.now()).toISOString() },
      };
    }
    return present(result.run, services.clock.now());
  },
});

export const getReviewRuleRunRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transaction-review/rule-runs/{runId}",
  operationId: "getTransactionReviewRuleRun",
  summary: "A run of «Запам'ятати» and whether «Скасувати» is still available (BUD-12 FR 6, AC12)",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { params: runParams },
  response: { status: 200, description: "The run", schema: runSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    await enabled(ctx);
    const run = await readReviewRule(portsOf(ctx), ctx.principal.householdId, params.runId);
    if (run === null) throw new ApiProblem("NOT_FOUND");
    return present(run, categorizationServices(ctx).clock.now());
  },
});

export const undoReviewRuleRunRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/transaction-review/rule-runs/{runId}/undo",
  operationId: "undoTransactionReviewRuleRun",
  summary:
    "«Скасувати» a run for 24 hours: the transactions come back to the queue together, those changed since are «не відновлено» (BUD-12 FR 6, FR 14)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  problems: ["RULE_RUN_UNDO_EXPIRED", "RULE_RUN_UNDONE"],
  request: { params: runParams, body: z.object({}).strict() },
  response: { status: 200, description: "The run, undone", schema: runSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    await enabled(ctx);
    const services = categorizationServices(ctx);
    const householdId = ctx.principal.householdId;
    const result = await undoReviewRule(portsOf(ctx), {
      householdId,
      actorAccountId: ctx.principal.userId,
      runId: params.runId,
    });
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "expired") throw new ApiProblem("RULE_RUN_UNDO_EXPIRED");
    if (result.kind === "undone") throw new ApiProblem("RULE_RUN_UNDONE");
    for (const entry of result.audit) await rulesAuditNow(services.rulesAudit, householdId, entry);
    return present(result.run, services.clock.now());
  },
});

export const reviewRuleRoutes = [rememberReviewGroupRuleRoute, getReviewRuleRunRoute, undoReviewRuleRunRoute];
