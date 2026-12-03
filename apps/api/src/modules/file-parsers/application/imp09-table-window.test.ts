import { describe, expect, it } from "vitest";
import { NotASheetError, TABLE_WINDOW_LIMITS, UnknownSheetError, tableWindow } from "./table-window.ts";
import { workbook } from "../../../../test/xlsx.test-helper.ts";

const many = (n: number) => Array.from({ length: n }, (_, i) => [`${i + 1}`, `рядок ${i + 1}`]);

describe("IMP-09@PoC FR 2: a window of the raw table of a stored workbook", () => {
  it("IMP-09@PoC FR 2: the default window is 200 rows from row 1, numbered as in the sheet, with the sheets and the sheet's size", () => {
    const w = tableWindow(workbook(many(312), [["інше"]]), { from: 1, rows: TABLE_WINDOW_LIMITS.rows });
    expect(w).toMatchObject({
      sheets: ["Виписка", "Другий"],
      sheet: "Виписка",
      totalRows: 312,
      from: 1,
      columns: 2,
      width: 2,
    });
    expect(w.rows).toHaveLength(200);
    expect(w.rows[0]).toEqual({ row: 1, cells: ["1", "рядок 1"] });
    expect(w.rows[199]!.row).toBe(200);
  });

  it("IMP-09@PoC FR 2 (server window), AC9 (server: the size for the caption): a window of 50 rows tells the whole size, so the caption «показано 50 з 312 рядків» can be written", () => {
    const w = tableWindow(workbook(many(312)), { from: 1, rows: 50 });
    expect([w.rows.length, w.totalRows]).toEqual([50, 312]);
  });

  it("IMP-09@PoC FR 2: «Наступні рядки» go on from the row after, and the last window is short", () => {
    const book = workbook(many(312));
    const next = tableWindow(book, { from: 201, rows: 200 });
    expect(next.rows.map((r) => r.row)).toEqual(Array.from({ length: 112 }, (_, i) => 201 + i));
    expect(tableWindow(book, { from: 400, rows: 200 }).rows).toEqual([]);
  });

  it("IMP-09@PoC FR 2: a window is at most 500 rows — more, or none, is refused", () => {
    const book = workbook(many(10));
    expect(tableWindow(workbook(many(600)), { from: 1, rows: 500 }).rows).toHaveLength(500);
    expect(() => tableWindow(book, { from: 1, rows: 501 })).toThrow();
    expect(() => tableWindow(book, { from: 1, rows: 0 })).toThrow();
    expect(() => tableWindow(book, { from: 0, rows: 10 })).toThrow();
  });

  it("IMP-09@PoC FR 2: at most 64 columns are shown, and the width tells that more were cut", () => {
    const wide = Array.from({ length: 70 }, (_, i) => `c${i}`);
    const w = tableWindow(workbook([wide]), { from: 1, rows: 10 });
    expect([w.columns, w.width, w.rows[0]!.cells.length, w.rows[0]!.cells[63]]).toEqual([64, 70, 64, "c63"]);
  });

  it("IMP-09@PoC FR 2: a cell is cut at 200 characters with «…», control and direction characters are blanks", () => {
    const w = tableWindow(workbook([["x".repeat(205), "a\u0007b‮c"]]), { from: 1, rows: 1 });
    expect(w.rows[0]!.cells[0]).toBe(`${"x".repeat(200)}…`);
    expect(w.rows[0]!.cells[1]).toBe("a b c");
  });

  it("IMP-09@PoC FR 2: the sheet is chosen by name, and the first one is the default", () => {
    const book = workbook([["перший"]], [["a", "b"], ["c"]]);
    const second = tableWindow(book, { sheet: "Другий", from: 1, rows: 10 });
    expect(second).toMatchObject({ sheet: "Другий", totalRows: 2, columns: 2 });
    expect(second.rows).toEqual([
      { row: 1, cells: ["a", "b"] },
      { row: 2, cells: ["c", ""] },
    ]);
    expect(tableWindow(book, { from: 1, rows: 10 }).rows[0]!.cells).toEqual(["перший"]);
  });

  it("IMP-09@PoC FR 2 (server window): a card number cut by the cell length, or marked, leaves no digits past the mask", () => {
    const CARD = ["4000", "1234", "5678", "9010"];
    const cell = (t: string) => tableWindow(workbook([[t]]), { from: 1, rows: 1 }).rows[0]!.cells[0]!;
    const cut = cell(`${"x".repeat(TABLE_WINDOW_LIMITS.cellChars - 11)} ${CARD.join(" ")}`);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut.replace(/[^\d]/g, "")).toBe("");
    expect(cell(`Оплата ${CARD.join("\u034f")}`)).toBe(`Оплата ${CARD.join("")}`);
  });

  it("IMP-09@PoC EC2: an unknown sheet is refused as «not found»", () => {
    expect(() => tableWindow(workbook(many(2)), { sheet: "Немає", from: 1, rows: 10 })).toThrow(
      UnknownSheetError,
    );
  });

  it("IMP-09@PoC EC1: a text file has no server window", () => {
    expect(() => tableWindow(new TextEncoder().encode("Дата;Сума\n"), { from: 1, rows: 10 })).toThrow(
      NotASheetError,
    );
  });
});
