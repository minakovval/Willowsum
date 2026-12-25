import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { buildLedger, type TableLayout } from "../index.ts";
import {
  answerNumberQuestion,
  decideNumberColumn,
  numberQuestion,
  numberReader,
  readNumberCell,
  type ColumnInput,
  type NumberColumn,
} from "./column.ts";
import { compareWithRounding } from "./compare.ts";

const column = (cells: readonly string[], more: Omit<ColumnInput, "cells"> = {}) =>
  decideNumberColumn({ cells, ...more });
const read = (of: NumberColumn, cell: string) => {
  const { reading } = readNumberCell(of, cell);
  return reading.kind === "value" ? reading.value.toFixed() : reading.kind;
};
const values = (of: NumberColumn, cells: readonly string[]) => cells.map((cell) => read(of, cell));
const eur = { fractionDigits: 2, provenByFile: true };
const jpy = { fractionDigits: 0, provenByFile: true };
const kwd = { fractionDigits: 3, provenByFile: true };

describe("the decision of a column", () => {
  it("ENG-03@engine FR 1: one decimal mark for the whole column, not one per cell", () => {
    const of = column(["1,234", "12.50", "7,000"]);
    expect(of.format.decimal).toBe("dot");
    expect(values(of, ["1,234", "12.50", "7,000"])).toEqual(["1234", "12.5", "7000"]);
    expect(read(of, "12,50")).toBe("unreadable");
  });

  it("ENG-03@engine AC1: «12.345,60» proves that «1.234» is 1234", () => {
    const of = column(["1.234", "12.345,60"]);
    expect(of.rule).toMatchObject({
      field: "number",
      value: "comma",
      basis: "proof",
      because: "one-reading",
    });
    expect(values(of, ["1.234", "12.345,60"])).toEqual(["1234", "12345.6"]);
  });

  it.each([
    ["two groups after the mark", "1.234.567", "comma"],
    ["one digit after the last mark", "1.5", "dot"],
    ["two digits after the last mark", "1,50", "comma"],
    ["no digit before the only mark", ".125", "dot"],
    ["zero before the only mark", "0,125", "comma"],
    ["more than three digits before the only mark", "1234.567", "dot"],
  ])("ENG-03@engine FR 4: %s is a proof", (_, cell, mark) => {
    const of = column(["1.234", "1,234", cell]);
    expect(of.rule).toMatchObject({ value: mark, basis: "proof", because: "one-reading" });
    expect(of.rule.rejected).toHaveLength(1);
  });

  it.each(["012.345", "00.500", "001,234"])("ENG-03@engine FR 4: a padded «%s» proves no mark", (cell) => {
    const of = column(["1.234", "2.500", cell]);
    expect(of.rule).toMatchObject({ value: null, basis: "open", because: "no-proof" });
    expect(values(of, ["1.234", cell])).toEqual(["unreadable", "unreadable"]);
  });

  it("ENG-03@engine FR 4: any digits after the mark, in a currency without a fraction proven by the file", () => {
    const of = column(["1.234", "5.000"], { currency: jpy });
    expect(of.rule).toMatchObject({ value: "comma", basis: "proof", because: "currency-without-fraction" });
    expect(values(of, ["1.234", "5.000"])).toEqual(["1234", "5000"]);
  });

  it("ENG-03@engine FR 4: the currency of a chosen account proves nothing, it only orders the variants", () => {
    const of = column(["1.234"], { currency: { fractionDigits: 0, provenByFile: false } });
    expect(of.rule).toMatchObject({ value: null, basis: "open", because: "no-proof" });
  });

  it("ENG-03@engine FR 4: the number of decimals of a currency orders the variants and decides nothing", () => {
    expect(column(["1.234"], { currency: eur }).rule.alive).toEqual(["comma", "dot"]);
    expect(column(["1.234"], { currency: kwd }).rule.alive).toEqual(["dot", "comma"]);
    expect(column(["1,234"], { currency: kwd }).rule.alive).toEqual(["comma", "dot"]);
    expect(column(["1.234"]).rule.alive).toEqual(["comma", "dot"]);
  });

  it("ENG-03@engine FR 4: an unambiguous number in another column proves when every row agrees", () => {
    const cells = ["1.234", "2.500", "100", ""];
    const of = column(cells, { witnesses: [{ cells: ["1234,00", "2500", "100", "9"] }] });
    expect(of.rule).toMatchObject({ value: "comma", basis: "proof", because: "other-column" });
    const other = column(cells, { witnesses: [{ cells: ["1.2340", "2.5", "100", ""] }] });
    expect(other.rule).toMatchObject({ value: "dot", because: "other-column" });
  });

  it.each([
    ["one row disagrees", ["1234,00", "7"]],
    ["rows agree with different readings", ["1234,00", "2,5"]],
    ["a witness is written in the same ambiguous way", ["1.234", "2.500"]],
    ["one witness of several is ambiguous", ["1234,00", "2.500"]],
    ["a witness is unreadable", ["1234,00", "2500 pcs"]],
    ["only a row that reads the same both ways", ["", ""]],
  ])("ENG-03@engine FR 4: no proof from another column when %s", (_, witness) => {
    expect(column(["1.234", "2.500"], { witnesses: [{ cells: witness }] }).rule.basis).toBe("open");
  });

  it("ENG-03@engine FR 4: a printed total equal in exactly one reading proves", () => {
    const of = column(["1.234", "1.000"], { totals: [{ cell: "2.234,00" }] });
    expect(of.rule).toMatchObject({ value: "comma", basis: "proof", because: "printed-total" });
    const part = column(["1.234", "1.000", "5.000"], { totals: [{ cell: "2.234", rows: [0, 1] }] });
    expect(part.rule.basis).toBe("open");
    const rows = column(["1.234", "1.000", "5.000"], { totals: [{ cell: "2.2340", rows: [0, 1] }] });
    expect(rows.rule).toMatchObject({ value: "dot", because: "printed-total" });
  });

  it("ENG-03@engine FR 4: a total in the same ambiguous way, or one that fits no reading, proves nothing", () => {
    for (const cell of ["2.468", "9999", "n/a"]) {
      expect(column(["1.234", "1.234"], { totals: [{ cell }] }).rule.basis, cell).toBe("open");
    }
    const broken = column(["1.234", "abc"], { totals: [{ cell: "1234,00" }] });
    expect(broken.rule.basis).toBe("open");
  });

  it.each([
    ["repeated", [0, 0]],
    ["past the column", [0, 1]],
    ["negative", [0, -1]],
    ["no whole number", [0, 0.5]],
  ])("ENG-03@engine FR 4: a total over a row that is %s proves nothing", (_, rows) => {
    const cell = rows[1] === 0 ? "3" : "1.5";
    expect(column(["1.500"], { totals: [{ cell, rows }] }).rule.basis).toBe("open");
  });

  it("ENG-03@engine FR 4: numeric cells of Excel are exact and prove another column", () => {
    const excel = column(["1234.5", "1.234"], { excel: true });
    expect(excel.rule).toMatchObject({ value: "dot", basis: "proof", because: "excel-number" });
    expect(values(excel, ["1234.5", "1.234", "1,5"])).toEqual(["1234.5", "1.234", "unreadable"]);
    const of = column(["1.234"], { witnesses: [{ cells: ["1234"], excel: true }] });
    expect(of.rule).toMatchObject({ value: "comma", because: "other-column" });
  });

  it("a column whose cells read the same both ways has nothing open", () => {
    const of = column(["100", "1 234", "5.-", "", "n/a"]);
    expect(of.rule).toMatchObject({ value: "any", basis: "proof", because: "same-both-ways" });
    expect(of.format.decimal).toBeNull();
    expect(values(of, ["100", "1 234", "", "1.234"])).toEqual(["100", "1234", "empty", "unreadable"]);
    // A cell the decision never saw, readable in one way only, is not taken in without its proof.
    expect(read(of, "1,5")).toBe("unreadable");
    expect(numberQuestion(new Map([[0, of]]))).toBeNull();
  });

  it("ENG-03@engine AC2: three values «1.234» give one question with two examples from the file", () => {
    const of = column(["1.234", "2.345", "3.456"]);
    expect(values(of, ["1.234"])).toEqual(["unreadable"]);
    const question = numberQuestion(new Map([[2, of]]))!;
    expect(question.columns).toEqual([2]);
    expect(question.variants).toEqual(["comma", "dot"]);
    expect(question.examples).toEqual([
      { column: 2, row: 0, text: "1.234", dot: "1.234", comma: "1234" },
      { column: 2, row: 1, text: "2.345", dot: "2.345", comma: "2345" },
    ]);
  });

  it("ENG-03@engine, edge case 2: amounts and balances in KWD with three digits stay open, whatever the chain says", () => {
    const columns = new Map([
      [2, column(["1.250", "2.500"], { currency: kwd })],
      [3, column(["10.000", "12.500"], { currency: kwd })],
    ]);
    const question = numberQuestion(columns)!;
    expect(question.columns).toEqual([2, 3]);
    expect(question.variants).toEqual(["dot", "comma"]);
    expect(question.examples).toHaveLength(2);
  });

  it("ENG-03@engine AC2: columns with opposite likelier notations give an example each", () => {
    const columns = new Map([
      [0, column(["1.234", "2.345"])],
      [1, column(["3.456"])],
      [2, column(["4,567"])],
    ]);
    const { examples } = numberQuestion(columns)!;
    expect(examples.map(({ column, text }) => [column, text])).toEqual([
      [0, "1.234"],
      [2, "4,567"],
    ]);
  });

  it("ENG-03@engine, edge case 5: «Amount EUR» with three digits after the only dot asks one question", () => {
    const of = column(["12.000", "7.500"], { currency: eur });
    expect(of.rule.basis).toBe("open");
    expect(numberQuestion(new Map([[1, of]]))!.examples).toHaveLength(2);
  });

  it("an answer is applied to the open columns only and never overrides a proof", () => {
    const proven = column(["1.50", "1,234"]);
    const columns = new Map([
      [0, proven],
      [1, column(["1.234"])],
    ]);
    const answered = answerNumberQuestion(columns, "comma");
    expect(answered.get(0)).toBe(proven);
    expect(answered.get(1)!.rule).toMatchObject({
      value: "comma",
      basis: "person",
      because: "person-answer",
      rejected: [{ value: "dot", because: "person-answer" }],
    });
    expect(read(answered.get(1)!, "1.234")).toBe("1234");
    expect(read(answered.get(1)!, "1.23")).toBe("unreadable");
    expect(numberQuestion(answered)).toBeNull();
  });

  // Edge case 8 of the view: «12,50», «1,234.56», «1.500».
  it("ENG-03@engine FR 9, edge case 8: different proofs leave no column proof", () => {
    const cells = ["12,50", "1,234.56", "1.500", "100"];
    const of = column(cells);
    expect(of.rule).toMatchObject({ value: null, basis: "open", because: "conflicting-notation" });
    expect(of.review).toBe(true);
    expect(values(of, cells)).toEqual(["12.5", "1234.56", "unreadable", "unreadable"]);
    expect(readNumberCell(of, "12,50").marks).toEqual(["conflicting-notation"]);
    const columns = new Map([[0, of]]);
    expect(numberQuestion(columns)).toBeNull();
    expect(answerNumberQuestion(columns, "dot").get(0)).toBe(of);
  });

  it("ENG-03@engine FR 7: digits beyond the currency's own are kept and marked", () => {
    const of = column(["0.0041", "5.00"], { currency: eur });
    expect(readNumberCell(of, "0.0041")).toMatchObject({ marks: ["beyond-currency-digits"] });
    expect(read(of, "0.0041")).toBe("0.0041");
    expect(readNumberCell(of, "5.000").marks).toEqual([]);
  });

  it("ENG-03@engine AC9: a new rule reads the digits 0–9, and a rule already made keeps its value", () => {
    const earlier = column(["1,50"]);
    const columns = new Map([[0, earlier]]);
    expect(earlier.format).toEqual({ decimal: "comma", digits: "0-9" });
    expect(Object.isFrozen(earlier.format)).toBe(true);
    expect(answerNumberQuestion(columns, "dot").get(0)!.format).toBe(earlier.format);
  });
});

