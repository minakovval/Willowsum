// The new engine reads a whole file: bytes in, plain data out (ENG-08). Pure and synchronous; it is run only inside the
// isolated parse worker. Nothing in the product calls it yet.
import { Decimal } from "@willowsum/domain-kernel";

import {
  chooseReading,
  collectEvidence,
  decodeSingleByte,
  figuresDepend,
  ENGINE_VERSION,
  fileKind,
  findSheetTables,
  findTables,
  notStatement,
  placesOf,
  readText,
  SINGLE_BYTE_ENCODINGS,
  type FileText,
  readWorkbook,
  shownBook,
  splitTable,
  TABLE_DELIMITERS,
  hasOverlongRun,
  summaryRows,
  narrowed,
  widened,
  withoutEndMark,
  CELL_KINDS,
  type FoundTable,
  type Reading,
  type SingleByteEncoding,
  type SplitCandidate,
  type TableSplit,
  type Unzip,
} from "../../domain/engine/index.ts";
import { TABLE_LIMITS } from "../../domain/table.ts";
import { parseStatement } from "../parse-statement.ts";
import { oldRowsOf, type OldRows } from "../workbook-delimited.ts";
import { shapedAnswers } from "./answers.ts";
import { compose, openField, type Money, type Source } from "./compose.ts";
import { masked, plain } from "./plain.ts";
import type { EngineAnswers, EngineInput, EngineOpenField, EngineReading, EngineRejected } from "./types.ts";

const money: Money = (value) => (value === null ? null : new Decimal(value));

const nothing = (refused: string | null, more: Partial<EngineReading> = {}): EngineReading => ({
  engineVersion: ENGINE_VERSION,
  refused,
  tables: [],
  open: [],
  blocks: [],
  skippedSheets: [],
  report: [],
  unplaced: [],
  replaced: [],
  rejected: [],
  status: { status: "unverified", groups: [], outOfMovement: [] },
  review: refused === null,
  ...more,
});

/** What the whole file adds to the reading of one cut of it. */
interface Extra {
  readonly open: readonly EngineOpenField[];
  readonly rejected: readonly EngineRejected[];
  readonly skipped: EngineReading["skippedSheets"];
}

function composed(source: Source, input: EngineInput, answers: EngineAnswers): EngineReading {
  const stop = notStatement(source.cells, source.tables, source.unvalued);
  if (stop && (source.tables.length > 0 || stop === "no-transactions")) return nothing(stop);
  const made = compose(source, input, answers, money);
  return made.refused ? nothing(made.refused) : plain<EngineReading>(made);
}

function withExtra(reading: EngineReading, { open, rejected, skipped }: Extra): EngineReading {
  if (reading.refused) return reading;
  return {
    ...reading,
    open: [...open, ...reading.open],
    rejected: [...rejected, ...reading.rejected],
    skippedSheets: [...reading.skippedSheets, ...skipped],
    review: reading.review || rejected.length > 0,
  };
}

/** A verified status does not stand on a cut of the file nobody proved. */
function notProven(reading: EngineReading): EngineReading {
  const groups = reading.status.groups.map((group) =>
    group.status.startsWith("verified")
      ? { ...group, status: "unverified", reason: "meaning-unknown", difference: null, review: [] }
      : group,
  );
  const worst = groups.some((group) => group.status === "mismatch") ? "mismatch" : "unverified";
  return { ...reading, status: { ...reading.status, status: worst, groups } };
}

const textSource = (candidate: SplitCandidate): Source => {
  const cells = candidate.records.map((record) => record.cells);
  return {
    cells,
    sheets: [{ name: "", start: 0 }],
    tables: findTables(cells),
    excel: () => new Set(),
    numeric: () => false,
    // The old reading counts records from 1, empty lines and all.
    rowOf: (record) => record + 1,
  };
};

/**
 * The records of the operations a proof takes on trust: without a printed opening balance, the oldest of each table has
 * nothing before its running balance that would check it.
 */
export function uncheckedOf({ status, tables }: EngineReading): number[] {
  if (status.groups.some(({ opening }) => opening !== null)) return [];
  return tables.flatMap(({ chronological }) => chronological?.slice(0, 1) ?? []);
}

/** What `chooseReading` compares of one cut of the file: operations by record, with their words (ENG-02 FR 2). */
export function comparable({ tables, status, ...rest }: EngineReading, records: number): Reading {
  return {
    operations: tables.flatMap((table) =>
      table.operations.map((operation) => ({
        line: records > operation.record ? operation.record : 0,
        date: operation.date,
        amount: new Decimal(operation.amount ?? "0"),
        description: operation.text ?? "",
        pending: operation.pending ?? false,
      })),
    ),
    proven: status.status === "verified",
    unchecked: uncheckedOf({ ...rest, tables, status }),
  };
}

