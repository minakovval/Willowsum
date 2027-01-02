// «The file and the person's answers → the result» (ENG-06 FR 3, FR 4, FR 5, FR 11; IMP-06 FR 2): the joint search over
// the readings of one statement table. An answer never patches a result: it runs the search again. A field is proven
// only when every set of roles whose balance chain holds agrees on it; in doubt it stays open.
import { Decimal, DomainError, isCurrencyCode } from "@willowsum/domain-kernel";

import {
  answerDateOrder,
  answerPrimaryDate,
  answerYear,
  dateQuestion,
  dateReader,
  dateReadings,
  decideDates,
  mainDates,
  oldLatestDate,
  readDateCell,
  operationDateMarks,
  type OperationDateMark,
  yearOffers,
  yearQuestion,
  type DateDecision,
  type MainDates,
  statementPeriod,
} from "../dates/column.ts";
import { parseDate, type DateOrder } from "../dates/parse.ts";
import { rowOrder, type DateColumn, type RowOrder } from "../direction/chain.ts";
import type { FormatSigns } from "../excel/shown.ts";
import { timeOrder } from "../facts/ties.ts";
import {
  answerDirection,
  askAgainstMarks,
  chainOf,
  decideDirection,
  DirectionError,
  type BalanceMeaning,
  type ChainState,
  type Direction,
  type DirectionAnswer,
  type DirectionChoice,
  type DirectionInput,
} from "../direction/decide.ts";
import { isTypeWord } from "../direction/type-words.ts";
import { sideOfBalanceMark, sideOfHeader, sideOfWord, type Side } from "../direction/words.ts";
import type { ColumnFacts } from "../facts/columns.ts";
import type { TableLayout } from "../layout.ts";
import { buildLedger, NothingToImportError, type OpenChoice, type RecordLedger } from "../ledger.ts";
import { numberQuestion, numberReader, readNumberCell, type NumberColumn } from "../numbers/column.ts";
import type { DecimalMark } from "../numbers/parse.ts";
import { layoutOf, type FoundTable } from "../table/find.ts";
import { namesBalance } from "../table/totals.ts";
import { columnRules } from "./column-rules.ts";
import {
  breakOf,
  columnsOfAmount,
  enumerate,
  scaledColumns,
  strangeBalances,
  heldOf,
  uncheckedMoney,
  MAX_WALKED_ROWS,
  type AmountColumns,
  type Broken,
  type ColumnIndex,
  type Enumeration,
  type RoleSet,
  type SharedWalk,
} from "./enumerate.ts";
import {
  feeCell,
  includedFees,
  isNet,
  isRateOrNumber,
  looseFee,
  uncheckedFees,
  type FeeCell,
} from "./fee.ts";
import { isMcc, isNoAmount, rateProofOf } from "./rate-proof.ts";
import {
  moneyOf,
  unreadCurrencyOf,
  type CurrencyChoice,
  type DebitedAnswer,
  type Money,
  type MoneyResult,
  type RowMoney,
} from "./money.ts";
import { mentionOf } from "../currency/mention.ts";
import { CURRENCY_WORDS } from "../currency/words.ts";
import { dateRole } from "../words/hints.ts";
import { balanceSignOf } from "./balance-sign.ts";
import {
  daysOf,
  endsShareCurrency,
  figureLines,
  mentionWithBeside,
  printedFigures,
  type Days,
  type FigureLine,
} from "../status/figures.ts";
import { breakPairs, NO_BREAKS } from "../status/breaks.ts";
import { looksOf } from "../status/looks.ts";
import { brokenStatus, markOf, placeOfBreak, statusOf, type ReadingStatusInput } from "../status/reading.ts";
import { fileStatusOf, type FileStatus, type PreviousStatement } from "../status/decide.ts";
import { reportOf, type ReportRow } from "./report.ts";
import { namesPurchase } from "../owed/decide.ts";
import { belowZero, markedSides, marksAgainstBalance } from "./overdrawn.ts";
import { besideOf, directionCell, mayBeMoney, namesFee, namesMoney, readTable, type Table } from "./roles.ts";
import { splitOf } from "./split.ts";
import {
  knownMeaning,
  MAX_PROVEN_STATES,
  signOutside,
  STATE_MEANINGS,
  stateVariants,
  type StateMeaning,
} from "./state.ts";

export type RecordClassValue = OpenChoice["variants"][number];

export interface RecordClassAnswer {
  readonly record: number;
  readonly value: RecordClassValue;
}

/** What a person answered about one table. Columns are the table's. */
export interface TableAnswers {
  /** The first record of the table answered about: an answer never passes to another table. */
  readonly table: number;
  readonly roles?: RoleSet;
  readonly dateOrder?: DateOrder;
  readonly year?: number;
  /** «Рік правильний»: the year of the `old-year` field as shown; another one closes nothing. */
  readonly oldYear?: number;
  readonly primaryDate?: number;
  readonly number?: DecimalMark;
  /**
   * The `row` of a row answer is the record, not a place among the operations, which the other answers change. A record
   * that is no operation of the present reading is refused; answers are read once the amount is settled.
   */
  readonly direction?: readonly DirectionAnswer[];
  /** Read once the amount is settled, as the typed amounts are. */
  readonly currency?: CurrencyChoice;
  /** Amounts of the account typed for records of `money.typable`, one row each. */
  readonly debited?: readonly DebitedAnswer[];
  /** What records of `record-class` are; a record that was not asked about is refused. */
  readonly recordClasses?: readonly RecordClassAnswer[];
  /** «Ці гроші пройшли рахунком?» by state value (ENG-07 FR 10). */
  readonly states?: readonly { readonly value: string; readonly meaning: StateMeaning }[];
  /** «Комісія вже в сумі?» (ENG-03 FR 8). */
  readonly feeIncluded?: boolean;
}

export interface SearchInput {
  readonly cells: readonly (readonly string[])[];
  readonly table: FoundTable;
  readonly uploadedOn: string;
  readonly period?: readonly [string, string];
  /** Columns of numeric cells of a book. */
  readonly excel?: ReadonlySet<number>;
  /** What the number formats of a book add to the columns (ENG-13 FR 7). */
  readonly formats?: FormatSigns;
  /** What the printed balance counts; null: the chain proves no direction. */
  readonly balanceMeans: BalanceMeaning | null;
  /** The person chose an account with money and no line of the file speaks of a debt (FR 5). */
  readonly signCloses?: boolean;
  /** The account line and the file header above the table. */
  readonly lines?: readonly string[];
  /** Currency of the account the person chose. */
  readonly chosenCurrency?: string | null;
  /** Country of the bank, two letters: it only orders variants. */
  readonly country?: string | null;
  readonly answers?: TableAnswers;
  /**
   * Records of `cells` above or below the table that speak of it: its printed balances and turnovers are read there and
   * in the table itself (ENG-07 FR 4). Nothing else outside the table is read.
   */
  readonly around?: readonly number[];
  /** The account of the table and the statement before it, where the caller knows them. */
  readonly account?: string | null;
  readonly previous?: PreviousStatement | null;
}

export type OpenField =
  | { readonly field: "number"; readonly variants: readonly DecimalMark[] }
  | { readonly field: "date-order"; readonly variants: readonly DateOrder[] }
  /** FR 5: the year of the latest date written without one; `record` is the row of that date. */
  | {
      readonly field: "year";
      readonly columns: readonly number[];
      readonly record: number;
      /** The years to offer, the likeliest first, with example rows as each dates them. */
      readonly offered: readonly {
        readonly year: number;
        readonly reads: readonly { readonly record: number; readonly date: string }[];
      }[];
    }
  | { readonly field: "primary-date"; readonly variants: readonly number[] }
  /** «Чи правильний рік?»: the latest date of the main column leaves its year in doubt (FR 3). */
  | {
      readonly field: "old-year";
      readonly column: number;
      readonly record: number;
      readonly date: string;
      readonly year: number;
    }
  | { readonly field: "amount"; readonly variants: readonly AmountColumns[] }
  | { readonly field: "balance"; readonly variants: readonly (number | null)[] }
  /** Null where types or single rows are asked: `direction` has their fields. */
  | { readonly field: "direction"; readonly variants: readonly DirectionChoice[] | null }
  /**
   * The records of the operations whose amount is unknown for a reason other than an open direction: both a debit and a
   * credit, or no value stated. No net amount is guessed.
   */
  | { readonly field: "row-amount"; readonly records: readonly number[] }
  /** What changed the account: one currency of it, or each row's own. */
  | { readonly field: "currency"; readonly variants: readonly CurrencyChoice[] }
  /** Operations of `by-row` whose row prints no code: the same answer with `rest` closes it. */
  | { readonly field: "row-currency"; readonly records: readonly number[] }
  /** One per state value that is not proven: `record` is an example, `count` the rows that print it. */
  | {
      readonly field: "state";
      readonly value: string;
      readonly record: number;
      readonly count: number;
      readonly variants: readonly StateMeaning[];
      readonly chosen: null;
    }
  /** Whether the amounts hold the fee already (ENG-03 FR 8): `record` is an example. */
  | {
      readonly field: "fee";
      readonly record: number;
      readonly amount: Decimal;
      readonly fee: Decimal;
      readonly variants: readonly ("included" | "separate")[];
      readonly chosen: null;
    }
  /** One per record that may be a balance or a total printed where operations are (ENG-08 FR 8). */
  | {
      readonly field: "record-class";
      readonly record: number;
      readonly variants: OpenChoice["variants"];
    };

export interface SearchOperation {
  readonly record: number;
  readonly date: string | null;
  /**
   * What the account moves by, a fee beside the printed amount taken off; signed. Null while its direction is open, the
   * `fee` field is open for its row, or while `row-amount` lists its record.
   */
  readonly amount: Decimal | null;
  /** Without a sign; counted in `amount`, never beside it. */
  readonly fee: Decimal | null;
  readonly balance: Decimal | null;
  /** Of `amount`; null while open. */
  readonly currency: string | null;
  /** The purchase, beside the amount of the account and never in its place. */
  readonly original: RowMoney["original"];
  readonly columnCurrency?: RowMoney["columnCurrency"];
  /**
   * `fee-unchecked`: «комісію не звірено»; `state-unplaced`: a state printed beside may be of this row. Both ask for
   * the row to be looked at. With them the marks of the date in the main column (ENG-04 FR 3, FR 7).
   */
  readonly marks: readonly (
    RowMoney["marks"][number] | "fee-unchecked" | "state-unplaced" | OperationDateMark
  )[];
  readonly rateDate?: string;
  /** «В обробці»: outside the balance, the sums and the counts of the status; `date` may be null. */
  readonly pending?: true;
}

export interface SearchReading {
  /**
   * The header lines and rows of this table: find a record by its `index`, not its place. Amounts and balances are taken
   * from `operations`: here a row of two values holds their sum, and an open balance keeps its value.
   */
  readonly ledger: RecordLedger;
  readonly operations: readonly SearchOperation[];
  /** The records of the operations oldest first (ENG-06 FR 6); null while the order is not settled. */
  readonly chronological: readonly number[] | null;
}

export interface SearchResult {
  /** The first record of the table. */
  readonly table: number;
  readonly columns: ColumnFacts;
  readonly open: readonly OpenField[];
  /** Null while open. */
  readonly amount: AmountColumns | null;
  /** Null while open and where there is none: `open` tells which. */
  readonly balance: ColumnIndex | null;
  readonly direction: Direction | null;
  /** The record of each `direction.rows[i]`, told also while there is no reading. */
  readonly directionRecords: readonly number[];
  /** What the direction was read from, and the description of each of its rows: for money or debt (ENG-05 FR 7). */
  readonly rowsRead: { readonly input: DirectionInput; readonly descriptions: readonly string[] } | null;
  readonly dates: DateDecision | null;
  /** The records `mainDates.dates` is aligned with. */
  readonly dataRecords: readonly number[];
  /** Null until the main date and its reading are known. */
  readonly mainDates: MainDates | null;
  /** Null while nothing may be shown. */
  readonly reading: SearchReading | null;
  /** The sides turned on printed balances come from words nobody reads (`overdrawn.ts`). */
  readonly unreadMarks?: true;
  /** «Не сходиться»: where the balance chain breaks. */
  readonly breaks: Broken | null;
  /** ENG-07 FR 2: by currency of the shown operations; null while nothing is shown and nothing breaks. */
  readonly status: FileStatus | null;
  /** The role sets the chain does not rule out; none under a person's roles that read operations. */
  readonly live: readonly RoleSet[];
  /** What the chain of the shown set does; null while the amount is open. */
  readonly chain: ChainState["state"] | null;
  /** Null while the amount is open. */
  readonly money: MoneyResult | null;
  /** Proven or answered; null while open and where there is no fee to take. */
  readonly feeIncluded: boolean | null;
  /** Every record of the table that is no operation of `reading`, with its reason: nothing vanishes. */
  readonly report: readonly ReportRow[];
  /** The bound of checked sets was spent: what is open stays open. */
  readonly exhausted: boolean;
  readonly checkedSets: number;
  /** Output only, read by nothing in the search: the columns of `dates.columns`, in their order. */
  readonly dateColumns: readonly number[];
  /** Output only: how each column of figures was decided to be written. */
  readonly numberColumns: ReadonlyMap<number, NumberColumn>;
  /** Output only: what the choice of the amount and balance columns stands on; null — nothing that proves it. */
  readonly chosenBy: "proof" | "person" | null;
  /** While no reading is shown, the one currency the currency column says the account is in; null — nothing is told. */
  readonly unreadCurrency: string | null;
  /** Whether a column beside the sum's may yet be a balance, once the columns are chosen. */
  readonly balancePossible: boolean;
}

export class SearchError extends DomainError {
  constructor(code: "ANSWERS_OF_ANOTHER_TABLE" | "ANSWER_INVALID") {
    super(code, "The answer does not belong to this table");
  }
}

const invalid = () => new SearchError("ANSWER_INVALID");

/** Stands for a date the search does not know yet: the ledger then takes the row as dated. */
const SOME_DATE = "2000-01-01";

/** Rows of whole reads one choice holds at most; a ledger row and its direction take some kilobytes. */
const MAX_KEPT_ROWS = 250_000;
/**
 * Rows read through the ledger by all searches of one call, each search counted as one read. Past it nothing is proven.
 */
export const MAX_READ_ROWS = 1_500_000;
/** Rows read to tell the currency of a sum not chosen yet, over all its columns and all tables. Past it none is told. */
export const MAX_TOLD_ROWS = 1_500_000;
/**
 * Characters of an ordinary row at most. A row read is spent once for each whole such length an average row of the table
 * has, so a file of long cells spends more, and one of ordinary rows exactly its rows.
 */
