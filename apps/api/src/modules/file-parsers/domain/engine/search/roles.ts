// What each column of a table may be (ENG-06 FR 1, FR 4), from its values and, only for the order of the variants, its
// header words. Header words never prove a role and never remove the only candidate.
import { isCurrencyCode } from "@willowsum/domain-kernel";
import type { Decimal } from "@willowsum/domain-kernel";

import { isCurrencyBeside } from "../currency/beside.ts";
import { headerKind, mentionOf } from "../currency/mention.ts";
import {
  allowsDirectionMark,
  isOwnDirectionWord,
  sideOfBalanceMark,
  sideOfWord,
} from "../direction/words.ts";
import type { DirectionCell } from "../direction/decide.ts";
import { isYearlessDates } from "../dates/yearless.ts";
import { isTypeWord } from "../direction/type-words.ts";
import {
  answerNumberQuestion,
  decideNumberColumn,
  numberQuestion,
  readNumberCell,
  type NumberColumn,
} from "../numbers/column.ts";
import { parseNumber, type DecimalMark, type TextAllowed } from "../numbers/parse.ts";
import type { FoundTable } from "../table/find.ts";
import { isTimeAlone, MAX_SHAPED_CHARS } from "../table/shape.ts";
import { isNoValue, rowShape } from "../table/values.ts";
import { wordingOf } from "../table/totals.ts";
import { momentsOf } from "../facts/ties.ts";
import { namesCurrency } from "../words/currency.ts";
import { hasCompoundFee } from "../words/fee.ts";
import { wordHint, type WordHint } from "../words/hints.ts";
import { placeStates, type StateRow } from "./state-rows.ts";
import { isStateWord, knownMeaning, STATE_JOINT } from "./state.ts";

/** Words found inside a header, English and Ukrainian; the dictionaries of FR 2 (`words/`) read the whole header. */
export const HEADER_WORDS = {
  /** A quantity, a number, a price or a securities position (ENG-06 FR 4). */
  contradicts: [
    ...["quantity", "qty", "number", "no", "№", "price", "position", "units", "shares"],
    ...["кількість", "номер", "ціна", "позиція"],
  ],
  /** Those of them that name a quantity or a number. */
  quantity: ["quantity", "qty", "number", "no", "№", "units", "shares", "кількість", "номер"],
  amount: ["amount", "sum", "total", "сума", "разом"],
  balance: ["balance", "saldo", "solde", "залишок"],
  /** Columns only a statement of securities has (ENG-06 FR 10). */
  securities: ["position", "units", "shares", "позиція", "акції", "паї"],
  /** A count of what is held or bought: a row that fills one and no amount moves no money. */
  holding: ["quantity", "qty", "units", "shares", "position", "кількість", "позиція", "акції", "паї"],
  price: ["price", "ціна"],
  counter: ["number", "no", "№", "номер"],
  /** A header with one of these counts money, whatever else it says. */
  money: [
    "amount",
    "sum",
    "total",
    "value",
    "cost",
    "paid",
    "balance",
    "сума",
    "разом",
    "вартість",
    "залишок",
  ],
  principal: ["principal", "тіло"],
  interest: ["interest", "відсотки", "проценти"],
} as const;

/** A constant whole number up to this is taken for a quantity. */
const MAX_QUANTITY = 10;

