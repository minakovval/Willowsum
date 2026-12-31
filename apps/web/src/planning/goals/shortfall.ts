import { currencyInfo, Decimal, isCurrencyCode, Money as KernelMoney } from "@willowsum/domain-kernel";
import type { Goal, Money } from "./model.ts";

/**
 * BUD-05@PoC EC1 (owner decision 2026-11-30, variant (а), docs/decisions/log/2026-11-30-bud05-ec1-envelope-shortfall.md):
 * the balance of an account fell below the sum of the envelopes on it. The API already gives `part.freeBalance` of every
 * envelope goal (balance less every envelope of the account in the goal's currency; negative — the shortfall), so the
 * client needs no new field: the shortfall is `−freeBalance`.
 */
export interface Shortfall {
  /** How much the envelopes of the account exceed its balance (positive). */
  readonly amount: Money;
  readonly accountId: string;
  /** The goals on the account whose start amount can be reduced; this goal first. Empty — no «Зменшити конверт». */
  readonly options: readonly ReduceOption[];
}

/** A goal the difference can be taken from: its start amount reduced by `by` (never below 0). */
export interface ReduceOption {
  readonly goal: Goal;
  readonly by: Money;
  readonly start: Money;
  readonly after: Money;
  /** What the account will still lack after this step: shortfall − `by`; zero when the goal covers all of it. */
  readonly left: Money;
}

export const isEnvelopeOn = (g: Goal, accountId: string, currency: string) =>
  g.part.kind === "envelope" && g.part.accountId === accountId && g.target.currency === currency;

/**
 * The shortfall of the goal's account, or `null` when the goal is not an envelope or its account covers every
 * envelope. Exact decimals (no `number`): `by` = min(shortfall, start), `after` = start − by.
 */
export function shortfallOf(goal: Goal, goals: readonly Goal[]): Shortfall | null {
  const free = goal.part.freeBalance;
  const accountId = goal.part.accountId;
  if (goal.part.kind !== "envelope" || free === null || accountId === null) return null;
  let missing: KernelMoney;
  try {
    missing = KernelMoney.of(free.amount, free.currency).negated();
  } catch {
    return null;
  }
  if (missing.isZero() || missing.isNegative()) return null;
  const here = [goal, ...goals.filter((g) => g.id !== goal.id)].filter((g) =>
    isEnvelopeOn(g, accountId, free.currency),
  );
  // Amounts in the currency's minor units («700.00»), as the API and the form send them.
  const places = isCurrencyCode(free.currency) ? currencyInfo(free.currency).minorUnits : 2;
  const fixed = (d: Decimal) => ({ amount: d.toFixed(places), currency: free.currency });
  const options: ReduceOption[] = [];
  for (const g of here) {
    const start = new Decimal(g.part.startAmount.amount);
    if (!start.isFinite() || !start.gt(0)) continue;
    const by = Decimal.min(start, missing.amount);
    options.push({
      goal: g,
      by: fixed(by),
      start: g.part.startAmount,
      after: fixed(start.minus(by)),
      left: fixed(new Decimal(missing.amount).minus(by)),
    });
  }
  return { amount: fixed(missing.amount), accountId, options };
}