export const ORDINARY_ROW_CHARS = 2_000;
/** Readings of the dates one `Work` holds at most; the oldest goes first and is read again when asked. */
export const MAX_HELD_DATED = 32;
/** The walks of `enumerate` over all its calls: the table as read, with a loose fee, and under another decimal mark. */
export const MAX_SHARED_WALKED_ROWS = 3 * MAX_WALKED_ROWS;

/**
 * What one call of `searchTable` or `readingsToShow` spends and may reuse; never kept after it. It serves one table of
 * one file: `tables`, `dated` and `figures` are not keyed by the file.
 */
export interface Work extends SharedWalk {
  rows: number;
  /** Apart from `rows`: a currency not told proves nothing less of the rest of the file. */
  told: number;
  /** Rows of whole reads one choice may hold. */
  readonly kept: number;
  /** Tables as read, by what of the answers they hang on. */
  readonly tables: Map<string, Prepared>;
  /** The reads of the sets under the answers of the latest context only, so one context's reads are held at most. */
  readonly judged: { context: string; reads: Map<string, Read | null> };
  /** The dates of a table as read, by the answers about dates: no other answer moves them. */
  readonly dated: Map<string, Dated>;
  /** Entries `dated` holds at most. */
  readonly heldDated: number;
  /** The lines that print a figure: no answer moves them. */
  figures: readonly FigureLine[] | null;
}

type Dated = Pick<Context, "dates" | "readings"> & { readonly main: MainDates | null };

export const newWork = ({
  rows = MAX_READ_ROWS,
  told = MAX_TOLD_ROWS,
  walked = MAX_SHARED_WALKED_ROWS,
  kept = MAX_KEPT_ROWS,
  heldDated = MAX_HELD_DATED,
} = {}): Work => ({
  rows,
  told,
  kept,
  walked,
  cut: false,
  tables: new Map(),
  judged: { context: "", reads: new Map() },
  dated: new Map(),
  heldDated,
  figures: null,
});

/** By the data rows of a table: what one read of each of them spends. */
const weights = new WeakMap<readonly number[], number>();

/** The rows one read of the table spends of `Work.rows`. */
function costOf({ cells }: SearchInput, { data }: Table): number {
  let weight = weights.get(data);
  if (weight === undefined) {
    let chars = 0;
    for (const record of data) for (const cell of cells[record]!) chars += cell.length;
    weight = Math.max(1, Math.floor(chars / (ORDINARY_ROW_CHARS * data.length || 1)));
    weights.set(data, weight);
  }
  return data.length * weight;
}

/** What every set of roles is tried against. */
interface Context {
  readonly input: SearchInput;
  readonly work: Work;
  readonly table: Table;
  readonly dates: DateDecision | null;
  /** By date column, its readings by data row. */
  readonly readings: readonly DateColumn[];
  readonly dateColumn: number;
  readonly readDate: TableLayout["readDate"];
  /** The side each header names, by column: read once, whatever the number of sets. */
  readonly sides: readonly (Side | null)[];
  /** The person's answers about records, by record. */
  readonly classes: ReadonlyMap<number, RecordClassValue>;
  /** The person's answers about state values. */
  readonly meanings: ReadonlyMap<string, StateMeaning>;
  readonly orderUnknown: boolean;
  /** The lines that print a figure, in the table and `around` it: read once. */
  readonly figureLines: readonly FigureLine[];
  readonly main: ReturnType<typeof mainDates> | null;
  /** The printed period as the date code reads it. */
  readonly period: Days["period"];
}

/**
 * The ledger of the header lines and the rows of this table alone, by the records of the file: another table is read by
 * its own search. What stands above is not walked, else a file of many tables costs the square of its records.
 */
function ledgerOf(cells: SearchInput["cells"], layout: TableLayout, table: Table): RecordLedger {
  const moments = new Map(table.data.map((record, row) => [record, table.moments[row]]));
  let from = layout.firstRecord;
  for (const header of layout.headerRecords) from = Math.min(from, header);
  const shifted = (records: ReadonlySet<number>) => new Set([...records].map((record) => record - from));
  const ledger = buildLedger(cells.slice(from, layout.lastRecord + 1), {
    ...layout,
    balanceRecords: shifted(layout.balanceRecords),
    totalRecords: shifted(layout.totalRecords),
    operationRecords: shifted(layout.operationRecords ?? new Set()),
    headerRecords: shifted(layout.headerRecords),
    doubtfulHeaders: shifted(layout.doubtfulHeaders ?? new Set()),
    firstRecord: layout.firstRecord - from,
    lastRecord: layout.lastRecord - from,
    moments: new Map(
      [...moments].flatMap(([record, moment]) => (moment === undefined ? [] : [[record - from, moment]])),
    ),
  });
  return {
    ...ledger,
    records: ledger.records.map((record) => ({
      ...record,
      ...(moments.get(record.index + from) !== undefined && { moment: moments.get(record.index + from)! }),
      index: record.index + from,
      continuationOf: record.continuationOf === null ? null : record.continuationOf + from,
    })),
    openStates: ledger.openStates.map((state) => ({
      ...state,
      records: state.records.map((record) => record + from),
    })),
    openChoices: ledger.openChoices.map((choice) => ({ ...choice, record: choice.record + from })),
    failedChecks: ledger.failedChecks.map((record) => record + from),
    balances: ledger.balances.map((balance) => ({ ...balance, record: balance.record + from })),
  };
}

/** One set of roles read through the ledger. */
interface Read {
  readonly set: RoleSet;
  readonly ledger: RecordLedger;
  /** The operations the chain and the direction are read from. */
  readonly operations: RecordLedger["records"];
  /** Those of rows that did not move the account in this reading. */
  readonly aside: RecordLedger["records"];
  /** State values the chain proves: true where the money moved. */
  readonly proven?: ReadonlyMap<string, boolean>;
  /** Neither way holds: with one unproven value the file does not add up, with more a mix was not tried. */
  readonly stuck?: "mismatch" | "untried";
  readonly direction: DirectionInput;
  readonly chain: ChainState;
  /** No record of the table is left unread or undecided. */
  readonly clean: boolean;
  /** A column of marks may be the sign of the balance: the balance proves no direction. */
  readonly unsure?: boolean;
  /** The side each row is marked with, beside balances printed without a sign. */
  readonly sides?: NonNullable<ReturnType<typeof markedSides>>;
  /** The marks say the opposite of what the unsigned balances prove: one question for the table, on these rows. */
  readonly overdrawn?: DirectionInput;
  /** The marks that `overdrawn` turns are words nobody reads. */
  readonly unreadMarks?: true;
  /** The person has taken those marks: the balances are below zero. The rows as printed, for money or debt. */
  readonly below?: DirectionInput;
  /** The fee is taken off beside the amount. */
  readonly separate: boolean;
  /** Only what the sets are compared by is kept; `whole` reads the set again. */
  readonly slim?: {
    readonly twin: boolean;
    /** The signs it and its twin give, with the printed ends and without. */
    readonly signs?: readonly [readonly string[], readonly string[]];
  };
  /** The printed rate proves the amount column, where no balance chain does (ENG-05 FR 4). */
  readonly byRate?: boolean;
  /** Nothing tells whether the amounts hold the fee; `twin` is the other reading where it may be the true one. */
  readonly feeOpen?: boolean;
  readonly twin?: Read | undefined;
}

/** What `choose` tells the sets apart by; the rows are read again where they are needed. */
const slimRead = (read: Read, rival: boolean): Read => {
  const { set, ledger, chain, clean, stuck, separate, feeOpen, twin, unsure, overdrawn, sides } = read;
  return {
    set,
    ledger: { openChoices: ledger.openChoices } as RecordLedger,
    operations: [],
    aside: [],
    direction: null as never,
    chain: { ...chain, holding: [] },
    clean,
    separate,
    slim: { twin: !!twin, ...(rival && { signs: [signsBoth(read, true), signsBoth(read, false)] }) },
    ...(stuck && { stuck }),
    ...(unsure && { unsure }),
    ...(overdrawn && { overdrawn }),
    ...(sides && { sides }),
    ...(feeOpen && { feeOpen }),
  };
};

const withoutEnds = (one: Read): Read =>
  one.direction.opening || one.direction.closing
    ? { ...one, direction: { ...one.direction, opening: null, closing: null } }
    : one;

const signsBoth = (read: Read, withEnds: boolean): string[] =>
  (read.twin ? [read, read.twin] : [read]).map((one) =>
    signsOf(decideAny((withEnds ? one : withoutEnds(one)).direction)),
  );

/** A read with its rows; it was told before, so it is read whatever the bound. */
const whole = (context: Context, read: Read): Read => (read.slim ? judgeFee(context, read.set, true)! : read);

/** The ledger of one set, shared by its reads: it hangs on neither the rows set outside nor the fee. */
interface Built {
  ledger?: RecordLedger | null;
}

function readSet(
  context: Context,
  set: RoleSet,
  out: ReadonlySet<number>,
  separate: boolean,
  built: Built,
): Read | null {
  context.work.rows -= costOf(context.input, context.table);
  const { input, table } = context;
  const { cells, table: found } = input;
  const amounts = columnsOfAmount(set.amount);
  const named = (value: RecordClassValue) =>
    new Set([...context.classes].flatMap(([record, own]) => (own === value ? [record] : [])));
  const layout = layoutOf(found, {
    dateColumn: context.dateColumn,
    amountColumns: amounts,
    balanceColumn: set.balance,
    stateColumn: table.stateColumns,
    descriptionColumns: table.texts,
    balanceRecords: named("balance"),
    totalRecords: named("total"),
    operationRecords: named("operation"),
    orderUnknown: context.orderUnknown,
    readDate: context.readDate,
    readFigure: numberReader(new Map([...table.figures].map(([column, f]) => [column, f.number]))),
    readState: (value) => {
      const passed = knownMeaning(value) === "passed" || context.meanings.get(value) === "passed";
      return { pending: !passed, open: !passed && !context.meanings.has(value) };
    },
  });
  if (built.ledger === undefined) {
    try {
      built.ledger = ledgerOf(cells, layout, table);
    } catch (error) {
      if (!(error instanceof NothingToImportError)) throw error;
      built.ledger = null;
    }
  }
  const { ledger } = built;
  if (!ledger) return null;
  // A line taken for a header may be a row after all: the ledger tells, and its money must not be left out.
  const headers = new Set(found.headerRecords);
  const own = ledger.records.filter(({ index }) => index >= found.firstRecord || headers.has(index));
  const all = own.filter((record) => record.class === "operation");
  const moved = all.filter((record) => !out.has(record.index));
  // With no row that moved, the direction is read from the rows themselves, without a balance.
  const operations = moved.length > 0 ? moved : all.map((record) => ({ ...record, balance: null }));
  const aside = moved.length > 0 ? all.filter((record) => out.has(record.index)) : [];
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  const rows = operations.map((record) => rowOf.get(record.index));
  // The columns of the table do not have a header line.
  const at = <T>(column: readonly (T | null)[]) =>
    rows.map((row) => (row === undefined ? null : column[row]!));
  const figures = [...table.figures.values()];
  const days = daysAmong(context, operations);
  const ends = printedFigures(
    context.figureLines,
    {
      mark: markOf(table, set),
      means: context.input.balanceMeans,
      operations: new Set(operations.map((record) => record.index)),
      currency: undefined,
      several: false,
    },
    days,
  );
  const [opening, closing] = [ends.opening, ends.closing].map((end) =>
    end && "value" in end ? end.value : null,
  );
  // Ends in two currencies are not the two ends of one balance.
  const both = !!opening && !!closing && endsShareCurrency(context.figureLines, null, [], days);
  const parts = partsFor(table, set);
  const direction: DirectionInput = {
    rows: operations.map((record, i) => ({
      // A line taken for a header has no row: it goes with the row of the operation before it.
      ...(parts && { part: parts[rows[i] ?? rows[i - 1] ?? 0]! }),
      cells: amounts.map((column) => figureCell(context, column, record.index)),
      type: table.marks === null ? null : (cells[record.index]![table.marks] ?? ""),
      balance: record.balance,
      ...(record.moment !== undefined && { moment: record.moment }),
      fee: separate ? (feeCell(table, rowOf.get(record.index) ?? -1)?.fee ?? null) : null,
    })),
    headers: amounts.map((column) => table.headers[column]!),
    headerSides: amounts.map((column) => context.sides[column]!),
    balanceMeans: input.balanceMeans,
    // The ends of one balance say nothing of several.
    opening: both && !parts ? opening : null,
    closing: both && !parts ? closing : null,
    headerContradicts:
      [...amounts, ...(set.balance === null ? [] : [set.balance])].some(
        (column) => table.figures.get(column)!.hint.contradicts,
      ) || balanceTurned(context, set.balance, operations),
    dateColumns: context.readings.map((column) => column.map(at)),
    others: figures
      .filter((f) => !amounts.includes(f.column) && f.column !== set.balance && !f.excluded)
      .map((f) => at(f.values)),
  };
  // A line that prints a figure of the table is read, as that figure.
  const printing = figureRecords(context.figureLines, all);
  const unread =
    own.some((record) => record.class === "unrecognised" && !printing.has(record.index)) ||
    // The columns were searched without such a line, so nothing is proven for it.
    operations.some((record) => headers.has(record.index)) ||
    // A fee that is not read and not in the amounts leaves their sum unknown.
    (separate && operations.some((record) => feeCell(table, rowOf.get(record.index) ?? -1)?.unread));
  // Beside rows set outside, one balance among those that moved links nothing: there is nothing to hold or to break.
  const none = out.size > 0 && operations.filter((record) => record.balance !== null).length < 2;
  const chain: ChainState = none ? { state: "unknown", evidential: false, holding: [] } : chainOf(direction);
  const read = { set, ledger, operations, aside, direction, chain, clean: !unread, separate };
  return none ? read : byMarks(context, bySignOfBalance(context, read));
}

/** The days the rows run between, where their dates are read in one way. */
function daysAmong({ table, main, readings, period }: Context, operations: RecordLedger["records"]) {
  const read = main ? readings[main.column] : undefined;
  if (!main || read?.length !== 1) return null;
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  return daysOf(
    operations.map(({ index }) => read[0]![rowOf.get(index) ?? -1]),
    period,
  );
}

/** An amount or balance cell as the direction takes it. */
const figureCell = ({ input, table }: Context, column: ColumnIndex, record: number) =>
  directionCell(
    table.figures.get(column)!,
    input.cells[record]![column] ?? "",
    input.formats?.word(record, column) ?? null,
  );

