import { runIsolated } from "../../../../platform/process/isolated.ts";
import { turnsOf } from "../../../../platform/process/turns.ts";
import { wipeFieldOpener, type FieldOpener } from "../../../household/index.ts";
import type {
  EngineAnswers,
  EngineInput,
  EngineReading,
  HistoryParse,
  OriginalPage,
  ReadOptions,
  StatementParse,
  TableWindow,
  TableWindowRequest,
} from "../../application/index.ts";
import {
  ACCOUNT_BINDINGS,
  type AccountBindingKind,
  type HistoryReadOptions,
  type StatementOptions,
  type TableCeiling,
} from "../../domain/index.ts";

/**
 * Parsing a statement in the isolated worker (IMP-06@PoC FR 8; ARC-06@PoC FR 4; #607 item 3): the file is read into
 * rows and analysed in a fresh worker thread with a heap limit (2 GiB, measured: IMP-19@main-flows FR 2) and a time limit (10 min, IMP-19@main-flows FR 2), never in the API
 * process — the same limits and the same platform runner as file-storage's upload check (row 38). A worker that runs
 * out of memory or time, or crashes, ends alone and the parse is refused with a code.
 */
export const PARSE_LIMITS = { memoryMb: 2048, timeoutMs: 600_000, concurrent: 1 } as const;

/**
 * One time budget of worker time shared by every read of one job or one request (ARC-06@PoC FR 4, IMP-19@main-flows
 * FR 2: one file, or one answer of a person, holds the single worker no longer than one read may). Only the time a worker
 * runs is taken from it, never the wait for a turn.
 */
export interface ParseBudget {
  leftMs(): number;
  spend(ms: number): void;
}

export function parseBudget(totalMs: number = PARSE_LIMITS.timeoutMs): ParseBudget {
  let left = totalMs;
  return {
    leftMs: () => left,
    spend: (ms) => {
      left = Math.max(0, left - ms);
    },
  };
}

/**
 * The engine's version, kept with each parsed file (IMP-01@PoC FR 9: the versions applied to each file). A change of
 * the engine's output raises it. "6": a sign its direction word denies and a «знак картки» without grounds are
 * marked (IMP-05 FR 5); amounts with a trailing third decimal («13.300») are asked about (#2318). "7": a header
 * printed again inside the table is no value of a column (#2293). "8": a header with «:» over dated rows opens the
 * table, also when a second table follows it (#2293). "9": the sum debited in the account's currency is the amount,
 * not the purchase or a converted sum (#2336, #2341). "10": a column that is nearly always zero is not the amount
 * beside the one column of sums, and a balance chain over zero amounts is not checked (#2327). "11": «₹» is the Indian
 * rupee; an amount column that did not read gives its place to no other numbers; identifiers are no balance (#2290); a
 * numeric currency code is read only in a currency column, «CAD$» names the dollar (#2303). "12": the codes printed in
 * a row's own amount and fee cells are kept with the row (IMP-08@main-flows FR 7). "13": Indian digit grouping reads; a
 * side of a debit and credit pair that did not read is no zero (#2287); «Debit Amount» beside «Credit Amount» is such a
 * pair (#2283). "14": a row read from the operation's amount is marked so, and its amount is asked about by that cell
 * (#2391). "15": the transfer mark of a history file is read past row 1000 and among many values (#2296). "16": a
 * currency the amount column's name writes in any form is checked against the row's (#2410), a history row's sum and
 * currency come from one side (#2408), «Debit»/«Credit» beside «Transaction Currency» keep the printed currency (#2435).
 * "17": an unread side, «Amount Paid» or «Amount» takes no identifier, tax or available balance in its place, and a
 * «Country Code» is no currency (#2427); a row with money on both sides is marked and takes the pair from no other row
 * (#2432); the operation column's decimal mark is proven by its own pairs (#2446); «Money out»/«Money in» beside
 * «Transaction Currency» keep the printed currency (#2459); a column of numbers is no sum beside one side, and a side
 * beside an empty one is a pair (#2465). "18": a history file with a purchase beside the charge takes the charge, and a
 * chosen purchase column keeps the currency in its name; empty charge cells, however many, do not turn such a row to the
 * purchase (#2477). "19": an account of a file with several counts the rows read into an operation, as a one-account
 * file does, not every row of its slice (IMP-08@main-flows FR 6). "20": empty charge cells do not turn a row to the
 * purchase in a statement either, nor do words in the charged cells in either reading; a currency column named as the
 * purchase's is not the charge's currency (#2491, #2494).
 * "21": the balance chain and «opening + rows = closing» confirm no sign where the balance may be a debt or a running
 * total (#2487). "22": a closing balance whose meaning the file does not show (a card's unconfirmed debt, a possible
 * debt or running total) is marked so and offered to no account (#2492). "23": a currency only a column's name writes never
 * lends an account another one (#2462). "24": a cheque's or another document's number is no sum beside one side (#2472);
 * the card's decimal mark is not the operation column's where that one shows otherwise or nothing (#2471); «net» after
 * an amount word inside one word may say net (#2375). "25": beside a column named as expenses or income, a column of
 * numbers whose name names no sum («Total», «Points») is no sum (#2510). "26": a history file with a purchase not
 * named «original amount» («Foreign amount», «Сума покупки») takes a row's sum and currency from one side (#2458).
 * "27": the balance chain proves a reading of «0.500» only where it confirms fewer rows under the other (#2378); a short
 * file of valid UTF-8 is not read as a legacy encoding (#2460). "28": a history row takes a currency column only
 * when it is shown to be of the sum's side; else the currency is marked missing (#2515, #2549).
 */
