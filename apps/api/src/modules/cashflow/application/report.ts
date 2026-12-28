import { type Money, resolveMergedCategory } from "@willowsum/domain-kernel";
import {
  monthFigures,
  monthFlows,
  periodFlows,
  periodTotals,
  loanDebtDates,
  loanMonths,
  transferFlow,
  type CashflowCategory,
  type CountedLine,
  type FlowLine,
  type Flows,
  type GoalAccountSpan,
  type LoanMonth,
  type LoanOperation,
  type Month,
  type MonthFigures,
  type PeriodTotals,
} from "../domain/index.ts";

/**
 * «Грошовий потік» of a period (BUD-08@PoC; wave 2 row 37, server parts a and b): read only, nothing stored or changed.
 * The ports are other modules' public interfaces, wired in adapters/http/services.ts.
 */

/** A transaction of a budget account as module transactions gives it (`BudgetTransactions.inPeriod`). */
export interface CashflowTransaction {
  readonly id: string;
  readonly amount: Money;
  readonly date: string;
  readonly parts:
    | readonly {
        readonly categoryId: string;
        readonly month: string | null;
        readonly amount: Money;
        /** FIN-03@PoC FR 8, AC31: a transfer's gain — income under its category. */
        readonly asIncome?: boolean;
      }[]
    | null;
}

/** One amount at the rate of its date in the report's currency (module fx-rates); null — «Курс недоступний». */
export interface CashflowConverted {
  readonly values: readonly (Money | null)[];
  readonly nearestRateCount: number;
  readonly unavailableCount: number;
}