/** Marks of the amounts beside balances printed without a sign (`overdrawn.ts`). */
function byMarks({ input, table }: Context, read: Read): Read {
  const { set, direction } = read;
  if (set.balance === null || typeof set.amount !== "number") return read;
  const beside = table.marksBeside.get(set.amount) ?? [];
  const columns = table.texts.map((column) => ({
    marks: read.operations.map((record) => input.cells[record.index]![column] ?? ""),
    beside: beside.includes(column),
  }));
  const found = marksAgainstBalance(direction, columns, !read.unsure);
  if (found?.says === "against") {
    return { ...read, overdrawn: found.input, ...(found.unread && { unreadMarks: found.unread }) };
  }
  const sides = markedSides(direction, columns);
  const own = sides ? { ...read, sides } : read;
  return found ? { ...own, direction: found.input, chain: found.chain } : own;
}

/** The person has taken the marks: the balances they were printed against are below zero. */
function asMarked({ input }: Context, chosen: Chosen): Chosen {
  const { read } = chosen;
  const answer = input.answers?.direction?.findLast(({ field }) => field === "table");
  if (!read?.overdrawn || answer?.value !== "as-marked") return chosen;
  const direction = belowZero(read.overdrawn);
  const record = <T extends RecordLedger["records"][number]>(own: T): T =>
    own.balance && !own.balance.isNegative() ? { ...own, balance: own.balance.negated() } : own;
  return {
    ...chosen,
    read: {
      ...read,
      below: read.direction,
      overdrawn: direction,
      direction,
      chain: chainOf(direction),
      operations: read.operations.map(record),
      aside: read.aside.map(record),
      ledger: { ...read.ledger, records: read.ledger.records.map(record) },
    },
  };
}

/** A column of marks beside the balance may be its sign (`balance-sign.ts`): the balances are then signed by it. */
function bySignOfBalance({ input, table }: Context, read: Read): Read {
  const columns = read.set.balance === null ? undefined : table.marksBeside.get(read.set.balance);
  if (!columns) return read;
  const beside = new Map(
    columns.map((column) => [
      column,
      read.operations.map((record) => input.cells[record.index]![column] ?? ""),
    ]),
  );
  const { signed, doubt } = balanceSignOf(read.direction, read.chain, beside, table.marks);
  if (!signed) return doubt ? { ...read, unsure: true } : read;
  const turned = new Set([...signed.rows].map((row) => read.operations[row]!.index));
  const record = <T extends RecordLedger["records"][number]>(own: T): T =>
    turned.has(own.index) ? { ...own, balance: own.balance!.negated() } : own;
  return {
    ...read,
    direction: signed.direction,
    chain: signed.chain,
    operations: read.operations.map(record),
    ledger: { ...read.ledger, records: read.ledger.records.map(record) },
  };
}

/**
 * Whether a printed balance is marked as the other side of zero («5 100,00 DB» of money, «20,00 CR» of a debt). It is
 * read by its size, so the chain would run backwards and turn every sign round: it proves nothing then.
 */
function balanceTurned(
  context: Context,
  balance: ColumnIndex | null,
  operations: RecordLedger["records"],
): boolean {
  if (balance === null) return false;
  const against = context.input.balanceMeans === "debt" ? "in" : "out";
  return operations.some(({ index }) => {
    const cell = figureCell(context, balance, index);
    return !!cell?.word && !cell.value.isZero() && sideOfWord(cell.word) === against;
  });
}

/** The currency of each data row, where the balance of this set prints a running balance of each. */
const partsFor = ({ split }: Table, set: RoleSet): readonly string[] | null =>
  split && split.balance === set.balance ? split.parts : null;

const holds = ({ clean, chain }: Read) => clean && chain.state === "holds" && chain.evidential;
const fails = ({ clean, chain }: Read) => clean && chain.state === "broken";

/**
 * A set of roles read under the states (ENG-07 FR 10): the balance is tried with each unproven value's rows inside the
 * account and outside it. A value is proven where every way that does not break has it on one side. The ways double with
 * each value, not with the rows: past MAX_PROVEN_STATES only «all inside» and «all outside» are read.
 */
function judgeWays(
  context: Context,
  set: RoleSet,
  separate: boolean,
  built: Built,
  left: () => boolean,
): Read | null {
  const { data, states, unsettled } = context.table;
  const out = new Set<number>();
  const open = new Map<string, number[]>();
  states.forEach((value, row) => {
    if (value === null) return;
    const meaning = context.meanings.get(value);
    if (meaning && meaning !== "passed") out.add(data[row]!);
    else if (!meaning && unsettled[row]) {
      const records = open.get(value);
      if (records) records.push(data[row]!);
      else open.set(value, [data[row]!]);
    }
  });
  if (!left()) return null;
  const inside = readSet(context, set, out, separate, built);
  if (!inside || open.size === 0 || set.balance === null) return inside;
  const values = [...open];
  const complete = values.length <= MAX_PROVEN_STATES;
  const all = complete ? (1 << values.length) - 1 : 1;
  // Bit i of a way: the rows of value i are outside.
  const ways: { readonly way: number; readonly read: Read }[] = [{ way: 0, read: inside }];
  for (let way = 1; way <= all; way++) {
    const aside = values.flatMap(([, records], i) => (!complete || way & (1 << i) ? records : []));
    if (!left()) return null;
    const read = readSet(context, set, new Set([...out, ...aside]), separate, built);
    if (read) ways.push({ way, read });
  }
  const unbroken = ways.filter(({ read }) => !fails(read));
  if (unbroken.length === 0) {
    return { ...inside, stuck: complete || values.length === 1 ? "mismatch" : "untried" };
  }
  const base = (ways.find(({ read }) => holds(read)) ?? unbroken[0]!).read;
  if (!complete || !unbroken.some(({ read }) => holds(read))) return base;
  const records = new Map(inside.ledger.records.map((record) => [record.index, record]));
  const proven = new Map<string, boolean>();
  values.forEach(([value, own], i) => {
    const sides = new Set(unbroken.map(({ way }) => (way & (1 << i)) === 0));
    const [moved] = sides;
    if (sides.size !== 1 || own.some((record) => records.get(record)!.balance === null)) return;
    // A row without a date is an operation only while it is pending: the chain does not book it.
    if (moved && own.some((record) => records.get(record)!.date === null)) return;
    proven.set(value, moved!);
  });
  return { ...base, proven };
}

const ids = new WeakMap<object, number>();
let lastId = 0;
const idOf = (own: object): number => ids.get(own) ?? (ids.set(own, ++lastId), lastId);

/** Everything a read of a set hangs on, beside the set and the fee. */
function contextKey({ input, table, classes, meanings }: Context): string {
  const { dateOrder, year, primaryDate } = input.answers ?? {};
  const answers = [dateOrder, year, primaryDate, [...meanings], [...classes]];
  return JSON.stringify([idOf(table.figures), !!table.feeDoubt, ...answers]);
}

/**
 * `judgeWays` once per context. Past the bound of rows the set is not read and the call is `cut`; `must`: a person's
 * own columns are read whatever the bound.
 */
function judge(context: Context, set: RoleSet, separate: boolean, built: Built, must: boolean): Read | null {
  const { work } = context;
  const key = contextKey(context);
  if (work.judged.context !== key) {
    work.judged.context = key;
    work.judged.reads = new Map();
  }
  const own = JSON.stringify([set.amount, set.balance, separate]);
  const known = work.judged.reads.get(own);
  if (known !== undefined) return known;
  let spent = false;
  const read = judgeWays(context, set, separate, built, () => {
    if (must || work.rows > 0) return true;
    work.cut = spent = true;
    return false;
  });
  if (!spent && work.judged.reads.size * context.table.data.length < work.kept) {
    work.judged.reads.set(own, read);
  }
  return read;
}

/** Whether these amounts have a fee beside them that may or may not be in them. */
function hasFee(table: Table, amount: AmountColumns): boolean {
  const [column] = table.fees;
  return (
    column !== undefined &&
    !table.feeDoubt &&
    !columnsOfAmount(amount).includes(column) &&
    table.data.some((_, row) => feeCell(table, row)!.fee)
  );
}

/**
 * The set read with the fee in the amounts or beside them (ENG-03 FR 8). Only a chain that holds in one reading and
 * breaks in the other proves it, which takes a checked row with a fee. A third column that is this one before the fee
 * proves nothing: which of the two moved the account hangs on the direction.
 */
function judgeFee(context: Context, set: RoleSet, must = false): Read | null {
  const { table, input } = context;
  const built: Built = {};
  const read = (separate: boolean) => judge(context, set, separate, built, must);
  if (!hasFee(table, set.amount)) return read(false);
  const answer = input.answers?.feeIncluded;
  if (answer !== undefined) return read(!answer);
  const included = read(false);
  const separate = included && read(true);
  if (!separate) return included;
  if (holds(included!) && fails(separate)) return included;
  if (holds(separate) && fails(included!)) return separate;
  // Without a balance both readings count as broken: nothing is told, so the question stays.
  const [first, second] =
    fails(included!) && !fails(separate) ? [separate, included!] : [included!, separate];
  return { ...first, feeOpen: true, twin: fails(second) ? undefined : second };
}

/** A gross column whose fee gives a live net column in every row reads the same operations as it: the net one stands. */
function withoutGross(table: Table, reads: readonly Read[]): readonly Read[] {
  return reads.filter(
    (gross) =>
      !gross.separate ||
      gross.feeOpen ||
      !reads.some(
        ({ set, separate }) =>
          !separate &&
          set.balance === gross.set.balance &&
          typeof set.amount === "number" &&
          typeof gross.set.amount === "number" &&
          isNet(table, set.amount, set.balance, gross.set.amount),
      ),
  );
}

const operationsKey = ({ operations, aside, proven, separate, feeOpen }: Read): string =>
  [...operations, ...aside]
    .sort((a, b) => a.index - b.index)
    .map((record) => `${record.index}:${record.amount?.abs().toString()}`)
    .join(";") + JSON.stringify([...(proven ?? []), separate && !feeOpen]);

interface Chosen {
  /** The set whose ledger is shown; null while the amount is open. */
  readonly read: Read | null;
  readonly amount: AmountColumns | null;
  readonly balance: ColumnIndex | null | undefined;
  /** Every set the answer must hold for: the direction is proven only when all give one. */
  readonly rivals: readonly Read[];
  readonly live: readonly RoleSet[];
  /** The ledger of a person's columns that read no operation, for the report. */
  readonly unused?: Read | null;
  /** No reading: with its one unproven state either way, the file does not add up. */
  readonly stuck?: Read | undefined;
  /** The records to ask the class of, also while no reading is shown. */
  readonly asked: readonly OpenChoice[];
  /** The amount is the only column there is, and the printed ends did not prove it. */
  readonly unproven?: true;
}

/** Every record one of these readings asks about, the first reading's variants standing. */
function askedByAny(reads: readonly Read[]): OpenChoice[] {
  const asked = new Map<number, OpenChoice>();
  for (const { ledger } of reads) {
    for (const choice of ledger.openChoices) {
      if (!asked.has(choice.record)) asked.set(choice.record, choice);
    }
  }
  return [...asked.values()].sort((a, b) => a.record - b.record);
}

/** While no reading is shown, only what every live set asks: another set's question may be no question. */
function askedByAll(reads: readonly Read[]): OpenChoice[] {
  const counts = new Map<number, number>();
  for (const { ledger } of reads) {
    for (const { record } of ledger.openChoices) counts.set(record, (counts.get(record) ?? 0) + 1);
  }
  return askedByAny(reads).filter((choice) => counts.get(choice.record) === reads.length);
}

/** One answer may open the next question, and every round reads the whole table again: the work stays bounded. */
export const MAX_CLASS_ROUNDS = 8;

/**
 * The person's answers about records. Each must answer a question that is shown: of the file as it is read without it,
 * one answer opening the next, so they are taken in rounds.
 */
function recordClasses(context: Context, found: Enumeration): ReadonlyMap<number, RecordClassValue> {
  const given = context.input.answers?.recordClasses ?? [];
  const applied = new Map<number, RecordClassValue>();
  const pending = new Map(given.map(({ record, value }) => [record, value]));
  if (pending.size !== given.length) throw invalid();
  for (let round = 0; pending.size > 0; round++) {
    if (round === MAX_CLASS_ROUNDS) throw invalid();
    const before = pending.size;
    for (const { record, variants } of choose({ ...context, classes: applied }, found).asked) {
      const value = pending.get(record);
      if (value === undefined || !(variants as readonly RecordClassValue[]).includes(value)) continue;
      applied.set(record, value);
      pending.delete(record);
    }
    // Past the bound no question is shown, so none can be refused: the search stays open.
    // A person's columns are read in full, so their answers are still checked.
    if (context.work.cut && !context.input.answers?.roles) break;
    if (pending.size === before) throw invalid();
  }
  return applied;
}

function answeredRoles(table: Table, roles: RoleSet): RoleSet {
  const columns = [...columnsOfAmount(roles.amount), ...(roles.balance === null ? [] : [roles.balance])];
  const figures = columns.every((column) => table.figures.has(column));
  if (!figures || new Set(columns).size !== columns.length) throw new SearchError("ANSWER_INVALID");
  return roles;
}

/**
 * The set the chain or the printed ends prove, else the one the printed rate proves (ENG-05 FR 4). Where the two name
 * different columns neither is taken: the person says which.
 */
function choose(context: Context, found: Enumeration): Chosen {
  const own = chooseByProof(context, found);
  const { input, table, work } = context;
  if (input.answers?.roles || found.exhausted || work.cut) return own;
  const proof = rateProofOf(input.cells, table);
  if (!proof || own.amount === proof.amount) return own;
  const asked = { ...own, read: null, amount: null, rivals: [], stuck: undefined };
  if (own.amount !== null) return asked;
  const other = found.survivors.some((set) => {
    if (set.amount === proof.amount) return false;
    const read = judgeFee(context, set);
    // As in `chooseByProof`: a record left unread may be what breaks the chain. A chain whose order within one printed
    // second is open (ENG-06 FR 3) is not ruled out either.
    return !read || (read.set.balance !== null && (read.chain.state !== "broken" || !read.clean));
  });
  if (other) return own;
  // A balance that does not add up with the column proves nothing either way: the column is read without it.
  let set = { amount: proof.amount, balance: proof.balance };
  let read = judgeFee(context, set, true);
  if (set.balance !== null && read?.chain.state !== "holds") {
    set = { ...set, balance: null };
    read = judgeFee(context, set, true);
  }
  if (!read || read.operations.length === 0) return own;
  return {
    read: { ...read, byRate: true },
    amount: set.amount,
    balance: set.balance,
    rivals: [read],
    live: [set],
    asked: askedByAny([read]),
  };
}