describe("the reader in the ledger", () => {
  const layout = (readFigure: TableLayout["readFigure"]): TableLayout => ({
    headerRecords: new Set([0]),
    firstRecord: 1,
    lastRecord: 2,
    columns: 4,
    dateColumn: 0,
    amountColumns: [2, 3],
    balanceColumn: null,
    stateColumn: null,
    descriptionColumns: [1],
    balanceRecords: new Set(),
    totalRecords: new Set(),
    readDate: (cell) => ({ kind: "value", value: cell }),
    readFigure,
    readState: () => ({ pending: false, open: false }),
  });

  // 63 digits each: summed in a Decimal of 60 digits they were rounded, and a lost amount passed.
  it("ENG-03@engine FR 7: two figures too long to sum exactly are no operation", () => {
    const huge = "9".repeat(63);
    const records = [
      ["Date", "Text", "In", "Out"],
      ["2026-03-01", "a", huge, `-${"9".repeat(62)}`],
      ["2026-03-02", "b", "5,00", ""],
    ];
    const reader = numberReader(
      new Map([
        [2, column([huge, "5,00"])],
        [3, column([`-${"9".repeat(62)}`, ""])],
      ]),
    );
    const ledger = buildLedger(records, layout(reader));
    expect(ledger.records[1]).toMatchObject({ class: "unrecognised", reason: "amount-unreadable" });
    expect(ledger.records[2]).toMatchObject({ class: "operation" });
    expect(ledger.records[2]!.amount!.toFixed()).toBe("5");
  });

  it("reads nothing from a column that has no rule", () => {
    expect(numberReader(new Map())("5", 1)).toEqual({ kind: "unreadable" });
    expect(numberReader(new Map())("-", 1)).toEqual({ kind: "empty" });
  });
});