/** Whether an open encoding changes a number, a date or the delimiter, and not only the descriptions (ENG-08 FR 8). */
function encodingDecides(bytes: Uint8Array, { encoding, alternatives, text }: FileText): boolean {
  const single = SINGLE_BYTE_ENCODINGS.find((one) => one === encoding);
  // Elsewhere the reader opens it only for figures or for a text that is none.
  if (!single || /[^\P{Cc}\t\n\r]/u.test(text)) return true;
  return figuresDepend(bytes, collectEvidence(bytes), single, alternatives);
}

const hasLongCell = ({ records }: SplitCandidate): boolean =>
  records.some(({ cells }) => cells.some((cell) => cell.length > TABLE_LIMITS.maxCellChars));

const sameCells = (a: SplitCandidate, b: SplitCandidate): boolean =>
  a.records.length === b.records.length &&
  a.records.every(({ cells }, i) => cells.join("\n") === b.records[i]!.cells.join("\n"));

const typedShare = ({ typed }: SplitCandidate): number => (typed.of === 0 ? 0 : typed.count / typed.of);

interface Readings {
  readonly candidates: readonly SplitCandidate[];
  readonly onlyOnePlausible: boolean;
  /** The columns aligned by spaces are others once a wide character counts as two: that reading is not proven. */
  readonly doubtful: SplitCandidate | null;
}

/**
 * The splitter's readings, and two it does not see: those of the rows below a `sep=` line that states a delimiter the
 * file does not use, and the columns of a file aligned for wide characters.
 */
function readingsOf(
  text: string,
  { candidates, onlyOnePlausible }: Extract<TableSplit, { kind: "split" }>,
  read: (candidate: SplitCandidate) => EngineReading,
): Readings {
  let all = [...candidates];
  let one = onlyOnePlausible;
  const stated = all.find((candidate) => candidate.stated);
  if (stated) {
    // The line stays, emptied: records keep their numbers.
    const below = splitTable(text.replace(/^[^\r\n]*/, ""));
    const missed = (below.kind === "split" ? below.candidates : []).filter(
      // Only one whose cells are dates and figures no less often than the stated reading's: a description with
      // commas must not put a true `sep=;` in doubt.
      (c) =>
        c.plausible &&
        c.delimiter !== null &&
        typedShare(c) >= typedShare(stated) &&
        !all.some((seen) => seen.delimiter === c.delimiter),
    );
    all = [...all, ...missed];
    one &&= missed.length === 0;
  }
  const wide = widened(text);
  const split = wide === null ? null : splitTable(wide);
  const found = split?.kind === "split" ? split.candidates.find((c) => c.delimiter === null) : undefined;
  if (!found?.plausible) return { candidates: all, onlyOnePlausible: one, doubtful: null };
  const columns: SplitCandidate = {
    ...found,
    records: found.records.map((record) => ({ ...record, cells: record.cells.map(narrowed) })),
  };
  const own = all.find((c) => c.delimiter === null);
  if (own ? sameCells(own, columns) : all.some((c) => c.plausible)) {
    return { candidates: all, onlyOnePlausible: one, doubtful: null };
  }
  // A file padded by characters has its own columns right: figures that prove them leave no doubt, and the other cut
  // never stands for them when it reads fewer operations.
  const mine = own && read(own);
  if (mine?.status.status === "verified") {
    return { candidates: all, onlyOnePlausible: one, doubtful: null };
  }
  const count = ({ tables }: EngineReading) => tables.reduce((sum, t) => sum + t.operations.length, 0);
  const pick = own && count(mine!) > count(read(columns)) ? own : columns;
  return {
    candidates: own ? all.map((c) => (c === own ? pick : c)) : [pick, ...all],
    onlyOnePlausible: own ? one : true,
    doubtful: pick,
  };
}

