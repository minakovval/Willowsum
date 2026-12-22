import type { XlsxCell } from "../../../../../../tools/synthetic/src/family/xlsx.ts";
import { workbook } from "../../../../../../tools/synthetic/src/main-flows/workbook.ts";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";
import { originalPage } from "./original-rows.ts";

/** IMP-15@main-flows FR 8 (defect #2294): the only table of a workbook is read from the sheet it is on. Invented rows. */
const T = (value: string): XlsxCell => ({ kind: "text", value });
const D = (value: string): XlsxCell => ({ kind: "date", value });
const N = (value: string): XlsxCell => ({ kind: "number", value });

const summary = { name: "Resumen", rows: [[T("Saldo final"), N("974.5")]] };
const operations = {
  name: "Movimientos",
  rows: [
    [T("Date"), T("Description"), T("Amount"), T("Currency"), T("Balance")],
    [D("2026-10-01"), T("SAMPLE SHOP"), N("-10.00"), T("EUR"), N("990.00")],
    [D("2026-10-02"), T("SAMPLE CAFE"), N("-5.50"), T("EUR"), N("984.50")],
    [D("2026-10-13"), T("SAMPLE BOOKS"), N("-10.00"), T("EUR"), N("974.50")],
  ],
};
const read = (...sheets: { name: string; rows: XlsxCell[][] }[]) =>
  parseStatement(new Uint8Array(workbook(sheets)));
const amounts = (out: ReturnType<typeof read>) => out.events.events.map((e) => [e.date, e.legs[0]?.amount]);
const three = [
  ["2026-10-01", "-10"],
  ["2026-10-02", "-5.5"],
  ["2026-10-13", "-10"],
];

describe("IMP-15@main-flows FR 8: the only table is read from its sheet (#2294)", () => {
  it("IMP-15@main-flows FR 8: summary then operations — three operations, the summary is the skipped sheet", () => {
    const out = read(summary, operations);
    expect(amounts(out)).toEqual(three);
    expect(out.checks.sheets).toEqual([{ sheet: "Resumen", reason: "no-transactions" }]);
    expect(out.checks.accounts).toBeUndefined();
  });

  it("IMP-15@main-flows FR 8: the original page shows the sheet that was read", () => {
    const page = originalPage(new Uint8Array(workbook([summary, operations])), {}, 1);
    expect(page.headerRow).toBe(1);
    expect(page.rows[1]!.cells).toContain("SAMPLE SHOP");
  });

  it("IMP-15@main-flows FR 8: operations then summary — read as before", () => {
    const out = read(operations, summary);
    expect(amounts(out)).toEqual(three);
    expect(out.checks.sheets).toEqual([{ sheet: "Resumen", reason: "no-transactions" }]);
  });

  it("IMP-15@main-flows FR 8: an empty first sheet is skipped too", () => {
    expect(amounts(read({ name: "Empty", rows: [] }, operations))).toEqual(three);
  });

  it("IMP-15@main-flows FR 8: a first sheet with day, month and year columns stays the table that is read", () => {
    const parts = {
      name: "Parts",
      rows: [
        [T("Day"), T("Month"), T("Year"), T("Description"), T("Amount")],
        [N("1"), N("10"), N("2026"), T("SAMPLE ONE"), N("-1.00")],
        [N("14"), N("10"), N("2026"), T("SAMPLE TWO"), N("-2.00")],
      ],
    };
    const out = read(parts, operations);
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-1", "-2"]);
  });

  it("IMP-15@main-flows FR 8: a first sheet with compact dates stays the table that is read", () => {
    const compact = {
      name: "Compact",
      rows: [
        [T("Date"), T("Description"), T("Amount")],
        [T("20261001"), T("SAMPLE ONE"), N("-1.00")],
        [T("20261014"), T("SAMPLE TWO"), N("-2.00")],
      ],
    };
    const out = read(compact, operations);
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-1", "-2"]);
  });
});
