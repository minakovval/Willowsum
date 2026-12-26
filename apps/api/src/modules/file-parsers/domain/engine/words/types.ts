// Shapes of the word dictionaries: data only, nothing here decides what a column is.

/** What a header can name. */
export type HeaderRole =
  | "date"
  | "booking"
  | "value"
  | "amount"
  | "credit"
  | "debit"
  | "balance"
  | "description"
  | "counterparty"
  | "currency"
  | "fee"
  | "state"
  | "type"
  | "account"
  | "card"
  | "reference";

export type OperationState = "pending" | "booked" | "declined" | "cancelled";

interface Versioned {
  /** The day of the last change of the words (ENG-12 FR 6). */
  readonly version: string;
  /** Keys of the public pages the words were read on, listed in SOURCES.md: the server never opens them. */
  readonly sources: readonly string[];
  /** Words kept from knowledge of the language that none of `sources` shows. */
  readonly unverified: readonly string[];
}

export interface Dictionary extends Versioned {
  readonly headers: Readonly<Partial<Record<HeaderRole, readonly string[]>>>;
  readonly states: Readonly<Partial<Record<OperationState, readonly string[]>>>;
}

export interface FigureAdditions extends Versioned {
  readonly balance: readonly string[];
  readonly total: readonly string[];
  readonly in: readonly string[];
  readonly out: readonly string[];
  readonly neutral: readonly string[];
}