/** Cells of signs only («?», «###») hide what they held. */
const ONLY_SIGNS = /^[^\p{L}\p{N}]+$/u;
/** A text that begins as money does: digits with two places. The sign owns its spaces: a cell of spaces stays linear. */
const MONEY_LIKE = /^\s*(?:[-+(]\s*)?\d[\d\s.,']*[.,]\d{2}(?!\d)/;
/** What may stand beside an amount: a direction mark or a currency. */
const allows: TextAllowed = (text, side) => allowsDirectionMark(text, side) || isCurrencyBeside(text);

export interface HeaderHint {
  readonly contradicts: boolean;
  /** Named a fee and no sum, side or balance. */
  readonly fee: boolean;
  /** A word of a fee inside a header the dictionaries do not know. */
  readonly namesFee: boolean;
  /** The same by the words found inside the header alone: a dictionary never helps to leave a column out. */
  readonly namedContradicts: boolean;
  readonly quantity: boolean;
  readonly amount: boolean;
  readonly balance: boolean;
  /** A balance by the words found inside the header: only such a column is no money beside the amount. */
  readonly namedBalance: boolean;
}

export interface Figure {
  readonly column: number;
  readonly number: NumberColumn;
  /** By data row; null where the cell is empty or not read. */
  readonly values: readonly (Decimal | null)[];
  /** By data row: the cell holds something that is not read. */
  readonly unread: readonly boolean[];
  readonly hint: HeaderHint;
  /** A counter or a quantity gets neither the amount nor the balance role (edge case 3). */
  readonly excluded: "row-number" | "quantity" | null;
  /** The first column with the same values: either gives the same operations. */
  readonly sameAs: number;
}

export interface UnreadColumn {
  readonly column: number;
  readonly balance: boolean;
  /** By data row: the cell holds something. */
  readonly filled: readonly boolean[];
}

/** A balance column that prints a running balance of each currency (`split.ts` finds it). */
export interface Split {
  /** The balance column the parts belong to: no other balance is split by them. */
  readonly balance: Figure["column"];
  /** By data row: its currency. */
  readonly parts: readonly string[];
}

export interface Table {
  /** The records of the table that are data: every column below is aligned with them. */
  readonly data: readonly number[];
  /** A record the ledger may not take for an operation: it has no date, or its words are a balance's or a total's. */
  readonly optional: readonly boolean[];
  readonly dates: readonly number[];
  /** By data row: the printed date and time, where a time of day is printed (ENG-06 FR 3). */
  readonly moments: readonly (string | undefined)[];
  readonly figures: ReadonlyMap<number, Figure>;
  /** The column of direction marks or words. */
  readonly marks: number | null;
  readonly currencies: readonly number[];
  readonly texts: readonly number[];
  /** Text columns that may be money which is not read: they look like it, or their header names a balance. */
  readonly unreadColumns: readonly UnreadColumn[];
  readonly headers: readonly string[];
  readonly stateColumns: readonly number[];
  /** The columns of a bank's fee that move money (ENG-03 FR 8). */
  readonly fees: readonly number[];
  /** Several of them, or ones given back: no arithmetic is done with a fee. */
  readonly feeDoubt: boolean;
  /** What is printed puts the currency of the fee in doubt: only a balance chain lets it be taken off. */
  readonly feeUnsure: boolean;
  /** What the file prints of the currency of the fee; each entry is the candidates of one text. */
  readonly feeCurrencies: readonly (readonly string[])[];
  /** By data row: the currencies printed for the fee of the row itself, as one text; empty where there are none. */
  readonly feeCodes: readonly string[];
  /** By data row: the texts in the place of a currency, beside the fee or in a currency column, that name none. */
  readonly feeUnknown: readonly string[];
  /** The figure columns that are no fee and print a currency in their name or beside their figures. */
  readonly printsCurrency: ReadonlySet<number>;
  /** Whether a column of currencies, not named as those of a purchase, may speak of the amounts. */
  readonly currencyListed: boolean;
  /** Named a fee, with money in rows of their own too: a row with money there beside the amounts is to be looked at. */
  readonly looseFees: readonly number[];
  /** Named a fee and not read as figures: by data row, whether the cell holds something. */
  readonly textFees: readonly { readonly column: number; readonly filled: readonly boolean[] }[];
  /** By data row: the state as printed, null where none is. */
  readonly states: readonly (string | null)[];
  /** Records beside a row of a state that may speak of either of them: each is to be looked at. */
  readonly unplaced: ReadonlySet<number>;
  /** By data row: a state that is not surely «the money passed»; the cheap test reads no balance there. */
  readonly unsettled: readonly boolean[];
  /** By figure column: the columns of «in» and «out» marks right beside it, the one after it first. */
  readonly marksBeside: ReadonlyMap<number, readonly number[]>;
  /** The balance column that prints a running balance of each currency, told apart (`split.ts`). */
  readonly split?: Split | null;
  /** The person's decimal mark neither answers a question of the table nor equals what it proves. */
  readonly numberRefused: boolean;
}

export function named(header: string, list: readonly string[]): boolean {
  const words = header.toLowerCase().split(/[^\p{L}№]+/u);
  return list.some((word) => words.includes(word));
}

/** The currency sign or code printed beside a number; a direction mark is none. */
export function besideOf(cell: string): string | null {
  // Digits and marks alone carry no currency: most cells of a large file end here.
  if (/^[\d\s.,+-]*$/.test(cell)) return null;
  const parsed = parseNumber(cell, allows);
  const found = [parsed?.before, parsed?.after].find((text) => {
    const own = text?.trim();
    return !!own && isCurrencyBeside(own) && !allowsDirectionMark(own, "after");
  });
  return found?.trim() ?? null;
}

/** A figure with a currency beside it is money. */
export function currencyMarked(cell: string): boolean {
  const parsed = parseNumber(cell, allows);
  return [parsed?.before, parsed?.after].some((text) => !!text && isCurrencyBeside(text.trim()));
}

const FEE_WORDS = [
  "fee",
  "fees",
  "commission",
  "commissions",
  "charges",
  "комісія",
  "комісії",
  "комісій",
  "комісійні",
  "gebühr",
  "gebühren",
  "frais",
  "prowizja",
  "prowizji",
  // The single words of the dictionaries, for a header that says more than the word. Not «taxa»: it is a rate too.
  ...["comisión", "comissão", "commissione", "commissioni", "kosten", "opłata", "poplatek", "poplatok"],
  ...[
    "comision",
    "díj",
    "jutalék",
    "költség",
    "προμήθεια",
    "έξοδα",
    "avgift",
    "gebyr",
    "palvelumaksu",
    "kulut",
  ],
];
export const namesFee = (header: string): boolean => named(header, FEE_WORDS) || hasCompoundFee(header);

/** Letters a currency or a mark of direction may put beside a number with a sign of money: «R$ … D», «RD$ … CR». */
const MAX_LETTERS_BESIDE = 4;

/** A short text that is little else than a number: «R$140,20-», «R$140,20 D», not «Shop, $5 off». */
const mostlyNumber = (cell: string): boolean =>
  cell.length <= MAX_SHAPED_CHARS &&
  /\p{Nd}/u.test(cell) &&
  (cell.match(/\p{L}/gu)?.length ?? 0) <= MAX_LETTERS_BESIDE;

/** Whether a column name speaks of money, whatever else it says. */
export function namesMoney(header: string): boolean {
  const { amount, credit, debit, balance } = wordHint(header);
  return amount || credit || debit || balance || named(header, HEADER_WORDS.money);
}

/** A whole cell that reads as an amount with a currency code beside its number: «EUR 540», «1 000,00 CHF». */
const CODED_AMOUNT =
  /^[-+\u2212(]?\s*(?:([A-Z]{3})\s*[-+\u2212(]?\s*\p{Nd}[\p{Nd}\s.,'\u2019]*|\p{Nd}[\p{Nd}\s.,'\u2019]*[-+\u2212)]?\s*([A-Z]{3}))\s*[-+\u2212)]?$/u;
const codedAmount = (cell: string): boolean => {
  const found = cell.length <= MAX_SHAPED_CHARS ? CODED_AMOUNT.exec(cell.trim()) : null;
  return !!found && isCurrencyCode((found[1] ?? found[2])!);
};

/**
 * Whether a text column may hold money that is not read, however its currency is written: any number under a header of
 * money, and any number at all where the column to be proven is itself not named an amount; beside a column named an
 * amount, a short text with a number and a sign of money, or an amount with its code. Wider than `unreadColumns`: it
 * only stops a proof.
 */
export function mayBeMoney(header: string, cells: readonly string[], amountNamed: boolean): boolean {
  if (!amountNamed || namesMoney(header)) return cells.some((cell) => /\p{Nd}/u.test(cell));
  return cells.some((cell) => codedAmount(cell) || (mostlyNumber(cell) && /\p{Sc}/u.test(cell)));
}

function hintOf(header: string, known: WordHint): HeaderHint {
  const has = (list: readonly string[]) => named(header, list);
  const sum = known.amount || known.credit || known.debit;
  return {
    // A header known as something else than money, or as a fee alone, stops a proof.
    contradicts: has(HEADER_WORDS.contradicts) || known.other || (known.fee && !sum && !known.balance),
    fee: known.fee && !sum && !known.balance,
    namesFee: !known.fee && !known.balance && namesFee(header),
    namedContradicts: has(HEADER_WORDS.contradicts),
    quantity: has(HEADER_WORDS.quantity),
    amount: has(HEADER_WORDS.amount) || sum,
    balance: has(HEADER_WORDS.balance) || known.balance,
    namedBalance: has(HEADER_WORDS.balance),
  };
}

function excludedAs(
  values: readonly (Decimal | null)[],
  cells: readonly string[],
  hint: HeaderHint,
  unread: readonly boolean[],
): Figure["excluded"] {
  // What is not read may be money: the cells that are read do not tell what the column is.
  if (unread.includes(true)) return null;
  // A column its header calls an amount or a balance stays a variant.
  if (!hint.namedContradicts && (hint.amount || hint.balance)) return null;
  const read = values.filter((value) => value !== null);
  if (read.length < 3) return null;
  const whole = cells.every((cell) => isNoValue(cell) || /^\d+$/.test(cell.trim()));
  const step = read[1]!.minus(read[0]!);
  // Row numbers are whole and stand on most rows: a few debits may grow by one too.
  const numbers = whole && read.length * 2 > cells.length && step.abs().equals("1");
  if (numbers && read.every((v, i) => i === 0 || v.minus(read[i - 1]!).equals(step))) {
    return "row-number";
  }
  // A constant alone may be a fee or a subscription: only a header makes it a quantity.
  if (!hint.quantity) return null;
  const [first] = read as [Decimal];
  return whole && first.abs().lte(MAX_QUANTITY) && read.every((v) => v.equals(first)) ? "quantity" : null;
}

/** Whether the printed figures of one column always change by the other column's figure of that row. */
function movesBy({ values }: Figure, { values: amounts }: Figure): boolean {
  const fits = (from: number, by: number) => {
    const [a, b, amount] = [values[from], values[from + 1], amounts[by]];
    return !!a && !!b && !!amount && b.minus(a).abs().equals(amount.abs());
  };
  // The first link that does not fit ends the look: it runs for many pairs of columns.
  const all = (shift: 0 | 1) => {
    for (let row = 1; row < values.length; row++) if (!fits(row - 1, row - shift)) return false;
    return true;
  };
  return all(0) || all(1);
}

const mostly = (cells: readonly string[], test: (cell: string) => boolean): boolean => {
  const filled = cells.filter((cell) => !isNoValue(cell));
  return filled.length > 0 && filled.filter(test).length * 2 > filled.length;
};

/**
 * The column of direction words: the first one of the own words. One that needs the added words is taken only where no
 * column has the own ones and no second needs them too: it must not stand before the bank's marks, nor hide a column
 * that says the other side.
 */
function marksColumn(candidates: readonly { readonly column: number; readonly own: boolean }[]) {
  const own = candidates.find((candidate) => candidate.own);
  return own?.column ?? (candidates.length === 1 ? candidates[0]!.column : null);
}

const REFUND: ReadonlySet<string> = new Set(
  "refund refunds повернення возврат zwrot reembolso remboursement rimborso rückerstattung terugbetaling".split(
    " ",
  ),
);
/** A column of types has a few values, each in several rows: a description has not. */
const MAX_REFUND_TYPES = 6;

/**
 * Beside no column of direction words, one that says «Refund» in some rows tells the types of the rows apart: unsigned
 * amounts are then signed per type, so a refund never takes the sign of a spending with the others.
 */
function refundColumn(
  cells: readonly (readonly string[])[],
  data: readonly number[],
  texts: readonly number[],
) {
  const found = texts.find((column) => {
    const own = data.map((record) => (cells[record]![column] ?? "").trim().toLowerCase());
    const values = own.filter((value) => !isNoValue(value));
    const distinct = new Set(values);
    return (
      distinct.size > 1 &&
      distinct.size <= MAX_REFUND_TYPES &&
      distinct.size * 2 <= values.length &&
      values.some((value) => REFUND.has(value))
    );
  });
  return found ?? null;
}

/**
 * The column of types in words of a type or a direction: every value is one, or a few repeating values are and at least
 * half of the rows say one, so that an unknown word among them is asked about too (ENG-03 FR 5). Beside a balance a
 * column that holds a direction word stays with the readers of the marks against the balances (ENG-06 FR 3).
 */
function typeColumn(
  cells: readonly (readonly string[])[],
  data: readonly number[],
  texts: readonly number[],
  balance: boolean,
) {
  const found = texts.find((column) => {
    const own = data.map((record) => (cells[record]![column] ?? "").trim().toLowerCase());
    const values = own.filter((value) => !isNoValue(value));
    const distinct = new Set(values);
    // A row without a type is asked by itself: a column that is mostly empty would ask of nearly every row.
    if (values.length * 2 < own.length) return false;
    if (distinct.size < 2 || (balance && values.some((value) => sideOfWord(value) !== null))) return false;
    if (values.every(isTypeWord)) return true;
    return (
      distinct.size <= MAX_REFUND_TYPES &&
      distinct.size * 2 <= values.length &&
      values.filter(isTypeWord).length * 2 >= values.length
    );
  });
  return found ?? null;
}

const isFigure = (cell: string): boolean => parseNumber(cell, allows) !== null;

/** A list of states has a few short values, without digits, that repeat in most rows; a column of texts has not. */
const MAX_STATE_VALUES = 6;
const MAX_STATE_LENGTH = 30;

/** A word of a state the money did not pass under, or not yet. */
const notPassed = (cell: string): boolean => {
  const meaning = knownMeaning(cell.trim());
  return meaning === "pending" || meaning === "void";
};

function isStateList(cells: readonly string[]): boolean {
  const counts = new Map<string, number>();
  let filled = 0;
  for (const cell of cells) {
    if (isNoValue(cell)) continue;
    const value = cell.trim();
    if (value.length > MAX_STATE_LENGTH || /\p{N}/u.test(value)) return false;
    counts.set(value, (counts.get(value) ?? 0) + 1);
    if (counts.size > MAX_STATE_VALUES) return false;
    filled++;
  }
  const repeated = [...counts.values()].reduce((all, count) => all + (count > 1 ? count : 0), 0);
  return repeated * 2 > filled && [...counts.keys()].some(notPassed);
}

/** A row of a state alone holds at most this many cells: the state and a note. */
const MAX_STRAY_CELLS = 2;

/** A state word that is not surely «the money passed», «Booked?» among them. */
const unsureWord = (cell: string): boolean =>
  isStateWord(cell.trim()) && knownMeaning(cell.trim()) !== "passed";

/** A row with nothing of an operation: a few cells, no date and no figure. */
function bareRow(cells: readonly string[]): boolean {
  const filled = cells.filter((cell) => !isNoValue(cell));
  return (
    filled.length <= MAX_STRAY_CELLS && filled.every((cell) => rowShape(cell) !== "date" && !isFigure(cell))
  );
}

/** A bare row of a state word is no header and no footer, whatever it was taken for. */
const strayState = (cells: readonly string[]): boolean => bareRow(cells) && cells.some(unsureWord);

/** `excel`: columns of numeric cells of a book. `number`: the person's answer about the decimal mark. */
export function readTable(
  cells: readonly (readonly string[])[],
  table: FoundTable,
  excel: ReadonlySet<number>,
  number: DecimalMark | undefined,
  /** State values the person says the money passed under. */
  passed: ReadonlySet<string> = new Set(),
  /** A loose fee column is read as a fee: the caller keeps such a reading only where the chain proves it. */
  takeLoose = false,
): Table {
  const headerRecords = new Set(table.headerRecords);
  // A state printed above the first operation or below the last may be taken for a header or a line after the table.
  const data: number[] = [];
  for (let record = table.firstRecord; record <= table.lastRecord; record++) {
    if (!headerRecords.has(record) && cells[record]!.some((cell) => cell.trim() !== "")) data.push(record);
  }
  // By column, what the rows print there: looked up once, else many repeated headers cost the square of the rows.
  const valuesBy = new Map<number, ReadonlySet<string>>();
  const valuesIn = (column: number): ReadonlySet<string> =>
    valuesBy.get(column) ??
    valuesBy.set(column, new Set(data.map((record) => (cells[record]![column] ?? "").trim()))).get(column)!;
  // Nor does a later line of the header name a column when it says what the rows under it print.
  const echoes = (row: readonly string[]): boolean =>
    bareRow(row) &&
    row.some((cell, column) => {
      const value = cell.trim();
      return value !== "" && valuesIn(column).has(value);
    });
  const named = table.headerRecords.filter(
    (record, i) => !strayState(cells[record]!) && (i === 0 || !echoes(cells[record]!)),
  );
  const trailing: number[] = [];
  for (let record = table.lastRecord + 1; record < cells.length; record++) {
    if (cells[record]!.every((cell) => cell.trim() === "")) continue;
    if (!bareRow(cells[record]!)) break;
    trailing.push(record);
  }
  // Rows of a state outside the data speak for their column too.
  const strays = [...table.headerRecords, ...trailing].filter((record) => strayState(cells[record]!));
  const strayCells = (column: number): string[] => strays.map((record) => cells[record]![column] ?? "");
  // A bare line tells what a list holds only where an operation beside it prints nothing there: a note under the
  // table is no state of a column of payees. A printed balance or total is no operation.
  const solid = data.filter((record) => {
    const row = cells[record]!;
    return (
      !bareRow(row) &&
      (row.some((cell) => rowShape(cell) === "date") ||
        wordingOf(
          row
            .filter((cell) => !isFigure(cell))
            .join(" ")
            .trim(),
        ) === "other")
    );
  });
  // Looked at once per record: every column asks, and the look reads the whole row.
  const bare = new Map<number, boolean>();
  const isBare = (record: number): boolean => {
    let own = bare.get(record);
    if (own === undefined) bare.set(record, (own = bareRow(cells[record]!)));
    return own;
  };
  const maySpeak = (record: number, column: number): boolean => {
    if (!isBare(record)) return true;
    let [low, high] = [0, solid.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (solid[middle]! < record) low = middle + 1;
      else high = middle;
    }
    return [solid[low - 1], solid[low]].some(
      (beside) => beside !== undefined && isNoValue(cells[beside]![column] ?? ""),
    );
  };
  const heldBy = (column: number): string[] =>
    [...data, ...strays]
      .filter((record) => maySpeak(record, column))
      .map((record) => cells[record]![column] ?? "");
  const headers: string[] = [];
  const dates: number[] = [];
  const times: number[] = [];
  const currencies: number[] = [];
  const texts: number[] = [];
  const unreadColumns: UnreadColumn[] = [];
  const figureCells = new Map<number, string[]>();
  const words: { column: number; own: boolean }[] = [];
  const others: number[] = [];
  const stateColumns: number[] = [];
  // One look-up per column, whatever asks.
  const said = new Map<number, WordHint>();
  const wordsOf = (column: number): WordHint =>
    said.get(column) ?? said.set(column, wordHint(headers[column]!)).get(column)!;
  const hintFor = (column: number) => hintOf(headers[column]!, wordsOf(column));
  /**
   * Of a column named as money, the cells that can be money: not a line of a few words between the rows, not its name
   * printed again above a second part, not a state printed where the sum will be.
   */
  const moneyCells = (column: number): string[] => {
    const { amount, debit, credit } = wordsOf(column);
    if (!amount && !debit && !credit) return [];
    const names = new Set(table.headerRecords.map((record) => (cells[record]![column] ?? "").trim()));
    return data.flatMap((record) => {
      const cell = cells[record]![column] ?? "";
      const value = cell.trim();
      return isBare(record) || names.has(value) || isStateWord(value) ? [] : [cell];
    });
  };
  for (let column = 0; column < table.columns; column++) {
    headers.push(
      named
        .map((record) => cells[record]![column] ?? "")
        .join(" ")
        .trim(),
    );
    const own = data.map((record) => cells[record]![column] ?? "");
    const filled = own.filter((cell) => !isNoValue(cell));
    if (filled.length === 0 && !(wordsOf(column).state && !strayCells(column).every(isNoValue))) continue;
    // A column named so is the state whatever it holds: codes in it are no money.
    if (wordsOf(column).state) {
      stateColumns.push(column);
      others.push(column);
    } else if (mostly(own, (cell) => rowShape(cell) === "date")) {
      // A column of times only tells no day: as a date column it would accept any order of the dates.
      if (filled.every(isTimeAlone)) times.push(column);
      else dates.push(column);
    } else if (!excel.has(column) && isYearlessDates(own, headers[column]!)) {
      dates.push(column);
    } else if (excel.has(column) || mostly(own, isFigure) || mostly(moneyCells(column), isFigure))
      figureCells.set(column, own);
    else if (filled.every((cell) => sideOfWord(cell) !== null)) {
      words.push({ column, own: filled.every(isOwnDirectionWord) });
    } else others.push(column);
  }
  let marks = marksColumn(words);
  // A column of words that is not taken is read like any other: the operation keeps what it says.
  others.push(...words.map(({ column }) => column).filter((column) => column !== marks));
  for (const column of others.sort((a, b) => a - b)) {
    const own = data.map((record) => cells[record]![column] ?? "");
    const filled = own.filter((cell) => !isNoValue(cell));
    // Beside the columns named so: one that mostly holds state words under no header of another meaning.
    const hint = wordsOf(column);
    const known = hint.other || hint.amount || hint.balance || hint.credit || hint.debit || hint.fee;
    if (!known && (mostly(own, isStateWord) || isStateList(heldBy(column)))) stateColumns.push(column);
    if (mostly(own, (cell) => isCurrencyBeside(cell.trim()))) {
      currencies.push(column);
      continue;
    }
    texts.push(column);
    const balance = hintFor(column).balance;
    const figures = balance
      ? filled.some((cell) => /\d/.test(cell) || ONLY_SIGNS.test(cell.trim()))
      : mostly(
          own,
          (cell) => MONEY_LIKE.test(cell) || rowShape(cell) === "figure" || ONLY_SIGNS.test(cell.trim()),
        );
    if (figures && !stateColumns.includes(column))
      unreadColumns.push({ column, balance, filled: own.map((cell) => !isNoValue(cell)) });
  }
  let numbers: ReadonlyMap<number, NumberColumn> = new Map(
    [...figureCells].map(([column, own]) => [
      column,
      decideNumberColumn({ cells: own, allows, excel: excel.has(column) }),
    ]),
  );
  let numberRefused = false;
  if (number) {
    const marks = [...numbers.values()].map((column) => column.rule.value);
    numberRefused =
      !numberQuestion(numbers) &&
      !marks.includes(number) &&
      !(marks.length > 0 && marks.every((mark) => mark === "any"));
    numbers = answerNumberQuestion(numbers, number);
  }
  const figures = new Map<number, Figure>();
  const seen = new Map<string, number>();
  for (const [column, own] of figureCells) {
    const decided = numbers.get(column)!;
    const values = own.map((cell) => {
      const { reading } = readNumberCell(decided, cell);
      return reading.kind === "value" ? reading.value : null;
    });
    // A column that is not read in full is the same as no other: its texts may still differ.
    const unread = own.map((cell, row) => values[row] === null && !isNoValue(cell));
    const key = !unread.includes(true)
      ? values.map((value) => value?.toString() ?? "").join(";")
      : `#${column}`;
    if (!seen.has(key)) seen.set(key, column);
    const hint = hintFor(column);
    const excluded = excludedAs(values, own, hint, unread);
    figures.set(column, { column, number: decided, values, unread, hint, excluded, sameAs: seen.get(key)! });
  }
  // A constant amount beside a balance that moves by it is an amount, not a quantity.
  // Columns of the same values are looked at once.
  const moved = new Map<number, boolean>();
  for (const [column, figure] of figures) {
    if (!figure.excluded) continue;
    const key = figure.sameAs;
    if (!moved.has(key)) {
      const others = [...figures.values()].filter((other) => !other.excluded);
      moved.set(
        key,
        others.some((other) => movesBy(other, figure)),
      );
    }
    if (moved.get(key)) figures.set(column, { ...figure, excluded: null });
  }
  // Excluded only while another figure column is left to take the role.
  if ([...figures.values()].every((figure) => figure.excluded)) {
    for (const [column, figure] of figures) figures.set(column, { ...figure, excluded: null });
  }
  // An excluded column takes no role, so it stands for no other column.
  const leads = new Map<number, number>();
  for (const [column, figure] of figures) {
    if (figure.excluded) continue;
    if (!leads.has(figure.sameAs)) leads.set(figure.sameAs, column);
    figures.set(column, { ...figure, sameAs: leads.get(figure.sameAs)! });
  }
  const wordings = data.map((record) =>
    wordingOf(texts.map((column) => cells[record]![column] ?? "").join(" ")),
  );
  const optional = data.map((record, row) => {
    const own = cells[record]!;
    const neutral = marks !== null && sideOfWord(own[marks] ?? "") === "neutral";
    // A total or a balance may be labelled where the dates stand.
    const labelled = dates.some((column) => wordingOf(own[column] ?? "") !== "other");
    const undated = dates.every((column) => isNoValue(own[column] ?? ""));
    return neutral || labelled || wordings[row] !== "other" || undated;
  });
  const printedState = (record: number) =>
    stateColumns.flatMap((column) => (cells[record]![column] ?? "").trim() || []);
  // A state outside the data, or taken for a header: in a state column, a state word or a value the rows print too.
  const repeatedBy = stateColumns.map(valuesIn);
  const strayParts = (record: number): string[] =>
    bareRow(cells[record]!)
      ? stateColumns.flatMap((column, i) => {
          const value = (cells[record]![column] ?? "").trim();
          return value !== "" && (repeatedBy[i]!.has(value) || unsureWord(value)) ? [value] : [];
        })
      : [];
  const before = table.headerRecords.filter((record) => record < table.firstRecord);
  const between = table.headerRecords.filter(
    (record) => record > table.firstRecord && record <= table.lastRecord && strayParts(record).length > 0,
  );
  const after: string[] = [];
  for (const record of trailing) {
    const parts = strayParts(record);
    if (parts.length === 0) break;
    after.push(...parts);
  }
  const stray = new Set(between);
  const dataRows: StateRow[] = data.map((record, row) => {
    const empty = (column: number) => isNoValue(cells[record]![column] ?? "");
    const dated = !dates.every(empty);
    const figured = ![...figureCells.keys()].every(empty);
    // A printed balance or total is neither an operation nor a row of a state; a dated «Total» may be a shop.
    const other = wordings[row] === "balance" || (wordings[row] === "total" && !(dated && figured));
    return {
      record,
      parts: printedState(record),
      kind: other ? "other" : figured ? "operation" : "bare",
      dated,
      described: dated && texts.some((column) => !stateColumns.includes(column) && !empty(column)),
    };
  });
  // A row of a state taken for a header among the operations stands where it is printed.
  const stateRows = [
    ...dataRows,
    ...between.map((record): StateRow => ({ record, parts: strayParts(record), kind: "bare", dated: false })),
  ].sort((a, b) => a.record - b.record);
  const placed = placeStates({
    rows: stateRows,
    before: before.flatMap(strayParts),
    after,
  });
  const states = placed.parts
    .filter((_, i) => !stray.has(stateRows[i]!.record))
    .map((parts) => parts.join(STATE_JOINT) || null);
  const unsettled = states.map(
    (value) => value !== null && !passed.has(value) && knownMeaning(value) !== "passed",
  );
  marks ??= refundColumn(cells, data, texts);
  // Types tell rows apart only where no amount has a sign of its own: an answer for a type would turn a printed plus.
  const plus = (cell: string) => cell.includes("+") && parseNumber(cell, allows)?.sign === "plus-sign";
  const unsigned = [...figures.values()].every(
    ({ column, hint, values }) =>
      hint.balance || (values.every((value) => !value?.isNegative()) && !figureCells.get(column)!.some(plus)),
  );
  // Columns of direction words are weighed above; a second choice is not made over them.
  const balanced = [...figures.values()].some(({ hint }) => hint.balance);
  if (unsigned && words.length === 0) marks ??= typeColumn(cells, data, texts, balanced);
  // A column of currencies may stand between a balance and its mark.
  const sided = new Set(
    words.flatMap(({ column }) =>
      data.every((record) => {
        const cell = cells[record]![column] ?? "";
        return isNoValue(cell) || sideOfWord(cell) !== "neutral";
      })
        ? [column]
        : [],
    ),
  );
  for (const column of texts) {
    const marked = data.map((record) => cells[record]![column] ?? "").filter((cell) => !isNoValue(cell));
    const sides = marked.map(sideOfBalanceMark);
    if (sides.length > 0 && sides.every((side) => side === "in" || side === "out")) sided.add(column);
  }
  const money = new Set(currencies);
  const marksBeside = new Map(
    [...figures.keys()].flatMap((column) => {
      const found = [1, -1].flatMap((step) => {
        let at = column + step;
        while (money.has(at)) at += step;
        return sided.has(at) ? [at] : [];
      });
      return found.length > 0 ? [[column, found] as const] : [];
    }),
  );
  const columns = feeColumns(figures);
  const fees = takeLoose ? [...columns.fees, ...columns.loose] : columns.fees;
  const loose = takeLoose ? [] : columns.loose;
  // Taken for a fee, a column is no other money of the row.
  for (const column of takeLoose ? columns.loose : []) {
    const own = figures.get(column)!;
    figures.set(column, { ...own, hint: { ...own.hint, fee: true } });
  }
  const ofFee = (column: number) => namesFee(headers[column]!) || wordsOf(column).fee;
  const textFees = [...texts, ...dates].filter(ofFee).map((column) => ({
    column,
    filled: data.map((record) => !isNoValue(cells[record]![column] ?? "")),
  }));
  // The currencies each text may mean: one for a code, several for «$», none for a sign nobody knows. Each set once.
  const mentions = (texts: readonly string[], place: "header" | "cell") =>
    texts.flatMap((text) => {
      const { codes, shared } = mentionOf(text, place);
      return [...codes.map((code) => [code]), ...shared];
    });
  const beside = (column: number) => [
    ...mentions([headers[column]!], "header"),
    ...mentions(figureCells.get(column)?.map((cell) => besideOf(cell) ?? "") ?? [], "cell"),
  ];
  // A column of currencies, by its cells («EUR») or its name («eur», «Euro»), tells those of the amounts or of the fee.
  const currencyColumns = [...currencies, ...texts.filter((column) => namesCurrency(headers[column]!))].map(
    (column) => ({
      column,
      ofFee: ofFee(column),
      ofPurchase: ["original", "purchase"].includes(headerKind(headers[column]!) ?? ""),
      said: mentions([...new Set(data.map((record) => cells[record]![column] ?? ""))], "cell"),
    }),
  );
  const listed = (own: boolean) =>
    currencyColumns.filter((column) => column.ofFee === own).flatMap((column) => column.said);
  const once = (sets: readonly (readonly string[])[]) => [
    ...new Map(sets.map((set) => [set.join(), set])).values(),
  ];
  const printed = new Map(
    [...figures.keys()].filter((column) => !fees.includes(column)).map((column) => [column, beside(column)]),
  );
  const ofAmounts = once([...[...printed.values()].flat(), ...listed(false)]);
  const ofFees = once([...fees.flatMap(beside), ...listed(true)]);
  // With several currencies in the table the fee may be in any of them.
  const foreign = ofFees.some((fee) => ofAmounts.some((own) => !own.some((code) => fee.includes(code))));
  const unsure = fees.length > 0 && twinsDiffer(cells, data, headers, [...currencies, ...texts]);
  // Of two columns «Currency» that differ, either may be that of the fee.
  const ofRow = currencyColumns.filter((own) => own.ofFee || unsure).map((own) => own.column);
  const feeCodes = data.map((record, row) =>
    [
      ...mentions(
        fees.map((column) => besideOf(figureCells.get(column)?.[row] ?? "") ?? ""),
        "cell",
      ),
      ...mentions(
        ofRow.map((column) => cells[record]![column] ?? ""),
        "cell",
      ),
    ].join(" "),
  );
  const feeUnknown = data.map((record, row) =>
    [
      ...fees.map((column) => besideOf(figureCells.get(column)?.[row] ?? "") ?? ""),
      ...currencyColumns.map(({ column }) => cells[record]![column] ?? ""),
    ]
      .map((text) => text.trim())
      .filter(namesNone)
      .join(" "),
  );
  const feeDoubt = fees.length > 1 || fees.some((column) => givesBack(figures, column));
  return {
    fees,
    feeDoubt,
    feeUnsure: foreign || unsure,
    feeCurrencies: ofFees,
    feeCodes,
    feeUnknown,
    printsCurrency: new Set([...printed].flatMap(([column, own]) => (own.length > 0 ? [column] : []))),
    currencyListed: currencyColumns.some((own) => !own.ofFee && !own.ofPurchase && own.said.length > 0),
    looseFees: loose,
    textFees,
    stateColumns,
    states,
    unplaced: placed.unplaced,
    unsettled,
    data,
    optional,
    dates,
    moments: momentsOf(
      data.length,
      [...dates, ...times].map((column) => data.map((record) => cells[record]![column] ?? "")),
    ),
    figures,
    marks,
    currencies,
    texts,
    unreadColumns,
    headers,
    numberRefused,
    marksBeside,
  };
}

/** A text that stands for a currency and says which of none: «RMB», «₿». */
function namesNone(text: string): boolean {
  if (text === "" || isNoValue(text)) return false;
  const { codes, shared } = mentionOf(text, "cell");
  return codes.length === 0 && shared.every((candidates) => candidates.length === 0);
}

/**
 * Whether two currency columns of one name print different currencies in a row: nothing tells which of them is the
 * fee's.
 */
function twinsDiffer(
  cells: readonly (readonly string[])[],
  data: readonly number[],
  headers: readonly string[],
  columns: readonly number[],
): boolean {
  const byName = new Map<string, number[]>();
  for (const column of columns) {
    if (!namesCurrency(headers[column]!)) continue;
    const name = headers[column]!.toLowerCase().replace(/\s+/g, " ");
    const own = byName.get(name);
    if (own) own.push(column);
    else byName.set(name, [column]);
  }
  return [...byName.values()].some(
    (twins) =>
      twins.length > 1 &&
      data.some((record) => {
        const said = twins.flatMap((column) => {
          const cell = cells[record]![column] ?? "";
          if (isNoValue(cell)) return [];
          const { codes, shared } = mentionOf(cell, "cell");
          return [JSON.stringify([codes, shared, codes.length + shared.length > 0 ? "" : cell.trim()])];
        });
        return new Set(said).size > 1;
      }),
  );
}

/** A cell as `decideDirection` takes it. */
export function directionCell(
  figure: Figure,
  cell: string,
  /** The letters the number format of a book shows beside the value. */
  shown: string | null = null,
): DirectionCell | null {
  const { reading } = readNumberCell(figure.number, cell);
  if (reading.kind !== "value") return null;
  const parsed = figure.number.excel ? null : parseNumber(cell, allows);
  const word = [parsed?.before, parsed?.after].find((text) => !!text && allowsDirectionMark(text, "after"));
  const sign = parsed ? parsed.sign : reading.value.isNegative() ? "minus" : null;
  return { value: reading.value, sign, word: shown ?? word ?? null };
}

/** Whether the cell has money or an unread text. */
export const moves = (figure: Figure, row: number): boolean =>
  figure.unread[row]! || (!!figure.values[row] && !figure.values[row].isZero());

/**
 * The columns a header names as a fee that move money beside another column. A `loose` one also has money in a row of
 * its own: it may be a side of the amounts, so no arithmetic is done with it.
 */
function feeColumns(figures: ReadonlyMap<number, Figure>): {
  readonly fees: readonly number[];
  readonly loose: readonly number[];
} {
  const others = [...figures.values()].filter((f) => !f.hint.fee && !f.hint.balance && !f.excluded);
  const fees: number[] = [];
  const loose: number[] = [];
  for (const own of figures.values()) {
    if (!own.hint.fee) {
      if (own.hint.namesFee) loose.push(own.column);
      continue;
    }
    const rows = [...own.values.keys()].filter((row) => moves(own, row));
    const beside = rows.filter((row) => others.some((other) => moves(other, row)));
    if (beside.length > 0) (beside.length < rows.length ? loose : fees).push(own.column);
    // A printed zero beside the fee: the row has an amount, and the fee is not in it.
    else if (rows.some((row) => others.some((other) => other.values[row]?.isZero()))) loose.push(own.column);
  }
  return { fees, loose };
}

/** Fees of both signs that no gross and net columns explain: some are taken and some given back, no word says which. */
function givesBack(figures: ReadonlyMap<number, Figure>, column: number): boolean {
  const { values } = figures.get(column)!;
  const signs = new Set(values.flatMap((v) => (v && !v.isZero() ? [v.isNegative()] : [])));
  if (signs.size < 2) return false;
  const others = [...figures.values()].filter((f) => !f.hint.fee && !f.hint.balance && !f.excluded);
  return !others.some((gross) =>
    others.some(
      (net) =>
        gross !== net &&
        values.some((fee, row) => {
          const [before, after] = [gross.values[row], net.values[row]];
          return fee && !fee.isZero() && before && after && before.minus(fee.abs()).equals(after);
        }),
    ),
  );
}
