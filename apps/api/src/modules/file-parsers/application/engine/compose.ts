// The steps of the engine after the file is cut into cells: each table searched, then the accounts over all of them,
// then the status and the open fields of the file (ENG-08 FR 1, FR 6-FR 9; ENG-05 FR 5; ENG-07 FR 2).
import { oneWay } from "../../domain/engine/facts/ties.ts";
import { sideOfWord } from "../../domain/engine/direction/words.ts";
import {
  AccountsError,
  columnLine,
  columnsBesideSum,
  columnsPerAccount,
  confirmedLines,
  decideAccounts,
  figureLines,
  ENGINE_VERSION,
  fileStatusOf,
  newWork,
  onlyInforms,
  type AccountsAnswers,
  type AccountsInput,
  type AccountsReading,
  type BreakRow,
  type FoundTable,
  type GroupStatus,
  type LedgerRecord,
  type OpenField,
  type PreviousStatement,
  type SearchResult,
  type DirectionAnswer,
  type Variant,
  looksUnsplit,
  printedPeriod,
  type FormatSigns,
  wordingOf,
  rowsOfTwoSums,
  epochDay,
  exists,
  isoDate,
  parseDate,
} from "../../domain/engine/index.ts";
import { currencyOrderOf, orderedFields, type ColumnsOfTable } from "./currency-order.ts";
import { codeOf } from "./answers.ts";
import { factsOf } from "./facts.ts";
import { masked } from "./plain.ts";
import { capped, tableGroups } from "./status.ts";
import { shownWords, textDigest } from "./text.ts";
import { BY_RECORD, readTable, type TableRead } from "./table.ts";
import { headerKind, mentionOf } from "../../domain/engine/currency/mention.ts";
import type {
  EngineAnswers,
  EngineInput,
  EngineOpenField,
  EngineReading,
  EngineRejected,
  EngineTableAnswers,
  EngineVariant,
} from "./types.ts";

/** The cells of a file, its sheets one after another. */
export interface Source {
  readonly cells: readonly (readonly string[])[];
  readonly sheets: readonly { readonly name: string; readonly start: number }[];
  readonly tables: readonly FoundTable[];
  /** Per table, the columns of numeric cells of a book. */
  readonly excel: (table: FoundTable) => ReadonlySet<number>;
  /** What the number formats of a book add to the columns of a table. */
  readonly signs?: (table: FoundTable) => FormatSigns;
  /** A cell that holds a number whatever its text looks like. */
  readonly numeric: (record: number, column: number) => boolean;
  /** A cell of a book whose value the file does not keep. */
  readonly unvalued?: (record: number, column: number) => boolean;
  /** A cell of a book that holds a date as a value: it has no written order of day and month. */
  readonly dated?: (record: number, column: number) => boolean;
  /** The number the old reading of the file gives the record's row. */
  readonly rowOf: (record: number) => number;
  /** Records told as unread money whatever their notation: the numbered rows of a skipped summary sheet. */
  readonly told?: ReadonlySet<number>;
}

const range = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(0, to - from) }, (_, at) => from + at);
const headOf = (table: FoundTable): number => table.headerRecords[0] ?? table.firstRecord;
const joined = (cells: Source["cells"], records: readonly number[]): string[] =>
  records.map((record) => cells[record]!.join(" ").trim()).filter((line) => line !== "");

const MONEY = /\d[.,]\d{2}(?!\d)|\p{Sc}\s*\d|\d\s*(?:\p{Sc}|[A-Z]{3}(?![\p{L}\d]))/u;
/** A date with its year anywhere in a cell: «25.05» alone may be a sum, so it is none here. */
const DATED =
  /(?<!\d)(?:\d{1,2}([./-])\d{1,2}\1(?:\d{4}|\d{2})|\d{4}([./-])\d{1,2}\2\d{1,2}|\d{1,2}[ .-]\p{L}{3,14}\.?[ .-]\d{4})(?!\d)/gu;
