import { z } from "zod";
import type { Money } from "@willowsum/domain-kernel";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute } from "../../../../platform/http/route.ts";
import { cashflowReport } from "../../application/index.ts";
import { monthsOf, PERIOD_TYPES, ratePercent, viewOf, type Flows } from "../../domain/index.ts";
import { cashflowServicesOnce } from "./services.ts";

/**
 * «Грошовий потік» (BUD-08@PoC; wave 2 row 37, server parts a and b): income, spending, net flow and the savings rate
 * of a month, or of each month of a quarter, the year to date or a year, with the period's rate; where the net flow
 * went — goals, investments, debt repayment, what is left on the accounts — and the spending paid from goals. Read only. The space is the
 * session's (П-5); a scoped member: «бюджет і цілі» are closed by the visibility policy's default — not found. Behind
 * the release flag `budget.cashflow` (ships off) under the feature key of the same name; no plan limit in this release.
 */
const MODULE = "cashflow";
const FEATURE = "budget.cashflow";

const moneySchema = z.object({ amount: z.string(), currency: z.string() });
const money = (m: Money) => m.toJSON();
/** FR 3: per cent with one digit after the point (half to even), e.g. "25.0"; null — «–» (no income). */
const rateSchema = z.string().nullable();

/** FR 2, FR 4–7, FR 10: where the net flow went. */
const flowsSchema = {
  /** FR 5: transfers to goals' own accounts and «Внести» marks, in all and by goal (first contributed first). */
  goalContributions: z.object({
    total: moneySchema,
    goals: z.array(z.object({ goalId: z.string(), amount: moneySchema })),
  }),
  /** FR 6: transfers to brokerage accounts; withdrawals apart, not taken off. */
  investmentContributions: moneySchema,
  investmentWithdrawals: moneySchema,
  /** FR 7: the principal of loan payments — «Погашення боргу»; not spending. */
  debtRepayment: moneySchema,
  /** FR 4: net flow − goals − investments − debt repayment; may be negative. */
  leftOnAccounts: moneySchema,
  /** FR 10, AC2: the spending paid from goals — part of `expenses`, the layer «з цілей». */
  fromGoals: moneySchema,
};
const flows = (f: Flows) => ({
  goalContributions: {
    total: money(f.goalContributions),
    goals: f.byGoal.map((g) => ({ goalId: g.goalId, amount: money(g.amount) })),
  },
  investmentContributions: money(f.investmentContributions),
  investmentWithdrawals: money(f.investmentWithdrawals),
  debtRepayment: money(f.debtRepayment),
  leftOnAccounts: money(f.leftOnAccounts),
  fromGoals: money(f.fromGoals),
});

const monthSchema = z.object({
  month: z.string(),
  income: moneySchema,
  expenses: moneySchema,
  netFlow: moneySchema,
  savingsRate: rateSchema,
  uncategorizedInflows: z.object({ count: z.number().int(), amount: moneySchema }).meta({
    description: "Inflows without a category: neither income nor spending — the screen's hint (FR 9)",
  }),
  ...flowsSchema,
});

const reportSchema = z.object({
  type: z.enum(PERIOD_TYPES),
  period: z.string(),
  /** FR 1: «Місяць» for a month, «Помісячно» for a quarter, the year to date or a year. */
  view: z.enum(["month", "monthly"]),
  /** FR 12: the space's reporting currency. */
  currency: z.string(),
  months: z.array(monthSchema),
  totals: z.object({
    income: moneySchema,
    expenses: moneySchema,
    netFlow: moneySchema,
    /** FR 11: (Σ income − Σ expenses) ÷ Σ income of the period. */
    savingsRate: rateSchema,
    /** FR 11: the mean of the monthly rates over the months with income. */
    averageMonthlyRate: rateSchema,
    /** FR 10: the months with the highest and the lowest net flow. */
    highest: z.string().nullable(),
    lowest: z.string().nullable(),
    ...flowsSchema,
  }),
  /** Edge case 2: the loans whose payments were not split for want of a rate — «внесіть ставку». */
  loansWithoutRate: z.array(z.string()),
  unpairedTransfers: z.number().int().meta({
    description:
      "Operations of proposed pairs not yet confirmed — a note: they count by category, except a debit to a loan (FR 7, FR 8)",
  }),
  /** FR 12, edge case 4: «приблизно» — amounts at the nearest rate; amounts without any rate are left out. */
  approximate: z.object({
    nearestRateCount: z.number().int(),
    unavailableCount: z.number().int(),
  }),
  /**
   * FR 12, edge case 4 (#656): the flow amounts (goals, investments, debt, from goals) left out for want of a rate or over
   * the 15-digit cap — in all and by month (only months with some). Above zero «Залишилось на рахунках» does not take
   * them off for that month.
   */
  unavailableFlows: z.object({
    count: z.number().int(),
    months: z.array(z.object({ month: z.string(), count: z.number().int() })),
  }),
  /** «Немає транзакцій рахунків бюджету за цей період». */
  empty: z.boolean(),
});

export const getCashflowRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/cashflow",
  operationId: "getCashflow",
  summary:
    "Income, spending, net flow, savings rate and where the net flow went, of a month or of each month of a period (BUD-08)",
  access: { permission: "household.data.read", feature: FEATURE },
  request: {
    query: z.object({
      type: z.enum(PERIOD_TYPES).meta({ description: "The period type; «Власний» is not offered (FR 1)" }),
      period: z.string().max(7).meta({
        description: "month — YYYY-MM; quarter — YYYY-Qn; ytd and year — YYYY",
      }),
    }),
  },
  response: { status: 200, description: "The period's cash flow", schema: reportSchema },
  handler: async ({ query }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { deps } = await cashflowServicesOnce(ctx);
    const months = monthsOf(query.type, query.period, await deps.today(ctx.principal.householdId));
    if (!months)
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "query" as const, path: "period", issue: "invalid" }],
      });
    const report = await cashflowReport(deps, ctx.principal.householdId, months);
    return {
      type: query.type,
      period: query.period,
      view: viewOf(query.type),
      currency: report.currency,
      months: report.months.map((m, i) => ({
        month: m.month,
        income: money(m.income),
        expenses: money(m.expenses),
        netFlow: money(m.netFlow),
        savingsRate: ratePercent(m.savingsRate),
        uncategorizedInflows: {
          count: m.uncategorizedInflows.count,
          amount: money(m.uncategorizedInflows.amount),
        },
        ...flows(report.monthFlows[i]!),
      })),
      totals: {
        income: money(report.totals.income),
        expenses: money(report.totals.expenses),
        netFlow: money(report.totals.netFlow),
        savingsRate: ratePercent(report.totals.savingsRate),
        averageMonthlyRate: ratePercent(report.totals.averageMonthlyRate),
        highest: report.totals.highest,
        lowest: report.totals.lowest,
        ...flows(report.periodFlows),
      },
      loansWithoutRate: [...report.loansWithoutRate],
      unpairedTransfers: report.unpairedTransfers,
      approximate: {
        nearestRateCount: report.nearestRateCount,
        unavailableCount: report.unavailableCount,
      },
      unavailableFlows: {
        count: report.periodFlows.unavailableCount,
        months: report.months.flatMap((m, i) =>
          report.monthFlows[i]!.unavailableCount > 0
            ? [{ month: m.month, count: report.monthFlows[i]!.unavailableCount }]
            : [],
        ),
      },
      empty: report.empty,
    };
  },
});

export const cashflowRoutes = [getCashflowRoute];
