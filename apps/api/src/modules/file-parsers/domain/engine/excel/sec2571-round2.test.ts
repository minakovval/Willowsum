// Guards from the second security review of #2571.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { readWorkbook } from "../index.ts";
import { num, oneSheet, partsOf, row, zip } from "./testing.ts";

const read = (file: Uint8Array) => readWorkbook(file, zlibUnzip);

describe("guards of the fix commit", () => {
  it("a calcPr in the extension list does not make the zeros under formulas values again", () => {
    const rows = row(1, '<c r="A1"><f>B1</f><v>0</v></c>');
    const calc = '<calcPr fullCalcOnLoad="1"/><extLst><ext><x15:calcPr/></ext></extLst></workbook>';
    const file = zip(
      partsOf({ sheets: [{ name: "S", rows }] }).map((part) =>
        part.name === "xl/workbook.xml"
          ? { ...part, content: String(part.content).replace("</workbook>", calc) }
          : part,
      ),
    );
    expect(read(file)).toMatchObject({ sheets: [{ records: [{ cells: ["=B1"] }] }] });
  });

  it("a hidden row that only an array formula fills is counted as hidden", () => {
    const rows = row(1, '<c r="A1"><f t="array" ref="A1:A2">B1</f></c>') + '<row r="2" hidden="1"/>';
    expect(read(oneSheet(rows))).toMatchObject({ hiddenRows: 1, sheets: [{ hiddenRecords: [1] }] });
  });

  it("a row without r after the last row of Excel refuses the book", () => {
    const rows = `${row(1_048_576, num("A1048576", "1"))}<row><c><v>2</v></c></row>`;
    expect(read(oneSheet(rows))).toEqual({ kind: "refused", reason: "damaged-book" });
  });
});
