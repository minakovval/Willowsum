import { Decimal, isCalendarDate, type Money } from "@willowsum/domain-kernel";
import { parseTypedAmount } from "./liabilities.ts";

/**
 * A credit card's utilisation and statement (FIN-14@accounts FR 3, FR 6, FR 9; business rules). Pure rules, no I/O.
 */

/**
 * Debt / limit as a whole percent (half up). Null without a limit or with a limit of 0 (nothing to divide by); 0 for an
 * overpaid card (FR 9). Both amounts are in one currency; more than 100 % is possible.
 */
export function utilisationPercent(debt: Money, limit: Money | null): number | null {
  if (limit === null || limit.isZero()) return null;
  if (debt.isNegative()) return 0;
  const whole = new Decimal(debt.amount).times(100).dividedBy(limit.amount);
  return Number(whole.toFixed(0, Decimal.ROUND_HALF_UP));
}

/** The statement of a card as the user typed it from the bank. */
export interface CardStatement {
  readonly statementDate: string;
  readonly dueDate: string;
  /** «Баланс виписки»: what was owed on the statement date. */
  readonly balance: Money;
  readonly minimumPayment: Money;
}

export interface CardStatementInput {
  readonly statementDate: string;
  readonly dueDate: string;
  readonly balance: { readonly amount: string; readonly currency: string };
  readonly minimumPayment: { readonly amount: string; readonly currency: string };
}

export interface StatementIssue {
  readonly field: "statementDate" | "dueDate" | "balance" | "minimumPayment";
  readonly issue: "invalid" | "currency_mismatch" | "in_future" | "before_statement" | "above_balance";
}

/** `card.currency` — the card's; `today` — the space's «сьогодні» (YYYY-MM-DD). */
export function checkStatement(
  input: CardStatementInput,
  card: { readonly currency: string; readonly today: string; readonly earliest: string },
): { readonly statement: CardStatement } | { readonly issues: readonly StatementIssue[] } {
  const issues: StatementIssue[] = [];
  const dated = isCalendarDate(input.statementDate) && input.statementDate >= card.earliest;
  if (!dated) issues.push({ field: "statementDate", issue: "invalid" });
  else if (input.statementDate > card.today) issues.push({ field: "statementDate", issue: "in_future" });
  if (!isCalendarDate(input.dueDate)) issues.push({ field: "dueDate", issue: "invalid" });
  else if (dated && input.dueDate < input.statementDate)
    issues.push({ field: "dueDate", issue: "before_statement" });
  const amount = (field: "balance" | "minimumPayment"): Money | null => {
    if (input[field].currency !== card.currency) {
      issues.push({ field, issue: "currency_mismatch" });
      return null;
    }
    const value = parseTypedAmount(input[field].amount, card.currency);
    if (value === null) issues.push({ field, issue: "invalid" });
    return value;
  };
  const balance = amount("balance");
  const minimumPayment = amount("minimumPayment");
  if (balance && minimumPayment && minimumPayment.compare(balance) > 0)
    issues.push({ field: "minimumPayment", issue: "above_balance" });
  if (issues.length > 0 || !balance || !minimumPayment) return { issues };
  return {
    statement: { statementDate: input.statementDate, dueDate: input.dueDate, balance, minimumPayment },
  };
}

export const STATEMENT_STATES = ["unpaid", "partly-paid", "paid"] as const;
export type StatementState = (typeof STATEMENT_STATES)[number];

/**
 * «Не сплачено», «Сплачено частково», «Сплачено» and «Покрито» of the minimum payment (FR 3) between the statement date
 * and the due date. `paid` is everything credited to the card (refunds and cashback too): it lowers what is left of the
 * statement. `payments` is only the money the user paid: it alone covers the minimum, so the statement is «Сплачено»
 * only with both. A statement with nothing owed is paid.
 */
export function statementStatus(
  statement: CardStatement,
  paid: Money,
  payments: Money,
): { readonly state: StatementState; readonly minimumCovered: boolean } {
  const minimumCovered = payments.compare(statement.minimumPayment) >= 0;
  const state =
    paid.compare(statement.balance) >= 0 && minimumCovered
      ? "paid"
      : paid.isZero()
        ? "unpaid"
        : ("partly-paid" as const);
  return { state, minimumCovered };
}
