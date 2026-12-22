import {
  currencyInfo,
  Decimal,
  isCalendarDate,
  isCurrencyCode,
  Money,
  type ExchangeRate,
} from "@willowsum/domain-kernel";

/**
 * The matching rules of a receipt with a transaction (BUD-15@import FR 3, FR 12; FLW-42@import FR 4), pure. All amounts
 * are Decimal; nothing is rounded, so a value exactly on a bound is inside it.
 */

/** «дата ± 3 дні», both ends included. */
export const DATE_WINDOW_DAYS = 3;
/** «сума чека може бути меншою за транзакцію на чайові до 25 %» — 25 % of the receipt's amount. */
export const TIP_PERCENT = 25;
/** «за курсом дати транзакції з допуском 3 %» — 3 % of the converted receipt. */
export const FX_TOLERANCE_PERCENT = 3;
export const MERCHANT_MAX = 200;

export interface ReceiptFacts {
  /** The amount paid by the receipt, above zero, in the receipt's currency. */
  readonly total: Money;
  readonly purchasedOn: string;
  /** A restaurant's receipt, as the user marked it: the transaction may include a tip. */
  readonly restaurant: boolean;
}

export interface NewReceipt extends ReceiptFacts {
  readonly merchant: string;
}

export interface TransactionFacts {
  /** Signed: an expense is below zero. */
  readonly amount: Money;
  readonly date: string;
}

function shiftDays(date: string, days: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** The dates a transaction of a receipt may have, and the receipts of a transaction of `date`. */
export function datesOfWindow(date: string): { from: string; to: string } {
  return { from: shiftDays(date, -DATE_WINDOW_DAYS), to: shiftDays(date, DATE_WINDOW_DAYS) };
}

/**
 * Whether the transaction can be the payment of the receipt. `rate`: the official rate of the transaction's date from the
 * receipt's currency into the transaction's one — read only when they differ; without it they never match.
 */
export function matches(receipt: ReceiptFacts, txn: TransactionFacts, rate: ExchangeRate | null): boolean {
  if (!txn.amount.amount.isNegative() || txn.amount.amount.isZero()) return false;
  const window = datesOfWindow(receipt.purchasedOn);
  if (txn.date < window.from || txn.date > window.to) return false;
  const spent = txn.amount.amount.negated();
  const total = receipt.total.amount;
  if (receipt.total.currency === txn.amount.currency) {
    if (spent.equals(total)) return true;
    return receipt.restaurant && spent.gt(total) && spent.times(100).lte(total.times(100 + TIP_PERCENT));
  }
  if (rate === null || rate.base !== receipt.total.currency || rate.quote !== txn.amount.currency)
    return false;
  const converted = total.times(rate.rate);
  return spent.minus(converted).abs().times(100).lte(converted.times(FX_TOLERANCE_PERCENT));
}

export interface ReceiptInput {
  readonly amount: string;
  readonly currency: string;
  readonly date: string;
  readonly merchant: string;
  readonly restaurant?: boolean;
}

export type CheckedReceipt =
  | { readonly kind: "ok"; readonly receipt: NewReceipt }
  | {
      readonly kind: "invalid";
      readonly field: "amount" | "currency" | "date" | "merchant";
      readonly issue: string;
    };

const AMOUNT_RE = /^\d+(\.\d+)?$/;
const EARLIEST_DATE = "1900-01-01";

/** The fields a user enters by hand; `today` — a receipt is not dated later than the day after it. */
export function checkReceipt(input: ReceiptInput, today: string): CheckedReceipt {
  const invalid = (
    field: "amount" | "currency" | "date" | "merchant",
    issue = "invalid",
  ): CheckedReceipt => ({
    kind: "invalid",
    field,
    issue,
  });
  if (!isCurrencyCode(input.currency)) return invalid("currency");
  if (!AMOUNT_RE.test(input.amount)) return invalid("amount");
  const amount = new Decimal(input.amount);
  if (amount.decimalPlaces() > currencyInfo(input.currency).minorUnits) return invalid("amount");
  if (amount.isZero()) return invalid("amount", "zero");
  let total: Money;
  try {
    total = Money.of(amount, input.currency);
  } catch {
    return invalid("amount");
  }
  if (!isCalendarDate(input.date) || input.date < EARLIEST_DATE) return invalid("date");
  if (input.date > shiftDays(today, 1)) return invalid("date", "date_in_future");
  const merchant = input.merchant.trim();
  if (merchant.length === 0 || merchant.length > MERCHANT_MAX) return invalid("merchant");
  return {
    kind: "ok",
    receipt: { total, purchasedOn: input.date, merchant, restaurant: input.restaurant ?? false },
  };
}
