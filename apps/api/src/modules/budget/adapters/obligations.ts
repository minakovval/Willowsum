import { AmountOutOfRangeError, Money } from "@willowsum/domain-kernel";
import type { CreditAccount, CreditAccounts, LoanInterest } from "../../accounts/index.ts";
import type { FxReporting } from "../../fx-rates/index.ts";
import type { Liabilities } from "../../liabilities/index.ts";
import type { RecurringMonth } from "../../recurring/index.ts";
import type { AccountPayments } from "../../transactions/index.ts";
import type { BudgetObligations } from "../application/index.ts";
import { periodDays, type PeriodObligations } from "../domain/index.ts";
import { BUDGET_MAX_INTEGER_DIGITS, overBudgetCap as tooBig } from "./money-range.ts";

/** The most integer digits one amount of the port may have — as `parseBudgetAmount` takes a limit (#567). */
export const OBLIGATION_MAX_INTEGER_DIGITS = BUDGET_MAX_INTEGER_DIGITS;

/**
 * The port `BudgetObligations` over modules recurring, accounts, liabilities and transactions (#567; BUD-02@PoC FR 3,
 * FR 15, FR 16, FR 19; BUD-03@PoC FR 5):
 * - `recurring` — every expense charge of the month of an active payment (recurring's `RecurringMonth`), from `from` on
 *   for a proportional first period; `paid` — «Сплачено», «Сплачено із запізненням» or «Пропущено» (only «Очікується»
 *   and «Прострочено» are still owed, BUD-03 FR 5);
 * - `debtMinimums` — the monthly payment of each active «Кредит» account with one (liabilities; a loan without it —
 *   «Додайте ставку і платіж» — adds nothing), once a month; `paid` — the account got a payment in the month
 *   (transactions). A loan's payment is here only, never in `recurring` (recurring refuses a loan account), so
 *   «Розподіл» takes it once as a minimum payment and D adds it once while unpaid (lead decision, #567). With `debts`
 *   (#588 item 3) a loan not paid in the month whose debt is repaid adds nothing, and its payment is never more than
 *   the debt left (`loanDue`); one paid in the month keeps its payment;
 * - `incomeExpected` — the income charges of the month still to come (BUD-03@PoC FR 3), from `from` on as well; null —
 *   one has no rate (only «Можна витратити» needs it, so the rest of the month's figures stay).
 * Every amount in `currency` at today's rate (BUD-03 «Суми в інших валютах — за поточним курсом»; the nearest one —
 * `approximate`). Null — some amount has no rate at all, or one is over 15 integer digits: no figure beats a wrong one,
 * and no sum overflows the money type.
 */
