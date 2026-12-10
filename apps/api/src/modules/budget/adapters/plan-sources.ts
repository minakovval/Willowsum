import { AmountOutOfRangeError, type Money } from "@willowsum/domain-kernel";
import type { DebtPlannedExpenses } from "../../debt-payoff/index.ts";
import type { FxReporting } from "../../fx-rates/index.ts";
import type { GoalPlans } from "../../goals/index.ts";
import type { BudgetPlanSources } from "../application/index.ts";
import { periodOf } from "../domain/index.ts";
import { overBudgetCap as tooBig } from "./money-range.ts";

/**
 * The port `BudgetPlanSources` of «План» (BUD-17@PoC FR 1) over modules goals (`GoalPlans`), debt-payoff
 * (`DebtPlannedExpenses`) and fx-rates: amounts of another currency at today's rate, as `BudgetObligations` (#567).
 * The regular incomes are no rows of «Надходження» (owner decision 2026-11-21, 2 б; row 231): they are in their
 * category's fact, and the expected ones still come through `BudgetObligations` (BUD-03).
 * An amount without a rate or over 15 integer digits has no figure (null), never a sum without it.
 */
export function createBudgetPlanSources(ports: {
  readonly goals: GoalPlans;
  readonly debts: DebtPlannedExpenses;
  readonly fx: Pick<FxReporting, "total">;
}): BudgetPlanSources {
  /**
   * Each amount in `currency`; null in its place — no rate, or out of range. `approximate` — converted at the nearest
   * rate (BUD-03@PoC EC4, «приблизно»: the latest rate is older than 3 days).
   */
  async function convert(
    amounts: readonly Money[],
    currency: string,
    today: string,
  ): Promise<({ value: Money; approximate: boolean } | null)[]> {
    if (amounts.length === 0) return [];
    if (amounts.every((a) => a.currency === currency))
      return amounts.map((a) => (tooBig(a) ? null : { value: a, approximate: false }));
    try {
      const reported = await ports.fx.total(
        amounts.map((amount) => ({ amount, date: null })),
        currency,
        { today },
      );
      return reported.items.map((item) =>
        item.kind === "rate-unavailable" || tooBig(item.value)
          ? null
          : {
              value: item.value,
              // Nothing at any rate is still nothing: a zero amount is exact.
              approximate: item.kind === "converted" && item.conversion.approximate && !item.value.isZero(),
            },
      );
    } catch (error) {
      if (error instanceof AmountOutOfRangeError) return amounts.map(() => null);
      throw error;
    }
  }
  return {
    async goals(householdId, currency, today) {
      const goals = await ports.goals.active(householdId);
      const required = goals.filter((g) => g.requiredMonthly !== null);
      const converted = await convert(
        required.map((g) => g.requiredMonthly!),
        currency,
        today,
      );
      const byGoal = new Map(required.map((g, i) => [g.goalId, converted[i] ?? null]));
      // BUD-03@PoC FR 6: what is already contributed this month, at today's rate too (null — no rate).
      const contributed = await convert(
        goals.map((g) => g.contributedThisMonth),
        currency,
        today,
      );
      return goals.map((g, i) => ({
        goalId: g.goalId,
        required: byGoal.get(g.goalId)?.value ?? null,
        contributed: contributed[i]?.value ?? null,
        // BUD-03@PoC EC4: «приблизно» — an amount of the goal at the nearest rate.
        requiredApproximate: byGoal.get(g.goalId)?.approximate ?? false,
        contributedApproximate: contributed[i]?.approximate ?? false,
        currency: g.contributedThisMonth.currency,
        // No date or past it (BUD-05 FR 5: no required contribution) — nothing is planned for the goal.
        lastPeriod: g.requiredMonthly === null || g.targetDate === null ? null : periodOf(g.targetDate),
      }));
    },
    async extraPayments(householdId, period, currency, today) {
      const planned = await ports.debts.inMonth(householdId, period);
      const converted = await convert(
        planned.map((p) => p.amount),
        currency,
        today,
      );
      if (converted.some((c) => c === null)) return null;
      return planned.map((p, i) => ({
        accountId: p.accountId,
        amount: converted[i]!.value,
        approximate: converted[i]!.approximate,
      }));
    },
  };
}
