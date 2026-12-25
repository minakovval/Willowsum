// How the numbers of a column are written (ENG-03 FR 1, FR 4, FR 7, FR 9, FR 10): decided once per column, with its
// proof, or left open for one question per file. A wrong amount must never be silent: in doubt a cell is unreadable or
// the field open. The balance chain proves nothing here, so no function takes one.
import { Decimal } from "@willowsum/domain-kernel";

import type { CellReading, TableLayout } from "../layout.ts";
import { makeRule, type Because, type Rule } from "../facts/rule.ts";
import { isNoValue } from "../table/values.ts";
import {
  DECIMAL_MARKS,
  otherMark,
  parseNumber,
  printedDecimals,
  valueOf,
  type DecimalMark,
  type ParsedNumber,
  type TextAllowed,
} from "./parse.ts";

/** «any»: every cell reads the same under both marks, so none is chosen. */
export type NumberValue = DecimalMark | "any";

export interface NumberFormat {
  /** Null while open, without a proof of one, and where no cell needs a mark. */
  readonly decimal: DecimalMark | null;
  /** The kind of digits is data: a new rule reads «0-9», other kinds are added without changing stored rules. */
  readonly digits: string;
}

/** A column beside the one decided, aligned with it record by record. */
export interface Witness {
  readonly cells: readonly string[];
  readonly allows?: TextAllowed;
  /** Numeric cells of Excel: exact as stored. */
  readonly excel?: boolean;
}

export interface PrintedTotal {
  readonly cell: string;
  /** The positions of `cells` the total adds up; all of them when not given. */
  readonly rows?: readonly number[];
}

export interface ColumnInput extends Witness {
  /**
   * The currency of the column. Only one proven by the file (never by the chosen account) can prove the mark; its
   * number of decimals otherwise orders the variants and marks the figures with more.
   */
  readonly currency?: { readonly fractionDigits: number; readonly provenByFile: boolean };
  readonly witnesses?: readonly Witness[];
  readonly totals?: readonly PrintedTotal[];
}

/** A cell that reads as two different numbers: an example for the question. File content, never for logs. */
export interface AmbiguousCell {
  readonly row: number;
  readonly text: string;
  readonly dot: string;
  readonly comma: string;
}

export interface NumberColumn {
  readonly rule: Rule<NumberValue>;
  readonly format: NumberFormat;
  /** A person must look at the column whatever they answer (FR 9). */
  readonly review: boolean;
  /** At most two, of different texts where the file has them. */
  readonly ambiguous: readonly AmbiguousCell[];
  readonly allows: TextAllowed;
  readonly excel: boolean;
  readonly fractionDigits: number | null;
}

export type NumberMark = "conflicting-notation" | "beyond-currency-digits";

export interface MarkedReading {
  readonly reading: CellReading<Decimal>;
  readonly marks: readonly NumberMark[];
}

interface Cell {
  readonly parsed: ParsedNumber | null;
  readonly dot: Decimal | null;
  readonly comma: Decimal | null;
}

const noText: TextAllowed = () => false;
const MACHINE = /^-?\d{1,20}(?:\.\d{1,18})?$/;

/** Null for an empty cell. */
function readBoth(cell: string, allows: TextAllowed, excel: boolean): Cell | null {
  if (isNoValue(cell)) return null;
  if (excel) {
    const read = MACHINE.test(cell) ? new Decimal(cell) : null;
    const value = read?.isZero() ? read.abs() : read;
    return { parsed: null, dot: value, comma: value };
  }
  const parsed = parseNumber(cell, allows);
  return {
    parsed,
    dot: parsed && valueOf(parsed, "dot"),
    comma: parsed && valueOf(parsed, "comma"),
  };
}

const differs = (cell: Cell): boolean => !!cell.dot && !!cell.comma && !cell.dot.equals(cell.comma);

/** The only value the cell can have, or null: a number written ambiguously proves nothing. */
function unambiguous(cell: Cell | null): Decimal | null {
  if (cell === null || differs(cell)) return null;
  return cell.dot ?? cell.comma;
}

/** The mark a single cell allows no other than, when exactly one reading is possible. */
function onlyMark(cell: Cell): DecimalMark | null {
  if (!cell.dot === !cell.comma) return null;
  return cell.dot ? "dot" : "comma";
}

/** Another column proves a mark when every record that has both is equal in it, one of them in it alone. */
function witnessProofs(cells: readonly (Cell | null)[], witness: Witness): DecimalMark[] {
  const allows = witness.allows ?? noText;
  const pairs: [Cell, Decimal | null][] = [];
  cells.forEach((cell, row) => {
    const other = readBoth(witness.cells[row] ?? "", allows, witness.excel ?? false);
    if (cell && other) pairs.push([cell, unambiguous(other)]);
  });
  if (!pairs.some(([cell]) => differs(cell))) return [];
  return DECIMAL_MARKS.filter((mark) =>
    pairs.every(([cell, value]) => value !== null && cell[mark]?.equals(value) === true),
  );
}