function chooseByProof(context: Context, found: Enumeration): Chosen {
  const roles = context.input.answers?.roles;
  if (roles) {
    const read = judgeFee(context, answeredRoles(context.table, roles), true);
    if (read && read.operations.length > 0) {
      const asked = askedByAny([read]);
      return { read, amount: roles.amount, balance: roles.balance, rivals: [read], live: [], asked };
    }
    // Columns that read no operation answer nothing: the amount is asked again.
    const balance = found.balances.length > 1 ? undefined : null;
    const asked = read ? askedByAny([read]) : [];
    return { read: null, amount: null, balance, rivals: [], live: found.survivors, unused: read, asked };
  }
  const nothing = {
    read: null,
    amount: null,
    balance: found.balances.length > 1 ? undefined : null,
    rivals: [],
    asked: [],
  };
  // A spent bound leaves sets unseen, so nothing is proven and no ledger is worth building.
  if (found.exhausted) return { ...nothing, live: found.survivors };
  const reads: Read[] = [];
  const keys: string[] = [];
  let kept = 0;
  for (const set of found.survivors) {
    const read = judgeFee(context, set);
    // A set left unread may be the true one, and so may the other reading of its fee.
    if (context.work.cut) return { ...nothing, live: found.survivors };
    if (!read) continue;
    kept += context.table.data.length * (read.twin ? 2 : 1);
    keys.push(operationsKey(read));
    // While the sets still agree this one may be asked its signs, so they are told before its rows are let go.
    reads.push(
      kept <= context.work.kept
        ? read
        : slimRead(
            read,
            keys.every((key) => key === keys[0]),
          ),
    );
  }
  // A set with no record read at all was not ruled out either: it may be the true one.
  if (reads.length < found.survivors.length) return { ...nothing, live: found.survivors };
  // A record left unread may be what breaks the chain of a true set: such a set is not ruled out.
  const live = withoutGross(
    context.table,
    reads.filter((read) => read.chain.state !== "broken" || !read.clean || read.stuck === "untried"),
  );
  const evidential = live.filter((read) => read.chain.evidential && read.clean);
  const [best] = evidential;
  const sets = live.map((read) => read.set);
  const keyOf = (read: Read) => keys[reads.indexOf(read)];
  if (
    !best ||
    live.some((read) => keyOf(read) !== keyOf(best)) ||
    strangeBalances(context.table, best.set).length > 0 ||
    uncheckedMoney(context.table, best.set).length > 0
  ) {
    const printed = best ? null : byPrintedEnds(context, found, live);
    if (printed) return printed;
    const stuck = live.length === 0 ? reads.find((read) => read.stuck === "mismatch") : undefined;
    return { ...nothing, live: sets, asked: askedByAll(live), stuck: stuck && whole(context, stuck) };
  }
  const balance = live.every((read) => read.set.balance === best.set.balance) ? best.set.balance! : undefined;
  const asked = askedByAny([best, ...live]);
  const read = whole(context, best);
  return { read, amount: best.set.amount, balance, rivals: live, live: sets, asked };
}

/** What each operation prints of a currency: its whole line, and the text right beside its amount. */
const rowMentions = ({ input }: Context, { set, operations }: Read) =>
  operations.map(({ index }) => {
    const cells = input.cells[index]!;
    return mentionWithBeside(
      cells.join(" "),
      columnsOfAmount(set.amount).map((column) => besideOf(cells[column] ?? "")),
    );
  });

/**
 * A file without a balance column that prints both ends of one balance (ENG-07 FR 2, FR 4): they stand in for the chain,
 * only where one set of columns can be the amount at all, every record is read and no other money stands beside it. The
 * ends must then prove every sign, or add up under neither (the difference is told); ends that fit both ways, another
 * currency than the rows or an account whose kind is unknown leave the fields open.
 */
function byPrintedEnds(context: Context, found: Enumeration, live: readonly Read[]): Chosen | null {
  const [amount] = found.amounts;
  if (context.figureLines.length === 0 || live.length > 0 || found.survivors.length > 0) return null;
  // Two figure columns are a question of their own, and a column named a balance holds no amounts.
  if (found.amounts.length !== 1 || typeof amount !== "number") return null;
  const { hint } = context.table.figures.get(amount)!;
  if (hint.balance || hint.fee || hint.namesFee || hint.contradicts || hint.quantity) return null;
  // `uncheckedMoney` looks beside a balance and there is none: money that is not read may be the amounts themselves.
  const { data, headers, texts, currencies, figures, unreadColumns } = context.table;
  if (unreadColumns.some(({ filled }) => filled.some(Boolean))) return null;
  const cellsOf = (column: number) => data.map((record) => context.input.cells[record]![column] ?? "");
  // Whole figures that grow by one are taken for a counter and codes for currencies, whatever the header says of money.
  // A quantity is no money, unless its name speaks of money too («Paid units») beside a column nobody names an amount.
  const counted = [...figures.values()].filter(
    ({ column, excluded, hint: own }) =>
      excluded && (!own.quantity || (!hint.amount && namesMoney(headers[column]!))),
  );
  const beside = [...texts, ...currencies, ...counted.map((own) => own.column)];
  if (beside.some((column) => mayBeMoney(headers[column]!, cellsOf(column), hint.amount))) return null;
  const only = judgeFee(context, { amount, balance: null }, true);
  if (!only || context.work.cut) return null;
  const { set, direction, operations, clean, feeOpen } = only;
  if (!clean || feeOpen || operations.length === 0 || direction.balanceMeans === null) return null;
  if (!direction.opening || !direction.closing) return null;
  const days = daysAmong(context, only.operations);
  if (!endsShareCurrency(context.figureLines, null, rowMentions(context, only), days)) return null;
  const read = whole(context, only);
  const decided = decideAny(read.direction);
  const proven = decided.rows.every((row) => row.amount !== null);
  if (!proven && endsOff(read, decided) === null) return null;
  const byNumbers = decided.rows.every((row) => row.amount !== null && row.rule.basis === "proof");
  return {
    read,
    amount: set.amount,
    balance: null,
    rivals: [read],
    live: [set],
    asked: askedByAny([read]),
    ...(!byNumbers && { unproven: true as const }),
  };
}

const signsOf = (direction: Direction): string =>
  direction.rows.map((row) => row.amount?.toString() ?? "?").join(";");

/**
 * What the choice of columns stands on, for account memory. The role rules call every chosen column proven, also one
 * that is only the single candidate beside ends that do not add up: here the balance chain must hold, or the printed
 * ends must prove every sign, and every live set must name the same columns.
 */
function chosenBy(context: Context, { read, live }: Chosen): SearchResult["chosenBy"] {
  if (!read) return null;
  if (context.input.answers?.roles) return "person";
  const own = JSON.stringify(read.set);
  if (!read.clean || live.some((set) => JSON.stringify(set) !== own)) return null;
  if (read.set.balance !== null)
    return read.chain.state === "holds" && read.chain.evidential ? "proof" : null;
  // Printed ends that do not add up leave every row without its amount.
  return decideAny(read.direction).rows.every((row) => row.amount !== null) ? "proof" : null;
}

/** The sum opening to closing moves by, when it is neither that of the amounts nor its opposite. */
function wrongSum(
  { opening, closing, rows }: DirectionInput,
  amounts: readonly (Decimal | null)[],
): Decimal | null {
  if (!opening || !closing || amounts.some((amount) => amount === null)) return null;
  const fees = rows.reduce((all, row) => all.plus(row.fee ?? closing.minus(closing)), closing.minus(closing));
  const sum = amounts.reduce<Decimal>((all, amount) => all.plus(amount!), fees.negated());
  const change = closing.minus(opening);
  return change.equals(sum) || change.equals(sum.negated()) ? null : change;
}

/** By the input itself, which nobody changes after it is built: the same rows are not decided twice. */
const decidedAny = new WeakMap<DirectionInput, Direction>();
function decideAny(input: DirectionInput): Direction {
  const known = decidedAny.get(input);
  if (known) return known;
  const made = decideAnew(input);
  decidedAny.set(input, made);
  return made;
}

/**
 * Ends that add up under no sign of what the chain proves do not contradict it: they are the figure that fails the
 * check, so the proof stands. Ends that fit the opposite signs leave the direction open.
 */
function decideAnew(input: DirectionInput): Direction {
  const direction = decideDirection(input);
  if (!input.opening || direction.rows.every((row) => row.amount !== null)) return direction;
  const alone = decideDirection({ ...input, opening: null, closing: null });
  const amounts = alone.rows.map((row) => row.amount);
  return wrongSum(input, amounts) ? alone : direction;
}

/** With signs still open: the difference of the closing balance when the printed signs and their opposite fail. */
function endsOff({ direction: input }: Read, direction: Direction): string | null {
  const open = direction.rule?.basis === "open" && direction.rows.every((row) => row.amount === null);
  if (!open || input.rows.some((row) => row.type !== null || row.fee)) return null;
  const printed = input.rows.map((row) => {
    const [cell, ...more] = row.cells.filter((c) => c && !c.value.isZero());
    return cell && more.length === 0 ? cell.value : null;
  });
  if (input.headers.length !== 1) return null;
  const change = wrongSum(input, printed);
  if (!change) return null;
  return change.minus(printed.reduce<Decimal>((all, v) => all.plus(v!), change.minus(change))).toFixed();
}

/** The side a row prints for its own amount: the sign of the number, else the name of its column; null for none. */
function printedSide({ headers, headerSides }: DirectionInput, { cells }: DirectionInput["rows"][number]) {
  const column = cells.findIndex((cell) => cell && !cell.value.isZero());
  if (column < 0) return null;
  const { value, sign } = cells[column]!;
  const [own, twin] = [headerSides?.[column] ?? null, headerSides?.[1 - column] ?? null];
  const named = own ?? (headers.length === 2 && twin ? (twin === "in" ? "out" : "in") : null);
  const signed = value.isNegative() ? "out" : sign === "plus-sign" ? "in" : null;
  // A name and a sign that say two things say nothing.
  return named && signed && named !== signed ? null : (signed ?? named);
}

/**
 * Whether the balance turns the printed signs or sides of the amounts while no balance has a sign: an account in the
 * red whose balances are printed as sizes gives the same figures, so the person is asked. A card's debt prints so.
 */
function againstSigns(input: DirectionInput, { kind, rule, rows }: Direction): boolean {
  if (input.balanceMeans !== "money" || input.rows.some((row) => row.balance?.isNegative())) return false;
  // A mark or a word of a side is turned only by the rule of the whole table.
  if (kind === "mark" && rule?.basis === "proof" && rule.value === "reversed") return true;
  return rows.some(({ rule: own, amount }, i) => {
    if (own.basis !== "proof" || !amount || amount.isZero()) return false;
    const side = printedSide(input, input.rows[i]!);
    return side !== null && side !== (amount.isNegative() ? "out" : "in");
  });
}

/** The direction of the shown set: proven by the chain only where every rival reads it the same (ENG-06 FR 3). */
function directionOf(context: Context, chosen: Chosen, withEnds = true): Direction | null {
  if (!chosen.read) return null;
  const strip = (one: Read): Read => (withEnds ? one : withoutEnds(one));
  const read = strip(chosen.read);
  const decided = chosen.rivals.flatMap(
    (rival) => rival.slim?.signs?.[withEnds ? 0 : 1] ?? signsBoth(whole(context, rival), withEnds),
  );
  const safe = read.clean && !read.unsure && new Set(decided).size === 1;
  const unproven =
    read.direction.balanceMeans === null ? read.direction : { ...read.direction, balanceMeans: null };
  // A format that cannot be told may hide the signs: nothing is proven (ENG-13 edge case 7).
  const columns = [...columnsOfAmount(read.set.amount), read.set.balance];
  const hidden = columns.some((column) => column !== null && context.input.formats?.unknown.has(column));
  // Marks printed beside balances are a question of their own: the sign does not answer it.
  const closes =
    context.input.signCloses === true &&
    read.clean &&
    !hidden &&
    !read.overdrawn &&
    !read.sides &&
    // A type column is outside the exception, whether or not its words are read (ENG-05 FR 7).
    !mayHaveTypeColumn(context, read) &&
    !uncheckedBalance(context, read) &&
    !purchasesComeIn(context, read);
  const taken = (input: DirectionInput) => decideAny(closes ? { ...input, signCloses: true } : input);
  let direction = read.overdrawn
    ? decideAny(marksAlone(read.overdrawn))
    : taken(safe && !hidden ? read.direction : unproven);
  // Whoever has told a row has told the signs: the answer is held against the proof.
  const told = context.input.answers?.direction?.some((answer) => answer.field === "row");
  if (!told && !read.overdrawn && againstSigns(read.direction, direction)) direction = taken(unproven);
  if (read.sides && !read.overdrawn) direction = askAgainstMarks(direction, read.sides);
  for (const answer of context.input.answers?.direction ?? []) {
    // A row outside the direction takes its answer where its amount is signed.
    if (answer.field === "row" && read.aside.some((record) => record.index === answer.row)) continue;
    direction =
      answer.field === "row" ? answerRow(direction, read, answer) : answerDirection(direction, answer);
  }
  return direction;
}

/** A header that names the type or the side of an operation, and not the type of a card or an account. */
const TYPE_HEADER =
  /^\s*(?:(?:transaction|operation|payment|entry|booking|trans\.?|txn)\s+)?(?:type|code|type\s*\/\s*code|direction)\s*(?::\s*)?$|^\s*type\s+of\s+(?:transaction|operation|payment|entry)\s*$|^\s*(?:тип|вид|код|напрям|напрямок)(?:\s+(?:операції|транзакції|платежу|проведення))?\s*$|^\s*(?:dr?|debit)\s*\/\s*(?:cr?|credit)\s*$|^\s*(?:дебет|дт)\s*\/\s*(?:кредит|кт)\s*$|^\s*(?:buchungsart|umsatzart|typ\s+(?:operacji|transakcji)|rodzaj\s+(?:operacji|transakcji)|tipo\s+de\s+(?:operación|movimiento))\s*$/iu;
/** Names of a column of types or of descriptions: of types only where the values repeat. */
const MAYBE_TYPE_HEADER = /^\s*(?:transaction|operation|buchungstext|операція|транзакція)\s*$/iu;

/**
 * FR 5: a column mostly of marks of a side («D», «CR.») or of words of a type, or one of short single words that has a
 * word of a side or only two repeating words, may say which rows are money out: with such a column the signs do not
 * close the direction. So may a column headed as a type and one of two repeating values, whatever their words or codes.
 */