export const PARSE_ENGINE_VERSION = "28";

/**
 * The version of the engine's set of bank profiles — the bank-specific readings (the fee columns, the card statement's
 * currency, the sign of a card's debt), kept with each parsed file beside the engine's version (IMP-01@PoC FR 9, AC6).
 * A change in what one of these readings gives for a file raises it.
 */
export const PARSE_PROFILE_SET_VERSION = "3";

export type StatementParseRefusal =
  | "FILE_TOO_LARGE"
  | "TABLE_LIMIT"
  | "PARSE_MEMORY"
  | "PARSE_TIMEOUT"
  | "CORRUPTED"
  | "ACCOUNT_BINDING"
  | "NOT_A_SHEET"
  | "UNKNOWN_SHEET";

/**
 * The recipe's account binding, still sealed (IMP-06 FR 1; NFR-01 FR 6; wave 2 row 41 part 3): the worker opens
 * `sealedValue` with `opener` (household's `SpaceKeys.fieldOpener` of the recipe's space and field) before it reads the
 * file, and wipes the key. The opener's key is moved into the worker, so it is detached here once the parse starts,
 * and wiped here when it never started. The plaintext is never in this thread. A value the opener cannot open (another
 * space, another field, a wrong or used key) refuses the parse as `ACCOUNT_BINDING`: it fails closed.
 */
export interface SealedAccountBinding {
  readonly by: AccountBindingKind;
  readonly sealedValue: string;
  readonly opener: FieldOpener;
}

export class StatementParseError extends Error {
  readonly code: StatementParseRefusal;
  /** TABLE_LIMIT: the ceiling reached (`TABLE_LIMITS`). */
  readonly ceiling: TableCeiling | null;
  constructor(code: StatementParseRefusal, ceiling: TableCeiling | null = null) {
    super(code);
    this.name = "StatementParseError";
    this.code = code;
    this.ceiling = ceiling;
  }
}

export interface StatementParser {
  /**
   * The parse of the file, or a `StatementParseError`. `statement` — the account the file is for and the recipe's
   * currency hints (IMP-02 FR 3, FR 9). The result holds the file's cells: never log or audit it (#624).
   */
  parse(
    bytes: Uint8Array,
    options?: ReadOptions,
    statement?: StatementOptions,
    binding?: SealedAccountBinding | (() => Promise<SealedAccountBinding>),
    budget?: ParseBudget,
  ): Promise<StatementParse>;
}

/**
 * BUD-21@PoC FR 3, FR 4: a history file's parse in the same isolated worker, under the same limits and the same turns
 * as a statement's; `corrections` are the user's roles and formats from the review step (FR 6).
 */
export interface HistoryParser {
  parseHistory(
    bytes: Uint8Array,
    options?: ReadOptions,
    corrections?: HistoryReadOptions,
  ): Promise<HistoryParse>;
}

/**
 * IMP-08@PoC FR 4: a page of the original's cells for the wizard's pane, read in the same isolated worker, under the
 * same limits and turns. The bytes are loaded only once the turn is there (`load`), so a waiting read holds no copy of
 * the file. The result holds the file's cells: never log or audit it.
 */
export interface OriginalReader {
  readOriginal(
    load: () => Promise<Uint8Array>,
    options: ReadOptions | undefined,
    page: number,
  ): Promise<OriginalPage>;
  /**
   * IMP-09@PoC FR 2: a window of the raw table of a stored workbook (one sheet), in the same worker and turns. Refused
   * as `NOT_A_SHEET` for a text file and `UNKNOWN_SHEET` for a sheet the book has not. Holds the file's cells.
   */
  readTable(load: () => Promise<Uint8Array>, request: TableWindowRequest): Promise<TableWindow>;
}

