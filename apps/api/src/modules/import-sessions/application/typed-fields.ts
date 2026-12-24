import { usableFillers } from "./fill-amount.ts";
import { currencyInfo, Decimal, isCurrencyAcceptedOn, isCurrencyCode, Money } from "@willowsum/domain-kernel";
import type { StatementEvent } from "../../file-parsers/index.ts";
import { counterpartyText, descriptionText, isCalendarDay } from "../../transactions/index.ts";
import { maskNumbers } from "../domain/index.ts";

/**
 * IMP-05@main-flows FR 7: the fields of a row the person typed by hand before the write (decision `row-fields`). They are
 * laid over the row once, after the account-currency reading (`eventsInAccountCurrency`), so the review, the apply, the
 * restore, the error rows, the error file and the re-read comparison read one row; the sealed parse keeps what was read.
 * Pure. No typed value goes into a log, an error or the audit.
 */
export const TYPED_FIELDS = ["date", "amount", "currency", "description", "counterparty", "fee"] as const;
export type TypedField = (typeof TYPED_FIELDS)[number];
export type RowFields = Readonly<Partial<Record<TypedField, string>>>;

/** What a typed row keeps beside its values: the fields and the row as it was read. */
export type TypedEvent = StatementEvent & {
  readonly typed?: { readonly fields: RowFields; readonly read: StatementEvent };
};

export const typedOf = (e: StatementEvent) => (e as TypedEvent).typed;

/** A batch's decision as far as typed rows need it (`review.ts` `Decided`, which imports this file). */
interface RowFieldsDecided {
  readonly decision: {
    readonly kind: string;
    readonly fileId?: string | null;
    readonly row?: number;
    readonly fields?: RowFields | null;
  };
}

/** The typed fields of the rows of one file (a decision with `fields: null` takes them back). */
export function typedRows(
  fileId: string,
  decisions: readonly RowFieldsDecided[],
): ReadonlyMap<number, RowFields> {
  const out = new Map<number, RowFields>();
  for (const { decision: d } of decisions)
    if (d.kind === "row-fields" && d.fileId === fileId && d.fields) out.set(d.row!, d.fields);
  return out;
}

/** What the decision's check knows of the row as read. */
export interface RowFacts {
  readonly date: string | null;
  readonly currency: string | null;
  /** Only on a row whose amount cells are empty (`fill-amount`). */
  readonly fillers?: StatementEvent["fillers"];
}

/** What a decision's check takes from a row as read. */
export const rowFacts = (e: StatementEvent): RowFacts => ({
  date: e.date,
  currency: e.legs[0]?.currency ?? e.currency,
  ...(e.fillers ? { fillers: usableFillers(e) } : {}),
});

const AMOUNT = /^-?\d{1,20}(\.\d{1,18})?$/;
const FEE = /^\d{1,20}(\.\d{1,18})?$/;

/**
 * The typed fields as they are stored, or the reason they are refused. Texts are trimmed, NFC and masked (IBAN, card) as
 * the bank's text is. A currency known only later is judged by the apply (`fileRows`).
 */
