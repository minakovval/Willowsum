/**
 * What the strict measure (ENG-12@engine FR 13) knows of an engine: bytes and conditions in, a small neutral reading
 * out. Every engine (today's and the new one) is measured through this, so the judge knows none of them.
 */

/** What can be wrong in a reading; a mark covers only the properties it is about. */
export type Property = "date" | "amount" | "sign" | "currency" | "account" | "missing" | "extra" | "text";

export interface ReadOperation {
  /** ISO date; null — not read. */
  readonly date: string | null;
  /** Signed decimal text; null — not read. */
  readonly amount: string | null;
  /** Null — the currency is open. */
  readonly currency: string | null;
  /** The engine's key of the account the row is in; null — the file's one account. */
  readonly account: string | null;
  readonly description: string;
  /** The row is shown as declined: it is no operation. */
  readonly declined: boolean;
  /** The properties the marks and questions on this row are about. */
  readonly covers: readonly Property[];
}

export interface Reading {
  /** False — the file is refused or not read at all (visible to the person, so nothing of it is silent). */
  readonly read: boolean;
  readonly operations: readonly ReadOperation[];
  /** The properties the marks and questions about the whole file are about. */
  readonly covers: readonly Property[];
}

/**
 * All an engine is given (FR 9): the chosen account's kind (never its currency), what is remembered and the upload date
 * as the fixed clock.
 */
export interface EngineInput {
  /** Null — no account is chosen. */
  readonly accountKind: string | null;
  readonly previousStatement: Uint8Array | null;
  readonly memory: object | null;
  readonly uploadDate: string;
}

export interface Engine {
  read(bytes: Uint8Array, input: EngineInput): Promise<Reading>;
}