function readDelimited(bytes: Uint8Array, input: EngineInput, answers: EngineAnswers): EngineReading {
  const rejected: EngineRejected[] = [];
  const refuse = (field: string) => rejected.push({ code: "UNKNOWN_VARIANT", table: null, field });
  const base = readText(bytes, input.declaredEncoding ? { declared: input.declaredEncoding } : {});
  if (base.kind === "refused") return nothing(base.reason);
  const encodings: readonly string[] = [base.encoding, ...base.alternatives];
  let text = base.text;
  let encoding: string | undefined = answers.encoding;
  if (encoding !== undefined && !encodings.includes(encoding)) {
    refuse("encoding");
    encoding = undefined;
  }
  if (encoding !== undefined && encoding !== base.encoding) {
    text = withoutEndMark(decodeSingleByte(bytes, encoding as SingleByteEncoding));
  }
  if (hasOverlongRun(text, TABLE_DELIMITERS)) return nothing("cell-too-long");
  const split = splitTable(text);
  if (split.kind === "refused") return nothing(split.reason);
  const { candidates, onlyOnePlausible, doubtful } = readingsOf(text, split, (candidate) =>
    // Refused below; reading such a cell first takes time that grows with the square of its length.
    hasLongCell(candidate) ? nothing("cell-too-long") : composed(textSource(candidate), input, answers),
  );
  const given = candidates.find((candidate) => (candidate.delimiter ?? "") === answers.delimiter);
  const best = candidates.filter((c, at) => at === 0 || c.plausible || c === given);
  if (best.some(hasLongCell)) return nothing("cell-too-long");
  // Nothing splits, so there is no table and no delimiter to ask about.
  if (candidates.length === 0) return nothing("no-transactions");
  const open: EngineOpenField[] = [];
  const asked = base.basis === "open" && encoding === undefined;
  const blocks = asked && encodingDecides(bytes, base);
  if (asked) {
    const variants = encodings.map((value) => ({ answers: { encoding: value } }));
    open.push(openField("encoding", { variants, blocks }));
  }
  const finish = (read: EngineReading, candidate: SplitCandidate) => {
    const reading = read.refused ? read : { ...read, delimiter: candidate.delimiter };
    const unproven = (blocks || candidate === doubtful) && !reading.refused;
    return withExtra(unproven ? { ...notProven(reading), review: true } : reading, {
      open,
      rejected,
      skipped: [],
    });
  };
  if (answers.delimiter !== undefined && !given) refuse("delimiter");
  if (given) return finish(composed(textSource(given), input, answers), given);
  if (onlyOnePlausible || candidates.length === 1) {
    const one = candidates.find((candidate) => candidate.plausible) ?? candidates[0]!;
    return finish(composed(textSource(one), input, answers), one);
  }
  const several = candidates.filter((candidate) => candidate.plausible);
  const tried = (several.length > 1 ? several : candidates).map((candidate) => {
    const source = textSource(candidate);
    return { candidate, reading: composed(source, input, answers), source };
  });
  const choice = chooseReading(tried.map(({ reading, source }) => comparable(reading, source.cells.length)));
  if (choice.kind === "decided") {
    const { reading, candidate } = tried[choice.reading]!;
    return finish(reading, candidate);
  }
  // A delimiter that leaves a refusal, or no operation and nothing to ask, is no way out: it is not offered. Where none
  // is one, the first reading says why the file is not read.
  const usable = tried.filter(
    ({ reading }) =>
      !reading.refused &&
      (reading.tables.some((table) => table.operations.length > 0) ||
        reading.open.some(({ blocks }) => blocks)),
  );
  if (usable.length === 0) return finish(tried[0]!.reading, tried[0]!.candidate);
  open.push(
    openField("delimiter", {
      variants: usable.map(({ candidate }) => ({ answers: { delimiter: candidate.delimiter ?? "" } })),
    }),
  );
  return finish(notProven(usable[0]!.reading), usable[0]!.candidate);
}

/**
 * The tables of a book without those of its summary sheets: such a sheet is then told as skipped, and its rows that
 * print money stay unplaced. A book of summaries only keeps them all, so that it is asked about and not found empty.
 */
function withoutSummaries(
  { tables, sheetStarts }: ReturnType<typeof findSheetTables>,
  cells: Source["cells"],
  unvalued: (record: number, column: number) => boolean,
): { readonly tables: readonly FoundTable[]; readonly told: ReadonlySet<number> } {
  const sheetOf = ({ firstRecord }: FoundTable) => sheetStarts.findLastIndex((start) => start <= firstRecord);
  const summaries = new Map(
    [...new Set(tables.map(sheetOf))].flatMap((sheet) => {
      const start = sheetStarts[sheet]!;
      const own = cells.slice(start, sheetStarts[sheet + 1]);
      // A formula without a stored value may be a sum nobody would tell of.
      if (own.some((row, record) => row.some((_, column) => unvalued(start + record, column)))) return [];
      const rows = summaryRows(own);
      return rows ? [[sheet, rows.map((record) => start + record)] as const] : [];
    }),
  );
  const kept = tables.filter((table) => !summaries.has(sheetOf(table)));
  // Every number of a skipped sheet is told, however it is written: it may be an operation.
  return kept.length > 0
    ? { tables: kept, told: new Set([...summaries.values()].flat()) }
    : { tables, told: new Set() };
}