export function createBudgetObligations(ports: {
  readonly recurring: RecurringMonth;
  readonly credit: Pick<CreditAccounts, "list">;
  readonly liabilities: Pick<Liabilities, "forAccount">;
  readonly payments: AccountPayments;
  readonly fx: Pick<FxReporting, "total">;
  /**
   * #588 item 3: the loans' debt — the journal balance of each wallet (ledger) plus the calculated interest not in the
   * journal (FIN-01@PoC FR 26; cashflow's `createLoanInterest`), on the space's today or the period's last day if that
   * is earlier. Left out (a test's port) — every monthly payment in full, as before.
   */
  readonly debts?: {
    /** The journal balance of a ledger account on a date (main.ts wires ledger's `balanceAt`; budget does not import ledger). */
    readonly ledger: {
      balanceAt(householdId: string, accountId: string, date: string): Promise<Money>;
    };
    readonly interest?: Pick<LoanInterest, "carriedAt">;
  };
}): BudgetObligations {
  /**
   * The debt left on each wallet of the loans on `date` (positive — owed), by journal account; `added` — the interest
   * calculated after `before`, which the debt holds.
   */
  async function debtsOn(
    householdId: string,
    accounts: readonly CreditAccount[],
    date: string,
    /** Null — no loan is held: `added` is not needed. */
    before: string | null,
  ): Promise<{ debts: ReadonlyMap<string, Money>; added: ReadonlyMap<string, Money> }> {
    const debts = new Map<string, Money>();
    const added = new Map<string, Money>();
    if (!ports.debts || accounts.length === 0) return { debts, added };
    const { ledger, interest } = ports.debts;
    const [carried = new Map<string, Money>(), earlier = new Map<string, Money>()] = interest
      ? await interest.carriedAt(householdId, before === null ? [date] : [date, before])
      : [];
    for (const wallet of accounts.flatMap((a) => a.subaccounts)) {
      const journal = await ledger.balanceAt(householdId, wallet.ledgerAccountId, date);
      const owed = carried.get(wallet.ledgerAccountId);
      debts.set(
        wallet.ledgerAccountId,
        owed && owed.currency === journal.currency ? journal.plus(owed) : journal,
      );
      if (before === null || !owed || owed.currency !== journal.currency) continue;
      const old = earlier.get(wallet.ledgerAccountId);
      const month = old && old.currency === owed.currency ? owed.minus(old) : owed;
      if (!month.isNegative()) added.set(wallet.ledgerAccountId, month);
    }
    return { debts, added };
  }

  /**
   * BUD-03@PoC FR 5 (owner decision 2026-12-28): what a paid loan's month holds back — the monthly payment, never more
   * than the debt before the month's payments (the debt now and what came into the account, less the month's calculated
   * interest). Null — nothing was owed.
   */
  function heldFor(
    account: CreditAccount,
    payment: Money,
    { debts, added }: Awaited<ReturnType<typeof debtsOn>>,
    received: readonly Money[],
  ): Money | null {
    const before = new Map<string, Money>();
    for (const w of account.subaccounts) {
      let owed = debts.get(w.ledgerAccountId);
      if (!owed) continue;
      for (const r of received) if (r.currency === owed.currency) owed = owed.plus(r);
      const interest = added.get(w.ledgerAccountId);
      before.set(w.ledgerAccountId, interest ? owed.minus(interest) : owed);
    }
    return loanDue(account, payment, before);
  }

  /**
   * The incomes' sum in `currency` at today's rate; null — one without a rate or out of range (their own figure only).
   * `approximate` — one at the nearest rate (BUD-03@PoC EC4, «приблизно»).
   */
  async function incomeSum(
    amounts: readonly Money[],
    currency: string,
    today: string,
  ): Promise<{ sum: Money; approximate: boolean } | null> {
    const zero = Money.zero(currency);
    if (amounts.length === 0) return { sum: zero, approximate: false };
    if (amounts.some(tooBig)) return null;
    try {
      const reported = await ports.fx.total(
        amounts.map((amount) => ({ amount, date: null })),
        currency,
        { today },
      );
      let total = zero;
      let approximate = false;
      for (const item of reported.items) {
        if (item.kind === "rate-unavailable" || tooBig(item.value)) return null;
        total = total.plus(item.value);
        // Nothing at any rate is still nothing: a zero amount is exact (as plan-sources' `convert`, #651).
        if (item.kind === "converted" && item.conversion.approximate && !item.value.isZero())
          approximate = true;
      }
      return tooBig(total) ? null : { sum: total, approximate };
    } catch (error) {
      if (error instanceof AmountOutOfRangeError) return null;
      throw error;
    }
  }
  return {
    async month(householdId, period, currency, from, today) {
      const days = periodDays(period);
      const month = (await ports.recurring.chargesIn(householdId, period)).filter(
        (c) => from === undefined || c.dueOn >= from,
      );
      const charges = month.filter((c) => c.type === "expense");
      // BUD-03@PoC FR 3, BUD-07@PoC FR 15: the regular incomes still expected in the period — «Очікується» only; one
      // «Дохід не надійшов» (an overdue income) or «Пропущено» is not counted (BUD-07 AC12).
      const incomes = month.filter((c) => c.type === "income" && c.status === "expected");
      const withPayment: { account: CreditAccount; payment: Money }[] = [];
      for (const a of await ports.credit.list(householdId)) {
        if (a.kind !== "loan") continue;
        const terms = await ports.liabilities.forAccount(householdId, a.accountId);
        if (terms?.monthlyPayment) withPayment.push({ account: a, payment: terms.monthlyPayment });
      }
      const paid =
        withPayment.length === 0
          ? new Set<string>()
          : await ports.payments.paidIn(
              householdId,
              withPayment.map((l) => l.account.accountId),
              days.from,
              days.to,
            );
      // FR 5: a payment made before the budget started (`from`) holds nothing.
      const since = from !== undefined && from > days.from ? from : days.from;
      const paidBefore =
        since === days.from || paid.size === 0
          ? new Set<string>()
          : await ports.payments.paidIn(
              householdId,
              [...paid],
              days.from,
              new Date(Date.parse(`${since}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10),
            );
      // The month's payment is its first one: made before the start — nothing is held, whatever follows it.
      const paidSince = new Set([...paid].filter((id) => !paidBefore.has(id)));
      // #588 item 3: a loan already paid in the month keeps its minimum («Розподіл» sums every minimum, paid or not);
      // an unpaid one reads its debt — repaid adds nothing, the debt left below the payment is the last payment.
      const read = withPayment.filter(
        (l) => !paid.has(l.account.accountId) || paidSince.has(l.account.accountId),
      );
      const date = today < days.to ? today : days.to;
      const dayBefore = new Date(Date.parse(`${days.from}T00:00:00Z`) - 86_400_000)
        .toISOString()
        .slice(0, 10);
      const loans: { accountId: string; amount: Money; held: Money | null }[] = [];
      try {
        const state = await debtsOn(
          householdId,
          read.map((l) => l.account),
          date,
          paidSince.size === 0 ? null : date < dayBefore ? date : dayBefore,
        );
        const received =
          !ports.debts || paidSince.size === 0
            ? new Map<string, readonly Money[]>()
            : await ports.payments.totalsIn(householdId, [...paidSince], days.from, date);
        for (const { account, payment } of withPayment) {
          const id = account.accountId;
          const amount = paid.has(id) ? payment : loanDue(account, payment, state.debts);
          const held = paidSince.has(id) ? heldFor(account, payment, state, received.get(id) ?? []) : null;
          if (amount !== null) loans.push({ accountId: id, amount, held });
        }
      } catch (error) {
        // A debt or a month's inflows beyond the money type: no figure, never a 500 (#567).
        if (error instanceof AmountOutOfRangeError) return null;
        throw error;
      }
      // The cap before any sum or conversion: the rates' reader adds the amounts up itself (#567).
      const amounts = [
        ...charges.map((c) => c.expected),
        ...loans.map((l) => l.amount),
        ...loans.flatMap((l) => (l.held ? [l.held] : [])),
      ];
      if (amounts.some(tooBig)) return null;
      let reported: Awaited<ReturnType<typeof ports.fx.total>>;
      try {
        reported = await ports.fx.total(
          amounts.map((amount) => ({ amount, date: null })),
          currency,
          { today },
        );
      } catch (error) {
        // Many capped amounts at a big rate can still leave the money type: no figure, never a 500.
        if (error instanceof AmountOutOfRangeError) return null;
        throw error;
      }
      const values: Money[] = [];
      for (const item of reported.items) {
        if (item.kind === "rate-unavailable" || tooBig(item.value)) return null;
        values.push(item.value);
      }
      // The held amounts follow the charges and the minimums in `values`, in the loans' order.
      let next = charges.length + loans.length;
      const result: PeriodObligations = {
        recurring: charges.map((c, i) => ({
          categoryId: c.categoryId,
          amount: values[i]!,
          paid: c.status !== "expected" && c.status !== "overdue",
          paymentId: c.paymentId,
          dueOn: c.dueOn,
          overdueDays: c.status === "overdue" ? c.overdueDays : null,
        })),
        debtMinimums: loans.map((l, i) => ({
          accountId: l.accountId,
          amount: values[charges.length + i]!,
          paid: paid.has(l.accountId),
          ...(l.held ? { held: values[next++]! } : {}),
        })),
        approximate: reported.approximate,
      };
      const income = await incomeSum(
        incomes.map((c) => c.expected),
        currency,
        today,
      );
      return {
        ...result,
        incomeExpected: income?.sum ?? null,
        incomeApproximate: income?.approximate ?? false,
      };
    },
  };
}

/**
 * #588 item 3 (BUD-03@PoC FR 5, business rule «рахунок типу «Кредит» дає лише свій щомісячний платіж …, а не залишок
 * боргу»): the payment a loan's month owes. Null — the loan is repaid: every wallet's debt is 0 or less (an overpaid one
 * too). The debt left, when it is less than the payment and all of it is in the payment's currency, is the last payment.
 * Without debts (no wallet read) — the payment in full.
 */
export function loanDue(
  account: Pick<CreditAccount, "subaccounts">,
  payment: Money,
  debts: ReadonlyMap<string, Money>,
): Money | null {
  const owed = account.subaccounts
    .map((w) => debts.get(w.ledgerAccountId))
    .filter((d): d is Money => d !== undefined);
  if (owed.length === 0 || owed.length < account.subaccounts.length) return payment;
  const left = owed.filter((d) => !d.isNegative() && !d.isZero());
  if (left.length === 0) return null;
  const only = left.length === 1 ? left[0]! : null;
  return only && only.currency === payment.currency && only.compare(payment) < 0 ? only : payment;
}