function mayHaveTypeColumn({ input, table }: Context, read: Read): boolean {
  if (read.direction.rows.some((row) => row.type !== null)) return true;
  const valuesOf = (column: number) =>
    read.operations.flatMap((record) => input.cells[record.index]![column]?.trim().toLowerCase() || []);
  const named = table.headers.some((header, at) => {
    const sure = TYPE_HEADER.test(header ?? "");
    if (!sure && !MAYBE_TYPE_HEADER.test(header ?? "")) return false;
    const values = valuesOf(at);
    const kinds = new Set(values).size;
    return kinds > 1 && (sure || 2 * kinds <= values.length);
  });
  if (named) return true;
  // Two whole codes («1», «2») in a column of no role may be the two sides.
  const taken = [read.set.balance, ...columnsOfAmount(read.set.amount)];
  const coded = [...table.figures.values()].some(({ column }) => {
    if (taken.includes(column)) return false;
    const codes = valuesOf(column);
    return (
      codes.length > 2 && new Set(codes).size === 2 && codes.every((code) => /^\p{Nd}{1,3}$/u.test(code))
    );
  });
  if (coded) return true;
  return table.texts.some((column) => {
    const marks = valuesOf(column);
    const sided = marks.filter((mark) => sideOfBalanceMark(mark) !== null).length;
    if (sided > 0 && 2 * sided >= marks.length) return true;
    // Words of a type («Payment», «Deposit», «Fee»), however many: signed sums leave such a column without a role.
    const types = marks.filter(isTypeWord);
    if (new Set(types).size > 1 && 2 * types.length >= marks.length) return true;
    if (new Set(marks).size === 2 && marks.length > 2) return true;
    if (!marks.every((mark) => mark.length <= 12 && !/\s|\p{N}/u.test(mark))) return false;
    return marks.some((mark) => sideOfWord(mark) !== null);
  });
}

/**
 * FR 5: the file prints a balance that the chosen columns do not hold the signs against: a line of one, or a column
 * headed as one that is in no role.
 */
function uncheckedBalance({ input, table, figureLines }: Context, { set, operations }: Read): boolean {
  // «Balance brought forward» in a row that is no operation: it is compared with nothing.
  const counted = new Set(operations.map(({ index }) => index));
  const told = table.data.some(
    (record) =>
      !counted.has(record) && table.texts.some((column) => namesBalance(input.cells[record]![column] ?? "")),
  );
  const lines = figureLines.some(
    ({ kind }) => kind === "opening" || kind === "closing" || kind === "balanceOn",
  );
  const spare = [...table.figures.values()].some(
    // «Balance amount», «Сума залишку» name a balance too, unless the column is read as the amount.
    ({ column, hint }) =>
      hint.balance && column !== set.balance && !columnsOfAmount(set.amount).includes(column),
  );
  return lines || told || (set.balance === null && spare);
}

/** FR 5: half or more of the rows that name a purchase have a plus: the file may write its expenses so. */
function purchasesComeIn({ input, table }: Context, read: Read): boolean {
  const bought = read.operations.flatMap((record, row) => {
    const { cells, type } = read.direction.rows[row]!;
    const value = cells[0]?.value;
    const words = [...table.texts.map((column) => input.cells[record.index]![column] ?? ""), type ?? ""];
    return value && !value.isZero() && namesPurchase(words.join(" ")) ? [value] : [];
  });
  const plus = bought.filter((value) => !value.isNegative()).length;
  return bought.length > 0 && plus * 2 >= bought.length;
}

/** The rows with their marks and no balance to prove them: the whole table is one question, «as marked» first. */
const marksAlone = (input: DirectionInput): DirectionInput => ({
  ...input,
  rows: input.rows.map((row) => ({ ...row, balance: null })),
  balanceMeans: null,
  opening: null,
  closing: null,
});

/** A row answer goes to the operation of its record, wherever the re-read has put it. */
function answerRow(
  direction: Direction,
  read: Read,
  answer: Extract<DirectionAnswer, { field: "row" }>,
): Direction {
  const row = read.operations.findIndex((record) => record.index === answer.row);
  if (row < 0) throw new SearchError("ANSWER_INVALID");
  const { rule, amount } = direction.rows[row]!;
  // The other answers may have let the chain prove this row since it was asked: equal is taken, contrary refused.
  if (rule.basis === "proof" && amount) {
    if (!amount.isZero() && amount.isNegative() !== (answer.value === "out")) {
      throw new DirectionError("DIRECTION_PROVEN", answer.row);
    }
    return direction;
  }
  return answerDirection(direction, { ...answer, row });
}

/** FR 6: the chain orders the operations of a day; without a balance the file does. */
function chronologicalOf(read: Read, direction: Direction): readonly number[] | null {
  const records = read.operations.map((record) => record.index);
  if (read.set.balance === null) {
    return rowOrder(read.direction.dateColumns) === "newest-first" ? [...records].reverse() : records;
  }
  const choice = direction.rule?.value;
  const orders = read.chain.holding.filter((way) => !choice || !way.choice || way.choice === choice);
  const distinct = new Map(orders.map((way) => [way.chronological.join(), way.chronological]));
  // Answers to single rows leave both orders of the chain: the one their signs add up in is taken.
  const kept = [...distinct.values()].filter(
    (order) => distinct.size === 1 || addsUp(read, direction, order),
  );
  return kept.length === 1 ? kept[0]!.map((row) => records[row]!) : null;
}

/** The signed amounts move the printed balance in this order, printed after its operation or before it. */
function addsUp({ direction: input }: Read, direction: Direction, order: readonly number[]): boolean {
  const { balanceMeans } = input;
  if (balanceMeans === null) return false;
  const parts = new Map<string, number[]>();
  for (const row of order) {
    const part = input.rows[row]!.part ?? "";
    const own = parts.get(part);
    if (own) own.push(row);
    else parts.set(part, [row]);
  }
  return [0, 1].some((after) =>
    [...parts.values()].every((own) =>
      own.slice(1).every((row, i) => {
        const [before, balance] = [input.rows[own[i]!]!.balance, input.rows[row]!.balance];
        const amount = direction.rows[own[i + 1 - after]!]!.amount;
        if (!before || !balance || !amount) return false;
        const fee = input.rows[own[i + 1 - after]!]!.fee;
        const moved = fee ? amount.minus(fee) : amount;
        return (balanceMeans === "money" ? before.plus(moved) : before.minus(moved)).equals(balance);
      }),
    ),
  );
}

/** The break is told from the rows read: a line taken for a header may be one of them. */
function breakOfRead({ input, table }: Context, read: Read): ReturnType<typeof breakOf> {
  const aside = new Set(read.aside.map((record) => record.index));
  const data = [...new Set([...table.data, ...read.operations.map((record) => record.index)])]
    .filter((record) => !aside.has(record))
    .sort((a, b) => a - b);
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  const figures = new Map(
    [...table.figures].map(([column, figure]) => {
      const rows = data.map((record) => {
        const row = rowOf.get(record);
        if (row !== undefined) return { value: figure.values[row]!, unread: figure.unread[row]! };
        const cell = input.cells[record]![column] ?? "";
        const { reading } = readNumberCell(figure.number, cell);
        const value = reading.kind === "value" ? reading.value : null;
        return { value, unread: reading.kind === "unreadable" };
      });
      return [
        column,
        { ...figure, values: rows.map((r) => r.value), unread: rows.map((r) => r.unread) },
      ] as const;
    }),
  );
  const optional = data.map((record) => table.optional[rowOf.get(record) ?? -1] ?? false);
  let part = table.split?.parts[0];
  const split = table.split
    ? {
        balance: table.split.balance,
        parts: data.map((record) => (part = table.split!.parts[rowOf.get(record) ?? -1] ?? part!)),
      }
    : null;
  const moments = data.map((record) => table.moments[rowOf.get(record) ?? -1]);
  const rows: Table = { ...table, data, optional, moments, figures, unsettled: [], split };
  return breakOf(rows, scaledColumns(rows), [read.set]);
}

function datesOf(input: SearchInput, table: Table): DateDecision | null {
  const { answers, period } = input;
  if (table.dates.length === 0) {
    const told = [answers?.dateOrder, answers?.year, answers?.primaryDate];
    if (told.some((answer) => answer !== undefined)) throw invalid();
    return null;
  }
  let decision = decideDates({
    columns: table.dates.map((column) => ({
      cells: table.data.map((record) => input.cells[record]![column] ?? ""),
      ...dateRole(table.headers[column]!),
    })),
    uploadedOn: input.uploadedOn,
    ...(period ? { period } : {}),
  });
  if (answers?.dateOrder) decision = orderAnswered(decision, answers.dateOrder);
  if (answers?.year !== undefined) decision = yearAnswered(decision, answers.year);
  if (answers?.primaryDate !== undefined) {
    decision = primaryAnswered(decision, table.dates.indexOf(answers.primaryDate));
  }
  return decision;
}

// An answer that cannot apply is refused; one equal to what is proven is taken.

/** With several date columns the order may apply to one of them only. */
function orderAnswered(decision: DateDecision, order: DateOrder): DateDecision {
  const next = answerDateOrder(decision, order);
  const applied = next.columns.some((column, i) => column !== decision.columns[i]);
  const proven = decision.columns.some(
    ({ rule }) => rule.value === order || rule.because === "same-both-ways",
  );
  if (!applied && !proven) throw invalid();
  return next;
}

function yearAnswered(decision: DateDecision, year: number): DateDecision {
  if (!Number.isInteger(year) || year < 1970 || year > 9999) throw invalid();
  // The year may be asked only once an open order is answered.
  const orders = decision.columns.flatMap(({ rule }) =>
    rule.basis === "open" ? (rule.alive as readonly DateOrder[]) : [],
  );
  const asked =
    yearQuestion(decision) || orders.some((order) => yearQuestion(answerDateOrder(decision, order)));
  if (!asked) {
    const read = decision.columns.flatMap((column) =>
      column.cells.flatMap((cell) => {
        const { reading } = readDateCell(column, cell);
        return reading.kind === "value" ? [reading.value] : [];
      }),
    );
    if (read.length === 0 || read.some((date) => Number(date.slice(0, 4)) !== year)) throw invalid();
  }
  return answerYear(decision, year);
}

function primaryAnswered(decision: DateDecision, position: number): DateDecision {
  const { primary } = decision;
  if (position < 0) throw invalid();
  if (primary?.basis === "open" && primary.alive.includes(String(position))) {
    return answerPrimaryDate(decision, position);
  }
  if (primary && primary.value !== String(position) && primary.because !== "same-in-all-rows")
    throw invalid();
  return decision;
}

/**
 * One question per table (ENG-04): by the operations that move money, so neither a total line nor a row of 0,00, nor one
 * whose state did not or has not passed vouches for the year. Where none of them has a date that vouches, every
 * operation speaks.
 */
function oldYearField(
  { input, table, dates, main, figureLines }: ReturnType<typeof contextOf>,
  read: Read | null,
  amounts: readonly AmountColumns[],
  typable: readonly number[],
  states: ReturnType<typeof rowStates>,
): OpenField[] {
  if (!dates || !main) return [];
  const figured = new Set(figureLines.map((line) => line.record));
  const operations = new Set(
    read
      ? [...read.operations, ...read.aside].map((record) => record.index)
      : table.data.filter((r) => !figured.has(r)),
  );
  const sets = (read ? [read.set.amount] : amounts).map(columnsOfAmount);
  const purchases = new Set(typable);
  // While the amount is open a row moves where any column that may be it prints more than zero: a zero beside it says
  // nothing, else an extra column of zeros (a discount, a tax) would ask about the year of a recent file. A column
  // named as the balance is no such column: a balance stands still beside a row that moves nothing.
  const flows = sets.filter((columns) => !columns.some((column) => table.figures.get(column)!.hint.balance));
  const shows = (row: number) =>
    (flows.length > 0 ? flows : sets).some((columns) =>
      columns.some((column) => table.figures.get(column)!.values[row]?.isZero() === false),
    );
  const moves = (record: number, row: number) =>
    !states.voided.has(record) &&
    !states.pending.has(record) &&
    (purchases.has(record) || shows(row) || feeCell(table, row)?.fee?.isZero() === false);
  const rows = table.data.flatMap((record, row) => (operations.has(record) ? [{ record, row }] : []));
  const moving = rows.filter(({ record, row }) => moves(record, row));
  const [witnesses, all] = [moving, rows].map((own) => own.map(({ row }) => row)) as [number[], number[]];
  const found = oldLatestDate(dates.columns[main.column]!, witnesses, all);
  const year = Number(found?.date.slice(0, 4));
  if (!found || input.answers?.oldYear === year) return [];
  const column = table.dates[main.column]!;
  return [{ field: "old-year", column, record: table.data[found.row]!, date: found.date, year }];
}

/** The records of the figure lines with one number that stand outside the operations. */
function figureRecords(lines: readonly FigureLine[], operations: RecordLedger["records"]): Set<number> {
  const first = operations[0]?.index ?? Infinity;
  const last = operations.at(-1)?.index ?? -Infinity;
  return new Set(
    lines.flatMap((line) =>
      line.number && (line.record < first || line.record > last) ? [line.record] : [],
    ),
  );
}

/** The records that may print a figure of the table: its own, its header lines excepted, and those `around` it. */
function speaking({ cells, table, around = [] }: SearchInput): Set<number> {
  const records = new Set(around.filter((record) => record >= 0 && record < cells.length));
  for (let record = table.firstRecord; record <= Math.min(table.lastRecord, cells.length - 1); record++) {
    records.add(record);
  }
  for (const header of table.headerRecords) records.delete(header);
  return records;
}

function contextOf(
  input: SearchInput,
  table: Table,
  work: Work,
): Context & { readonly main: MainDates | null } {
  const { dateOrder, year, primaryDate } = input.answers ?? {};
  const key = JSON.stringify([idOf(table.data), dateOrder, year, primaryDate]);
  let dated = work.dated.get(key);
  if (!dated) {
    const read = datesOf(input, table);
    dated = {
      dates: read,
      main: read && !yearQuestion(read) ? mainDates(read) : null,
      readings: read?.columns.map(dateReadings) ?? [],
    };
    if (work.dated.size >= work.heldDated) work.dated.delete(work.dated.keys().next().value!);
    work.dated.set(key, dated);
  }
  const { dates, main, readings } = dated;
  const primary = dates?.primary?.value;
  const position = main?.column ?? (primary ? Number(primary) : 0);
  const reader = dates ? dateReader(dates.columns[position]!) : null;
  const readDate: TableLayout["readDate"] = (cell) => {
    const reading = reader?.(cell) ?? { kind: "unreadable" };
    if (main || reading.kind !== "unreadable" || !parseDate(cell)) return reading;
    return { kind: "value", value: SOME_DATE };
  };
  return {
    input,
    work,
    table,
    dates,
    main,
    readings,
    dateColumn: table.dates[position] ?? 0,
    readDate,
    sides: table.headers.map(sideOfHeader),
    figureLines: (work.figures ??= figureLines(input.cells, speaking(input))),
    period: dates && input.period ? statementPeriod(input.period, input.uploadedOn) : null,
    classes: new Map(),
    meanings: new Map((input.answers?.states ?? []).map(({ value, meaning }) => [value, meaning])),
    orderUnknown: !main,
  };
}

/** The records of the reading that are no money moved: `pending` are its operations still, `voided` none. */
interface RowStates {
  readonly pending: ReadonlySet<number>;
  readonly voided: ReadonlySet<number>;
}

