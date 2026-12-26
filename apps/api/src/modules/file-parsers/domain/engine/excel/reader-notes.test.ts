// Data notes left by the review of part 1: what a hostile or unusual book must not turn into a wrong value.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { num, oneSheet, partsOf, row, zip } from "./testing.ts";
import { CELL_KINDS } from "./values.ts";
import { readWorkbook } from "./workbook.ts";

const read = (file: Uint8Array) => readWorkbook(file, zlibUnzip);

const sheetOf = (file: Uint8Array) => {
  const found = read(file);
  if (found.kind !== "book") throw new Error(found.reason);
  return found.sheets[0]!;
};

describe("reader notes", () => {
  it("ENG-13@engine FR 2: a typed cell that names no day of the calendar is text", () => {
    const sheet = sheetOf(oneSheet(row(1, '<c r="A1" t="d"><v>2026-02-31</v></c>')));
    expect(sheet.records[0]!.cells).toEqual(["2026-02-31"]);
    expect(sheet.kinds[0]![0]).toBe(CELL_KINDS.text);
  });

  it("ENG-13@engine FR 1: NUL and half of a surrogate pair are replaced", () => {
    const cell = '<c r="A1" t="inlineStr"><is><t>a_x0000_b_xD800_c</t></is></c>';
    expect(sheetOf(oneSheet(row(1, cell))).records[0]!.cells).toEqual(["a\uFFFDb\uFFFDc"]);
  });

  it("ENG-13@engine FR 6: a value hidden deeper in its cell refuses the book, never an empty cell", () => {
    const cell = '<c r="A1"><extra><v>500</v></extra></c>';
    expect(read(oneSheet(row(1, cell)))).toMatchObject({ kind: "refused" });
  });

  it("ENG-13@engine FR 4: a column of no width is hidden", () => {
    const rows = row(1, num("A1", "1"), num("B1", "2"));
    const before = '<cols><col min="2" max="2" width="0"/></cols>';
    expect(sheetOf(oneSheet(rows, { before })).hiddenColumns).toEqual([1]);
  });

  it("ENG-13@engine FR 7: a format wrapped in alternate content is read", () => {
    const wrapped =
      '<mc:AlternateContent><mc:Choice><numFmt numFmtId="164" formatCode="(0.00)"/></mc:Choice></mc:AlternateContent>';
    const parts = partsOf({ sheets: [{ name: "S", rows: row(1, num("A1", "50", 1)) }], formats: ["0"] });
    const found = read(
      zip(
        parts.map((part) =>
          part.name === "xl/styles.xml"
            ? { ...part, content: String(part.content).replace(/<numFmt [^>]*\/>/, wrapped) }
            : part,
        ),
      ),
    );
    expect(found).toMatchObject({ kind: "book", styles: [{}, { code: "(0.00)" }] });
  });

  it("ENG-13@engine FR 7: two codes for one format id leave the signs unknown, a date stays a date", () => {
    const wrapped = (first: string, second: string) =>
      `<mc:AlternateContent><mc:Choice><numFmt numFmtId="164" formatCode="${first}"/></mc:Choice>` +
      `<mc:Fallback><numFmt numFmtId="164" formatCode="${second}"/></mc:Fallback></mc:AlternateContent>`;
    const parts = partsOf({ sheets: [{ name: "S", rows: row(1, num("A1", "50", 1)) }], formats: ["0"] });
    const styleOf = (numFmt: string) => {
      const found = read(
        zip(
          parts.map((part) =>
            part.name === "xl/styles.xml"
              ? { ...part, content: String(part.content).replace(/<numFmt [^>]*\/>/, numFmt) }
              : part,
          ),
        ),
      );
      if (found.kind !== "book") throw new Error(found.reason);
      return found.styles[1];
    };
    expect(styleOf(wrapped("(0)", "0"))).toEqual({ code: null, shows: null });
    expect(styleOf(wrapped("d mmm yy", "yyyy-mm-dd"))).toEqual({ code: null, shows: "date" });
    expect(styleOf(wrapped("(0)", "(0)"))).toEqual({ code: "(0)", shows: null });
  });
});