/**
 * ENG-08: the new engine's reading of a whole file, in the same worker, limits and turns; the bytes are loaded only once
 * the turn is there. The answers are the ones given so far: one that no longer fits comes back in `rejected`. Nothing
 * in the product calls it yet. The result holds the file's operations: never log or audit it.
 */
export interface EngineReader {
  readEngine(
    load: () => Promise<Uint8Array>,
    input: EngineInput,
    answers?: EngineAnswers,
    budget?: ParseBudget,
  ): Promise<EngineReading>;
  /**
   * ENG-08@engine FR 5: the old reading (no recipe: no options, no binding) and then the engine's in one turn of one
   * worker, under the same limits, so that an answer starts one worker and not two. The engine's country is the old
   * reading's. Each of the two is bounded as when read alone; a refusal of the old one refuses both.
   */
  readBoth(
    load: () => Promise<Uint8Array>,
    statement: StatementOptions,
    input: Omit<EngineInput, "country">,
    answers?: EngineAnswers,
    budget?: ParseBudget,
  ): Promise<BothReadings>;
}

export interface BothReadings {
  readonly old: StatementParse;
  readonly engine: EngineReading;
}

export interface StatementParserOptions {
  readonly memoryMb?: number;
  readonly timeoutMs?: number;
  /**
   * At most this many parse workers of this parser at a time (#624; each takes up to 2 GiB and 10 min, and a hostile
   * file can take the whole time on purpose; one per process by the owner's decision, 2026-12-12, #1612); the others wait their turn, in order. Default `PARSE_LIMITS.concurrent`.
   */
  readonly concurrent?: number;
  /**
   * Characters of the answer as JSON at most (the worker's `RESULT_CHARS`, 256 MiB); a test passes a smaller bound to
   * show the refusal without a file of 100 MiB.
   */
  readonly resultChars?: number;
  /** The worker script; tests pass one that misbehaves on purpose. */
  readonly workerUrl?: URL;
  /** The runner of one job in a worker, and the clock its time is measured by; tests pass fakes. */
  readonly isolate?: typeof runIsolated;
  readonly now?: () => number;
}

const WORKER_URL = new URL("./worker.ts", import.meta.url);
const CEILINGS: ReadonlySet<string> = new Set([
  "rows",
  "cells",
  "columns",
  "cell-length",
] satisfies TableCeiling[]);

/** A worker's refusal as the parse's error (FR 13 ceilings, the memory and time limits, a damaged file). */
function refused(outcome: { readonly failure: string; readonly code?: string }): StatementParseError {
  if (outcome.failure === "memory") return new StatementParseError("PARSE_MEMORY");
  if (outcome.failure === "timeout") return new StatementParseError("PARSE_TIMEOUT");
  if (outcome.failure === "refused" && outcome.code !== undefined) {
    if (outcome.code === "FILE_TOO_LARGE") return new StatementParseError("FILE_TOO_LARGE");
    if (outcome.code === "ACCOUNT_BINDING") return new StatementParseError("ACCOUNT_BINDING");
    if (outcome.code === "NOT_A_SHEET") return new StatementParseError("NOT_A_SHEET");
    if (outcome.code === "UNKNOWN_SHEET") return new StatementParseError("UNKNOWN_SHEET");
    const [code, ceiling] = outcome.code.split(":");
    if (code === "TABLE_LIMIT" && ceiling && CEILINGS.has(ceiling))
      return new StatementParseError("TABLE_LIMIT", ceiling as TableCeiling);
  }
  return new StatementParseError("CORRUPTED");
}