export function checkedFields(
  fields: RowFields,
  read: RowFacts | undefined,
): RowFields | "invalid" | "currency" | "precision" {
  const { date, amount, currency, description, counterparty, fee } = fields;
  const given = Object.entries(fields).filter(([, v]) => v !== undefined);
  if (given.length === 0 || given.some(([k]) => !(TYPED_FIELDS as readonly string[]).includes(k)))
    return "invalid";
  if (date !== undefined && !isCalendarDay(date)) return "invalid";
  const on = date ?? read?.date ?? null;
  if (
    currency !== undefined &&
    (!isCurrencyCode(currency) || (on !== null && !isCurrencyAcceptedOn(currency, on)))
  )
    return "currency";
  const known = currency ?? read?.currency ?? null;
  const fits = (text: string): "ok" | "precision" => {
    if (known === null || !isCurrencyCode(known)) return "ok";
    return new Decimal(text).decimalPlaces() > currencyInfo(known).minorUnits ? "precision" : "ok";
  };
  const out: Partial<Record<TypedField, string>> = {};
  if (date !== undefined) out.date = date;
  if (currency !== undefined) out.currency = currency;
  for (const [name, text, pattern] of [
    ["amount", amount, AMOUNT],
    ["fee", fee, FEE],
  ] as const) {
    if (text === undefined) continue;
    if (!pattern.test(text)) return "invalid";
    const value = new Decimal(text);
    if (name === "amount" && value.isZero()) return "invalid";
    if (fits(text) === "precision") return "precision";
    if (known !== null && isCurrencyCode(known)) {
      try {
        Money.of(value, known);
      } catch {
        return "invalid";
      }
    }
    out[name] = value.toFixed();
  }
  for (const [name, text, rule] of [
    ["description", description, descriptionText],
    ["counterparty", counterparty, counterpartyText],
  ] as const) {
    if (text === undefined) continue;
    // Checked as typed, then masked: a mask never lets a refused character through.
    const clean = rule(text);
    if (clean === undefined || clean === null) return "invalid";
    out[name] = maskNumbers(clean)!;
  }
  return out;
}

const without = <T extends object>(value: T, ...keys: readonly string[]): T =>
  Object.fromEntries(Object.entries(value).filter(([k]) => !keys.includes(k))) as T;

const dropped = (e: StatementEvent, ...flags: readonly string[]) => e.flags.filter((f) => !flags.includes(f));

/**
 * The row with the typed fields in place of the read ones. Each field settles only its own problem: the other flags, the
 * fee's basis and every other refusal stay. `feesApart`: the file states its fees apart from the amounts — known from its
 * other rows, because a row whose own fee did not read carries no basis.
 */
export function withTypedFields(read: StatementEvent, fields: RowFields, feesApart = false): TypedEvent {
  let e = read;
  const before = e.legs[0]?.currency ?? e.currency;
  if (fields.date !== undefined)
    e = { ...e, date: fields.date, flags: dropped(e, "date-unreadable", "date-empty", "year-implausible") };
  if (fields.currency !== undefined) {
    const code = fields.currency;
    e = {
      ...without(e, "currencyAbsent", "currencyNamed"),
      currency: code,
      currencyMark: null,
      legs: e.legs.map((l) => ({ ...l, currency: code })),
      // A fee that names a currency of its own is not relabelled: it stays the fee's question.
      fee:
        e.fee && (e.fee.currency === null || e.fee.currency === before)
          ? { ...e.fee, currency: code }
          : e.fee,
      // The balance printed was in the other currency.
      balance: before !== null && before !== code ? null : e.balance,
      flags: dropped(
        e,
        "currency-missing",
        "currency-not-in-account",
        "currency-unknown",
        "currency-ambiguous",
      ),
    };
  }
  if (fields.amount !== undefined) {
    const currency = e.legs[0]?.currency ?? e.currency;
    e = { ...e, legs: [{ amount: fields.amount, currency }] };
  }
  if (fields.fee !== undefined) {
    const apart = e.fee !== null && e.feeIncluded !== undefined ? !e.feeIncluded : feesApart;
    const currency = e.legs[0]?.currency ?? e.currency;
    e = {
      ...e,
      fee: new Decimal(fields.fee).isZero() ? null : { amount: fields.fee, currency },
      feeIncluded: !apart,
      flags: dropped(e, "fee-unreadable", "fee-basis-unknown"),
    };
  }
  if (fields.description !== undefined)
    e = { ...e, description: fields.description, legacyDescription: null };
  if (fields.counterparty !== undefined) e = { ...e, counterparty: fields.counterparty };
  // A typed amount is the person's own: the row is no longer shown as filled from a column.
  return {
    ...(fields.amount === undefined ? e : without<TypedEvent>(e, "filled" as never)),
    typed: { fields, read },
  };
}
