import { generateMainFlows } from "@willowsum/synthetic";
import { describe, expect, it } from "vitest";
import { workbook } from "../../../../../../tools/synthetic/src/main-flows/workbook.ts";
import type { XlsxCell } from "../../../../../../tools/synthetic/src/family/xlsx.ts";
import { encodeSingleByte } from "../domain/bytes.test-helper.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * FLW-10@main-flows AC1, IMP-08@main-flows AC27 and FR 4 (main-flows PR 7, server): the facts of a file's card — the
 * encoding, delimiter, period and share of parsed rows, the sheets of a workbook and the question about a column of
 * categories — come with the parse. Synthetic rows only.
 */
const cp1251 = (lines: readonly string[]) => encodeSingleByte(lines.join("\r\n") + "\r\n", "windows-1251");

describe("FLW-10@main-flows AC1: the card of a Windows-1251 CSV", () => {
  const file = cp1251([
    "Дата;Опис операції;Сума;Валюта",
    "05.03.2026;Магазин Тест;-30,50;UAH",
    "06.03.2026;Аптека Тест;-75,00;UAH",
    "09.03.2026;Кафе Тест;-12,25;UAH",
  ]);

  it("FLW-10@main-flows AC1: the encoding, the delimiter and the decimal comma are found and the card carries them", () => {
    const out = parseStatement(file, {}, { account: { currencies: ["UAH"], multiCurrency: false } });
    expect(out.checks.card?.encoding).toBe("windows-1251");
    expect(out.checks.card?.delimiter).toBe(";");
    expect(out.events.events.map((e) => e.legs[0]!.amount)).toEqual(["-30.50", "-75.00", "-12.25"]);
  });

  it("FLW-10@main-flows AC1: the card carries the period of the rows and the share of parsed rows", () => {
    const { card } = parseStatement(file).checks;
    expect(card?.period).toEqual({ from: "2026-03-05", to: "2026-03-09" });
    expect(card?.rows).toEqual({ parsed: 3, inTable: 3 });
    expect(card?.kind).toBe("statement");
  });

  it("FLW-10@main-flows AC1: a row that did not become an event lowers the share", () => {
    const withBad = cp1251([
      "Дата;Опис операції;Сума;Валюта",
      "05.03.2026;Магазин Тест;-30,50;UAH",
      "06.03.2026;Аптека Тест;-31,50;UAH",
      "07.03.2026;Кафе Тест;-32,50;UAH",
      "08.03.2026;Кіоск Тест;-33,50;UAH",
      "не дата;Аптека Тест;не сума;UAH",
    ]);
    const { card } = parseStatement(withBad).checks;
    expect(card!.rows).toEqual({ parsed: 4, inTable: 5 });
  });
});

const T = (value: string): XlsxCell => ({ kind: "text", value });
const D = (value: string): XlsxCell => ({ kind: "date", value });
const N = (value: string): XlsxCell => ({ kind: "number", value });
const head = ["Date", "Description", "Amount"].map(T);
const year = (name: string, y: string): { name: string; rows: XlsxCell[][] } => ({
  name,
  rows: [head, [D(`${y}-02-01`), T("Shop"), N("-10.00")], [D(`${y}-03-01`), T("Cafe"), N("-5.00")]],
});

describe("IMP-08@main-flows AC27: the card of a workbook with sheets by year and a summary", () => {
  const book = new Uint8Array(
    workbook([
      year("2024", "2024"),
      year("2025", "2025"),
      {
        name: "Зведення",
        rows: [
          [T("Рік"), T("Разом")],
          [T("2024"), T("=SUM(A1)")],
        ],
      },
    ]),
  );

  it("IMP-08@main-flows AC27: the year sheets are one table (the later one a continuation) and the summary is skipped", () => {
    const out = parseStatement(book);
    expect(out.checks.sheets).toEqual([
      { sheet: "2025", reason: "continuation" },
      { sheet: "Зведення", reason: "no-transactions" },
    ]);
    expect(out.events.events).toHaveLength(4);
  });

  it("IMP-08@main-flows AC27: a workbook has no encoding or delimiter; its period spans the sheets", () => {
    const { card } = parseStatement(book).checks;
    expect(card?.encoding).toBeNull();
    expect(card?.delimiter).toBeNull();
    expect(card?.period).toEqual({ from: "2024-02-01", to: "2025-03-01" });
  });

  it("IMP-08@main-flows AC27: the synthetic main-flows workbook with sheets by account is a table of several accounts", () => {
    const fixture = generateMainFlows().files.find((f) => f.file.path === "sheets-by-account.xlsx")!;
    expect(parseStatement(fixture.bytes).checks.card?.kind).toBe("table");
  });
});

describe("IMP-08@main-flows FR 4: the card asks about categories only for a bank statement with a column of them", () => {
  const lines = (bank: boolean, category: boolean) => [
    ...(bank ? ["Bank;Revolut Bank UAB", ""] : []),
    `Дата;Опис операції;Сума${category ? ";Категорія" : ""}`,
    `05.03.2026;Магазин Тест;-30,50${category ? ";Їжа" : ""}`,
    `06.03.2026;Аптека Тест;-75,00${category ? ";Здоров'я" : ""}`,
  ];
  const card = (bank: boolean, category: boolean) =>
    parseStatement(Buffer.from(lines(bank, category).join("\r\n") + "\r\n", "utf8")).checks.card!;

  it("IMP-08@main-flows FR 4: a bank statement with a column of categories asks the one question", () => {
    expect(card(true, true).categoryQuestion).toBe(true);
    expect(card(true, true).kind).toBe("statement");
  });

  it("IMP-08@main-flows FR 4: a statement without categories, and the user's table without a bank, ask nothing", () => {
    expect(card(true, false).categoryQuestion).toBe(false);
    expect(card(false, true).categoryQuestion).toBe(false);
    expect(card(false, true).kind).toBe("table");
  });
});