/** A cell that is one number and nothing else. */
const NUMBER = /^[-\u2212+(]?\s*\d[\d\s.,'\u2019]*\)?$/u;
/** «Refund 250»: words, then a whole number that ends them. */
const ENDS_WHOLE = /\p{L}.*\s(?:[-+\u2212]\d{1,6}|\d{2,6})$/u;
/** A short signed number, or a whole one grouped by thousands: a sum even without a date. */
const SUM_ALONE = /^(?:[-+\u2212]\s?\d{1,6}|\d{1,3}(?:[ \u00a0]\d{3})+)$/u;
const withoutDates = (cell: string): string => cell.replace(DATED, " ").trim();
const datedLine = (line: readonly string[]): boolean =>
  line.some((cell) => withoutDates(cell) !== cell.trim());

/** A whole number of two to five digits that is no year. */
const SUM_LABELLED = /^(?!(?:19|20)\d\d$)\d{2,5}$/;
/** Any short whole number: one such line may count anything, two neighbours are rows of a list. */
const WHOLE = /^\d{1,5}$/;

/** «Refund;250»: two cells, words and a short whole number. */
function labelledWhole(line: readonly string[], whole = SUM_LABELLED): boolean {
  const filled = line.map((cell) => cell.trim()).filter((cell) => cell !== "");
  return (
    filled.length === 2 &&
    filled.some((cell) => !/\d/.test(cell) && /\p{L}/u.test(cell)) &&
    filled.some((cell) => whole.test(cell))
  );
}

function printsMoney(source: Source, record: number): boolean {
  const line = source.cells[record]!;
  const dated = datedLine(line);
  return line.some((cell, column) => {
    if (source.numeric(record, column)) return true;
    const rest = withoutDates(cell);
    if (MONEY.test(rest) || SUM_ALONE.test(rest)) return true;
    return dated && (NUMBER.test(rest) || (rest !== cell.trim() && ENDS_WHOLE.test(rest)));
  });
}

const previousOf = (previous: EngineInput["previous"], money: Money): PreviousStatement | null =>
  previous
    ? {
        ...previous,
        closing: money(previous.closing),
        rows: previous.rows.map(({ date, balance }) => ({ date, balance: money(balance) })),
      }
    : null;

export type Money = (value: string | null) => PreviousStatement["closing"];

export function compose(
  source: Source,
  input: EngineInput,
  answers: EngineAnswers,
  money: Money,
): Omit<EngineReading, "refused" | "status" | "tables"> & {
  readonly refused: string | null;
  readonly status: unknown;
  readonly tables: readonly unknown[];
} {
  const { cells, sheets, tables } = source;
  const rejected: EngineRejected[] = [];
  const work = newWork();
  const account = input.account;
  const chosenCurrency =
    input.chosenCurrency !== undefined ? input.chosenCurrency : (account?.currency ?? null);
  const sheetEnd = (record: number) => sheets.find(({ start }) => start > record)?.start ?? cells.length;
  const sheetStart = (record: number) => sheets.findLast(({ start }) => start <= record)!.start;
  const inTable = new Set(
    tables.flatMap((table) => [...table.headerRecords, ...range(table.firstRecord, table.lastRecord + 1)]),
  );
  const outside = range(0, cells.length).filter((record) => !inTable.has(record));
  const texts = joined(cells, [...outside, ...tables.flatMap((table) => table.headerRecords)]);

  const beside = tables.map((table, at) => {
    const before = tables[at - 1];
    const after = tables[at + 1];
    const start = sheetStart(headOf(table));
    const end = sheetEnd(table.firstRecord);
    const above = range(Math.max(start, before ? before.lastRecord + 1 : 0), headOf(table));
    const followed = !!after && headOf(after) < end;
    const below = range(table.lastRecord + 1, followed ? headOf(after) : end);
    const around = [...above, ...below];
    // Lines between two tables head the lower one, so only the last table of a sheet takes the period below it.
    const printed = input.period ?? printedPeriod(cells, followed ? above : around);
    return { above, around, period: printed };
  });

  const readAt = (at: number, previous: PreviousStatement | null, oldYear?: number) => {
    const table = tables[at]!;
    const own = answers.tables?.[String(table.firstRecord)] ?? {};
    const refused: EngineRejected[] = [];
    const read = readTable(
      {
        input: {
          cells,
          table,
          uploadedOn: input.uploadedOn,
          ...(beside[at]!.period && { period: beside[at]!.period }),
          excel: source.excel(table),
          ...(source.signs && { formats: source.signs(table) }),
          lines: joined(cells, beside[at]!.above),
          around: beside[at]!.around,
          chosenCurrency,
          country: input.country ?? null,
          account: account?.id ?? null,
          previous,
        },
        table,
        holds: account?.holds ?? input.newAccountHolds ?? null,
        texts,
        oldYear,
      },
      own,
      work,
      refused,
    );
    return { ...read, refused, header: table.headerRecords[0] ?? null };
  };

  let previous = previousOf(input.previous, money);
  let reads = tables.map((_, at) => readAt(at, previous));
  // «Is the year right», asked once for every year, for the tables it stands in (ENG-08 FR 6).
  const asked = reads.map(
    (read) => read.result?.open.find((field) => field.field === "old-year") as OldYear | undefined,
  );
  const years = [...new Set(asked.flatMap((field) => field?.year ?? []))].sort((a, b) => b - a);
  const given = answers.oldYear === undefined ? [] : [answers.oldYear].flat();
  const confirmed = years.filter((year) => given.includes(year));
  const yearOf = (at: number) => confirmed.find((year) => year === asked[at]?.year);
  reads = reads.map((read, at) => (yearOf(at) === undefined ? read : readAt(at, previous, yearOf(at))));
  // Where nothing is asked, a stored «the year is right» has no question left to miss and is not refused.
  if (confirmed.length < years.length && given.some((year) => !years.includes(year))) {
    rejected.push({ code: "ANSWER_NOT_APPLIED", table: null, field: "oldYear" });
  }
  for (const key of Object.keys(answers.tables ?? {})) {
    if (!tables.some((table) => String(table.firstRecord) === key)) {
      rejected.push({ code: "UNKNOWN_TABLE", table: Number(key), field: "tables" });
    }
  }

  const accounts = accountsOf(source, input, answers, reads, rejected);
  const blocks = accounts?.reading.blocks ?? [];
  // The statement before belongs to one account: with another owner or several accounts it proves nothing.
  if (previous && !(blocks.length === 1 && blocks[0]!.owner.value === account?.id)) {
    previous = null;
    reads = reads.map((_, at) => readAt(at, null, yearOf(at)));
  }
  // It is the start of the file, not of every table: only the one table that begins first may stand on it.
  if (previous) {
    const days = reads.map(
      (read) => (read.result?.reading?.operations ?? []).flatMap(({ date }) => date ?? []).sort()[0],
    );
    const first = days.flatMap((day) => day ?? []).sort()[0];
    const alone = days.filter((day) => day === first).length === 1;
    reads = reads.map((read, at) => (alone && days[at] === first ? read : readAt(at, null, yearOf(at))));
  }
  rejected.push(...reads.flatMap((read) => read.refused));

  const statements = reads.filter((read) => read.result !== null);
  const refusals = reads.flatMap((read) => (read.shown.kind === "refused" ? [read.shown.reason] : []));
  const refused = statements.length === 0 && refusals.length > 0 ? refusals[0]! : null;
  const readTables = new Set(statements.map((read) => read.first));
  const unread = range(0, cells.length).filter(
    (record) =>
      !inTable.has(record) ||
      tables.some((table) => !readTables.has(table.firstRecord) && within(table, record)),
  );
  const figures = new Set(figureLines(cells, unread).map(({ record }) => record));
  const listed = new Set(unread.filter((record) => labelledWhole(cells[record]!, WHOLE)));
  // ENG-07@engine FR 4: above the first column names, a credit limit and the like is compared with nothing.
  const columnNames = tables[0]?.headerRecords[0] ?? 0;
  // A short whole number with words is told unless the words name a balance or a total.
  const outsideMoney = unread.filter(
    (record) =>
      source.told?.has(record) ||
      (!(record < columnNames && onlyInforms(cells[record]!)) &&
        (printsMoney(source, record) ||
          (!figures.has(record) &&
            (looksUnsplit(cells[record]!) ||
              labelledWhole(cells[record]!) ||
              (listed.has(record) && (listed.has(record - 1) || listed.has(record + 1))))))),
  );
  // A dated line of money outside every table may be an operation nobody counted.
  const lost = outsideMoney.some((record) => !figures.has(record) && datedLine(cells[record]!));
  // Rows the search calls operations and the reading leaves out (no year, say) do not vanish.
  const left = statements.flatMap((read) => {
    const counted = new Set(read.result!.reading?.operations.map(({ record }) => record));
    return read.result!.report.flatMap((row) =>
      row.class === "operation" && !counted.has(row.record) ? [row.record] : [],
    );
  });
  const halved = statements.flatMap((read) => [...twoSumRows(source, read), ...besideSumRows(source, read)]);
  const replaced = range(0, cells.length).filter((record) =>
    cells[record]!.some((cell) => cell.includes("\ufffd")),
  );
  const skipped = accounts?.reading.skipped ?? [];
  const blockOf = new Map(blocks.flatMap((block) => block.records.map((record) => [record, block.id])));
  // A row of money not read is of its account too: it may take a typed sum, or go with a skipped account.
  const lineBlockOf = new Map([
    ...blockOf,
    ...blocks.flatMap((block) => block.waiting.map((record) => [record, block.id] as const)),
  ]);
  // ENG-05@engine FR 5: before a sum is chosen, the currency column alone may already say what the account is in.
  // One pass over the tables: a hostile file holds tens of thousands of them.
  const lastOf = new Map(tables.map((table) => [table.firstRecord, table.lastRecord]));
  const unreadCodes = new Map(
    statements.flatMap(({ first, result }) => {
      const code = result!.unreadCurrency;
      if (code === null) return [];
      return range(first, lastOf.get(first)! + 1).map((record) => [record, code] as const);
    }),
  );
  const oneOf = (codes: readonly (string | null)[]) =>
    codes.length > 0 && codes.every((code) => code === codes[0]) ? codes[0]! : null;
  const unreadCurrency = oneOf(reads.map((read) => read.result?.unreadCurrency ?? null));
  const taken = blocks.filter((block) => block.owner.value !== "skip");
  const twice = countedTwice(statements, blockOf, taken);
  const doubt = lost
    ? "amount-unknown"
    : skipped.some(({ reason }) => reason === "rows-unread")
      ? "amount-unknown"
      : refusals.length > 0 ||
          accounts?.reading.split.basis === "open" ||
          taken.some((block) => block.owner.basis === "open" || block.marks.includes("rows-repeated")) ||
          twice ||
          reads.some((read) => read.owed?.question)
        ? "meaning-unknown"
        : null;
  const groups = statements
    .flatMap((read) => tableGroups(cells, read, blocks, beside[reads.indexOf(read)]!.around).map(shownBreaks))
    .map((group) => capped(group, doubt));
  // ENG-07@engine FR 7: a balance line a check confirmed is no unrecognised record. With several tables or accounts
  // it is unclear whose line it is.
  const settled =
    tables.length === 1 && groups.length === 1 && blocks.length <= 1
      ? confirmedLines(
          cells,
          outsideMoney.filter((record) => record < columnNames),
          groups[0]!,
        )
      : new Set<number>();
  const unplaced = [...new Set([...outsideMoney, ...left, ...halved])]
    .filter((record) => !settled.has(record))
    .sort((a, b) => a - b);

  const engineTables = statements.map((read) => tableOf(source, read, blockOf));
  // ENG-05@engine FR 3: what each table shows of its currency orders its question; one order for the file, or none.
  const orders: (readonly string[])[] = [];
  // Looked up by record: a hostile file holds tens of thousands of tables.
  const placeOf = new Map(tables.map((table, at) => [table.firstRecord, { found: table, at }]));
  const openOfTables = statements.flatMap((read, at) => {
    const own = openOf(read, source, input.uploadedOn);
    const { found, at: place } = placeOf.get(read.first)!;
    const signs = source.signs?.(found);
    const order = currencyOrderOf({
      cells,
      found,
      table: engineTables[at] as ColumnsOfTable,
      open: own,
      around: beside[place]!.around,
      sheet: sheets.findLast(({ start }) => start <= read.first)!.name,
      ...(signs && { formatTexts: signs.formatTexts }),
      chosen: chosenCurrency,
      country: input.country ?? null,
    });
    if (order.length > 0) orders.push(order);
    return orderedFields(own, order);
  });
  const currencyOrder = new Set(orders.map((order) => order.join())).size === 1 ? orders[0]! : null;

  const open: EngineOpenField[] = [
    ...openOfTables,
    ...years
      .filter((year) => !confirmed.includes(year))
      .map((year) => oldYearOf(reads, asked, year, confirmed)),
    ...(accounts ? accountFields(accounts.reading) : []),
  ];
  const operations = statements.flatMap((read) => read.result!.reading?.operations ?? []);
  return {
    engineVersion: ENGINE_VERSION,
    refused,
    tables: engineTables,
    open,
    ...(accounts?.choices && {
      splitChoices: accounts.choices.includes("several") ? ["one", "several"] : ["one"],
    }),
    blocks: blocks.map((block) => ({
      id: block.id,
      name: block.name === null ? null : masked(block.name),
      last4: block.last4,
      sheets: block.sheets.map((sheet) => masked(sheets[sheet]!.name)),
      currency:
        block.currency ??
        oneOf([...block.records, ...block.waiting].map((at) => unreadCodes.get(at) ?? null)),
      owner: { value: block.owner.value, basis: block.owner.basis },
      // Its rows go to another account than the one the file was uploaded into, so they must say which block they are.
      ...(block.owner.value !== null &&
        block.owner.value !== "skip" &&
        block.owner.value !== account?.id && { elsewhere: true as const }),
      records: block.records.length,
      marks: block.marks,
      rows: new Set([...block.records, ...block.waiting]).size,
      example: block.records[0] ?? block.waiting[0] ?? null,
    })),
    ...(unreadCurrency !== null && { unreadCurrency }),
    ...(currencyOrder && { currencyOrder }),
    skippedSheets: skipped.map(({ name, reason }) => ({ name: masked(name), reason })),
    report: withUnplaced(
      source,
      statements.flatMap((read) => reportOf(source, read, lineBlockOf)),
      unplaced,
    ),
    unplaced,
    replaced,
    rejected,
    status: {
      ...fileStatusOf(groups),
      outOfMovement: operations.flatMap(({ record, pending }) => (pending ? [record] : [])),
    },
    review:
      rejected.length > 0 ||
      unplaced.length > 0 ||
      replaced.length > 0 ||
      (accounts?.reading.review ?? false) ||
      statements.some((read) => read.result!.money?.review === true),
  };
}

/**
 * Whether one account gets the same row from two tables or two blocks: it would be applied twice. A balance or a
 * currency only one of the copies prints tells no difference, so it fits any.
 */
function countedTwice(
  statements: readonly TableRead[],
  blockOf: ReadonlyMap<number, number>,
  taken: AccountsReading["blocks"],
): boolean {
  const owners = new Map(taken.map((block) => [block.id, block.owner.value]));
  const seen = new Map<string, Set<string>>();
  for (const read of statements) {
    for (const row of read.result!.reading?.operations ?? []) {
      const block = blockOf.get(row.record);
      if (block === undefined || !owners.has(block)) continue;
      const place = `${read.first}:${block}`;
      const same = [owners.get(block), row.date, row.amount?.toFixed()].join("|");
      const balance = row.balance?.toFixed() ?? "none";
      const currency = row.currency ?? "none";
      const fits = (value: string) => (value === "none" ? ["any"] : [value, "none"]);
      for (const b of fits(balance)) {
        for (const c of fits(currency)) {
          const places = seen.get([same, b, c].join("|"));
          if (places && (places.size > 1 || !places.has(place))) return true;
        }
      }
      for (const b of [balance, "any"]) {
        for (const c of [currency, "any"]) {
          const key = [same, b, c].join("|");
          seen.set(key, (seen.get(key) ?? new Set()).add(place));
        }
      }
    }
  }
  return false;
}

/**
 * ENG-08@engine AC 20: a table is not split by columns. Of an operation with money in two columns that may each be an
 * account's, one sum is taken and the other is in no operation, so its row asks for a look.
 */
function twoSumRows({ cells, tables }: Source, read: TableRead): number[] {
  const operations = read.result!.reading?.operations ?? [];
  const header = columnLine(tables.find(({ firstRecord }) => firstRecord === read.first)!);
  if (operations.length === 0 || header < 0) return [];
  const counted = operations.map(({ record }) => record);
  // The signs are looked for in the unread rows too: a sum of a row nobody read counts for its column.
  const unreadRows = read.result!.report.flatMap((line) =>
    line.class === "operation" || line.class === "unrecognised" ? [line.record] : [],
  );
  const rows = [...new Set([...counted, ...unreadRows])].sort((a, b) => a - b);
  return rowsOfTwoSums(cells, counted, columnsPerAccount(cells[header]!, cells, rows));
}

/** The same look where the other column has one sum, or sums no account's sign is made of. */
function besideSumRows({ cells, tables }: Source, read: TableRead): number[] {
  const { reading, amount, balance, dateColumns } = read.result!;
  if (!reading || amount === null) return [];
  const header = columnLine(tables.find(({ firstRecord }) => firstRecord === read.first)!);
  const counted = reading.operations.map(({ record }) => record);
  const headers = header < 0 ? [] : cells[header]!;
  const used = new Set([...dateColumns, ...(balance === null ? [] : [balance])]);
  const others = columnsBesideSum(headers, cells, counted, amount, used);
  // Debit and credit filled in one row are no second sum: each column of the sum is looked at apart.
  return (typeof amount === "number" ? [amount] : [amount.out, amount.in]).flatMap((taken) =>
    rowsOfTwoSums(cells, counted, others.length > 0 ? [taken, ...others] : []),
  );
}

const within = (table: FoundTable, record: number): boolean =>
  table.headerRecords.includes(record) || (record >= table.firstRecord && record <= table.lastRecord);

type OldYear = Extract<OpenField, { field: "old-year" }>;

/** The accounts over all tables, their records put together as the records of the whole file. */
function accountsOf(
  source: Source,
  input: EngineInput,
  answers: EngineAnswers,
  reads: readonly TableRead[],
  rejected: EngineRejected[],
): {
  readonly reading: AccountsReading;
  readonly choices: readonly ("one" | "several")[] | undefined;
} | null {
  const { cells, sheets, tables } = source;
  if (tables.length === 0) return null;
  const records: LedgerRecord[] = cells.map((_, index) => ({
    index,
    class: "intro",
    reason: "before-table",
    marks: [],
    date: null,
    continuationOf: null,
    amount: null,
    balance: null,
  }));
  const currencies = new Map<number, string>();
  const waiting = new Set<number>();
  const calculated = new Set<number>();
  const byHand = new Set<number>();
  // Dated rows of a table that has no operation only because its columns are not chosen yet.
  const unchosen: number[] = [];
  /** The tables such rows are of, by their place. */
  const waits = new Set<number>();
  const listed = tables.map((table, at) => {
    const reading = reads[at]!.result?.reading;
    for (const header of table.headerRecords) {
      records[header] = { ...records[header]!, class: "header", reason: "header-line" };
    }
    // A table nobody could read holds rows, not nothing.
    for (const record of range(table.firstRecord, table.lastRecord + 1)) {
      records[record] = { ...records[record]!, class: "unrecognised", reason: "no-amount" };
    }
    for (const record of reading?.ledger.records ?? []) records[record.index] = record;
    // ENG-06@engine FR 9: a row the debited sum alone makes an operation is one for the accounts too.
    const typable = new Set(reads[at]!.result?.money?.typable ?? []);
    for (const record of typable) byHand.add(record);
    for (const { record, amount, date, rateDate } of reading?.operations ?? []) {
      if (rateDate !== undefined) calculated.add(record);
      if (typable.has(record) && amount !== null) {
        records[record] = { ...records[record]!, class: "operation", amount, date };
      }
    }
    const unreadLines = (reads[at]!.result?.report ?? []).flatMap((line) =>
      line.class === "operation" || line.class === "unrecognised" ? [line.record] : [],
    );
    for (const record of [...typable, ...unreadLines]) {
      if (records[record]!.class !== "operation") waiting.add(record);
    }
    if (!reading?.operations.length) {
      for (const { record, reason } of reads[at]!.result?.report ?? []) {
        // A dated total or balance line is no operation once the columns are chosen, so it names no account now.
        const line = cells[record]!;
        if (reason !== "not-read" || !datedLine(line)) continue;
        if (line.every((cell) => wordingOf(cell) === "other")) {
          unchosen.push(record);
          waits.add(at);
        }
      }
    }
    for (const { record, currency } of reading?.operations ?? []) {
      if (currency !== null) currencies.set(record, currency);
    }
    const chrono = reading?.chronological ?? null;
    const way = chrono && oneWay(chrono, (record) => records[record]?.moment);
    const rising = !!way?.rising;
    const falling = !!way?.falling;
    return {
      headerRecords: table.headerRecords,
      firstRecord: table.firstRecord,
      lastRecord: table.lastRecord,
      order:
        chrono && rising !== falling
          ? rising
            ? ("oldest-first" as const)
            : ("newest-first" as const)
          : null,
    };
  });
  const own = input.account;
  const given: AccountsInput = {
    cells,
    ledger: { records },
    sheets,
    tables: listed,
    currencies,
    waiting,
    calculated,
    typable: byHand,
    chosen: own && {
      id: own.id,
      number: own.number ?? null,
      currency: input.chosenCurrency !== undefined ? input.chosenCurrency : (own.currency ?? null),
    },
  };
  // ENG-08@engine FR 4: several accounts are asked beside the sum column, not after it, on a sign that no balance can
  // overrule, on sheets that can have no balance, or where the tables already read ask it: the others join that list at
  // once. There a balance read later may still join two blocks; `import-sessions` then asks their owners again.
  let seen = given;
  if (unchosen.length > 0) {
    const standing = [...records];
    for (const at of unchosen) standing[at] = { ...standing[at]!, class: "operation" };
    const ahead = { ...given, ledger: { records: standing } };
    const found = decideAccounts(ahead);
    const early = () => {
      if (found.marks.length > 0) return true;
      if (found.blocks.length < 2) return false;
      if ([...waits].every((at) => !reads[at]!.result!.balancePossible)) return true;
      const read = decideAccounts(given);
      return read.split.basis === "open" && read.blocks.length > 1;
    };
    if (found.split.basis === "open" && early()) seen = ahead;
  }
  let kept: AccountsAnswers = {};
  let reading = decideAccounts(seen, kept);
  // Listed before any answer: an answered split no longer says what else might have been said.
  const choices = reading.split.basis === "open" ? reading.split.alive : undefined;
  const attempt = (next: AccountsAnswers, field: string) => {
    try {
      reading = decideAccounts(seen, next);
      kept = next;
    } catch (error) {
      if (!(error instanceof AccountsError)) throw error;
      rejected.push({ code: codeOf(error), table: null, field });
    }
  };
  if (answers.accounts?.split) attempt({ split: answers.accounts.split }, "split");
  for (const [key, value] of Object.entries(answers.accounts?.owners ?? {})) {
    if (!reading.blocks.some((block) => String(block.id) === key)) {
      rejected.push({ code: "UNKNOWN_BLOCK", table: null, field: "owners" });
      continue;
    }
    attempt({ ...kept, owners: new Map(kept.owners).set(Number(key), value) }, "owners");
  }
  // ENG-05@engine FR 12: the person chose a new account for the file; its only block is that account's. It has no id
  // yet, so the block tells no value.
  if (!own && input.newAccountHolds !== undefined && reading.blocks.length === 1) {
    const chosen = { id: NEW_ACCOUNT, number: null, currency: input.chosenCurrency ?? null };
    const made = decideAccounts({ ...seen, chosen }, kept);
    const [block] = made.blocks;
    if (made.blocks.length === 1 && block!.owner.value === NEW_ACCOUNT)
      reading = { ...made, blocks: [{ ...block!, owner: { ...block!.owner, value: null } }] };
  }
  return { reading, choices };
}

/** Stands for the account still to be made while the accounts are decided; never leaves this file. */
const NEW_ACCOUNT = "new";

const digests = (line: readonly string[]): string[] =>
  line.flatMap((cell) => (cell.trim() === "" ? [] : textDigest(cell)));

function reportOf(
  { cells, rowOf }: Source,
  read: TableRead,
  blockOf: ReadonlyMap<number, number>,
): EngineReading["report"] {
  const result = read.result!;
  const counted = new Set(result.reading?.operations.map(({ record }) => record));
  return result.report.map((line) => ({
    record: line.record,
    row: rowOf(line.record),
    block: blockOf.get(line.record) ?? null,
    class: line.class,
    reason: line.reason,
    marks: line.marks,
    // ENG-08@engine FR 11, AC 13: a row in no operation is shown with its words, whatever the engine called it. The
    // digests stay with the rows that may be an operation: only those become rows of the review.
    ...(!counted.has(line.record) &&
      (line.class === "operation" || line.class === "unrecognised"
        ? {
            text: shownWords(
              cells[line.record]!.filter(
                (cell, column) =>
                  result.columns[column]?.value === "description" || saysMore(result, column, cell),
              ),
            ),
            cells: digests(cells[line.record]!),
          }
        : { text: shownWords(cells[line.record]!) })),
  }));
}

/**
 * ENG-08@engine FR 11: an unplaced record in no table's report is still a row the person can find, by its number and its
 * words. No account is told of it.
 */
function withUnplaced(
  { cells, rowOf }: Source,
  report: EngineReading["report"],
  unplaced: readonly number[],
): EngineReading["report"] {
  const told = new Set(report.map(({ record }) => record));
  const rest = unplaced
    .filter((record) => !told.has(record))
    .map((record) => ({
      record,
      row: rowOf(record),
      block: null,
      class: "unplaced",
      reason: "unplaced",
      marks: [],
      text: shownWords(cells[record]!),
    }));
  return [...report, ...rest];
}

/** IMP-17@engine FR 4: the words of a pair are shown like those of every other row, no account or card number whole. */
function shownBreaks(group: GroupStatus): GroupStatus {
  if (!group.breaks) return group;
  const shown = (row: BreakRow): BreakRow => ({ ...row, text: row.text && shownWords([row.text]) });
  const pairs = group.breaks.pairs.map((pair) => ({
    ...pair,
    before: shown(pair.before),
    after: shown(pair.after),
  }));
  return { ...group, breaks: { ...group.breaks, pairs } };
}

/** A column of types may be the only words of the file: what is no mark of a direction stays in the description. */
function saysMore(result: SearchResult, column: number, cell: string): boolean {
  return result.columns[column]?.value === "direction" && sideOfWord(cell) === null;
}

/** ENG-05@engine FR 3: how many rows of the table print each currency of a column not named as the account's. */
function purchaseCodesOf(
  cells: Source["cells"],
  header: number | null,
  result: NonNullable<TableRead["result"]>,
): readonly { code: string; records: number }[] {
  const columns = result.columns.flatMap((rule, at) =>
    rule.value === "currency" && !(header !== null && headerKind(cells[header]![at] ?? "") === "account")
      ? [at]
      : [],
  );
  const counts = new Map<string, number>();
  for (const record of result.dataRecords)
    for (const code of new Set(columns.flatMap((at) => mentionOf(cells[record]![at] ?? "", "cell").codes)))
      counts.set(code, (counts.get(code) ?? 0) + 1);
  return [...counts].map(([code, records]) => ({ code, records }));
}

/** The roles whose cells are words about the operation. */
const WORDS = new Set<string | null>([null, "description", "unused"]);

function tableOf(
  source: Source,
  read: TableRead & { readonly header: number | null },
  blockOf: ReadonlyMap<number, number>,
): unknown {
  const { cells, rowOf, tables, signs } = source;
  const result = read.result!;
  const table = result.table;
  const header = read.header;
  const found = tables.find((one) => one.firstRecord === table);
  const marked = found && signs?.(found).marked;
  // ENG-06@engine FR 9: the rows the caller may convert at its rate, each with the day of the operation.
  const into = result.money?.currency.value;
  const byRate =
    result.reading && into
      ? result.money!.byRate.map((row) => ({
          ...row,
          date: result.mainDates?.dates[result.dataRecords.indexOf(row.record)] ?? null,
          into,
        }))
      : [];
  const { direction } = result;
  const plusOnly = direction?.oneSign && direction.rows.some(({ sign }) => sign === "plus-sign");
  const { looks, facts } = factsOf(source, result, read.kept, read.owed?.balanceMeans?.basis ?? null);
  const purchaseCodes = purchaseCodesOf(cells, header, result);
  return {
    ...(byRate.length > 0 && { byRate }),
    ...(purchaseCodes.length > 0 && { purchaseCodes }),
    firstRecord: table,
    columns: result.columns.map((rule, column) => ({
      column,
      header: header === null ? null : masked(cells[header]![column] ?? ""),
      role: rule.value,
      // ENG-06@engine FR 7: how the role is known; the rejected and other live roles stay inside.
      basis: rule.basis,
      because: rule.because,
      look: looks[column]!,
      // The number format of a book adds a sign or letters to the column (ENG-13 FR 7).
      ...(marked?.has(column) && { formatSign: true as const }),
    })),
    roles: { amount: result.amount, balance: result.balance, date: result.mainDates?.column ?? null },
    facts,
    ...(plusOnly && { plusOnly }),
    chronological: result.reading?.chronological ?? null,
    operations: (result.reading?.operations ?? []).map((operation) => ({
      ...operation,
      row: rowOf(operation.record),
      text: shownWords(
        cells[operation.record]!.filter(
          (cell, column) =>
            WORDS.has(result.columns[column]?.value ?? null) || saysMore(result, column, cell),
        ),
      ),
      cells: digests(cells[operation.record]!),
      block: blockOf.get(operation.record) ?? null,
    })),
  };
}

/** The fields that change an amount, a date, a sign, a currency, an account or the number of operations. */
const HARMLESS = new Set(["balance"]);

export const openField = (field: string, more: Partial<Omit<EngineOpenField, "field">>): EngineOpenField => ({
  field,
  table: null,
  block: null,
  blocks: !HARMLESS.has(field),
  variants: [],
  example: null,
  unshown: 0,
  ...more,
});

/** A sum calculated at the app's rate is not the person's answer: no variant gives it back. */
function typedOnly({ debited, ...answers }: EngineTableAnswers): EngineTableAnswers {
  const typed = debited?.filter((row) => row.rateDate === undefined);
  return { ...answers, ...(typed?.length && { debited: typed }) };
}

/** A variant of the search as answers that can be given back as they are. */
function variantOf(table: number, kept: EngineTableAnswers, variant: Variant): EngineVariant {
  const { debited: held, ...answers } = variant.answers;
  const debited = held?.filter((row) => row.rateDate === undefined);
  // A year the person confirmed is in the answers already; the states go back as they were given.
  delete (answers as { table?: number }).table;
  delete (answers as { oldYear?: number }).oldYear;
  return {
    answers: {
      tables: {
        [table]: {
          ...(kept.moneyOrDebt && { moneyOrDebt: kept.moneyOrDebt }),
          ...(answers as EngineTableAnswers),
          ...(kept.states && { states: kept.states }),
          ...(debited?.length && { debited: debited.map((row) => ({ ...row, value: row.value.toFixed() })) }),
        },
      },
    },
    reads: variant.reads,
  };
}

/** A value that may hold a number, or looks like such a name itself, never leaves: it is named by a record that shows it. */
const namedBy = (value: string, record: number): string =>
  masked(value) === value && !BY_RECORD.test(value) ? value : `#${record}`;

/** One question about a direction: the record it shows and the answers it takes. */
interface DirectionAsked {
  readonly record: number;
  readonly answers: readonly DirectionAnswer[];
}

/**
 * What can be answered where no one rule of the table is open: each open value of a column of types is a field of its own
 * (ENG-03@engine FR 5), and after them a row that no table and no type speaks for is asked by itself.
 */
function directionAsked(result: SearchResult): readonly DirectionAsked[] {
  const { direction, directionRecords, money } = result;
  if (!direction) return [];
  const sidesOf = (alive: readonly string[]) => {
    const sides = alive.filter((side) => side === "in" || side === "out");
    return sides.length > 0 ? sides : (["out", "in"] as const);
  };
  const types = direction.types.flatMap(({ value, example, rule }) => {
    const at = direction.rows.findIndex((row) => row.rule === rule && row.amount === null && !!row.magnitude);
    if (at < 0) return [];
    const type = namedBy(value, directionRecords[example]!);
    const answers: DirectionAnswer[] = sidesOf(rule.alive).map((side) => ({
      field: "type",
      type,
      value: side,
    }));
    return [{ record: directionRecords[at]!, answers }];
  });
  if (types.length > 0) return types;
  // A balance that only grows, beside sums with no sign, reads every other row as money in, and a column of running
  // totals of spending looks just so: no answer about one row may let those through, so none is offered.
  const byChain = direction.rows.filter(
    ({ rule }) => rule.basis === "proof" && rule.because === "balance-chain",
  );
  if (
    result.balance !== null &&
    byChain.length > 0 &&
    byChain.every((row) => row.sign === null && row.amount?.isNegative() === false)
  )
    return [];
  const typable = new Set(money?.typable);
  // Beside a balance a row is asked only where the direction takes a row's own answer: never a rule still open for all,
  // nor a record that may yet be answered as a printed balance, which takes no direction.
  const unclassed = new Set(
    result.open.flatMap((open) => (open.field === "record-class" && "record" in open ? [open.record] : [])),
  );
  const takesRow = ({ rule }: (typeof direction.rows)[number], record: number): boolean =>
    result.balance === null ||
    direction.kind === "type" ||
    (!unclassed.has(record) &&
      ((rule !== direction.rule && !direction.types.some((type) => type.rule === rule)) ||
        (rule.basis === "person" && direction.kind !== "columns")));
  const at = direction.rows.findIndex(
    (row, i) =>
      row.amount === null &&
      !!row.magnitude &&
      !typable.has(directionRecords[i]!) &&
      takesRow(row, directionRecords[i]!),
  );
  if (at < 0) return [];
  const record = directionRecords[at]!;
  const answers: DirectionAnswer[] = sidesOf(direction.rows[at]!.rule.alive).map((value) => ({
    field: "row",
    row: record,
    value,
  }));
  return [{ record, answers }];
}

/** Two neighbouring rows of one statement further apart than this, read in one year, are rows of two years. */
const MAX_GAP_IN_ONE_YEAR_DAYS = 183;

/**
 * The years dates without one may be of: the upload's and the one before, each only where it dates no row after the
 * upload. Rows that cross a new year are of no single year, also where only two dates of one row do. A column is read in
 * its decided order of day and month; while one is open, years are offered only where every order alive offers the same.
 */
function yearsOffered(
  cells: Source["cells"],
  table: FoundTable,
  result: SearchResult,
  columns: readonly number[],
  uploadedOn: string,
): number[] {
  const records = range(table.firstRecord, table.lastRecord + 1);
  const uploaded = Number(uploadedOn.slice(0, 4));
  const ruleOf = (column: number) => result.dates?.columns[result.dateColumns.indexOf(column)]?.rule;
  // The question names no column whose order is still open, yet the year answered is the year of that one too.
  const asked = result.dateColumns.filter((column) => columns.includes(column) || !ruleOf(column)?.value);
  const read = asked.map((column) => {
    const rule = ruleOf(column);
    const dates = records.map((record) => {
      const found = parseDate(cells[record]?.[column] ?? "")?.candidates.filter(({ year }) => year === null);
      return found?.length ? found : null;
    });
    return { orders: rule?.value ? [rule.value] : (rule?.alive ?? []), dates };
  });
  const orders = [...new Set(read.flatMap((column) => column.orders))];
  // One answer sets the order of every open column, so the columns are read together, each by its row.
  const readings = orders.map((order) =>
    read.map((column) => {
      const own = column.orders.includes(order) ? order : column.orders[0];
      // A cell that tells its own date, or the same one both ways, has no reading in the order of the column.
      return column.dates.map((found) => found && (found.find((one) => one.order === own) ?? found[0]!));
    }),
  );
  const fits = (reading: (typeof readings)[number], year: number): boolean => {
    const dates = reading.flat().filter((date) => date !== null);
    const months = new Set(dates.map(({ month }) => month));
    if (months.has(12) && months.has(1)) return false;
    if (!dates.every(({ month, day }) => exists(year, month, day))) return false;
    const days = reading.map((column) =>
      column.map((date) => date && epochDay(isoDate(year, date.month, date.day))),
    );
    const byRow = records.flatMap((_, row) => days.map((column) => column[row]!));
    return [...days, byRow].every((line) => {
      const told = line.filter((day) => day !== null);
      return told.every(
        (day, at) =>
          day <= epochDay(uploadedOn) &&
          (at === 0 || Math.abs(day - told[at - 1]!) <= MAX_GAP_IN_ONE_YEAR_DAYS),
      );
    });
  };
  const [first = [], ...others] = readings.map((reading) =>
    [uploaded, uploaded - 1].filter((year) => fits(reading, year)),
  );
  return others.every((years) => years.join() === first.join()) ? first : [];
}

/** The variants of a field the search shows no ready answers for. */
function plainVariants(
  table: number,
  kept: EngineTableAnswers,
  field: OpenField,
  years: (columns: readonly number[]) => readonly number[],
): EngineVariant[] {
  const give = (more: EngineTableAnswers): EngineVariant => ({
    answers: { tables: { [table]: { ...kept, ...more } } },
  });
  if (field.field === "state") {
    const value = namedBy(field.value, field.record);
    return field.variants.map((meaning) => give({ states: [...(kept.states ?? []), { value, meaning }] }));
  }
  if (field.field === "record-class") {
    return field.variants.map((value) =>
      give({ recordClasses: [...(kept.recordClasses ?? []), { record: field.record, value }] }),
    );
  }
  if (field.field === "year") return years(field.columns).map((year) => give({ year }));
  return [];
}

/** The direction as the fields that can be answered, where the search shows no ready answers; none: as any field. */
function directionFields(table: number, kept: EngineTableAnswers, result: SearchResult): EngineOpenField[] {
  return directionAsked(result).map(({ record, answers }) =>
    openField("direction", {
      table,
      variants: answers.map((answer) => ({
        answers: { tables: { [table]: { ...kept, direction: [...(kept.direction ?? []), answer] } } },
      })),
      example: record,
    }),
  );
}

const exampleOf = (field: OpenField): number | null => {
  if ("record" in field) return field.record;
  return "records" in field ? (field.records[0] ?? null) : null;
};

function openOf(read: TableRead, source: Source, uploadedOn: string): EngineOpenField[] {
  const { first: table, owed, shown } = read;
  const kept = typedOnly(read.kept);
  const result = read.result as SearchResult;
  const asked = owed?.question;
  const money: EngineOpenField[] = asked
    ? [
        openField(asked.field, {
          table,
          variants: asked.variants.map((moneyOrDebt) => ({
            answers: { tables: { [table]: { ...kept, moneyOrDebt } } },
          })),
          example: asked.example.row === null ? null : (result.directionRecords[asked.example.row] ?? null),
        }),
      ]
    : [];
  const rest = result.open
    .filter((field) => field.field !== "old-year" && !(asked && field.field === "direction"))
    .flatMap((field) => {
      const own = shown.kind === "fields" ? shown.fields.find((one) => one.field === field.field) : undefined;
      const rows =
        shown.kind === "rows" ? shown.variants.filter((one) => one.settles.includes(field.field)) : [];
      const ready = own?.variants.length ? own.variants : rows;
      if (field.field === "direction" && field.variants === null && ready.length === 0) {
        const asked = directionFields(table, kept, result);
        if (asked.length > 0) return asked;
      }
      return openField(field.field, {
        table,
        variants: ready.length
          ? ready.map((variant) => variantOf(table, kept, variant))
          : plainVariants(table, kept, field, (columns) =>
              yearsOffered(
                source.cells,
                source.tables.find(({ firstRecord }) => firstRecord === table)!,
                result,
                columns,
                uploadedOn,
              ),
            ),
        example:
          exampleOf(field) ??
          own?.examples[0] ??
          (shown.kind === "rows" ? (shown.examples[0] ?? null) : null),
        unshown: own?.unshown ?? 0,
      });
    });
  return [...money, ...rest, ...contradictedBy(table, result)];
}

/** ENG-05@engine FR 10, AC 11: both facts and a row that prints the other currency; neither is taken silently. */
function contradictedBy(table: number, result: SearchResult): EngineOpenField[] {
  const contradiction = result.money?.contradiction;
  if (!contradiction) return [];
  // The search's own `example` is a place among the rows it read, not a record.
  const operations = result.reading?.operations ?? [];
  const other =
    operations.find((one) => one.currency !== null && one.currency !== contradiction.chosen) ?? operations[0];
  return [
    openField("account-currency", {
      table,
      example: other?.record ?? null,
      contradiction: { chosen: contradiction.chosen, file: [...contradiction.file] },
    }),
  ];
}

function oldYearOf(
  reads: readonly TableRead[],
  asked: readonly (OldYear | undefined)[],
  year: number,
  confirmed: readonly number[],
): EngineOpenField {
  const at = asked.findIndex((field) => field?.year === year);
  return openField("old-year", {
    tables: reads.flatMap((read, i) => (asked[i]?.year === year ? [read.first] : [])),
    variants: [{ answers: { oldYear: confirmed.length > 0 ? [...confirmed, year] : year } }],
    example: asked[at]!.record,
  });
}

function accountFields(reading: AccountsReading): EngineOpenField[] {
  const split: EngineOpenField[] =
    reading.split.basis === "open"
      ? [
          openField("accounts-split", {
            variants: reading.split.alive.map((value) => ({ answers: { accounts: { split: value } } })),
            example: reading.blocks[0]?.records[0] ?? reading.blocks[0]?.waiting[0] ?? null,
          }),
        ]
      : [];
  return [
    ...split,
    ...reading.blocks
      .filter((block) => block.owner.basis === "open")
      .map((block) =>
        openField("owner", {
          block: block.id,
          variants: block.owner.alive.map((value) => ({
            answers: { accounts: { owners: { [block.id]: value } } },
          })),
          example: block.records[0] ?? block.waiting[0] ?? null,
        }),
      ),
  ];
}