type BookSheets = Extract<ReturnType<typeof readWorkbook>, { kind: "book" }>["sheets"];

/**
 * ENG-08@engine FR 11: the number of each record of a book of several sheets. The old reading rebuilds such a book as
 * one table (or reads one sheet of it), and the review and the «original» view count its rows: a record stands where
 * its sheet row does there. A record that table does not hold is numbered after its end, in file order.
 */
function numberedAsOld(bytes: Uint8Array, sheets: BookSheets): readonly number[] {
  let old: OldRows;
  try {
    old = oldRowsOf(bytes, (sheet) => parseStatement(sheet).events.events);
  } catch {
    // The old reading cannot read the book, so there is no view to agree with: the records in file order.
    return sheets.flatMap((sheet) => sheet.records).map((_, record) => record + 1);
  }
  let after = old.count;
  // Decisions and writes go by the number: two records never share one, also where two sheets have one name.
  const taken = new Set<number>();
  return sheets.flatMap((sheet) =>
    sheet.records.map(({ line }) => {
      const found = old.numberOf(sheet.name, line - 1);
      const number = found === null || taken.has(found) ? ++after : found;
      taken.add(number);
      return number;
    }),
  );
}

function readBook(
  bytes: Uint8Array,
  input: EngineInput,
  answers: EngineAnswers,
  unzip: Unzip,
): EngineReading {
  const book = readWorkbook(bytes, unzip);
  if (book.kind === "refused") return nothing(book.reason);
  const places = placesOf(book.sheets);
  const records = book.sheets.flatMap((sheet) => sheet.records.map((record) => record.cells));
  const kinds = book.sheets.flatMap((sheet) => sheet.kinds);
  const found = findSheetTables(book.sheets.map((sheet) => sheet.records.map((record) => record.cells)));
  const excel = (table: FoundTable): ReadonlySet<number> => {
    const rows = kinds.slice(table.firstRecord, table.lastRecord + 1);
    return new Set(
      Array.from({ length: table.columns }, (_, column) => column).filter((column) => {
        const own = rows
          .map((row) => row[column] ?? CELL_KINDS.empty)
          .filter((kind) => kind !== CELL_KINDS.empty);
        return own.length > 0 && own.every((kind) => kind === CELL_KINDS.number);
      }),
    );
  };
  const shown = shownBook(
    { cells: records, kinds, styleIndexes: book.sheets.flatMap((sheet) => sheet.styleIndexes) },
    book.styles,
    found.tables,
  );
  // Found on the first row asked for: a refused file is not rebuilt.
  let numbers: readonly number[] | undefined;
  const source: Source = {
    cells: shown.cells,
    signs: shown.signs,
    sheets: book.sheets.map((sheet, at) => ({ name: sheet.name, start: found.sheetStarts[at]! })),
    ...withoutSummaries(found, shown.cells, places.unvalued),
    excel,
    numeric: (record, column) => kinds[record]?.[column] === CELL_KINDS.number,
    unvalued: places.unvalued,
    dated: (record, column) => kinds[record]?.[column] === CELL_KINDS.date,
    // A book of one sheet is numbered by the sheet's own rows.
    rowOf: (record) =>
      book.sheets.length === 1
        ? book.sheets[0]!.records[record]!.line
        : (numbers ??= numberedAsOld(bytes, book.sheets))[record]!,
  };
  const read = composed(source, input, answers);
  return withExtra(book.sheets.length > 1 ? { ...read, numbering: "sheets" } : read, {
    open: [],
    rejected: [],
    skipped: book.otherSheets.map((sheet) => ({ name: masked(sheet.name), reason: "not-a-worksheet" })),
  });
}

/**
 * Reads the file with the answers given so far (stored as they are). An answer that no longer fits is listed in
 * `rejected` and the field is read without it.
 */
export function readEngineFile(
  bytes: Uint8Array,
  input: EngineInput,
  answers: unknown,
  unzip: Unzip,
): EngineReading {
  const rejected: EngineRejected[] = [];
  const shaped = shapedAnswers(answers, rejected);
  const kind = fileKind(bytes, unzip);
  if (kind.kind === "refused") return nothing(kind.reason);
  const reading =
    kind.kind === "book" ? readBook(bytes, input, shaped, unzip) : readDelimited(bytes, input, shaped);
  return withExtra(reading, { open: [], rejected, skipped: [] });
}
