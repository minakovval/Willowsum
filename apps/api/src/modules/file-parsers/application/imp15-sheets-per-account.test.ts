import { generateMainFlows } from "@willowsum/synthetic";
import { workbook } from "../../../../../../tools/synthetic/src/main-flows/workbook.ts";
import type { XlsxCell } from "../../../../../../tools/synthetic/src/family/xlsx.ts";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-15@main-flows FR 1 (defect #1723): a workbook with a sheet for each account is read whole — every sheet its own
 * account — on the G20 part 1 fixture `sheets-by-account.xlsx` (3 sheets, 60 rows in its truth.json).
 */
const fixture = generateMainFlows().files.find((f) => f.file.path === "sheets-by-account.xlsx")!;

describe("IMP-15@main-flows FR 1: sheet per account (#1723)", () => {
  it("IMP-15@main-flows FR 1: the fixture has 3 account sheets and 60 rows", () => {
    expect(fixture.file.sheets).toHaveLength(3);
    expect(fixture.file.rowCount).toBe(60);
  });

  it("IMP-15@main-flows AC2: every sheet is an account of its own, with its rows, from the sheet", () => {
    const out = parseStatement(fixture.bytes);
    const accounts = out.checks.accounts;
    expect(accounts).toBeDefined();
    expect(accounts!.accounts.map((a) => [a.name, a.rowCount])).toEqual(
      fixture.file.sheets.map((s) => [s.name, s.rows]),
    );
  });

  it("IMP-15@main-flows FR 1: all 60 rows are read, each tagged with its sheet's account", () => {
    const out = parseStatement(fixture.bytes);
    expect(out.events.events).toHaveLength(60);
    const perKey = new Map<string | null | undefined, number>();
    for (const e of out.events.events) perKey.set(e.account, (perKey.get(e.account) ?? 0) + 1);
    expect([...perKey.values()].sort()).toEqual(fixture.file.sheets.map((s) => s.rows).sort());
    expect(perKey.has(undefined) || perKey.has(null)).toBe(false);
  });
});

/**
 * IMP-15@main-flows FR 1 (defect #1730): account sheets with DIFFERENT columns are read whole too — the columns of
 * the sheets are joined by their header names, a cell with no column in a sheet is empty. Synthetic rows only.
 */
const T = (value: string): XlsxCell => ({ kind: "text", value });
const D = (value: string): XlsxCell => ({ kind: "date", value });
const N = (value: string): XlsxCell => ({ kind: "number", value });
const differing = workbook([
  {
    name: "Картка A",
    rows: [
      [T("Date"), T("Description"), T("Amount")],
      [D("2025-01-02"), T("Coffee shop"), N("-4.50")],
      [D("2025-01-03"), T("Grocery"), N("-20.00")],
      [D("2025-01-04"), T("Salary"), N("1000.00")],
    ],
  },
  {
    name: "Картка B",
    rows: [
      [T("Date"), T("Description"), T("Amount"), T("Category")],
      [D("2025-01-05"), T("Bus ticket"), N("-1.20"), T("Transport")],
      [D("2025-01-06"), T("Cinema"), N("-9.00"), T("Fun")],
    ],
  },
]);

describe("IMP-15@main-flows FR 1: sheets per account with different columns (#1730)", () => {
  it("IMP-15@main-flows FR 1: rows of every sheet are read, not only the first sheet's", () => {
    const out = parseStatement(new Uint8Array(differing));
    expect(out.events.events).toHaveLength(5);
  });

  it("IMP-15@main-flows FR 1: each sheet is an account of its own with its rows", () => {
    const out = parseStatement(new Uint8Array(differing));
    expect(out.checks.accounts!.accounts.map((a) => [a.name, a.rowCount])).toEqual([
      ["Картка A", 3],
      ["Картка B", 2],
    ]);
  });
});

const sheetOf = (name: string, header: string[], rows: XlsxCell[][]) => ({
  name,
  rows: [header.map(T), ...rows],
});
const rowsAB = (n: number, from: number): XlsxCell[][] =>
  Array.from({ length: n }, (_, i) => [
    D(`2025-02-0${from + i}`),
    T(`Shop ${from + i}`),
    N(`-${from + i}.00`),
  ]);
const H = ["Date", "Description", "Amount"];
const counts = (bytes: ArrayBuffer | Uint8Array) => {
  const out = parseStatement(new Uint8Array(bytes));
  return {
    n: out.events.events.length,
    accounts: out.checks.accounts?.accounts.map((a) => [a.name, a.rowCount]),
  };
};

describe("IMP-15@main-flows FR 1: equal blank or repeated headers join column by column (#1730)", () => {
  it("IMP-15@main-flows FR 1: a blank header cell: all rows of both sheets are read", () => {
    const h = ["Date", "", "Amount"];
    const wb = workbook([sheetOf("Картка A", h, rowsAB(2, 1)), sheetOf("Картка B", h, rowsAB(2, 5))]);
    expect(counts(wb)).toEqual({
      n: 4,
      accounts: [
        ["Картка A", 2],
        ["Картка B", 2],
      ],
    });
  });

  it("IMP-15@main-flows FR 1: a repeated header: all rows of both sheets are read", () => {
    const h = ["Date", "Amount", "Amount"];
    const wb = workbook([sheetOf("Картка A", h, rowsAB(2, 1)), sheetOf("Картка B", h, rowsAB(2, 5))]);
    expect(counts(wb)).toEqual({
      n: 4,
      accounts: [
        ["Картка A", 2],
        ["Картка B", 2],
      ],
    });
  });
});

describe("IMP-15@main-flows FR 1: sheet boundaries (#1730)", () => {
  it("IMP-15@main-flows FR 1: one sheet is read as before", () => {
    const wb = workbook([sheetOf("Only", H, rowsAB(2, 1))]);
    expect(counts(wb).n).toBe(2);
  });

  it("IMP-15@main-flows FR 1: a sheet with a header and no rows loses no row of the others", () => {
    const wb = workbook([
      sheetOf("Картка A", H, rowsAB(2, 1)),
      sheetOf("Empty", H, []),
      sheetOf("Картка B", H, rowsAB(2, 5)),
    ]);
    expect(counts(wb).n).toBe(4);
  });

  it("IMP-15@main-flows FR 1: an extra column in the first sheet: all rows of both sheets are read", () => {
    const wb = workbook([
      sheetOf(
        "Картка A",
        [...H, "Category"],
        rowsAB(2, 1).map((r) => [...r, T("Fun")]),
      ),
      sheetOf("Картка B", H, rowsAB(2, 5)),
    ]);
    expect(counts(wb)).toEqual({
      n: 4,
      accounts: [
        ["Картка A", 2],
        ["Картка B", 2],
      ],
    });
  });

  it("IMP-15@main-flows FR 1: a different column order: all rows read, amounts stay in their column", () => {
    const wb = workbook([
      sheetOf("Картка A", H, rowsAB(2, 1)),
      sheetOf(
        "Картка B",
        ["Amount", "Date", "Description"],
        rowsAB(2, 5).map(([d, s, a]) => [a!, d!, s!]),
      ),
    ]);
    const out = parseStatement(new Uint8Array(wb));
    expect(out.events.events).toHaveLength(4);
    const amounts = out.events.events.map((e) => e.legs[0]?.amount);
    expect(amounts).toEqual(
      expect.arrayContaining([expect.stringContaining("5"), expect.stringContaining("6")]),
    );
  });
});