export function isolatedStatementParser(
  options: StatementParserOptions = {},
): StatementParser & HistoryParser & OriginalReader & EngineReader {
  const limits = {
    memoryMb: options.memoryMb ?? PARSE_LIMITS.memoryMb,
    timeoutMs: options.timeoutMs ?? PARSE_LIMITS.timeoutMs,
  };
  const url = options.workerUrl ?? WORKER_URL;
  const slots = turnsOf(options.concurrent ?? PARSE_LIMITS.concurrent);
  const isolate = options.isolate ?? runIsolated;
  const now = options.now ?? (() => performance.now());
  /** Nothing is left of the budget: the read is refused before it takes a file, a key or a worker. */
  const spent = (budget: ParseBudget | undefined) => budget !== undefined && budget.leftMs() < 1;
  const outOfTime = () => new StatementParseError("PARSE_TIMEOUT");
  /** One job in a worker, for the shorter of its own limit and what is left of the budget. */
  async function job<T>(data: unknown, transfer: readonly ArrayBuffer[], budget: ParseBudget | undefined) {
    if (!budget) return isolate<T>(url, data, transfer, limits);
    if (spent(budget)) throw outOfTime();
    const timeoutMs = Math.min(limits.timeoutMs, Math.floor(budget.leftMs()));
    const started = now();
    let timedOut = false;
    try {
      const outcome = await isolate<T>(url, data, transfer, { ...limits, timeoutMs });
      timedOut = !outcome.ok && outcome.failure === "timeout";
      return outcome;
    } finally {
      // A timer may fire a moment early: a worker ended by time has used all it was given.
      budget.spend(timedOut ? Math.max(timeoutMs, now() - started) : now() - started);
    }
  }
  return {
    parse: (bytes, readOptions = {}, statement = {}, given, budget) =>
      // The turn is taken first: a waiting parse holds no key, no copy of the file and no worker. A lazy binding
      // (#624) takes its opener only once the turn is there, the last step before the worker.
      slots.run(async () => {
        if (spent(budget)) {
          if (typeof given === "object") wipeFieldOpener(given.opener);
          throw outOfTime();
        }
        const binding = typeof given === "function" ? await given() : given;
        let moved: ArrayBuffer[] = [];
        let sealed: { by: AccountBindingKind; sealedValue: string; opener: FieldOpener } | undefined;
        if (binding) {
          const { by, sealedValue, opener } = binding;
          // A used (detached) or foreign key, or a binding of another kind, is refused before any worker starts.
          if (
            !(opener?.key instanceof ArrayBuffer) ||
            opener.key.byteLength === 0 ||
            !(ACCOUNT_BINDINGS as readonly string[]).includes(by) ||
            typeof sealedValue !== "string"
          ) {
            if (opener) wipeFieldOpener(opener);
            throw new StatementParseError("ACCOUNT_BINDING");
          }
          sealed = {
            by,
            sealedValue,
            opener: { householdId: opener.householdId, field: opener.field, key: opener.key },
          };
          moved = [opener.key];
        }
        let outcome;
        try {
          // The copy is made inside the guard: if it fails (no memory for it), the key is wiped like on any other path.
          const copy = new Uint8Array(bytes);
          outcome = await job<StatementParse>(
            {
              bytes: copy,
              options: readOptions,
              statement,
              binding: sealed,
              resultChars: options.resultChars,
            },
            [copy.buffer, ...moved],
            budget,
          );
        } finally {
          if (binding) wipeFieldOpener(binding.opener);
        }
        if (outcome.ok) {
          // A parse asked with a binding never comes back without its outcome (fails closed).
          if (binding && outcome.value?.account?.by !== binding.by)
            throw new StatementParseError("ACCOUNT_BINDING");
          return outcome.value;
        }
        throw refused(outcome);
      }),
    readOriginal: (load, readOptions = {}, page) =>
      slots.run(async () => {
        const copy = new Uint8Array(await load());
        const outcome = await isolate<OriginalPage>(
          url,
          { bytes: copy, options: readOptions, statement: {}, original: { page } },
          [copy.buffer],
          limits,
        );
        if (outcome.ok) return outcome.value;
        throw refused(outcome);
      }),
    readEngine: (load, input, answers = {}, budget) =>
      slots.run(async () => {
        if (spent(budget)) throw outOfTime();
        const copy = new Uint8Array(await load());
        const outcome = await job<EngineReading>(
          {
            bytes: copy,
            options: {},
            statement: {},
            engine: { input, answers },
            resultChars: options.resultChars,
          },
          [copy.buffer],
          budget,
        );
        if (outcome.ok) return outcome.value;
        throw refused(outcome);
      }),
    readBoth: (load, statement, input, answers = {}, budget) =>
      slots.run(async () => {
        if (spent(budget)) throw outOfTime();
        const copy = new Uint8Array(await load());
        const outcome = await job<BothReadings>(
          {
            bytes: copy,
            options: {},
            statement,
            both: { input, answers },
            resultChars: options.resultChars,
          },
          [copy.buffer],
          budget,
        );
        if (outcome.ok) return outcome.value;
        throw refused(outcome);
      }),
    readTable: (load, request) =>
      slots.run(async () => {
        const copy = new Uint8Array(await load());
        const outcome = await isolate<TableWindow>(
          url,
          { bytes: copy, options: {}, statement: {}, table: request },
          [copy.buffer],
          limits,
        );
        if (outcome.ok) return outcome.value;
        throw refused(outcome);
      }),
    parseHistory: (bytes, readOptions = {}, corrections = {}) =>
      slots.run(async () => {
        const copy = new Uint8Array(bytes);
        const outcome = await isolate<HistoryParse>(
          url,
          { bytes: copy, options: readOptions, statement: {}, history: corrections },
          [copy.buffer],
          limits,
        );
        if (outcome.ok) return outcome.value;
        throw refused(outcome);
      }),
  };
}