function rowStates({ table, meanings }: Context, read: Read | null): RowStates {
  const pending = new Set<number>();
  const voided = new Set<number>();
  table.states.forEach((value, row) => {
    if (value === null) return;
    const meaning = meanings.get(value);
    if (meaning === "void") voided.add(table.data[row]!);
    else if (meaning === "pending") pending.add(table.data[row]!);
    else if (!meaning && table.unsettled[row] && !read?.proven?.get(value)) pending.add(table.data[row]!);
  });
  return { pending, voided };
}

/** The signed amount of every operation by record, those outside the direction from their own marks. */
function signedOf(context: Context, read: Read, direction: Direction): ReadonlyMap<number, Decimal | null> {
  const { input, table } = context;
  const signed = new Map(read.operations.map((record, i) => [record.index, direction.rows[i]!.amount]));
  const amounts = columnsOfAmount(read.set.amount);
  const rows = read.aside.map((record) => ({
    cells: amounts.map((column) => figureCell(context, column, record.index)),
    type: table.marks === null ? null : (input.cells[record.index]![table.marks] ?? ""),
  }));
  const own = signOutside(read.direction.rows, [...signed.values()], rows);
  read.aside.forEach((record, i) => signed.set(record.index, own[i]!));
  for (const answer of input.answers?.direction ?? []) {
    if (answer.field !== "row") continue;
    const i = read.aside.findIndex((record) => record.index === answer.row);
    const cell = rows[i]?.cells.find((value) => value && !value.value.isZero());
    if (!cell) continue;
    const size = cell.value.abs();
    signed.set(answer.row, answer.value === "out" ? size.negated() : size);
  }
  return signed;
}

/** The open state values with an example row each. */
function stateFields({ table, meanings }: Context, read: Read | null) {
  const rows = new Map<string, number[]>();
  table.states.forEach((value, row) => {
    if (value === null) return;
    const records = rows.get(value);
    if (records) records.push(table.data[row]!);
    else rows.set(value, [table.data[row]!]);
  });
  return [...rows].flatMap(([value, records]) => {
    const proven = read?.proven?.get(value);
    if (meanings.has(value) || knownMeaning(value) === "passed" || proven) return [];
    const variants = stateVariants(value, proven === false);
    const [record] = records as [number];
    return [{ field: "state" as const, value, record, count: records.length, variants, chosen: null }];
  });
}

/**
 * A printed count or turnover may count the rows set aside too: a difference no bigger than they are makes the check
 * impossible, not failed. Such a figure agrees with nothing, so the file is not «verified» beside it.
 */
function statusBeside(status: FileStatus, input: ReadingStatusInput, aside: readonly Decimal[]): FileStatus {
  if (aside.length === 0) return status;
  const count = new Decimal(aside.length.toString());
  const size = aside.reduce((all, amount) => all.plus(amount.abs()), new Decimal("0"));
  const explained = new Set<string>(
    status.groups
      .flatMap((group) => group.checks)
      .flatMap(({ state, kind, difference }) => {
        if (state !== "failed" || !/^(count|turnover)-/.test(kind)) return [];
        const bound = kind.startsWith("count") ? count : size;
        if (new Decimal(difference!).abs().greaterThan(bound)) return [];
        return kind.replace(/-(.)/, (_, letter: string) => letter.toUpperCase());
      }),
  );
  if (explained.size === 0) return status;
  const left = statusOf({ ...input, lines: input.lines.filter((line) => !explained.has(line.kind)) });
  return fileStatusOf(
    left.groups.map((group) =>
      group.status === "verified" ? { ...group, status: "unverified", reason: "state-figure" } : group,
    ),
  );
}

/**
 * The groups whose difference no open state can explain: a currency of its own, while every row with an open state is
 * surely of another one. A running balance shared between currencies, or a state that may be of either of two rows,
 * leaves none.
 */
function apartFromStates(
  { table }: Context,
  read: Read,
  reading: SearchReading,
  open: ReadonlySet<string>,
): (group: FileStatus["groups"][number]) => boolean {
  const currencies = new Map(reading.operations.map(({ record, currency }) => [record, currency]));
  const balance = read.set.balance;
  const split = partsFor(table, read.set);
  const shared =
    balance !== null &&
    (!split ||
      table.data.some((record, row) => currencies.has(record) && currencies.get(record) !== split[row]));
  const stated = new Set<string | null>();
  table.states.forEach((value, row) => {
    if (value !== null && open.has(value)) stated.add(currencies.get(table.data[row]!) ?? null);
  });
  const sure = !shared && table.unplaced.size === 0 && !stated.has(null);
  return ({ status, currency }) =>
    sure && status === "mismatch" && currency !== null && !stated.has(currency);
}

/** A state still open never leaves «verified»; one not proven either way leaves no difference to name too. */
function statusUnderStates(
  status: FileStatus,
  unproven: boolean,
  apart: ReturnType<typeof apartFromStates>,
): FileStatus {
  return fileStatusOf(
    status.groups.map((group) =>
      apart(group) || (!unproven && group.status !== "verified")
        ? group
        : {
            ...group,
            status: "unverified",
            reason: "state-open",
            difference: null,
            review: [],
            question: null,
          },
    ),
  );
}

/** An answer must name a value of the file, once, and a variant the file does not rule out. */
function checkStates(input: SearchInput, table: Table, work: Work): void {
  const given = input.answers?.states ?? [];
  if (given.length === 0) return;
  const values = new Set(table.states);
  if (new Set(given.map(({ value }) => value)).size !== given.length) throw invalid();
  const bare = searchTable({ ...input, answers: { ...input.answers!, states: [] } }, work);
  const asked = new Map(
    bare.open.flatMap((field) => (field.field === "state" ? [[field.value, field.variants] as const] : [])),
  );
  for (const { value, meaning } of given) {
    if (!values.has(value) || !STATE_MEANINGS.includes(meaning)) throw invalid();
    const allowed = asked.get(value) ?? (bare.reading ? ["passed"] : STATE_MEANINGS);
    if ((!work.cut || input.answers?.roles) && !allowed.includes(meaning)) throw invalid();
  }
}

/** «Комісія вже в сумі?» on the first of these records with a fee; the usual case, a fee below the amount, first. */
function feeField(table: Table, columns: AmountColumns, records: readonly number[]): OpenField[] {
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  for (const record of records) {
    const row = rowOf.get(record) ?? -1;
    const fee = feeCell(table, row)?.fee;
    // Of a pair, the side that is filled; a row with both is no example.
    const [value, both] = columnsOfAmount(columns).flatMap((column) => {
      const own = table.figures.get(column)!.values[row];
      return own && !own.isZero() ? [own.abs()] : [];
    });
    if (!fee || !value || both) continue;
    const variants = fee.lessThan(value)
      ? (["included", "separate"] as const)
      : (["separate", "included"] as const);
    return [{ field: "fee", record, amount: value, fee, variants, chosen: null }];
  }
  return [];
}

/** An answer about the fee must answer the question shown, or say what is proven. */
function checkFee(input: SearchInput, work: Work): void {
  const { feeIncluded, ...others } = input.answers ?? { table: 0 };
  if (feeIncluded === undefined) return;
  // What is asked and proven of the fee hangs on no direction, which may be answered for the other reading.
  const bare = searchTable({ ...input, answers: { ...others, direction: [] } }, work);
  if (work.cut && !input.answers?.roles) return;
  if (!bare.open.some((field) => field.field === "fee") && bare.feeIncluded !== feeIncluded) throw invalid();
}

/** The sides of a pair as the direction signs their rows; a column whose rows are not signed has none. */
function sidesOf(read: Read | null, direction: Direction | null): readonly ("debit" | "credit" | null)[] {
  if (!read || !direction) return [null, null];
  return [0, 1].map((column) => {
    const signs = new Set<string>();
    read.direction.rows.forEach((row, i) => {
      if (!row.cells[column] || row.cells[column].value.isZero()) return;
      const { amount } = direction.rows[i]!;
      signs.add(amount === null ? "?" : amount.isNegative() ? "debit" : "credit");
    });
    const [sign] = signs;
    return signs.size === 1 && sign !== "?" ? (sign as "debit" | "credit") : null;
  });
}

/** A pair is named by its sides once they are known. */
const sidedAmount = (amount: AmountColumns, sides: ReturnType<typeof sidesOf>): AmountColumns =>
  typeof amount !== "number" && (sides[0] === "credit" || sides[1] === "debit")
    ? { out: amount.in, in: amount.out }
    : amount;

/** The variants of the amount: those of a live set first, in the order they were visited. */
function variantsOf<T extends AmountColumns | number | null>(all: readonly T[], live: readonly T[]): T[] {
  const key = (value: T) => JSON.stringify(value);
  const first = new Map(live.map((value) => [key(value), value]));
  return [...first.values(), ...all.filter((value) => !first.has(key(value)))];
}

function currencyOf(
  { input, table, figureLines }: Context,
  read: Read,
  direction: Direction,
  signed: ReadonlyMap<number, Decimal | null>,
  voided: ReadonlySet<number>,
): Money {
  const { answers } = input;
  // One balance moves in one currency: a chain that holds proves it, whoever named the columns.
  const chain =
    read.set.balance !== null && read.clean && read.chain.state === "holds" && read.chain.evidential;
  const parts = chain ? partsFor(table, read.set) : null;
  return moneyOf(
    {
      cells: input.cells,
      table,
      amount: read.set.amount,
      balance: read.set.balance,
      chain,
      byRate: read.byRate ?? false,
      parts: parts && new Map(table.data.map((record, row) => [record, parts[row]!])),
      unverified: direction.unlinked.map((row) => read.operations[row]!.index),
      operations: [...read.operations, ...read.aside]
        .map((record) => record.index)
        .filter((record) => !voided.has(record))
        .sort((a, b) => a - b),
      signed,
      bySign: direction.kind === "sign",
      lines: input.lines ?? [],
      printed: figureLines.map((line) => line.mention),
      chosenCurrency: input.chosenCurrency ?? null,
      country: input.country ?? null,
      answer: answers?.currency,
      debited: answers?.debited ?? [],
    },
    invalid,
  );
}

/** The currency of a table nothing is read of yet, from its settled currency column alone (`unreadCurrencyOf`). */
function unreadCurrency(
  { input, table, figureLines, work }: Context,
  columns: ColumnFacts,
  amounts: readonly AmountColumns[],
  balance: ColumnIndex | null | undefined,
): string | null {
  const currencies = columns.flatMap((rule, column) =>
    rule.basis !== "open" && rule.value === "currency" ? [column] : [],
  );
  return unreadCurrencyOf(
    {
      cells: input.cells,
      table,
      balance,
      chain: false,
      unverified: [],
      signed: new Map(),
      bySign: false,
      lines: input.lines ?? [],
      printed: figureLines.map((line) => line.mention),
      chosenCurrency: null,
      country: input.country ?? null,
      answer: undefined,
      debited: [],
    },
    amounts,
    currencies,
    (rows) => {
      if (rows > work.told) return false;
      work.told -= rows;
      return true;
    },
  );
}

interface OrderedRow {
  readonly record: number;
  readonly amount: Decimal | null;
  readonly balance: Decimal | null;
  readonly date: string | null;
}

/**
 * IMP-17@engine FR 6: the balance after the last row, where that row is certain. Several rows of the last day, with
 * printed times or without, prove which of them is the last only when their balances follow each other and do not come
 * back to where they started. `leftOut`: the rows of the table that are no operations and may be unread ones; one that
 * stands among the rows of the last day or after them may be the last. `newestFirst`: how the file is written.
 */
function closingOf(
  ordered: readonly OrderedRow[],
  leftOut: readonly number[],
  newestFirst: boolean,
): Decimal | null {
  const last = ordered.at(-1)!;
  if (!last.balance || last.date === null) return null;
  const tail = ordered.filter((row) => row.date === last.date);
  const records = tail.map((row) => row.record);
  const from = newestFirst ? Math.max(...records) : Math.min(...records);
  if (leftOut.some((record) => (newestFirst ? record < from : record > from))) return null;
  if (tail.length === 1) return last.balance;
  const [first] = tail;
  if (!first!.balance || !first!.amount) return null;
  const follows = tail.every(
    ({ amount, balance }, i) =>
      i === 0 || (amount && balance && tail[i - 1]!.balance?.plus(amount).equals(balance)),
  );
  return follows && !first!.balance.minus(first!.amount).equals(last.balance) ? last.balance : null;
}

/** IMP-17@engine: a mismatch of balances says where, when the file is in one currency and its order is known. */
function withBreaks(
  status: FileStatus | null,
  seen: {
    readonly of: ReadingStatusInput;
    readonly table: Table;
    readonly cells: readonly (readonly string[])[];
    readonly column: number | undefined;
    /** The order the dates of the file prove; null where they prove none or a balance is still asked about. */
    readonly order: RowOrder | null;
    /** The operations whose sum was calculated at a rate. */
    readonly rated: ReadonlySet<number>;
  } | null,
): FileStatus | null {
  const [group, ...others] = status?.groups ?? [];
  if (!seen || !group || others.length > 0 || group.status !== "mismatch") return status;
  if (group.difference?.kind.startsWith("count-")) return status;
  const { of, table, cells, column, order, rated } = seen;
  const { ledger } = of.reading;
  // ENG-06@engine FR 9: a sum calculated at a rate breaks nothing.
  const operations = of.reading.operations.map((row) =>
    rated.has(row.record) ? { ...row, amount: null } : row,
  );
  // Not `chronological`: a chosen balance whose chain is broken leaves that one unknown, and here it is broken.
  const inTime = order === "newest-first" ? [...operations].reverse() : operations;
  const moments = new Map(ledger.records.map((record) => [record.index, record.moment]));
  const counted = new Set(operations.map((operation) => operation.record));
  const values = column === undefined ? undefined : table.figures.get(column)!.values;
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  const oneCurrency = new Set(operations.map((operation) => operation.currency)).size === 1;
  const balanceOf = (record: number) => values?.[rowOf.get(record) ?? -1] ?? null;
  // Balances printed below zero without a sign are not the figures of the column as they stand.
  const breaks =
    values && order && oneCurrency && !of.below
      ? breakPairs({
          operations: inTime,
          momentOf: (record) => moments.get(record),
          leftOut: ledger.records.flatMap((row) => (counted.has(row.index) ? [] : (row.moment ?? []))),
          balanceOf,
          textOf: (record) =>
            table.texts
              .map((text) => (cells[record]![text] ?? "").trim())
              .filter(Boolean)
              .join(" · ") || null,
          rowOf: (record) => rowOf.get(record),
          means: of.balanceMeans,
        })
      : NO_BREAKS;
  const told = { ...status!, groups: [{ ...group, breaks }] };
  // A break the search told comes without checks, so what it looks like is read off the rows here (IMP-17@engine).
  // Only where the pairs are certain: without them the order of the rows or the place of the balances is in doubt.
  const means = of.balanceMeans;
  if (breaks.count === 0 || means === null) return told;
  if (group.checks.length > 0 || group.difference?.kind !== "balance-chain") return told;
  const rows = inTime.map(({ record, amount, date }) => ({
    record,
    amount,
    balance: balanceOf(record),
    moment: moments.get(record),
    date,
  }));
  const { sequence } = timeOrder(rows, [...rows.keys()], "after", means);
  const ordered = sequence.map((i) => rows[i]!);
  const looks = looksOf({
    operations: ordered,
    place: "after",
    means,
    orderUnknown: false,
    opening: null,
    closing: null,
    difference: new Decimal(group.difference.value),
  });
  const leftOut = ledger.records.flatMap((row) =>
    !counted.has(row.index) &&
    rowOf.has(row.index) &&
    (row.class === "operation" || row.class === "unrecognised")
      ? [row.index]
      : [],
  );
  const closing =
    means === "money" ? closingOf(ordered, leftOut, order === "newest-first")?.toFixed() : undefined;
  return { ...told, groups: [{ ...group, breaks, looks, ...(closing !== undefined && { closing }) }] };
}

