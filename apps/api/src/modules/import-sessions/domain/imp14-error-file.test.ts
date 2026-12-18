import { describe, expect, it } from "vitest";
import { csvCell, ERROR_FILE_HEADER, errorFileCsv, ErrorFileTooLarge, type ErrorRow } from "./error-file.ts";

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const row = (n: number, over: Partial<ErrorRow> = {}): ErrorRow => ({
  row: n,
  reason: "unreadable",
  date: "2026-03-15",
  amount: null,
  currency: "EUR",
  description: `Синтетичний рядок ${n}`,
  balance: "100.00",
  account: null,
  category: null,
  note: null,
  tags: null,
  ...over,
});
const lines = (b: Buffer) => b.subarray(3).toString("utf8").split("\r\n");

describe("IMP-14@poc error file CSV", () => {
  it("IMP-14@poc FR 2: UTF-8 with a BOM, comma, the columns in order, the batch id and the reason in the language", () => {
    const bytes = errorFileCsv([row(7)], { locale: "uk", batchId: BATCH });
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const [head, first] = lines(bytes);
    expect(head).toBe(ERROR_FILE_HEADER.uk.join(","));
    expect(first).toBe(
      `7,amount,unreadable,сума не є числом,2026-03-15,,EUR,Синтетичний рядок 7,100.00,,,,,${BATCH}`,
    );
    expect(lines(errorFileCsv([row(7)], { locale: "en", batchId: BATCH }))[1]).toContain(
      "the amount is not a number",
    );
  });

  it("IMP-14@main-flows FR 1: the columns account, category, note and tags follow the balance, before the batch id, in both languages", () => {
    const full = row(2, {
      account: "Картка, основна",
      category: "Продукти",
      note: "до свят",
      tags: "сім'я;їжа",
    });
    const uk = errorFileCsv([full], { locale: "uk", batchId: BATCH });
    expect(lines(uk)[0]!.split(",").slice(8)).toEqual([
      "Залишок",
      "Рахунок",
      "Категорія",
      "Нотатка",
      "Теги",
      "Ідентифікатор партії",
    ]);
    expect(lines(uk)[1]).toBe(
      `2,amount,unreadable,сума не є числом,2026-03-15,,EUR,Синтетичний рядок 2,100.00,"Картка, основна",Продукти,до свят,сім'я;їжа,${BATCH}`,
    );
    expect(
      lines(errorFileCsv([full], { locale: "en", batchId: BATCH }))[0]!
        .split(",")
        .slice(8),
    ).toEqual(["Balance", "Account", "Category", "Note", "Tags", "Batch id"]);
  });

  it("IMP-14@poc AC1: the rows come with their numbers in the original, in order, and nothing else", () => {
    const bytes = errorFileCsv([row(40), row(3), row(99)], { locale: "uk", batchId: BATCH });
    expect(
      lines(bytes)
        .slice(1, 4)
        .map((l) => l.split(",")[0]),
    ).toEqual(["3", "40", "99"]);
    expect(lines(bytes)).toHaveLength(5);
  });

  it.each(["=", "+", "-", "@", "\t", "\r"])(
    "IMP-14@poc FR 2 (NFR-15 item 19): a cell starting with %j is neutralised",
    (c) => {
      const cell = csvCell(`${c}SUM(A1)`);
      expect(cell.replace(/^"/, "").startsWith("'")).toBe(true);
      expect(cell.replace(/^"/, "")[1]).toBe(c);
    },
  );

  it("IMP-14@poc FR 2 (NFR-15 item 19): quotes are doubled and commas and line breaks are quoted", () => {
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell('=HYPERLINK("x","y")')).toBe('"\'=HYPERLINK(""x"",""y"")"');
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell(null)).toBe("");
  });

  it("IMP-14@poc FR 2: a description with a formula and a line break stays one record of the file", () => {
    const bytes = errorFileCsv([row(1, { description: '=cmd|"/c calc"\n@x' })], {
      locale: "en",
      batchId: BATCH,
    });
    expect(bytes.toString("utf8")).toContain('"\'=cmd|""/c calc""\n@x"');
  });

  it("IMP-14@poc FR 1: a file with more error rows than the cap is refused whole, never cut", () => {
    expect(() => errorFileCsv([row(1), row(2), row(3)], { locale: "uk", batchId: BATCH, max: 2 })).toThrow(
      ErrorFileTooLarge,
    );
    expect(errorFileCsv([row(1), row(2)], { locale: "uk", batchId: BATCH, max: 2 }).length).toBeGreaterThan(
      0,
    );
  });
});