export interface CashflowReads {
  /** The space's category tree, hidden and merged categories too (module categories). */
  categories(householdId: string): Promise<readonly CashflowCategory[]>;
  /** FR 12: the accounts of the budget. */
  accountIds(householdId: string): Promise<readonly string[]>;
  /** The shown transactions of the accounts from `from` to `to`, without transfers between own accounts (transactions). */
  transactions(
    householdId: string,
    accountIds: readonly string[],
    from: string,
    to: string,
  ): Promise<readonly CashflowTransaction[]>;
  /** The category of each unsplit transaction of `ids`; uncategorized ones are absent (categorization). */
  categoriesOf(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * FR 7, FR 8: the transactions that are a side of a proposed, not yet confirmed transfer (transfer-matching); `into` —
   * only of the pairs whose inflow is on one of these accounts.
   */
  pendingTransferSides(householdId: string, into?: ReadonlySet<string>): Promise<ReadonlySet<string>>;
  /** FR 12: each amount at the rate of its date, the nearest available one «приблизно» (fx-rates). */
  convert(
    amounts: readonly { readonly amount: Money; readonly date: string }[],
    currency: string,
  ): Promise<CashflowConverted>;
}

/** A side of a marked transfer between own accounts (transactions). */
export interface CashflowTransferSide {
  readonly id: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
}

/** A transaction of a loan's account (transactions): sides of a transfer too. */
export interface CashflowLoanOperation extends CashflowTransferSide {
  readonly source: "manual" | "imported";
  /** A side of a transfer between own accounts (FIN-01@PoC FR 26, #1215: never the bank's interest); absent — not one. */
  readonly transfer?: boolean;
  /** FR 12 (#656): the account the money came from when this is the inflow side of a transfer; null or absent — none. */
  readonly fromAccountId?: string | null;
}

/**
 * An active loan of the space (accounts) with the journal account of its wallet in its currency, the day its balance
 * was entered, and its dated rates (liabilities; `validFrom` null — since the registration; per cent, null — none).
 */
export interface CashflowLoan {
  readonly accountId: string;
  readonly currency: string;
  readonly ledgerAccountId: string;
  readonly openedOn: string;
  /** The date of the wallet's «Оновити залишок» adjustment in effect (FIN-12 FR 15): the journal holds the real debt. */
  readonly adjustedOn?: string | null;
  readonly rates: readonly { readonly validFrom: string | null; readonly annualRate: string | null }[];
}

/** Part b's reads (FR 5–7, FR 10). */
export interface CashflowFlowReads {
  /** FR 6: the space's brokerage (and pension) accounts. */
  investmentAccountIds(householdId: string): Promise<ReadonlySet<string>>;
  /** FR 5, FR 6: the marked transfers whose outflow is dated in the dates (transactions). */
  transfers(
    householdId: string,
    from: string,
    to: string,
  ): Promise<readonly { readonly outflow: CashflowTransferSide; readonly inflow: CashflowTransferSide }[]>;
  /** FR 5: the own accounts of goals, closed goals' too (goals). */
  goalAccounts(householdId: string): Promise<readonly GoalAccountSpan[]>;
  /** FR 5: the «Внести» marks in the dates, in each goal's currency (goals). */
  goalMarks(
    householdId: string,
    from: string,
    to: string,
  ): Promise<readonly { readonly goalId: string; readonly amount: Money; readonly date: string }[]>;
  /** FR 10: what of these transactions is spent from a goal, in the goal's currency (goals). */
  goalSpends(householdId: string, transactionIds: readonly string[]): Promise<ReadonlyMap<string, Money>>;
  /**
   * FR 7: the space's active loans (accounts); with `closed` the closed ones too — the report shows the past payments of a
   * loan closed later (#656).
   */
  loans(householdId: string, options?: { readonly closed?: boolean }): Promise<readonly CashflowLoan[]>;
  /** FR 7: the operations of the loans' accounts in the dates, oldest first (transactions). */
  loanOperations(
    householdId: string,
    accountIds: readonly string[],
    from: string,
    to: string,
  ): Promise<readonly CashflowLoanOperation[]>;
  /** FR 7: what the loan's wallet owes at the end of each date, in one read (ledger). */
  debtsAt(householdId: string, ledgerAccountId: string, dates: readonly string[]): Promise<readonly Money[]>;
}

export interface CashflowDeps {
  readonly reads: CashflowReads & CashflowFlowReads;
  /** The space's reporting currency (FR 12: the report's currency). */
  readonly currency: string;
  /** «Сьогодні» of the space, YYYY-MM-DD — `today(space)`, module household (ARC-03@PoC FR 7, П-27). */
  readonly today: (householdId: string) => Promise<string>;
}

export interface CashflowReport {
  readonly currency: string;
  readonly months: readonly MonthFigures[];
  readonly totals: PeriodTotals;
  /** FR 2, FR 4–7, FR 10: where each month's net flow went, and the period's. */
  readonly monthFlows: readonly Flows[];
  readonly periodFlows: Flows;
  /** Edge case 2: the loans whose payments in the period were not split for want of a rate («внести ставку»). */
  readonly loansWithoutRate: readonly string[];
  /**
   * FR 8, edge case 3: the operations awaiting their pair — a note: they count by their category until the pair is
   * confirmed (FR 7: not a debit to a «Кредит» account).
   */
  readonly unpairedTransfers: number;
  /** FR 12, edge case 4. */
  readonly nearestRateCount: number;
  readonly unavailableCount: number;
  /** «Немає транзакцій рахунків бюджету за цей період». */
  readonly empty: boolean;
}

const dayBefore = (date: string): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * FR 7 (BUD-02@poc FR 12, BUD-05@poc FR 10; owner decision 2026-12-28): the one rule «a debit proposed as a pair to a
 * «Кредит» account is not spending before the confirmation» — both sides of the proposed pairs whose inflow is on a
 * loan's account. No loans — the pair search, which is expensive, is not run.
 */
export async function loanPairSides(
  loanAccountIds: () => Promise<readonly string[]>,
  pendingSides: (into: ReadonlySet<string>) => Promise<ReadonlySet<string>>,
): Promise<ReadonlySet<string>> {
  const ids = await loanAccountIds();
  return ids.length === 0 ? new Set() : pendingSides(new Set(ids));
}

/** The amounts of one loan month (FR 7): the interest as spending, the principal as «Погашення боргу». */
export interface LoanAmounts {
  /** `pair` ties the interest of a payment to its principal: they are converted and kept or dropped together (#656). */
  readonly spending: { categoryId: string | null; amount: Money; date: string; pair?: string }[];
  readonly principal: { amount: Money; date: string; pair?: string }[];
  readonly withoutRate: Set<string>;
}

/** FR 7: the rate in effect on a date — the last period starting on or before it (FIN-12@PoC AC10). */
function rateOn(rates: CashflowLoan["rates"], date: string): string | null {
  let found: string | null = null;
  for (const r of rates) if (r.validFrom === null || r.validFrom <= date) found = r.annualRate;
  return found;
}

/** FR 7: one loan's months from its opening up to `to`, with the categories of its operations. */
interface LoanCalculation {
  readonly loan: CashflowLoan;
  readonly months: readonly LoanMonth[];
  readonly own: ReadonlyMap<string, string>;
  readonly interestCategory: CashflowCategory | null;
}

/**
 * FR 7, AC7, edge case 2 (FIN-01@PoC FR 26): each active loan's payments — inflows on its account in its currency, a
 * confirmed transfer or an operation entered or imported, not a side of a proposed pair still awaiting confirmation —
 * split into the interest and the principal month by month from the loan's opening to `to`, so the interest of earlier
 * months is in the debt (`loanMonths`). A month with the bank's own interest operation (imported: a debit on the loan's
 * account that is not a transfer's side, #1215, or an operation in «Відсотки за кредитами») is not calculated. Reads:
 * the loans with their rates, one read of the operations from the earliest of `from` and the loans' openings, and one
 * journal read per loan.
 */
async function calculateLoans(
  reads: CashflowFlowReads & Pick<CashflowReads, "categoriesOf">,
  householdId: string,
  from: string,
  to: string,
  pending: () => Promise<ReadonlySet<string>>,
  tree: () => Promise<ReadonlyMap<string, CashflowCategory>>,
  /**
   * The report and the budget's actuals (#1107): closed loans too, and the budget's accounts (a payment from any other is
   * outside the budget, FR 12). Absent — the debt (`carried*`): the active loans, every payment.
   */
  report: { readonly budget: ReadonlySet<string> | null } | null = null,
): Promise<LoanCalculation[]> {
  const loans = await reads.loans(householdId, report ? { closed: true } : undefined);
  if (loans.length === 0) return [];
  const since = loans.reduce((d, l) => (l.openedOn < d ? l.openedOn : d), from);
  const operations = await reads.loanOperations(
    householdId,
    loans.map((l) => l.accountId),
    since,
    to,
  );
  if (operations.length === 0) return [];
  const awaiting = await pending();
  const own = await reads.categoriesOf(
    householdId,
    operations.map((o) => o.id),
  );
  const categories = await tree();
  const interestCategory =
    [...categories.values()].find((c) => c.systemKey === "loan-interest" && c.state !== "retired") ?? null;
  const isInterest = (id: string | undefined) =>
    resolveMergedCategory(categories, id ?? null)?.systemKey === "loan-interest";
  const result: LoanCalculation[] = [];
  for (const loan of loans) {
    const ops: LoanOperation[] = operations
      .filter((o) => o.accountId === loan.accountId && o.amount.currency === loan.currency && o.date <= to)
      .map((o) => {
        // #1215 (Рішення власника 2026-12-05: схвалено а)): the bank's interest row of a statement replaces the month's
        // calculated interest — a debit imported on the «Кредит» account, whatever its category, that is not a side of a
        // transfer or of a proposed pair; an imported operation in «Відсотки за кредитами» as before.
        const bankDebit =
          o.amount.isNegative() && o.transfer !== true && o.fromAccountId == null && !awaiting.has(o.id);
        const bankInterest = o.source === "imported" && (bankDebit || isInterest(own.get(o.id)));
        return {
          id: o.id,
          date: o.date,
          amount: o.amount,
          bankInterest,
          payment: !bankInterest && !o.amount.isNegative() && !o.amount.isZero() && !awaiting.has(o.id),
          outsideBudget:
            report?.budget != null && o.fromAccountId != null && !report.budget.has(o.fromAccountId),
        };
      });
    if (ops.length === 0) continue;
    const rate = (date: string) => rateOn(loan.rates, date);
    const dates = loanDebtDates(ops, rate);
    const debts = await reads.debtsAt(householdId, loan.ledgerAccountId, dates.map(dayBefore));
    const journal = new Map(dates.map((d, k) => [d, debts[k]!] as const));
    result.push({
      loan,
      months: loanMonths(ops, rate, journal, loan.adjustedOn ?? null),
      own,
      interestCategory,
    });
  }
  return result;
}

/**
 * FR 7, AC7, edge case 2: the period's loan months (`calculateLoans`): the interest as spending in «Відсотки за
 * кредитами» (a month with the bank's own interest operation: that operation is the month's interest spending and every
 * payment lowers the debt), the principal as «Погашення боргу».
 */
export async function loanAmounts(
  reads: CashflowFlowReads & Pick<CashflowReads, "categoriesOf">,
  householdId: string,
  from: string,
  to: string,
  pending: () => Promise<ReadonlySet<string>>,
  categories: ReadonlyMap<string, CashflowCategory>,
  /** The budget's accounts; absent — every payment counts as the budget's. */
  budget: ReadonlySet<string> | null = null,
): Promise<LoanAmounts> {
  const result: LoanAmounts = { spending: [], principal: [], withoutRate: new Set() };
  const inPeriod = (date: string) => date >= from && date <= to;
  for (const { loan, months, own, interestCategory } of await calculateLoans(
    reads,
    householdId,
    from,
    to,
    pending,
    async () => categories,
    { budget },
  )) {
    for (const m of months) {
      if (!inPeriod(`${m.month}-01`)) continue;
      // #1215: a loan account switched into the budget has its rows among the report's transactions already — its bank
      // interest rows are not added a second time.
      if (budget === null || !budget.has(loan.accountId))
        for (const o of m.bankInterest)
          result.spending.push({ categoryId: own.get(o.id) ?? null, amount: o.amount, date: o.date });
      if (m.withoutRate) result.withoutRate.add(loan.accountId);
      for (const split of m.splits) {
        // FR 4, FR 12 (#656): a payment from an account outside the budget is not the budget's money — it neither adds
        // interest to the spending nor lowers «Залишилось на рахунках» (it still lowered the debt in the calculation).
        if (split.outsideBudget) continue;
        const pair = `${loan.accountId}:${split.date}:${result.principal.length}`;
        if (!split.interest.isZero())
          result.spending.push({
            categoryId: interestCategory?.id ?? null,
            amount: split.interest.negated(),
            date: split.date,
            pair,
          });
        result.principal.push({ amount: split.principal, date: split.date, pair });
      }
    }
  }
  return result;
}

/**
 * FIN-01@PoC FR 26, AC 19–21: the interest calculated on each active loan's payments up to `today` that the journal
 * does not hold, by the journal account of the loan's wallet (only loans with some; positive — owed). The journal
 * lowers the debt by the whole payment, so the loan's debt is the journal's plus this: the unpaid interest is added to
 * the debt and the paid one taken out of the payment. A month with the bank's own interest operation has none — when
 * that operation is imported later, the month's calculated interest is gone on the next read and the whole payment
 * lowers the debt. Interest of payments on or before the wallet's «Оновити залишок» is in that adjustment already.
 * Read only: nothing is stored, so a repeated read or a late bank operation cannot apply a change twice.
 */
export async function carriedLoanInterest(
  reads: CashflowFlowReads & Pick<CashflowReads, "categoriesOf" | "categories" | "pendingTransferSides">,
  householdId: string,
  today: string,
): Promise<ReadonlyMap<string, Money>> {
  return (await carriedLoanInterestAt(reads, householdId, [today]))[0]!;
}

/**
 * FIN-01@PoC FR 26 (BUD-19 FR 1, FR 7): `carriedLoanInterest` at each of `dates` (none after today), from one
 * calculation. On a date before the wallet's «Оновити залишок» the journal does not hold that adjustment yet, so every
 * calculated interest up to the date is carried; on or after it, only the interest of payments after it.
 */
export async function carriedLoanInterestAt(
  reads: CashflowFlowReads & Pick<CashflowReads, "categoriesOf" | "categories" | "pendingTransferSides">,
  householdId: string,
  dates: readonly string[],
): Promise<ReadonlyMap<string, Money>[]> {
  if (dates.length === 0) return [];
  const sorted = [...dates].sort();
  const calculations = await calculateLoans(
    reads,
    householdId,
    sorted[0]!,
    sorted[sorted.length - 1]!,
    () => reads.pendingTransferSides(householdId),
    // The category tree only when some loan has operations.
    async () => new Map((await reads.categories(householdId)).map((c) => [c.id, c])),
  );
  return dates.map((date) => {
    const carried = new Map<string, Money>();
    for (const { loan, months } of calculations) {
      const adjusted = loan.adjustedOn ?? null;
      const anchor = adjusted !== null && adjusted <= date ? adjusted : null;
      let sum: Money | null = null;
      for (const m of months)
        for (const split of m.splits)
          if (!split.interest.isZero() && split.date <= date && (anchor === null || split.date > anchor))
            sum = sum === null ? split.interest : sum.plus(split.interest);
      if (sum !== null && !sum.isZero()) carried.set(loan.ledgerAccountId, sum);
    }
    return carried;
  });
}

/** FIN-01@PoC FR 26 (BUD-02 FR 9): one loan interest amount of the dates, as spending (negative). */
export interface LoanSpending {
  /** The loan's account (module accounts). */
  readonly accountId: string;
  /** «Відсотки за кредитами» for a calculated one; the operation's own category for the bank's. */
  readonly categoryId: string | null;
  readonly amount: Money;
  readonly date: string;
  /** True — calculated from a payment; false — the bank's own interest operation on the loan's account. */
  readonly calculated: boolean;
}

/**
 * FIN-01@PoC FR 26 for the budget's actuals (lead decision 2026-11-30): the interest of the loans' payments dated `from`
 * to `to` — the calculated interest (in «Відсотки за кредитами») and, in a month with it, the bank's own interest
 * operation instead — as `loanAmounts` gives «Грошовий потік», each with its loan account and date. #1107: the same
 * payments as the report (BUD-08@PoC FR 7, FR 12) — the closed loans' past ones too, and none from an account outside
 * the budget (it still lowered the debt, so it stays the month's first payment) — so the budget's actual of the month
 * equals the report's.
 */
export async function loanSpending(
  reads: CashflowFlowReads &
    Pick<CashflowReads, "accountIds" | "categoriesOf" | "categories" | "pendingTransferSides">,
  householdId: string,
  from: string,
  to: string,
  /** BUD-03@PoC FR 5: the bank's rows of budget loans too — to know the interest the budget's spending has. */
  options?: { readonly budgetBankRows?: boolean },
): Promise<LoanSpending[]> {
  const result: LoanSpending[] = [];
  const inDates = (date: string) => date >= from && date <= to;
  const budget = new Set(await reads.accountIds(householdId));
  for (const { loan, months, own, interestCategory } of await calculateLoans(
    reads,
    householdId,
    from,
    to,
    () => reads.pendingTransferSides(householdId),
    async () => new Map((await reads.categories(householdId)).map((c) => [c.id, c])),
    { budget },
  ))
    for (const m of months) {
      // #1215: a loan account in the budget has its bank rows among the budget's own transactions already.
      for (const o of m.bankInterest)
        if (inDates(o.date) && (options?.budgetBankRows === true || !budget.has(loan.accountId)))
          result.push({
            accountId: loan.accountId,
            categoryId: own.get(o.id) ?? null,
            amount: o.amount,
            date: o.date,
            calculated: false,
          });
      for (const split of m.splits)
        if (!split.outsideBudget && !split.interest.isZero() && inDates(split.date))
          result.push({
            accountId: loan.accountId,
            categoryId: interestCategory?.id ?? null,
            amount: split.interest.negated(),
            date: split.date,
            calculated: true,
          });
    }
  return result;
}

const lastDay = (m: Month): string => {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, "0")}`;
};

export async function cashflowReport(
  deps: CashflowDeps,
  householdId: string,
  months: readonly Month[],
): Promise<CashflowReport> {
  const { currency } = deps;
  // The loans with their terms and journal reads are read once: for the pairs (below) and for the split.
  let allLoans: Promise<readonly CashflowLoan[]> | null = null;
  const reads: CashflowDeps["reads"] = {
    ...deps.reads,
    loans: (h, options) =>
      options?.closed ? (allLoans ??= deps.reads.loans(h, options)) : deps.reads.loans(h, options),
  };
  const from = `${months[0]!}-01`;
  const to = lastDay(months[months.length - 1]!);
  const accountIds = await reads.accountIds(householdId);
  // FR 13: a transaction counts on its date of payment only — a share «На кілька місяців» of another date is not here.
  const rows = (await reads.transactions(householdId, accountIds, from, to)).filter(
    (r) => r.date >= from && r.date <= to,
  );
  let pendingSides: Promise<ReadonlySet<string>> | null = null;
  const pending = () => (pendingSides ??= reads.pendingTransferSides(householdId));
  const awaiting = rows.length === 0 ? new Set<string>() : await pending();
  const unpaired = rows.filter((r) => awaiting.has(r.id));
  // FR 8: a side of a proposed pair counts by its category, as in the budget, until the pair is confirmed. FR 7: not a
  // pair into a «Кредит» account — that debit is not spending before the confirmation either.
  const toLoans =
    unpaired.length === 0
      ? new Set<string>()
      : await loanPairSides(
          async () => (await reads.loans(householdId, { closed: true })).map((l) => l.accountId),
          (into) => reads.pendingTransferSides(householdId, into),
        );
  const counted = rows.filter((r) => !toLoans.has(r.id));
  const own = await reads.categoriesOf(
    householdId,
    counted.filter((r) => r.parts === null).map((r) => r.id),
  );
  const lines: {
    categoryId: string | null;
    amount: Money;
    date: string;
    asIncome?: boolean;
    pair?: string;
  }[] = [];
  for (const r of counted) {
    if (r.parts === null) lines.push({ categoryId: own.get(r.id) ?? null, amount: r.amount, date: r.date });
    else if (r.parts.some((p) => p.month !== null))
      // FR 13: split over months — one record, the whole amount in the month of payment, in its one category.
      lines.push({ categoryId: r.parts[0]?.categoryId ?? null, amount: r.amount, date: r.date });
    // FR 13: split by categories — counted by its parts.
    else
      for (const p of r.parts)
        lines.push({
          categoryId: p.categoryId,
          amount: p.amount,
          date: r.date,
          ...(p.asIncome === true ? { asIncome: true } : {}),
        });
  }
  const categories = new Map((await reads.categories(householdId)).map((c) => [c.id, c]));

  // FR 7: the interest of loan payments is spending; their principal is «Погашення боргу».
  const loans = await loanAmounts(reads, householdId, from, to, pending, categories, new Set(accountIds));
  lines.push(...loans.spending);
  const flows: {
    kind: FlowLine["kind"];
    goalId: string | null;
    amount: Money;
    date: string;
    pair?: string;
  }[] = loans.principal.map((p) => ({
    kind: "debt",
    goalId: null,
    amount: p.amount,
    date: p.date,
    ...(p.pair ? { pair: p.pair } : {}),
  }));
  // FR 5, FR 6: transfers out of a budget account into a goal's own account or a brokerage one, and back.
  const transfers = await reads.transfers(householdId, from, to);
  if (transfers.length > 0) {
    const budget = new Set(accountIds);
    const investment = await reads.investmentAccountIds(householdId);
    const goalAccounts = await reads.goalAccounts(householdId);
    for (const t of transfers) {
      const flow = transferFlow(
        { fromAccountId: t.outflow.accountId, toAccountId: t.inflow.accountId, date: t.outflow.date },
        budget,
        investment,
        goalAccounts,
      );
      if (flow)
        flows.push({
          kind: flow.kind,
          goalId: flow.kind === "goal" ? flow.goalId : null,
          // A contribution is what left the budget account; a withdrawal what came back to it. In one currency the
          // transfer's fee is already spending in «Комісії банку» (FIN-03@PoC FR 8, on the debit's account), so
          // the contribution is what reached the other account: the fee is not taken a second time (FR 4).
          amount:
            flow.kind === "withdrawal" || t.inflow.amount.currency === t.outflow.amount.currency
              ? t.inflow.amount
              : t.outflow.amount.negated(),
          date: flow.kind === "withdrawal" ? t.inflow.date : t.outflow.date,
        });
    }
  }
  // FR 5: the «Внести» marks of envelopes and mark-only goals.
  for (const m of await reads.goalMarks(householdId, from, to))
    flows.push({ kind: "goal", goalId: m.goalId, amount: m.amount, date: m.date });
  // FR 10, AC2: the counted spending paid from goals — the layer «з цілей».
  if (counted.length > 0) {
    const spent = await reads.goalSpends(
      householdId,
      counted.map((r) => r.id),
    );
    for (const r of counted) {
      const amount = spent.get(r.id);
      if (amount) flows.push({ kind: "from-goals", goalId: null, amount, date: r.date });
    }
  }

  const converted = await reads.convert(
    [...lines, ...flows].map((l) => ({ amount: l.amount, date: l.date })),
    currency,
  );
  // #656: the interest and the principal of one payment stand or fall together — at the 15-digit cap or without a rate
  // one of them can drop out; keeping the other would split a payment that is not there. Both go, both are counted.
  const values = [...converted.values];
  const all = [...lines, ...flows];
  const lost = new Set(all.flatMap((l, i) => (l.pair !== undefined && values[i] === null ? [l.pair] : [])));
  let unavailableCount = converted.unavailableCount;
  all.forEach((l, i) => {
    if (l.pair !== undefined && lost.has(l.pair) && values[i] !== null) {
      values[i] = null;
      unavailableCount += 1;
    }
  });
  const inCurrency: CountedLine[] = [];
  lines.forEach((l, i) => {
    const value = values[i];
    if (value)
      inCurrency.push({
        month: l.date.slice(0, 7),
        categoryId: l.categoryId,
        amount: value,
        ...(l.asIncome === true ? { asIncome: true } : {}),
      });
  });
  const flowLines: FlowLine[] = [];
  // FR 4, edge case 4 (#656): a flow with no rate is left out, so each month says how many, not only the whole period.
  const unavailableFlowCount = new Map<Month, number>();
  flows.forEach((f, i) => {
    const value = values[lines.length + i];
    const month = f.date.slice(0, 7);
    if (value) flowLines.push({ month, kind: f.kind, goalId: f.goalId, amount: value });
    else unavailableFlowCount.set(month, (unavailableFlowCount.get(month) ?? 0) + 1);
  });
  const figures = monthFigures(months, inCurrency, categories, currency);
  const totals = periodTotals(figures, currency);
  return {
    currency,
    months: figures,
    totals,
    monthFlows: monthFlows(figures, flowLines, currency, unavailableFlowCount),
    periodFlows: periodFlows(totals, months, flowLines, currency, unavailableFlowCount),
    loansWithoutRate: [...loans.withoutRate],
    unpairedTransfers: unpaired.length,
    nearestRateCount: converted.nearestRateCount,
    unavailableCount,
    // Row 134 (#656): nothing to show only when there are no budget-account transactions and no flows either.
    empty: rows.length === 0 && lines.length === 0 && flows.length === 0,
  };
}