/** A printed total proves the mark in which alone the column adds up to it. */
function totalProofs(
  cells: readonly (Cell | null)[],
  total: PrintedTotal,
  allows: TextAllowed,
): DecimalMark[] {
  const value = unambiguous(readBoth(total.cell, allows, false));
  if (value === null) return [];
  // A row named twice or not in the column: the total is not of these cells.
  const named = total.rows ?? [];
  const inColumn = (row: number) => Number.isInteger(row) && row >= 0 && row < cells.length;
  if (new Set(named).size !== named.length || !named.every(inColumn)) return [];
  const rows = total.rows ?? cells.keys();
  const added: Cell[] = [];
  for (const row of rows) {
    const cell = cells[row];
    if (cell) added.push(cell);
  }
  if (!added.some(differs)) return [];
  const fits = DECIMAL_MARKS.filter((mark) => {
    let sum = new Decimal("0");
    for (const cell of added) {
      const read = cell[mark];
      if (!read) return false;
      sum = sum.plus(read);
    }
    return sum.equals(value);
  });
  return fits.length === 1 ? fits : [];
}

/** Which marks the column's values prove, each with the strongest reason for it. */
function proofsOf(cells: readonly (Cell | null)[], input: ColumnInput): Map<DecimalMark, Because> {
  const proofs = new Map<DecimalMark, Because>();
  const prove = (mark: DecimalMark, because: Because) => {
    if (!proofs.has(mark)) proofs.set(mark, because);
  };
  for (const cell of cells) {
    const mark = cell && onlyMark(cell);
    if (mark) prove(mark, "one-reading");
  }
  if (input.currency?.provenByFile && input.currency.fractionDigits === 0) {
    for (const cell of cells) {
      if (!cell?.parsed || !differs(cell)) continue;
      const whole = DECIMAL_MARKS.filter((mark) => printedDecimals(cell.parsed!, mark) === 0);
      if (whole.length === 1) prove(whole[0]!, "currency-without-fraction");
    }
  }
  for (const witness of input.witnesses ?? []) {
    for (const mark of witnessProofs(cells, witness)) prove(mark, "other-column");
  }
  for (const total of input.totals ?? []) {
    for (const mark of totalProofs(cells, total, input.allows ?? noText)) prove(mark, "printed-total");
  }
  return proofs;
}

/** The mark under which the ambiguous cells have as many decimals as the currency, then the more usual one. */
function orderOf(cells: readonly (Cell | null)[], fractionDigits: number): DecimalMark[] {
  const score = { dot: 0, comma: 0 };
  for (const cell of cells) {
    if (!cell?.parsed || !differs(cell)) continue;
    const written: DecimalMark = cell.parsed.separators.includes(".") ? "dot" : "comma";
    // Three digits follow the only mark: a currency of fewer decimals suggests that it parts thousands.
    score[fractionDigits >= 3 ? written : otherMark(written)]++;
  }
  return score.comma > score.dot ? ["comma", "dot"] : ["dot", "comma"];
}

function examplesOf(cells: readonly (Cell | null)[], texts: readonly string[]): AmbiguousCell[] {
  const found: AmbiguousCell[] = [];
  let repeat: AmbiguousCell | null = null;
  for (let row = 0; row < cells.length && found.length < 2; row++) {
    const cell = cells[row];
    if (!cell || !differs(cell)) continue;
    const example = { row, text: texts[row]!, dot: cell.dot!.toFixed(), comma: cell.comma!.toFixed() };
    if (found[0]?.text === example.text) repeat ??= example;
    else found.push(example);
  }
  if (found.length < 2 && repeat) found.push(repeat);
  return found;
}

