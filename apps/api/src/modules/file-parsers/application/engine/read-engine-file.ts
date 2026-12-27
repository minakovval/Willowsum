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
  splitTable,
  CELL_KINDS,
  type FoundTable,
  type SingleByteEncoding,
  type SplitCandidate,
  type Unzip,
} from "../../domain/engine/index.ts";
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

/** Whether an open encoding changes a number, a date or the delimiter, and not only the descriptions (ENG-08 FR 8). */
function encodingDecides(bytes: Uint8Array, { encoding, alternatives, text }: FileText): boolean {
  const single = SINGLE_BYTE_ENCODINGS.find((one) => one === encoding);
  // Elsewhere the reader opens it only for figures or for a text that is none.
  if (!single || /[^\P{Cc}\t\n\r]/u.test(text)) return true;
  return figuresDepend(bytes, collectEvidence(bytes), single, alternatives);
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
    text = decodeSingleByte(bytes, encoding as SingleByteEncoding);
  }
  const split = splitTable(text);
  if (split.kind === "refused") return nothing(split.reason);
  const { candidates } = split;
  const open: EngineOpenField[] = [];
  const asked = base.basis === "open" && encoding === undefined;
  const blocks = asked && encodingDecides(bytes, base);
  if (asked) {
    const variants = encodings.map((value) => ({ answers: { encoding: value } }));
    open.push(openField("encoding", { variants, blocks }));
  }
  const finish = (read: EngineReading, { delimiter }: SplitCandidate) => {
    const reading = read.refused ? read : { ...read, delimiter };
    return withExtra(blocks && !reading.refused ? { ...notProven(reading), review: true } : reading, {
      open,
      rejected,
      skipped: [],
    });
  };
  const given = candidates.find((candidate) => (candidate.delimiter ?? "") === answers.delimiter);
  if (answers.delimiter !== undefined && !given) refuse("delimiter");
  if (given) return finish(composed(textSource(given), input, answers), given);
  if (split.onlyOnePlausible || candidates.length === 1) {
    const one = candidates.find((candidate) => candidate.plausible) ?? candidates[0]!;
    return finish(composed(textSource(one), input, answers), one);
  }
  const several = candidates.filter((candidate) => candidate.plausible);
  const tried = (several.length > 1 ? several : candidates).map((candidate) => {
    const source = textSource(candidate);
    return { candidate, reading: composed(source, input, answers), source };
  });
  const choice = chooseReading(
    tried.map(({ reading, source }) => ({
      operations: reading.tables.flatMap((table) =>
        table.operations.map((operation) => ({
          line: source.cells.length > operation.record ? operation.record : 0,
          date: operation.date,
          amount: new Decimal(operation.amount ?? "0"),
          description: "",
          pending: operation.pending ?? false,
        })),
      ),
      proven: reading.status.status === "verified",
    })),
  );
  if (choice.kind === "decided") {
    const { reading, candidate } = tried[choice.reading]!;
    return finish(reading, candidate);
  }
  open.push(
    openField("delimiter", {
      variants: tried.map(({ candidate }) => ({ answers: { delimiter: candidate.delimiter ?? "" } })),
    }),
  );
  return finish(notProven(tried[0]!.reading), tried[0]!.candidate);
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
  const source: Source = {
    cells: records,
    sheets: book.sheets.map((sheet, at) => ({ name: sheet.name, start: found.sheetStarts[at]! })),
    tables: found.tables,
    excel,
    numeric: (record, column) => kinds[record]?.[column] === CELL_KINDS.number,
    unvalued: places.unvalued,
    // A book of one sheet is numbered by the sheet's own rows.
    rowOf: (record) => (book.sheets.length === 1 ? book.sheets[0]!.records[record]!.line : record + 1),
  };
  return withExtra(composed(source, input, answers), {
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