/** The reading without the rows that moved no money: what the status counts. */
function movedOf(reading: SearchReading, { pending, voided }: RowStates): SearchReading {
  if (pending.size + voided.size === 0) return reading;
  const moved = (record: number) => !pending.has(record) && !voided.has(record);
  const records = reading.ledger.records.filter(({ index }) => moved(index));
  return {
    ...reading,
    ledger: { ...reading.ledger, records },
    operations: reading.operations.filter(({ record }) => moved(record)),
  };
}

/** What one record of the reading does with its fee. */
interface RowFee {
  readonly cell: FeeCell | null;
  readonly unchecked: boolean;
}

/** The fee of every record; `open`: nothing tells whether the amounts hold it. */
interface Fees {
  readonly of: (record: number) => RowFee;
  readonly separate: boolean;
  readonly open: boolean;
  /** Every fee of the table is proven to be in the amounts. */
  readonly included: boolean;
}

/**
 * The records whose fee is taken off though no link of the chain checks it, and whose own printed currency is that of
 * no checked fee: the chain proves the currency of the fees inside its links only (the first row has none).
 */
function unprovenFees(table: Table, read: Read, direction: Direction | null): ReadonlySet<number> {
  if (!read.separate || !direction) return new Set();
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  const unlinked = new Set(direction.unlinked);
  const charged = [
    ...read.operations.map(({ index }, i) => ({ index, checked: !unlinked.has(i) })),
    ...read.aside.map(({ index }) => ({ index, checked: false })),
  ].flatMap(({ index, checked }) => {
    const row = rowOf.get(index);
    return row !== undefined && feeCell(table, row)?.fee
      ? [{ index, checked, codes: table.feeCodes[row]!, unknown: table.feeUnknown[row]! }]
      : [];
  });
  const proven = new Set(charged.filter(({ checked }) => checked).map(({ codes }) => codes));
  const printed = new Set(charged.filter(({ checked }) => checked).map(({ unknown }) => unknown));
  // Without a checked fee it was the person who said that it is beside the amounts: then only a text that names no
  // currency is a doubt of its own.
  const other = ({ codes, unknown }: (typeof charged)[number]) =>
    (proven.size > 0 && !proven.has(codes)) || (unknown !== "" && !printed.has(unknown));
  return new Set(charged.filter((row) => !row.checked && other(row)).map(({ index }) => index));
}

function feesOf(
  { table }: Context,
  chosen: Chosen,
  signed: ReadonlyMap<number, Decimal | null>,
  direction: Direction | null,
  proven: ReadonlyMap<number, Decimal>,
  feeTable: Table,
): Fees {
  const { read } = chosen;
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  const unproven = read ? unprovenFees(table, read, direction) : new Set<number>();
  const separate = !!read?.separate;
  const unchecked =
    read && table.fees.length > 0
      ? uncheckedFees(table, columnsOfAmount(read.set.amount), read.set.balance, separate ? signed : null)
      : null;
  return {
    separate,
    open: !!read && chosen.rivals.some((rival) => rival.feeOpen),
    included:
      proven.size > 0 &&
      feeTable.data.every((record, row) => {
        const cell = feeCell(feeTable, row);
        return !cell?.unread && (!cell?.fee || proven.has(record));
      }),
    of: (record) => {
      const fee = proven.get(record);
      if (fee) return { cell: { fee, unread: false }, unchecked: false };
      const amounts = read ? columnsOfAmount(read.set.amount) : [];
      const own = amounts.some((column) => table.fees.includes(column));
      const cell = own ? null : feeCell(table, rowOf.get(record) ?? -1);
      const loose = !!read && looseFee(table, amounts, rowOf.get(record) ?? -1);
      return {
        cell,
        unchecked:
          loose || unproven.has(record) || (!own && (unchecked ? unchecked.has(record) : !!cell?.unread)),
      };
    },
  };
}

/**
 * The rows whose fee the balances prove to be in the amount (`includedFees`): only of a chain that holds, proves and
 * reads every row, and never against the person's answer.
 */
function provenFees(
  { input }: Context,
  { read, rivals }: Chosen,
  signed: ReadonlyMap<number, Decimal | null>,
  own: Money | null,
  feeTable: Table,
): ReadonlyMap<number, Decimal> {
  const none = new Map<number, Decimal>();
  if (!read || read.separate || rivals.some((rival) => rival.feeOpen)) return none;
  if (input.answers?.feeIncluded === false || read.set.balance === null) return none;
  const { state, evidential, holding } = read.chain;
  if (!read.clean || state !== "holds" || !evidential) return none;
  return includedFees({
    table: feeTable,
    amountColumns: columnsOfAmount(read.set.amount),
    balanceColumn: read.set.balance,
    operations: read.operations,
    parts: read.direction.rows.map((row) => row.part),
    opening: read.direction.opening,
    holding,
    signed,
    currencyOf: (record) => own?.rows.get(record)?.currency ?? null,
    abroadOf: (record) => {
      const { currency, original } = own?.rows.get(record) ?? {};
      const abroad = !!currency && !!original?.currency && original.currency !== currency;
      return abroad ? original.amount : null;
    },
    // A sheet drops the first zero of «0742».
    codes: new Set(
      [...feeTable.figures.keys()].filter((column) => isMcc(input.cells, feeTable, column, /^\d{3,4}$/)),
    ),
  });
}

/** What the account moves by: the signed amount, less a fee that is beside it. Null where that is not known. */
function moved(signed: Decimal | null, { cell }: RowFee, { separate, open }: Fees): Decimal | null {
  if (!signed || !cell || !(cell.fee || cell.unread)) return signed;
  if (open) return null;
  if (!separate) return signed;
  return cell.fee ? signed.minus(cell.fee) : null;
}

/** The operations of the chosen columns, without the rows that print no amount of the account and with the typed. */
function readingOf(
  { input, table, dates, main, dateColumn, readDate }: Context & { readonly main: MainDates | null },
  read: Read,
  signed: ReadonlyMap<number, Decimal | null>,
  direction: Direction,
  states: RowStates,
  own: Money,
  openBalance: boolean,
  fees: Fees,
): SearchReading {
  const rowOf = new Map(table.data.map((record, row) => [record, row]));
  const balances = read.set.balance === null ? null : table.figures.get(read.set.balance)!.values;
  const at = new Map(read.operations.map((record, i) => [record.index, i]));
  const aside = new Map(read.aside.map((record) => [record.index, record]));
  const records = [...new Set([...at.keys(), ...aside.keys(), ...own.typed.keys()])]
    .filter((record) => !own.excluded.has(record) && !states.voided.has(record))
    .sort((a, b) => a - b);
  // The nearest record up to each one that prints a date: a record that takes the date above takes its marks too. Walked
  // by the ledger, as the dates are: a row taken for a header line is no data row.
  const dateText = (record: number) => input.cells[record]![dateColumn] ?? "";
  const datedAt = new Map<number, number>();
  let latest: number | null = null;
  for (const { index } of read.ledger.records) {
    if (readDate(dateText(index)).kind === "value") latest = index;
    if (latest !== null) datedAt.set(index, latest);
  }
  const marksOfDate = (record: number) => {
    const from = datedAt.get(record);
    return from === undefined ? [] : operationDateMarks(dates!.columns[main!.column]!, dateText(from));
  };
  const operations = records.map((record): SearchOperation => {
    const i = at.get(record);
    const row = rowOf.get(record);
    const operation = i === undefined ? aside.get(record) : read.operations[i]!;
    const printed = operation ? (operation.balance ?? null) : (balances?.[row!] ?? null);
    const pending = states.pending.has(record);
    const fee = fees.of(record);
    const rowMoney = own.rows.get(record)!;
    const date = operation ? operation.date : (main!.dates[row!] ?? null);
    const dated = date === null ? [] : marksOfDate(record);
    return {
      record,
      date,
      amount: own.typed.get(record) ?? moved(signed.get(record) ?? null, fee, fees),
      fee: fee.cell?.fee ?? null,
      balance: openBalance || pending ? null : printed,
      ...rowMoney,
      ...((fee.unchecked || table.unplaced.has(record) || dated.length > 0) && {
        marks: Object.freeze([
          ...rowMoney.marks,
          ...(fee.unchecked ? ["fee-unchecked" as const] : []),
          ...(table.unplaced.has(record) ? ["state-unplaced" as const] : []),
          ...dated,
        ]),
      }),
      ...(pending && { pending: true as const }),
    };
  });
  let chronological: readonly number[] | null = null;
  if (!openBalance && read.set.balance === null) {
    const newest = rowOrder(read.direction.dateColumns) === "newest-first";
    chronological = newest ? [...records].reverse() : records;
  } else if (!openBalance && own.typed.size === 0) {
    chronological = chronologicalOf(read, direction)?.filter((record) => !own.excluded.has(record)) ?? null;
  }
  chronological = chronological && chronological.filter((record) => !states.pending.has(record));
  return { ledger: read.ledger, operations, chronological };
}

/**
 * The variants of the amount with what the headers say, which only orders them: a pair whose headers name the sides is
 * offered that way round (the direction reads the same headers), and one that names both stands before the others, a
 * live one still before the rest.
 */
function amountVariants(
  sides: readonly (Side | null)[],
  all: readonly AmountColumns[],
  live: readonly AmountColumns[],
): AmountColumns[] {
  const alive = new Set(live.map((amount) => JSON.stringify(amount)));
  const ranked = variantsOf(all, live).map((amount) => {
    const dead = alive.has(JSON.stringify(amount)) ? 0 : 2;
    if (typeof amount === "number") return { amount, place: dead + 1 };
    const out = sides[amount.out]!;
    const into = sides[amount.in]!;
    const turned = (out === "in" && into !== "in") || (out === null && into === "out");
    const both = out !== null && into !== null && out !== into;
    return { amount: turned ? { out: amount.in, in: amount.out } : amount, place: dead + (both ? 0 : 1) };
  });
  return ranked.sort((a, b) => a.place - b.place).map((variant) => variant.amount);
}

/** The part of a search that only the decimal mark of the answers changes: reused between answers. */
export interface Prepared {
  readonly table: Table;
  readonly seen: Enumeration;
  /** The same with the loose fee column taken for a fee: read only where the balance chain proves it. */
  readonly withLoose?: Prepared | undefined;
}

export function prepare(input: SearchInput, work: Work = newWork()): Prepared {
  const { table: found, answers } = input;
  if (answers && answers.table !== found.firstRecord) throw new SearchError("ANSWERS_OF_ANOTHER_TABLE");
  const passed = (answers?.states ?? []).flatMap((own) => (own.meaning === "passed" ? own.value : []));
  const excel = input.excel ?? new Set<number>();
  const prepared = (takeLoose: boolean): Prepared => {
    const key = JSON.stringify([answers?.number, [...passed].sort(), takeLoose]);
    const known = work.tables.get(key);
    if (known) return known;
    const read = readTable(input.cells, found, excel, answers?.number, new Set(passed), takeLoose);
    if (read.numberRefused) throw invalid();
    const table = { ...read, split: splitOf(input.cells, read) };
    // Also with a person's roles: the column rules name what the search has seen.
    const own = { table, seen: enumerate(table, work) };
    work.tables.set(key, own);
    return own;
  };
  const plain = prepared(false);
  // One loose column beside no other fee, and the person did not give it another role.
  const [loose] = plain.table.looseFees;
  const roles = answers?.roles;
  const taken = roles ? [...columnsOfAmount(roles.amount), roles.balance] : [];
  const sole = plain.table.fees.length === 0 && plain.table.looseFees.length === 1 && !taken.includes(loose!);
  return sole && plain.seen.balances.length > 0 ? { ...plain, withLoose: prepared(true) } : plain;
}

export const searchTable = (input: SearchInput, work: Work = newWork()): SearchResult =>
  searchPrepared(input, prepare(input, work), work);

/**
 * Whether the file prints a currency of the amounts: a column of currencies, the balance, or the amount itself; while
 * the amount is not chosen, every column that may be it. A currency of a rate, a limit or a cashback says nothing.
 */
function amountCurrencyPrinted(table: Table, roles: RoleSet | undefined): boolean {
  if (table.currencyListed) return true;
  const prints = (column: number) => table.printsCurrency.has(column);
  const figures = [...table.figures.values()].filter((f) => !table.fees.includes(f.column));
  if (figures.some((f) => (f.hint.balance || f.column === roles?.balance) && prints(f.column))) return true;
  const amounts = roles
    ? columnsOfAmount(roles.amount)
    : figures
        .filter((f) => !f.excluded && !f.hint.balance && !isRateOrNumber(table.headers[f.column]!))
        .map((f) => f.column);
  return amounts.length > 0 && amounts.every(prints);
}

/** The words that make a line above the table speak of the account itself; «card» is left out: it has its own fees. */
const ACCOUNT_WORDS: ReadonlySet<string> = new Set([
  ...CURRENCY_WORDS,
  ...["account", "acct", "iban", "balance", "konto", "rekening", "compte", "cuenta", "conto", "rachunek"],
  ...["rachunku", "saldo", "solde", "рахунок", "рахунку", "залишок", "залишку"],
]);

/** A code in just any line («Overdraft charge: 5 USD», a rate) names no account. */
const namesAccount = (line: string): boolean =>
  !namesFee(line) &&
  line
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .some((word) => ACCOUNT_WORDS.has(word));

/**
 * Whether the currency of the fee is surely that of the account. What the person chose or answered and every line above
 * the table must allow it; where the file prints no currency of the amounts, the person or a line about the account must
 * say it.
 */
