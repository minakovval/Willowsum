/**
 * What the strict measure (ENG-12@engine FR 13) knows of an engine: bytes and conditions in, a small neutral reading
 * out. Every engine (today's and the new one) is measured through this, so the judge knows none of them.
 */

/** What can be wrong in a reading; a mark covers only the properties it is about. */
export type Property = "date" | "amount" | "sign" | "currency" | "account" | "missing" | "extra" | "text";

/**
 * What the person meets after the upload (FR 3): no card, one tap, several fields on one screen, or «Правила розбору»
 * opened. A file not read is `read: false`.
 */
export type Outcome = "none" | "one-tap" | "several" | "rules";

/** «no-balances» — the engine saw no balance in the file; «unverified» — it saw one and did not prove it. */
export type BalanceState = "verified" | "unverified" | "no-balances";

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
  /** Of `covers`: open only for lack of proof (FR 4, EC1); absent — none. */
  readonly unproven?: readonly Property[];
}

export interface Reading {
  /** False — the file is refused or not read at all (visible to the person, so nothing of it is silent). */
  readonly read: boolean;
  readonly operations: readonly ReadOperation[];
  /** The properties the marks and questions about the whole file are about. */
  readonly covers: readonly Property[];
  readonly unproven?: readonly Property[];
  readonly outcome: Outcome;
  readonly balance: BalanceState;
  /**
   * The file prints balances, at least one check of them could be made and every one that could agrees. It may be so
   * while `balance` is not «verified»: a file that prints no opening balance is «Не перевірено» (ENG-07 FR 2). Absent — no.
   */
  readonly balancesAgree?: boolean;
  /**
   * The readings the engine offers, the one it puts first first (FR 10); null — it offers none. The engine never sees the
   * truth, so whether the first is right is the measure's to say.
   */
  readonly offered: readonly (readonly ReadOperation[])[] | null;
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
  /** Names the engine in the report and its section of the baseline. */
  readonly name: string;
  read(bytes: Uint8Array, input: EngineInput): Promise<Reading>;
}
