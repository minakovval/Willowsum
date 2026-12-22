/**
 * The world statement corpus (IMP-06@import: other calendars, non-Latin digits, rare encodings; IMP-10@import: the
 * engine's bank profiles and quality on a corpus of banks): every file is invented — invented people, shops and
 * accounts — and drawn from a profile of how a country's banks print a statement. Amounts are whole minor units in
 * `bigint` (never floats); the truth of each file is the list of its operations in order.
 */
export type Digits = "latn" | "arab" | "arabext" | "deva" | "beng" | "thai" | "fullwidth";

export interface NumberStyle {
  readonly decimal: string;
  readonly group: string;
  /** «3» — 1,234,567; «indian» — 12,34,567; «none» — 1234567. */
  readonly grouping?: "3" | "indian" | "none";
  /**
   * How a negative amount is printed: «minus» -1.00, «unicode-minus» −1.00, «paren» (1.00), «trailing» 1.00-,
   * «dr-cr» 1.00 Dr / 1.00 Cr, «db-cr» 1.00 DB / 1.00 CR, «plus-minus» +1.00 / -1.00.
   */
  readonly negative?: "minus" | "unicode-minus" | "paren" | "trailing" | "dr-cr" | "db-cr" | "plus-minus";
  readonly digits?: Digits;
  /** A currency symbol or code printed in the cell. */
  readonly symbol?: { readonly text: string; readonly before: boolean; readonly space?: boolean };
  /** Decimals printed (default: the currency's). */
  readonly scale?: number;
}

export type Column =
  | "date"
  | "value-date"
  | "datetime"
  | "time"
  | "description"
  | "counterparty"
  | "reference"
  | "category"
  | "amount"
  | "debit"
  | "credit"
  | "indicator"
  | "balance"
  | "currency"
  | "type"
  | "account"
  | "account-type"
  | "counter-iban"
  | "running-total";

export interface CsvLayout {
  readonly kind: "csv";
  readonly columns: readonly { readonly column: Column; readonly header: string }[];
  readonly header?: boolean;
  readonly delimiter: string;
  readonly quote?: "all" | "needed" | "text";
  /** Debit and credit columns: what an empty side prints («» by default; «0.00» for some banks). */
  readonly emptySide?: "empty" | "zero";
  /** The indicator column's words for money out and in. */
  readonly indicator?: { readonly out: string; readonly in: string };
  /** Rows before the table: label → value lines ({opening}, {closing}, {from}, {to}, {account}, {count}, {debits}, {credits}). */
  readonly preamble?: readonly string[];
  readonly footer?: readonly string[];
}

export interface OtherLayout {
  readonly kind: "ofx" | "qif" | "mt940" | "camt053" | "fixed-width";
}

export interface Profile {
  /** The profile and file name: `<cc>-<variant>`. */
  readonly id: string;
  readonly country: string;
  readonly region: "europe" | "americas" | "asia" | "middle-east" | "africa" | "oceania" | "global";
  /** The locale texts and dates are printed in (BCP 47). */
  readonly locale: string;
  readonly currency: string;
  /** Minor units of the currency (ISO 4217). */
  readonly minor: number;
  /** How many of the currency make one «unit» of spending (≈ 1 EUR), as a whole number. */
  readonly magnitude: number;
  readonly encoding: string;
  readonly eol?: "\n" | "\r\n";
  /** A date pattern: YYYY YY MM M DD D MMM (local short month) ERA (era) and literals; or a calendar via `calendar`. */
  readonly date: string;
  readonly calendar?:
    "gregory" | "buddhist" | "persian" | "islamic-umalqura" | "japanese" | "roc" | "ethiopic";
  readonly dateDigits?: Digits;
  readonly number: NumberStyle;
  /** Newest row first. */
  readonly newestFirst?: boolean;
  readonly layout: CsvLayout | OtherLayout;
  /** The descriptions' language set (see `texts`). */
  readonly texts: string;
  /** Several currencies in one file: the currencies of the rows (the first is the account's). */
  readonly currencies?: readonly string[];
  /** What a reader of the file has to know that is peculiar to it (shown in the report). */
  readonly nuances: readonly string[];
  /**
   * A file whose balances or totals add up although a careless reading is wrong:
   * card-debt — a card's debt printed as a positive balance; running-total — an own list of expenses with a running
   * sum; monthly-same-day — one row a month on the same day, so day and month are ambiguous and both orders rise;
   * whole-units — whole currency units with a comma between thousands («1,234» is 1234, not 1.234).
   */
  readonly trap?: "card-debt" | "running-total" | "monthly-same-day" | "whole-units";
  /** Where the shape comes from (a published layout, a standard, CLDR), or «типовий» for a common shape. */
  readonly source: string;
}

export interface Operation {
  readonly date: string; // ISO, Gregorian
  readonly time: string; // HH:MM:SS
  /** Signed minor units in the row's currency. */
  readonly minor: bigint;
  readonly currency: string;
  readonly description: string;
  readonly counterparty: string;
  readonly kind: "salary" | "card" | "transfer-out" | "transfer-in" | "fee" | "cash" | "refund" | "utility";
}

export interface Statement {
  readonly profile: Profile;
  readonly operations: readonly Operation[];
  readonly opening: bigint;
  readonly from: string;
  readonly to: string;
  readonly account: string;
}

export interface Expected {
  readonly country: string;
  readonly region: Profile["region"];
  readonly locale: string;
  readonly format: string;
  readonly encoding: string;
  readonly accountCurrency: string;
  readonly multiCurrency: boolean;
  /** In the held-out group (profiles.ts `HELD_OUT`): not looked at while changing the engine. */
  readonly heldOut: boolean;
  readonly nuances: readonly string[];
  readonly source: string;
  /** Absent in a shape reproduction: the file's balance lines are not tied to its rows. */
  readonly opening?: string;
  readonly closing?: string;
  /** Accounts the file really holds (several cards in one export); 1 when absent. */
  readonly accounts?: number;
  /** The operations in file order. */
  readonly rows: readonly {
    readonly date: string;
    readonly amount: string;
    readonly currency: string;
    readonly description: string;
    /** The bank's state of a row that is not a done operation: pending or declined. */
    readonly status?: "processing" | "failed";
  }[];
}
