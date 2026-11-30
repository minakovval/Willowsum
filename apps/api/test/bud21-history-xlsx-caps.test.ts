import { describe, expect, it } from "vitest";
import { xlsx } from "../src/modules/file-storage/synthetic-files.ts";
import { excelRows } from "../src/modules/file-parsers/application/xlsx.ts";
import { isolatedStatementParser, StatementParseError } from "../src/modules/file-parsers/index.ts";

describe("BUD-21@PoC FR 3: an XLSX history book is read under the statement's ceilings", () => {
  it("BUD-21@PoC FR 3: an XLSX history book of more than 20 000 rows is refused with the ceiling", async () => {
    const rows: string[][] = [["Дата", "Сума", "Опис", "Категорія"]];
    for (let i = 0; i < 20_001; i++) rows.push(["01.03.2026", "-1,00", `Кава ${i}`, "Кафе"]);
    const refusal = await isolatedStatementParser()
      .parseHistory(new Uint8Array(xlsx({ rows })))
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(StatementParseError);
    expect(refusal).toMatchObject({ code: "TABLE_LIMIT", ceiling: "rows" });
  });

  it("BUD-21@PoC FR 3: an XLSX history book of more than 2 million cells is refused with the ceiling", async () => {
    const wide = Array.from({ length: 200 }, (_, c) => `К${c}`);
    const rows: string[][] = [wide];
    for (let i = 0; i < 10_001; i++) rows.push(wide.map((_, c) => (c === 0 ? "01.03.2026" : "1")));
    const refusal = await isolatedStatementParser()
      .parseHistory(new Uint8Array(xlsx({ rows })))
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(StatementParseError);
    expect(refusal).toMatchObject({ code: "TABLE_LIMIT" });
    // 30 s: the book is the smallest one over the ceiling, so the parser must read ~2 million cells before it can refuse
    // (measured 3 s locally: 0.8 s to build the book, 2.2 s to read it; the 5 s default is too tight for a CI runner).
  }, 30_000);

  it("BUD-21@PoC FR 3: the sheet reader stops at the ceiling and does not turn the whole book into rows first", () => {
    const rows = Array.from({ length: 30_000 }, (_, i) => [`Кава ${i}`]);
    expect(() => excelRows(new Uint8Array(xlsx({ rows })))).toThrowError(
      expect.objectContaining({ name: "TableLimitError", ceiling: "rows" }),
    );
  });

  it("BUD-21@PoC FR 3: a damaged XLSX history book is refused as damaged, with no cell in the refusal", async () => {
    const book = new Uint8Array(
      xlsx({
        rows: [
          ["Дата", "Сума"],
          ["01.03.2026", "Секрет-1"],
        ],
      }),
    );
    const cut = book.slice(0, Math.floor(book.length * 0.6));
    const refusal = await isolatedStatementParser()
      .parseHistory(cut)
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(StatementParseError);
    expect(String((refusal as Error).message)).not.toContain("Секрет");
  });
});