export function decideNumberColumn(input: ColumnInput): NumberColumn {
  const allows = input.allows ?? noText;
  const excel = input.excel ?? false;
  const cells = input.cells.map((cell) => readBoth(cell, allows, excel));
  const fractionDigits = input.currency?.fractionDigits ?? null;
  const proofs = proofsOf(cells, input);
  const order = orderOf(cells, fractionDigits ?? 2);
  const open = (because: Because) =>
    makeRule<NumberValue>({ field: "number", value: null, basis: "open", because, alive: order });
  const proof = (value: NumberValue, because: Because, rejected: Rule<NumberValue>["rejected"] = []) =>
    makeRule<NumberValue>({ field: "number", value, basis: "proof", because, rejected });

  let rule: Rule<NumberValue>;
  if (excel) rule = proof("dot", "excel-number");
  else if (proofs.size > 1) rule = open("conflicting-notation");
  else if (proofs.size === 1) {
    const [mark, because] = [...proofs][0]!;
    const unfit = because === "one-reading" ? "cell-does-not-read" : because;
    rule = proof(mark, because, [{ value: otherMark(mark), because: unfit }]);
  } else if (cells.some((cell) => cell && differs(cell))) rule = open("no-proof");
  else rule = proof("any", "same-both-ways");

  return Object.freeze({
    rule,
    format: Object.freeze({
      decimal: rule.value === "any" ? null : rule.value,
      digits: "0-9",
    }),
    review: rule.because === "conflicting-notation",
    ambiguous: rule.basis === "open" ? examplesOf(cells, input.cells) : [],
    allows,
    excel,
    fractionDigits,
  });
}

const UNREADABLE: MarkedReading = Object.freeze({
  reading: Object.freeze({ kind: "unreadable" }),
  marks: Object.freeze([]),
});

/** One cell under the column's decision. A cell that contradicts it is unreadable. */
export function readNumberCell(column: NumberColumn, text: string): MarkedReading {
  const cell = readBoth(text, column.allows, column.excel);
  if (cell === null) return { reading: { kind: "empty" }, marks: [] };
  const { rule } = column;
  const marks: NumberMark[] = [];
  let value: Decimal | null;
  if (rule.because === "conflicting-notation") {
    // FR 9: only what can be read in one way is read, and marked.
    const mark = onlyMark(cell);
    value = mark && cell[mark];
    marks.push("conflicting-notation");
  } else if (rule.value === null || rule.value === "any") {
    // No mark is chosen: only a cell that reads the same under both is read.
    value = cell.dot && cell.comma?.equals(cell.dot) ? cell.dot : null;
  } else value = cell[rule.value];
  if (!value) return UNREADABLE;
  if (column.fractionDigits !== null && value.decimalPlaces() > column.fractionDigits) {
    marks.push("beyond-currency-digits");
  }
  return { reading: { kind: "value", value }, marks };
}

/** The reader of `TableLayout.readFigure`. A column without a decision is not read. */
export function numberReader(columns: ReadonlyMap<number, NumberColumn>): TableLayout["readFigure"] {
  return (cell, index) => {
    const column = columns.get(index);
    if (column) return readNumberCell(column, cell).reading;
    return isNoValue(cell) ? { kind: "empty" } : { kind: "unreadable" };
  };
}

export interface NumberQuestion {
  readonly columns: readonly number[];
  /** The likelier decimal mark first; none is chosen. */
  readonly variants: readonly DecimalMark[];
  readonly examples: readonly (AmbiguousCell & { readonly column: number })[];
}

const isAsked = ({ rule }: NumberColumn): boolean => rule.basis === "open" && rule.because === "no-proof";

/** One question for the whole file, or none: the columns without a proof and two cells of the file. */
export function numberQuestion(columns: ReadonlyMap<number, NumberColumn>): NumberQuestion | null {
  const asked = [...columns].filter(([, column]) => isAsked(column));
  if (asked.length === 0) return null;
  const examplesIn = (of: typeof asked) =>
    of.flatMap(([index, column]) => column.ambiguous.map((cell) => ({ column: index, ...cell })));
  const all = examplesIn(asked);
  // One answer goes to every open column: a column that likelier means the other mark must be shown.
  const likelier = asked[0]![1].rule.alive[0];
  const opposite = examplesIn(asked.filter(([, column]) => column.rule.alive[0] !== likelier));
  // Two different texts where there are any.
  const second =
    (opposite.length > 0 ? opposite : all).find((example) => example.text !== all[0]!.text) ??
    opposite[0] ??
    all[1];
  return {
    columns: asked.map(([index]) => index),
    variants: asked[0]![1].rule.alive as readonly DecimalMark[],
    examples: second ? [all[0]!, second] : [all[0]!],
  };
}

/** The person's decimal mark goes to the open columns only: it never overrides a proof. */
export function answerNumberQuestion(
  columns: ReadonlyMap<number, NumberColumn>,
  mark: DecimalMark,
): ReadonlyMap<number, NumberColumn> {
  const because = "person-answer" as const;
  return new Map(
    [...columns].map(([index, column]) => {
      if (!isAsked(column)) return [index, column];
      const rule = makeRule<NumberValue>({
        field: "number",
        value: mark,
        basis: "person",
        because,
        rejected: [{ value: otherMark(mark), because }],
      });
      const format = Object.freeze({ ...column.format, decimal: mark });
      return [index, Object.freeze({ ...column, rule, format, ambiguous: [] })];
    }),
  );
}