function feeInDoubt(input: SearchInput, table: Table): boolean {
  if (table.feeCurrencies.length === 0) return false;
  const answered = input.answers?.currency;
  const person = [
    ...(input.chosenCurrency && isCurrencyCode(input.chosenCurrency) ? [[input.chosenCurrency]] : []),
    ...(answered?.kind === "one" ? [[answered.code]] : []),
  ];
  const above = (input.lines ?? []).map((line) => {
    const { codes, shared } = mentionOf(line, "line");
    return { line, said: [...codes.map((code) => [code]), ...shared] };
  });
  const named = person.length > 0 || above.some(({ line, said }) => said.length > 0 && namesAccount(line));
  if (!named && !amountCurrencyPrinted(table, input.answers?.roles)) return true;
  const account = [...person, ...above.flatMap(({ said }) => said)];
  return table.feeCurrencies.some((fee) => account.some((own) => !own.some((code) => fee.includes(code))));
}

/**
 * A doubt about the currency of the fee never breaks a balance chain: where the chain holds with the fee taken off, it
 * is taken off. Where nothing proves it, the doubt keeps the fee out of the sums and marks its rows.
 */
export function searchPrepared(input: SearchInput, prepared: Prepared, work: Work): SearchResult {
  const plain = searchDoubting(input, prepared, work, prepared.withLoose?.table);
  if (!prepared.withLoose) return plain;
  // Two columns that add up as the sides of the amounts stay so.
  if (plain.chain === "holds" && plain.amount !== null && typeof plain.amount !== "number") return plain;
  const taken = searchDoubting(input, prepared.withLoose, work);
  // Past the bound the comparison is not made: the open result stands, never the other reading by default.
  if (work.cut && !input.answers?.roles) return taken;
  if (taken.chain === "holds" && taken.feeIncluded === false) return taken;
  // A file broken in one place still shows its fee on most links: the break is told at its own place.
  const broken = plain.status?.status === "mismatch" && taken.status?.status === "mismatch";
  return broken && moreLinks(prepared, taken) ? taken : plain;
}

/** Whether most links of the shown set hold once the loose fee is taken off, and more than without it. */
function moreLinks({ table, withLoose }: Prepared, { amount, balance }: SearchResult): boolean {
  if (amount === null || balance === null || balance === undefined) return false;
  const columns = columnsOfAmount(amount);
  const [taken, without] = [withLoose!.table, table].map((own) => heldOf(own, columns, balance));
  return taken!.held * 2 > taken!.links && taken!.held > without!.held;
}

function searchDoubting(input: SearchInput, prepared: Prepared, work: Work, feeTable?: Table): SearchResult {
  const { table } = prepared;
  // What is prepared does not hang on the currency, so the doubt is told here.
  if (!table.feeUnsure && !feeInDoubt(input, table))
    return searchWith(input, prepared, table, work, feeTable);
  const careful = searchWith(input, prepared, { ...table, feeDoubt: true }, work, table);
  // Several fees or fees given back are never used; without a balance there is no chain.
  if (table.feeDoubt || prepared.seen.balances.length === 0) return careful;
  const taken = searchWith(input, prepared, table, work);
  if (work.cut && !input.answers?.roles) return taken;
  return taken.chain === "holds" && taken.feeIncluded === false ? taken : careful;
}

function searchWith(
  input: SearchInput,
  { seen }: Prepared,
  table: Table,
  work: Work,
  /** The table that names the fee column, where `table` is read in doubt of it or keeps it loose. */
  feeTable: Table = table,
): SearchResult {
  work.rows -= costOf(input, table);
  const { table: found, answers } = input;
  checkStates(input, table, work);
  checkFee(input, work);
  const unanswered = contextOf(input, table, work);
  const context = { ...unanswered, classes: recordClasses(unanswered, seen) };
  const { dates, main } = context;
  const chosen = asMarked(context, choose(context, seen));
  const { read, balance } = chosen;
  let direction = directionOf(context, chosen);
  const states = rowStates(context, read);
  let signed = read ? signedOf(context, read, direction!) : new Map<number, Decimal | null>();
  let own = read && currencyOf(context, read, direction!, signed, states.voided);
  // Opening and closing balances add up one currency, their own: with several or another one they prove no direction.
  const currencies = [...new Set([...(own?.rows.values() ?? [])].map((row) => row.currency))];
  // While that of the rows is not known, whatever they name must be able to be the currency of the ends.
  const ends =
    currencies.length <= 1 &&
    endsShareCurrency(
      context.figureLines,
      currencies[0] ?? null,
      currencies[0] || !read ? [] : rowMentions(context, read),
      read && daysAmong(context, read.operations),
    );
  if (own && !ends) {
    direction = directionOf(context, chosen, false);
    signed = signedOf(context, read!, direction!);
    own = currencyOf(context, read!, direction!, signed, states.voided);
  }
  const proven = provenFees(context, chosen, signed, own || null, feeTable);
  const fees = feesOf(context, chosen, signed, direction, proven, feeTable);
  const sides = sidesOf(read, direction);
  const amount = chosen.amount === null ? null : sidedAmount(chosen.amount, sides);
  // A row typed or set aside asks nothing about its direction; one to be filled by a rate needs it until then.
  const skipped = new Set(
    own?.money.typable.filter((record) => own.typed.has(record) || !own.calculable.has(record)),
  );

  const open: OpenField[] = [];
  const numbers = numberQuestion(new Map([...table.figures].map(([column, f]) => [column, f.number])));
  if (numbers) open.push({ field: "number", variants: numbers.variants });
  const order = dates && dateQuestion(dates);
  if (order) open.push({ field: "date-order", variants: order.variants });
  const year = dates && yearQuestion(dates);
  if (year) {
    const offered = yearOffers(dates!).map((offer) => ({
      year: offer.year,
      reads: offer.dates.map(({ row, date }) => ({ record: table.data[row]!, date })),
    }));
    const latest = offered[0]?.reads.reduce((a, b) => (b.date > a.date ? b : a)).record;
    open.push({
      field: "year",
      columns: year.columns.map((i) => table.dates[i]!),
      record: latest ?? table.data[year.examples[0]!.row]!,
      offered,
    });
  }
  if (dates?.primary?.basis === "open") {
    const variants = dates.primary.alive.map((i) => table.dates[Number(i)]!);
    open.push({ field: "primary-date", variants });
  }
  open.push(...oldYearField(context, read, seen.amounts, own?.money.typable ?? [], states));
  if (amount === null) {
    const live = chosen.live.map((set) => set.amount);
    const all = amountVariants(context.sides, seen.amounts, live);
    // A rate, a merchant code or a running balance is not offered as the amount, unless nothing else is left.
    const offered = all.filter((one) =>
      columnsOfAmount(one).every((column) => !isNoAmount(input.cells, table, column, balance)),
    );
    open.push({ field: "amount", variants: offered.length > 0 ? offered : all });
  }
  if (balance === undefined) {
    const live = chosen.live.map((set) => set.balance);
    open.push({ field: "balance", variants: variantsOf([...seen.balances, null], live) });
  }
  const records = direction ? read!.operations.map((record) => record.index) : [];
  const askedRows = direction?.rows.filter((_, i) => !skipped.has(records[i]!)) ?? [];
  if (direction && askedRows.some((row) => row.amount === null && row.magnitude)) {
    const variants = direction.rule?.basis === "open" ? direction.rule.alive : null;
    open.push({ field: "direction", variants });
  }
  // By the direction, not the reading: the rows are asked about also while no reading is shown.
  const unstated = records.filter((record, i) => {
    const row = direction!.rows[i]!;
    return row.amount === null && !row.magnitude && !skipped.has(record) && !states.voided.has(record);
  });
  // A row outside the direction that nothing signs is asked about by itself.
  for (const { index } of read?.aside ?? []) {
    if (signed.get(index) === null && !states.voided.has(index) && !skipped.has(index)) unstated.push(index);
  }
  // With the fee beside the amounts, a fee that is not read leaves the movement of its row unknown.
  if (fees.separate && !fees.open) {
    for (const record of records) {
      if (fees.of(record).cell?.unread && !unstated.includes(record)) unstated.push(record);
    }
  }
  if (unstated.length > 0) open.push({ field: "row-amount", records: unstated });
  // Asked beside an open amount too, where one column can be it: the card shows both.
  const [sole, ...more] = read ? [read.set.amount] : seen.amounts;
  const asks = read ? fees.open : amount === null && more.length === 0 && !answers?.roles;
  if (asks && sole !== undefined && answers?.feeIncluded === undefined && hasFee(table, sole)) {
    open.push(...feeField(table, sole, read ? records : table.data));
  }
  if (own?.ask) open.push({ field: "currency", variants: own.ask });
  if (own && own.withoutCode.length > 0) open.push({ field: "row-currency", records: own.withoutCode });
  const asked = stateFields(context, read);
  open.push(...asked);
  for (const { record, variants } of chosen.asked) open.push({ field: "record-class", record, variants });

  const person = !!answers?.roles;
  const primary = dates?.primary;
  const date =
    primary?.basis === "open"
      ? null
      : {
          column: table.dates[Number(primary?.value ?? 0)] ?? -1,
          basis: primary?.basis === "person" ? ("person" as const) : ("proof" as const),
        };
  const columns = columnRules(
    table,
    {
      amount: chosen.amount,
      balance,
      basis: person ? "person" : chosen.unproven ? "strong" : "proof",
      sides,
      ...(read?.byRate && { because: "printed-rate" as const }),
      sidesBy: direction?.rows.some((row) => row.amount && row.rule.basis === "person") ? "person" : "proof",
      date,
    },
    seen,
    found.columns,
  );
  // A set that a person chose may not hold: its break is told too.
  const failed =
    person && read && read.set.balance !== null && read.chain.state === "broken" && read.stuck !== "untried"
      ? read
      : chosen.stuck;
  const broken = failed ? breakOfRead(context, failed) : null;
  // Roles without a balance, picked while no chain held, do not make the file add up: the break stays told (FR 3).
  const unheld =
    answers?.roles?.balance === null && seen.broken
      ? breakOf(
          table,
          scaledColumns(table),
          seen.balances
            .filter((column) => !columnsOfAmount(answers.roles!.amount).includes(column))
            .map((column) => ({ amount: answers.roles!.amount, balance: column })),
        )
      : null;
  const reading: SearchReading | null =
    read && direction && own && main
      ? readingOf(context, read, signed, direction, states, own, balance === undefined, fees)
      : null;
  const report = reportOf({
    cells: input.cells,
    found,
    table,
    ledger: (read ?? chosen.unused)?.ledger ?? null,
    amountColumns: read ? columnsOfAmount(read.set.amount) : [],
    operations: new Set(reading?.operations.map((operation) => operation.record)),
    setAside: new Set(own?.money.typable),
    voided: states.voided,
    unplaced: table.unplaced,
  });
  const toLook =
    reading?.operations.some((operation) => operation.marks.includes("fee-unchecked")) ||
    report.some((row) => row.marks.includes("fee-unchecked")) ||
    table.unplaced.size > 0;
  const broke = broken ?? (person ? unheld : null);
  const breaks = broke?.broken ?? (person ? null : seen.broken);
  const difference = broke?.difference ?? (person ? null : seen.difference);
  const account = input.account ?? null;
  const of: ReadingStatusInput | null = reading && {
    cells: input.cells,
    reading: movedOf(reading, states),
    lines: context.figureLines,
    ...(read!.below && { below: true as const }),
    amountColumns: columnsOfAmount(read!.set.amount),
    marked: table.marks !== null,
    mark: markOf(table, read!.set),
    period: context.period,
    setAside: own!.money.typable,
    account,
    balanceMeans: input.balanceMeans,
    previous: input.previous ?? null,
    breaks,
    difference,
  };
  const aside = [...states.pending, ...states.voided].flatMap((record) => signed.get(record) ?? []);
  const status = of
    ? statusBeside(statusOf(of), of, aside)
    : breaks && brokenStatus(account, null, placeOfBreak(breaks), difference!);
  // The ends may add up under neither sign of the amounts: then no answer makes the file add up.
  // Only where every operation is surely a row of money: no figure line among them and none set aside.
  const figured = new Set(context.figureLines.map((line) => line.record));
  const still = states.pending.size + states.voided.size === 0;
  const sure = own && read!.clean && own.excluded.size === 0 && still;
  const off =
    sure && ends && !read!.operations.some((r) => figured.has(r.index)) ? endsOff(read!, direction!) : null;
  const unheldEnds =
    off !== null && status !== null && status.status !== "mismatch"
      ? brokenStatus(
          account,
          null,
          read!.operations.map((r) => r.index),
          off,
          "closing-balance",
        )
      : null;
  const told = unheldEnds ?? status;
  // IMP-17@engine: the pairs of rows around each break, by the balance column the chain was walked over.
  const pairedBy = read?.set.balance ?? broke?.breakColumn ?? (person ? undefined : seen.breakColumn);
  // A break of the rows stands, whatever a state turns out to be.
  const unproven = !breaks && asked.some((field) => field.variants.includes("passed"));
  return Object.freeze({
    table: found.firstRecord,
    columns,
    open,
    amount,
    balance: balance ?? null,
    direction,
    directionRecords: records,
    rowsRead: read && {
      // Money or debt is asked of the figures as the file prints them.
      input: read.below ?? read.direction,
      descriptions: records.map((record) =>
        table.texts.map((column) => input.cells[record]![column] ?? "").join(" "),
      ),
    },
    dates,
    dataRecords: table.data,
    mainDates: main,
    reading,
    money: own && toLook ? { ...own.money, review: true } : (own?.money ?? null),
    feeIncluded: fees.included
      ? true
      : read && hasFee(table, read.set.amount) && !fees.open
        ? !fees.separate
        : null,
    ...(read?.unreadMarks && { unreadMarks: read.unreadMarks }),
    breaks,
    status: withBreaks(
      told && reading && asked.length > 0
        ? statusUnderStates(
            told,
            unproven,
            apartFromStates(context, read!, reading, new Set(asked.map((field) => field.value))),
          )
        : told,
      of && {
        of,
        table,
        cells: input.cells,
        column: pairedBy,
        rated: new Set(reading!.operations.flatMap((row) => (row.rateDate === undefined ? [] : row.record))),
        order: balance === undefined ? null : rowOrder(read!.direction.dateColumns),
      },
    ),
    live: chosen.live,
    chain: read?.chain.state ?? null,
    report,
    exhausted: seen.exhausted || work.cut,
    checkedSets: seen.checked,
    dateColumns: table.dates,
    numberColumns: new Map([...table.figures].map(([column, f]) => [column, f.number])),
    chosenBy: chosenBy(context, chosen),
    unreadCurrency: reading
      ? null
      : unreadCurrency(context, columns, read ? [read.set.amount] : seen.amounts, balance),
    balancePossible: typeof balance === "number" || seen.balances.length > 1,
  });
}