describe("equality of two figures", () => {
  const compare = (left: string, right: string, amountDigits: number, roundedCount = 2) =>
    compareWithRounding(new Decimal(left), new Decimal(right), {
      amountDigits,
      balanceDigits: 2,
      minorDigits: 2,
      roundedCount,
    });

  it("ENG-03@engine FR 7: the comparison is exact, with no allowance in minor units", () => {
    expect(compare("10.00", "10", 2)).toBe("equal");
    expect(compare("10.00", "10.01", 2)).toBe("different");
    expect(compare("10.00", "10.0041", 2)).toBe("different");
  });

  it("ENG-03@engine, edge case 3: 0.0041 against a balance of two digits is within rounding, which is not equal", () => {
    expect(compare("100.00", "100.0041", 4)).toBe("within-rounding");
    expect(compare("100.00", "100.01", 4)).toBe("within-rounding");
    expect(compare("100.00", "100.0101", 4)).toBe("different");
    expect(compare("100.00", "100.0051", 4, 1)).toBe("different");
    expect(compare("100.00", "100.0041", 4, 0)).toBe("different");
    const { reading, marks } = readNumberCell(column(["0.0041"], { currency: eur }), "0.0041");
    expect([reading.kind === "value" && reading.value.toFixed(), marks]).toEqual([
      "0.0041",
      ["beyond-currency-digits"],
    ]);
  });

  it("ENG-03@engine FR 7: a balance printed without zeros is not thereby rounded", () => {
    const rounding = { amountDigits: 2, balanceDigits: 0, minorDigits: 2, roundedCount: 2 };
    expect(compareWithRounding(new Decimal("100"), new Decimal("100.4"), rounding)).toBe("different");
  });
});
