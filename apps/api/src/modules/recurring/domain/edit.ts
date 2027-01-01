import type { Money } from "@willowsum/domain-kernel";
import type { PaymentFields, PaymentType } from "./payments.ts";
import { addDays, type Frequency } from "./schedule.ts";

/**
 * «Змінити платіж» (BUD-07@PoC FR 23): «Зміни діють для майбутніх списань. Уже сплачені лишаться як були.» Charges are
 * projections of the payment's terms (FR 17), so the terms it had are kept, each up to the day before its change, and
 * the charges up to that day stay projections of them. Pure rules, no I/O.
 */

/** Terms a payment had: they rule its dates after the span before them through `until`. */
export interface PaymentTerms {
  /** The last day they rule, included. */
  readonly until: string;
  readonly type: PaymentType;
  readonly frequency: Frequency;
  /** The expected amount as set then (FR 11 learns from it over their charges again). */
  readonly expected: Money;
  readonly variable: boolean;
  readonly anchorDate: string;
  readonly endDate: string | null;
  readonly categoryId: string | null;
}

export interface EditablePayment extends PaymentFields {
  /** FR 11: the expected amount the charges have made it; null — `expected`. */
  readonly current: Money | null;
  /** Oldest first; omitted — the payment was never changed. */
  readonly former?: readonly PaymentTerms[] | undefined;
}

/** The first day the payment's present terms rule; null — they rule every date. */
export function termsSince(former: readonly PaymentTerms[] | undefined): string | null {
  const last = former?.at(-1);
  return last ? addDays(last.until, 1) : null;
}

/** What an edit asks of a charge: a `TrackedCharge` fits (not imported: tracking.ts reads the terms from here). */
export interface EditedCharge {
  readonly dueOn: string;
  readonly status: string;
  readonly paidOn: string | null;
}

export interface PaymentEdit<P> {
  readonly payment: P;
  /** The span the edit adds to `former`; null — none. */
  readonly added: PaymentTerms | null;
}

/**
 * The payment after the user saved `fields`, whose `expected` is the amount the form sent, or the one shown. An amount
 * equal to the shown one is no change of it. A change of what the charges are matched by (type, frequency, amount and
 * currency, date, end date, category, «змінна») starts today — or the day after the latest charge of today or later that
 * is paid already (`charges` — the payment's as read now). Name, account and «Підписка» change no charge.
 */
export function editPayment<P extends EditablePayment>(
  payment: P,
  fields: PaymentFields,
  charges: readonly EditedCharge[],
  today: string,
): PaymentEdit<P> {
  const shown = payment.current ?? payment.expected;
  const matched =
    !fields.expected.equals(shown) ||
    fields.type !== payment.type ||
    fields.frequency !== payment.frequency ||
    fields.anchorDate !== payment.anchorDate ||
    fields.endDate !== payment.endDate ||
    fields.categoryId !== payment.categoryId ||
    fields.variable !== payment.variable;
  if (!matched) return { payment: { ...payment, ...fields, expected: payment.expected }, added: null };

  // A charge paid late by a transaction of today keeps it: the new terms start the day after that transaction.
  const paidAhead = charges
    .filter((c) => c.status === "paid" || c.status === "paid-late")
    .map((c) => (c.status === "paid-late" && c.paidOn! > c.dueOn ? c.paidOn! : c.dueOn))
    .filter((d) => d >= today)
    .reduce<string | null>((last, d) => (last === null || d > last ? d : last), null);
  const since = termsSince(payment.former);
  const starts = [today, paidAhead === null ? today : addDays(paidAhead, 1), since ?? today].sort().at(-1)!;
  // A second change before the present terms ruled any day: they are replaced, no empty span.
  const added: PaymentTerms | null =
    since !== null && starts <= since
      ? null
      : {
          until: addDays(starts, -1),
          type: payment.type,
          frequency: payment.frequency,
          expected: payment.expected,
          variable: payment.variable,
          anchorDate: payment.anchorDate,
          endDate: payment.endDate,
          categoryId: payment.categoryId,
        };
  const former = added ? [...(payment.former ?? []), added] : (payment.former ?? []);
  return { payment: { ...payment, ...fields, current: null, former }, added };
}
