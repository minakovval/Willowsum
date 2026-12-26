import { deflateRawSync } from "node:zlib";

import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import {
  buildLedger,
  CELL_KINDS,
  decideNumberColumn,
  findSheetTables,
  layoutOf,
  readNumberCell,
  readWorkbook as readWith,
  type Book,
  type BookSheet,
  type RecordLedger,
  type TableRoles,
} from "../index.ts";
import { PACKAGE_LIMITS, type PackageLimits } from "./package.ts";
import { book, num, oneSheet, partsOf, row, text, zip, type BookSpec, type Part } from "./testing.ts";

const readWorkbook = (file: Uint8Array, limits?: PackageLimits) => readWith(file, zlibUnzip, limits);
const read = (file: Uint8Array): Book => {
  const found = readWorkbook(file);
  if (found.kind !== "book") throw new Error(found.reason);
  return found;
};
const reasonOf = (file: Uint8Array): string => {
  const found = readWorkbook(file);
  return found.kind === "refused" ? found.reason : "book";
};
const sheetOf = (rows: string, more: Parameters<typeof oneSheet>[1] = {}): BookSheet =>
  read(oneSheet(rows, more)).sheets[0]!;
const cellsOf = (sheet: BookSheet) => sheet.records.map((record) => record.cells);
/** The value of one cell of the style with this format. */
const value = (stored: string, format?: string | number, date1904 = false): [string, number] => {
  const sheet = sheetOf(row(1, num("A1", stored, format === undefined ? 0 : 1)), {
    formats: format === undefined ? [] : [format],
    date1904,
  });
  return [sheet.records[0]!.cells[0]!, sheet.kinds[0]![0]!];
};

const ISO = /^\d{4}-\d\d-\d\d$/;
const roles: TableRoles = {
  dateColumn: 0,
  amountColumns: [2],
  balanceColumn: 3,
  stateColumn: null,
  descriptionColumns: [1],
  balanceRecords: new Set(),
  totalRecords: new Set(),
  readDate: (cell) =>
    cell === ""
      ? { kind: "empty" }
      : ISO.test(cell)
        ? { kind: "value", value: cell }
        : { kind: "unreadable" },
  readFigure: (cell) => {
    if (cell === "") return { kind: "empty" };
    return /^-?\d+(\.\d+)?$/.test(cell)
      ? { kind: "value", value: new Decimal(cell) }
      : { kind: "unreadable" };
  },
  readState: () => ({ pending: false, open: false }),
};
const ledgerOf = (rows: string, more: Partial<TableRoles> = {}): RecordLedger => {
  const { sheets } = read(oneSheet(rows, { formats: [14] }));
  const found = findSheetTables(sheets.map((sheet) => sheet.records.map((record) => record.cells)));
  return buildLedger(
    found.cells,
    found.tables.map((table) => layoutOf(table, { ...roles, ...more })),
  );
};

const formula = (reference: string, f = "SUM(C2:C3)", more = "") =>
  `<c r="${reference}"${more}><f>${f}</f></c>`;

describe("stored values", () => {
  it("ENG-13@engine AC2: 45,099999999999994 shown as 45,10 is read as 45,10", () => {
    const sheet = sheetOf(row(1, num("A1", "45.099999999999994", 1)), { formats: ["0.00"] });
    const stored = sheet.records[0]!.cells[0]!;
    expect(stored).toBe("45.1");
    const column = decideNumberColumn({ cells: [stored], excel: true });
    expect(readNumberCell(column, stored)).toMatchObject({
      reading: { kind: "value", value: new Decimal("45.10") },
    });
  });

  it("ENG-13@engine FR 1: a number is written plainly with fifteen digits", () => {
    expect(value("1.5E-7")).toEqual(["0.00000015", CELL_KINDS.number]);
    expect(value("1.2345678901234567E+20")[0]).toBe("123456789012346000000");
    expect(value("-0")[0]).toBe("0");
    expect(value("0.1234567890123456789")[0]).toBe("0.123456789012346");
    expect(value("-1234.5000")[0]).toBe("-1234.5");
    expect(value("NaN")).toEqual(["NaN", CELL_KINDS.text]);
    expect(value("5".repeat(101))[1]).toBe(CELL_KINDS.text);
  });

  it("ENG-13@engine FR 1: a date is read from its serial by the system of the book", () => {
    expect(value("46082", 14)).toEqual(["2026-03-01", CELL_KINDS.date]);
    expect(value("44620", 14, true)).toEqual(["2026-03-01", CELL_KINDS.date]);
    expect(value("46082.5", "dd.mm.yyyy hh:mm")).toEqual(["2026-03-01 12:00:00", CELL_KINDS.date]);
    // Rounding to the second carries into the next day.
    expect(value("46081.999999999", 14)[0]).toBe("2026-03-01");
    expect(value("1", 14)[0]).toBe("1900-01-01");
    expect(value("59", 14)[0]).toBe("1900-02-28");
    expect(value("61", 14)[0]).toBe("1900-03-01");
    expect(value("0", 14, true)[0]).toBe("1904-01-01");
    // The 29.02.1900 that never was, day zero, and what is out of range stay numbers.
    for (const stored of ["60", "0", "-1", "2958466"]) {
      expect(value(stored, 14)).toEqual([stored, CELL_KINDS.number]);
    }
    expect(value("2957004", 14, true)[1]).toBe(CELL_KINDS.number);
  });

  it("ENG-13@engine FR 1: a time, and a format that is no date", () => {
    expect(value("0.5", "h:mm")).toEqual(["12:00:00", CELL_KINDS.time]);
    expect(value("0.25", 14)).toEqual(["06:00:00", CELL_KINDS.time]);
    expect(value("0.5", "[h]:mm:ss")[0]).toBe("12:00:00");
    expect(value("1.5", "[h]:mm:ss")).toEqual(["1.5", CELL_KINDS.number]);
    expect(value("0.5", "mmss.0")[1]).toBe(CELL_KINDS.time);
    expect(value("46082", "[$-409]d-mmm-yy")[1]).toBe(CELL_KINDS.date);
    expect(value("46082", 'dd" days"\\ _y*s')[1]).toBe(CELL_KINDS.date);
    for (const code of [
      "General",
      "#,##0.00",
      '#,##0.00 "USD"',
      "0.00 [$USD]",
      "[Red]0.00;-0.00",
      "#,##0 USD",
      "0.00E+00",
      "# ??/??",
      "@",
      '0;"d"',
      "[$€-407] #,##0",
      "yyyy 0",
      '"open',
    ]) {
      expect(value("46082", code), code).toEqual(["46082", CELL_KINDS.number]);
    }
  });

  it("ENG-13@engine FR 1: the style of a cell and its code are exposed", () => {
    const found = read(oneSheet(row(1, num("A1", "50", 1), num("B1", "1", 9)), { formats: ["(0.00)"] }));
    const style = found.sheets[0]!.styleIndexes[0]!;
    expect(found.styles[style[0]!]).toEqual({ code: "(0.00)", shows: null });
    expect(style[1]).toBe(9);
    expect(found.sheets[0]!.records[0]!.cells).toEqual(["50", "1"]);
  });

  it("shared and inline strings, booleans, errors and ISO dates", () => {
    const sheet = sheetOf(
      row(
        1,
        '<c r="A1" t="s"><v>0</v></c>',
        '<c r="B1" t="inlineStr"><is><r><t>a</t></r><r><t xml:space="preserve"> b</t></r><rPh><t>no</t></rPh></is></c>',
        '<c r="C1" t="b"><v>1</v></c>',
        '<c r="D1" t="b"><v>0</v></c>',
        '<c r="E1" t="e"><v>#N/A</v></c>',
        '<c r="F1" t="d"><v>2026-03-01T10:30</v></c>',
        '<c r="G1" t="d"><v>2026-03-01T00:00:00.000Z</v></c>',
        '<c r="H1" t="str"><f>"x"</f><v>x_x000D_y_x005F_x000D_</v></c>',
        '<c r="I1" t="s"><v>1</v></c>',
      ),
      {
        strings: ["<r><t>Sho</t></r><r><t>p</t></r><rPh><t>ignored</t></rPh>", "<t><![CDATA[<b> & c]]></t>"],
      },
    );
    expect(sheet.records[0]!.cells).toEqual([
      "Shop",
      "a b",
      "TRUE",
      "FALSE",
      "#N/A",
      "2026-03-01 10:30:00",
      "2026-03-01",
      "x\ry_x000D_",
      "<b> & c",
    ]);
    const k = CELL_KINDS;
    expect([...sheet.kinds[0]!]).toEqual([
      k.text,
      k.text,
      k.boolean,
      k.boolean,
      k.error,
      k.date,
      k.date,
      k.text,
      k.text,
    ]);
  });

  it("prefixes, quotes, entities and cells without a place are read alike", () => {
    const rows =
      "<x:row><x:c t='inlineStr' a='>'><x:is><x:t>&lt;&#65;&#x42;&gt;\r\nz</x:t></x:is></x:c><x:c><x:v>2</x:v></x:c></x:row>" +
      "<x:row><x:c r='B2'><x:v>3</x:v></x:c><x:c r='A2'><x:v>4</x:v></x:c></x:row>";
    expect(cellsOf(sheetOf(rows))).toEqual([
      ["<AB>\nz", "2"],
      ["4", "3"],
    ]);
  });
});

describe("rows and columns", () => {
  it("records are as wide as the widest filled column; blank runs are one record", () => {
    const sheet = sheetOf(
      row(5, num("C5", "1")) +
        row(2, text("A2", "a"), '<c r="Z2" s="1"/>') +
        row(3, '<c r="A3" s="1"/>') +
        row(6, text("B6", "")),
      { formats: ["0.00"] },
    );
    expect(sheet.records.map(({ line, lines, cells }) => [line, lines, cells])).toEqual([
      [1, 1, ["", "", ""]],
      [2, 1, ["a", "", ""]],
      [3, 2, ["", "", ""]],
      [5, 1, ["", "", "1"]],
    ]);
    expect(sheet.kinds.every((kinds) => kinds.length === 3)).toBe(true);
  });

  it("ENG-13@engine AC3: three hidden rows are read and counted", () => {
    const hidden = (line: number, more: string) => `<row r="${line}" ${more}>${num(`A${line}`, "1")}</row>`;
    const found = read(
      oneSheet(
        hidden(1, "") +
          hidden(2, 'hidden="1"') +
          hidden(3, 'hidden="true"') +
          hidden(4, 'ht="0"') +
          '<row r="5" hidden="1"/>',
      ),
    );
    expect(found.hiddenRows).toBe(3);
    expect(found.sheets[0]!.hiddenRecords).toEqual([1, 2, 3]);
    expect(found.sheets[0]!.records).toHaveLength(4);
  });

  it("ENG-13@engine FR 4: under zeroHeight a row is hidden unless it says otherwise", () => {
    const rows =
      row(1, num("A1", "1")) + `<row r="2" hidden="0">${num("A2", "1")}</row>` + row(3, num("A3", "1"));
    const sheet = sheetOf(rows, { before: '<sheetFormatPr zeroHeight="1"/>' });
    expect(sheet.hiddenRecords).toEqual([0, 2]);
  });

  it("ENG-13@engine FR 4: hidden sheets and columns are read; other sheets are named", () => {
    const spec: BookSpec = {
      sheets: [
        {
          name: "One",
          rows: row(1, num("A1", "1"), num("B1", "2")),
          before: '<cols><col min="2" max="4" hidden="1"/></cols>',
        },
        { name: "Two", rows: row(1, num("A1", "3")), state: "hidden" },
        { name: "Three", rows: "", state: "veryHidden" },
        { name: "Chart", rows: "" },
      ],
    };
    const parts = partsOf(spec).map((part) =>
      part.name === "xl/_rels/workbook.xml.rels"
        ? {
            ...part,
            content: String(part.content).replace(/(Id="rId4" Type="[^"]*)worksheet"/, '$1chartsheet"'),
          }
        : part,
    );
    const found = read(zip(parts));
    expect(found.sheets.map((s) => [s.name, s.visibility, s.records.length])).toEqual([
      ["One", "visible", 1],
      ["Two", "hidden", 1],
      ["Three", "veryHidden", 0],
    ]);
    expect(found.hiddenSheets).toBe(2);
    expect(found.sheets[0]!.hiddenColumns).toEqual([1]);
    expect(found.otherSheets).toEqual([{ name: "Chart", visibility: "visible", type: "chart" }]);
  });
});

const head = row(1, text("A1", "Date"), text("B1", "Text"), text("C1", "Amount"), text("D1", "Balance"));
const operation = (line: number, amount = num(`C${line}`, "-5")) =>
  row(line, num(`A${line}`, "46000", 1), text(`B${line}`, "Shop"), amount, num(`D${line}`, "5000"));
const classOf = (ledger: RecordLedger, index: number) =>
  `${ledger.records[index]!.class}/${ledger.records[index]!.reason}`;

describe("formulas without a stored value", () => {
  it("ENG-13@engine edge case 3: the text is the formula, never empty or zero", () => {
    const sheet = sheetOf(
      row(
        1,
        formula("A1"),
        '<c r="B1" t="str"><f>1</f></c>',
        '<c r="C1"><f/><v></v></c>',
        '<c r="D1" t="e"><f>x</f></c>',
        formula("E1", "A".repeat(500)),
        '<c r="F1" t="s"><f>x</f><v> </v></c>',
      ),
    );
    expect(sheet.records[0]!.cells).toEqual(["=SUM(C2:C3)", "=1", "=", "=x", `=${"A".repeat(100)}`, "=x"]);
    expect([...sheet.kinds[0]!]).toEqual(Array(6).fill(CELL_KINDS.formula));
  });

  it('ENG-13@engine FR 6: a stored empty string (IF(…;"")) is an empty text, not a missing value', () => {
    const sheet = sheetOf(
      row(1, num("A1", "1"), '<c r="B1" t="str"><f>IF(1,"")</f><v></v></c>', num("C1", "2")),
    );
    expect(sheet.records[0]!.cells).toEqual(["1", "", "2"]);
    expect(sheet.kinds[0]![1]).toBe(CELL_KINDS.empty);
  });

  it("ENG-13@engine edge case 3: a row with such an amount is unrecognised, not an operation of zero", () => {
    const rows = head + operation(2) + operation(3, formula("C3")) + operation(4);
    expect(classOf(ledgerOf(rows), 2)).toBe("unrecognised/amount-unreadable");
  });

  it("ENG-13@engine FR 6: so is one side of a debit and credit pair, and the balance", () => {
    const pair = { amountColumns: [2, 3], balanceColumn: null };
    const debit = (line: number, ...cells: string[]) =>
      row(line, num(`A${line}`, "46000", 1), text(`B${line}`, "Shop"), ...cells);
    const rows =
      head +
      debit(2, num("C2", "-5")) +
      debit(3, formula("C3")) +
      debit(4, formula("C4"), num("D4", "7")) +
      debit(5, num("D5", "7"));
    const ledger = ledgerOf(rows, pair);
    expect(classOf(ledger, 2)).toBe("unrecognised/amount-unreadable");
    expect(classOf(ledger, 3)).toBe("unrecognised/amount-unreadable");
    const balance =
      head + operation(2) + row(3, num("A3", "46000", 1), text("B3", "Shop"), num("C3", "-5"), formula("D3"));
    expect(classOf(ledgerOf(balance), 2)).toBe("unrecognised/balance-unreadable");
  });

  it("ENG-13@engine FR 6: every cell of an array formula's range without a value of its own is one", () => {
    const master = '<c r="B2"><f t="array" ref="B2:B5">A2:A5*2</f></c>';
    const sheet = sheetOf(
      row(1, num("A1", "1")) +
        row(2, num("A2", "1"), master) +
        row(3, num("A3", "1"), '<c r="B3" s="0"/>') +
        row(4, num("A4", "1"), num("B4", "8")),
    );
    expect(cellsOf(sheet)).toEqual([
      ["1", ""],
      ["1", "=A2:A5*2"],
      ["1", "=A2:A5*2"],
      ["1", "8"],
      // Row 5 has no element at all.
      ["", "=A2:A5*2"],
    ]);
  });

  it("ENG-13@engine FR 6: a shared formula's range fills nothing, each of its cells has its own formula", () => {
    const sheet = sheetOf(
      row(1, '<c r="A1" t="str"><f t="shared" ref="A1:C3" si="0">X</f><v></v></c>', num("C1", "4")) +
        row(2, '<c r="A2"><f t="shared" si="0"/></c>', num("C2", "9")),
    );
    expect(cellsOf(sheet)).toEqual([
      ["", "", "4"],
      ["=", "", "9"],
    ]);
  });

  it(
    "ENG-13@engine FR 6: a range that names too much refuses the book before any work",
    { timeout: 30_000 },
    () => {
      const wide = (ref: string) => row(1, `<c r="A1"><f t="array" ref="${ref}">1</f></c>`);
      expect(reasonOf(oneSheet(wide("A1:XFD1048576")))).toBe("too-many-cells");
      expect(reasonOf(oneSheet(wide("A1:A200000")))).toBe("too-many-rows");
      expect(reasonOf(oneSheet(wide("A1:ZZ1")))).toBe("too-many-columns");
      for (const ref of ["B2:A1", "A1:B2:C3", "A0", "1:2", ""]) {
        expect(reasonOf(oneSheet(wide(ref))), ref).toBe("damaged-book");
      }
      // Many large ranges over the same cells.
      const many = Array.from(
        { length: 200 },
        (_, i) => `<c r="${"A"}${i + 1}"><f t="array" ref="A1:A90000">1</f></c>`,
      );
      const rows = many.map((cell, i) => row(i + 1, cell)).join("");
      expect(reasonOf(oneSheet(rows))).toBe("too-many-cells");
    },
  );
});

describe("a book whose program did not count its formulas", () => {
  /** As XlsxWriter writes it: 0 under every formula, and `fullCalcOnLoad`. */
  const booked = (rows: string, calc: string) =>
    zip(
      partsOf({ sheets: [{ name: "S", rows }] }).map((part) =>
        part.name === "xl/workbook.xml"
          ? { ...part, content: String(part.content).replace("</workbook>", `${calc}</workbook>`) }
          : part,
      ),
    );
  const rows =
    row(1, '<c r="A1"><f>-5*2</f><v>0</v></c>', num("B1", "0"), '<c r="C1"><f>1+1</f><v>2</v></c>') +
    row(2, '<c r="A2"><f t="array" ref="A2:A3">B2:B3*2</f><v>0</v></c>', num("B2", "0")) +
    row(3, num("A3", "0"), num("B3", "0"));

  it("ENG-13@engine edge case 3: its zeros under a formula are no values", () => {
    const uncounted = read(booked(rows, '<calcPr calcId="124519" fullCalcOnLoad="1"/>')).sheets[0]!;
    expect(cellsOf(uncounted)).toEqual([
      ["=-5*2", "0", "2"],
      ["=B2:B3*2", "0", ""],
      ["=B2:B3*2", "0", ""],
    ]);
    expect(uncounted.kinds.map((kinds) => kinds[0])).toEqual(Array(3).fill(CELL_KINDS.formula));
    const counted = read(booked(rows, '<calcPr calcId="191029"/>')).sheets[0]!;
    expect(cellsOf(counted).map((cells) => cells[0])).toEqual(["0", "0", "0"]);
  });

  it("ENG-13@engine edge case 3: so is a stored zero in the range of a data table, and only a zero", () => {
    const table =
      row(1, '<c r="A1"><f t="dataTable" ref="A1:B3" r1="D1"/><v>7</v></c>', num("B1", "0")) +
      row(2, num("A2", "0"), num("B2", "12"), num("C2", "0")) +
      row(4, num("A4", "0"));
    const uncounted = read(booked(table, '<calcPr fullCalcOnLoad="1"/>')).sheets[0]!;
    // No cell is made where the file has none, and nothing outside the range changes.
    expect(cellsOf(uncounted)).toEqual([
      ["7", "=", ""],
      ["=", "12", "0"],
      ["", "", ""],
      ["0", "", ""],
    ]);
    expect(uncounted.kinds[0]![1]).toBe(CELL_KINDS.formula);
    const counted = read(booked(table, "")).sheets[0]!;
    expect(cellsOf(counted)[0]).toEqual(["7", "0", ""]);
  });

  it("ENG-13@engine edge case 3: a data table's range has the ceiling of an array range", () => {
    const wide = row(1, '<c r="A1"><f t="dataTable" ref="A1:XFD1048576"/><v>1</v></c>');
    for (const calc of ["", '<calcPr fullCalcOnLoad="1"/>']) {
      expect(reasonOf(booked(wide, calc))).toBe("too-many-cells");
    }
  });

  it("ENG-13@engine edge case 3: so is a zero of an array range that its format shows as a time", () => {
    const styled =
      row(1, '<c r="A1" s="1"><f t="array" ref="A1:A2">B1</f><v>0</v></c>') + row(2, num("A2", "0", 1));
    const found = read(
      zip(
        partsOf({ sheets: [{ name: "S", rows: styled }], formats: ["h:mm"] }).map((part) =>
          part.name === "xl/workbook.xml"
            ? {
                ...part,
                content: String(part.content).replace(
                  "</workbook>",
                  '<calcPr fullCalcOnLoad="1"/></workbook>',
                ),
              }
            : part,
        ),
      ),
    );
    expect(cellsOf(found.sheets[0]!)).toEqual([["=B1"], ["=B1"]]);
  });

  it("a value in the element its type does not use refuses the book, never an empty cell", () => {
    for (const cell of [
      '<c r="A1" t="inlineStr"><v>Shop</v></c>',
      '<c r="A1"><is><t>Shop</t></is></c>',
      '<c r="A1" t="str"><is><t>Shop</t></is></c>',
    ]) {
      expect(reasonOf(oneSheet(row(1, cell))), cell).toBe("damaged-book");
    }
  });
});

describe("review N2, N3: ceilings of lists, rare dates, rows without r", () => {
  it("review N3: more listed sheets, or a longer name or format code, than the ceiling is too large", () => {
    const listed = (count: number, name = "S") =>
      zip(
        partsOf({ sheets: [{ name: "S", rows: row(1, num("A1", "1")) }] }).map((part) =>
          part.name === "xl/workbook.xml"
            ? {
                ...part,
                content: String(part.content).replace(
                  "</sheets>",
                  `${`<sheet name="${name}" r:id="c"/>`.repeat(count - 1)}</sheets>`,
                ),
              }
            : part.name === "xl/_rels/workbook.xml.rels"
              ? {
                  ...part,
                  content: String(part.content).replace(
                    "</Relationships>",
                    '<Relationship Id="c" Type="x/chartsheet" Target="c.xml"/></Relationships>',
                  ),
                }
              : part,
        ),
      );
    expect(read(listed(1_000)).otherSheets).toHaveLength(999);
    expect(reasonOf(listed(1_001))).toBe("too-large");
    expect(reasonOf(listed(2, "n".repeat(256)))).toBe("too-large");
    const formatted = (code: string) => oneSheet(row(1, num("A1", "1", 1)), { formats: [code] });
    expect(reasonOf(formatted("0".repeat(256)))).toBe("too-large");
    const many = Array.from({ length: 65_536 }, (_, i) => `<numFmt numFmtId="${i}" formatCode="0"/>`);
    expect(
      reasonOf(withPart("xl/styles.xml", `<styleSheet><numFmts>${many.join("")}</numFmts></styleSheet>`)),
    ).toBe("too-large");
  });

  it("review N3: an escaped dot or a comma before the fraction of a second is still a date", () => {
    for (const code of ["yyyy\\-mm\\-dd\\ hh:mm:ss\\.000", "yyyy-mm-dd hh:mm:ss,000"]) {
      const sheet = sheetOf(row(1, num("A1", "46000.5", 1)), { formats: [code] });
      expect(sheet.records[0]!.cells, code).toEqual(["2025-12-09 12:00:00"]);
    }
  });

  it("review N3: a row without r takes its number from its first cell, and is never read twice", () => {
    const sheet = sheetOf(`<row hidden="1">${num("A3", "1")}</row><row>${num("A4", "2")}</row>`);
    expect(sheet.records.map(({ line, cells }) => [line, cells])).toEqual([
      [1, [""]],
      [3, ["1"]],
      [4, ["2"]],
    ]);
    expect(sheet.hiddenRecords).toEqual([1]);
    expect(reasonOf(oneSheet(row(3, num("A3", "1")) + `<row>${num("A3", "2")}</row>`))).toBe("damaged-book");
  });
});

/** The book with one part replaced or added. */
const withPart = (name: string, content: string | Uint8Array | null, spec?: BookSpec): Uint8Array => {
  const parts = partsOf(spec ?? { sheets: [{ name: "S", rows: row(1, num("A1", "1")) }] });
  const kept: Part[] = parts.filter((part) => part.name !== name);
  if (content !== null) kept.push({ name, content });
  return zip(kept);
};
const SHEET = "xl/worksheets/sheet1.xml";
const sheetXml = (inside: string) => withPart(SHEET, `<worksheet>${inside}</worksheet>`);

describe("damaged and hostile books are refused with a code", () => {
  it("never reads a shorter sheet of broken XML", () => {
    const broken = [
      "<sheetData>",
      "<sheetData><row></sheetData></row>",
      "<sheetData/><sheetData/>",
      "",
      "<sheetData><row><c><v>1</v></c></row><!-- </sheetData>",
      "<sheetData><row><c t='zz'><v>1</v></c></row></sheetData>",
      "<sheetData><row><c><v>&bad;</v></c></row></sheetData>",
      "<sheetData><row><c><v>&amp</v></c></row></sheetData>",
      "<sheetData><row><c a='1' a='2'/></row></sheetData>",
      "<sheetData><row><c a=1/></row></sheetData>",
      "<sheetData><row><c><v>1</v><v>2</v></c></row></sheetData>",
      "<sheetData><c/></sheetData>",
      "<sheetData><row><row/></row></sheetData>",
      "<sheetData><row><c><c/></c></row></sheetData>",
      '<sheetData><row r="0"/></sheetData>',
      '<sheetData><row r="2"/><row r="2"/></sheetData>',
      '<sheetData><row r="1"><c r="A2"/></row></sheetData>',
      '<sheetData><row r="1"><c r="A1"/><c r="A1"/></row></sheetData>',
      '<sheetData><row r="1"><c r="XFE1"/></row></sheetData>',
      '<sheetData><row><c s="x"/></row></sheetData>',
      '<sheetData><row><c t="s"><v>0</v></c></row></sheetData>',
    ];
    for (const inside of broken) expect(reasonOf(sheetXml(inside)), inside).toBe("damaged-book");
    for (const whole of [
      "<worksheet><sheetData/></worksheet><worksheet/>",
      "<worksheet><sheetData/></worksheet>x",
      '<?xml version="1.0" encoding="UTF-16"?><worksheet><sheetData/></worksheet>',
      "<!DOCTYPE worksheet [<!ENTITY a 'b'>]><worksheet><sheetData/></worksheet>",
      "<chart><sheetData/></chart>",
    ]) {
      expect(reasonOf(withPart(SHEET, whole)), whole).toBe("damaged-book");
    }
    expect(reasonOf(withPart(SHEET, Buffer.from("<worksheet>\xff</worksheet>", "latin1")))).toBe(
      "damaged-book",
    );
    expect(reasonOf(withPart(SHEET, null))).toBe("damaged-book");
  });

  it("refuses a workbook whose sheets cannot be followed", () => {
    const relations = "xl/_rels/workbook.xml.rels";
    const relation = (more: string) => `<Relationships><Relationship Id="rId1" ${more}/></Relationships>`;
    for (const content of [
      relation('Type="x/worksheet" Target="http://example.test/a.xml" TargetMode="External"'),
      relation('Type="x/image" Target="worksheets/sheet1.xml"'),
      relation('Type="x/worksheet" Target="../missing.xml"'),
      "<Relationships/>",
    ]) {
      expect(reasonOf(withPart(relations, content))).toBe("damaged-book");
    }
    const absolute = relation('Type="x/worksheet" Target="/xl/./worksheets/../worksheets/sheet1.xml"');
    expect(reasonOf(withPart(relations, absolute))).toBe("book");
    expect(reasonOf(withPart("xl/workbook.xml", "<workbook><sheets/></workbook>"))).toBe("damaged-book");
  });

  it("keeps the ceilings of the table and of the package", { timeout: 30_000 }, () => {
    expect(reasonOf(oneSheet(row(1, num("SS1", "1"))))).toBe("too-many-columns");
    expect(reasonOf(oneSheet(row(1, text("A1", "x".repeat(32_769)))))).toBe("too-large");
    const rows = Array.from({ length: 100_001 }, () => "<row><c><v>1</v></c></row>").join("");
    expect(reasonOf(oneSheet(rows))).toBe("too-many-rows");
    // Padding counts: few filled cells may make a huge grid.
    const sparse = Array.from({ length: 30_000 }, () => "<row><c><v>1</v></c></row>").join("");
    expect(reasonOf(oneSheet(`<row>${'<c r="SR1"><v>1</v></c>'}</row>${sparse}`))).toBe("too-many-cells");
    // Many cells repeat one long shared string.
    const repeated = Array.from({ length: 4_000 }, () => '<row><c t="s"><v>0</v></c></row>').join("");
    expect(reasonOf(oneSheet(repeated, { strings: [`<t>${"x".repeat(30_000)}</t>`] }))).toBe("too-large");
    const file = oneSheet(row(1, num("A1", "1")));
    for (const [limits, reason] of [
      [{ entries: 2 }, "too-large"],
      [{ partBytes: 100 }, "too-large"],
      [{ totalBytes: 300 }, "too-large"],
    ] as const) {
      expect(readWorkbook(file, { ...PACKAGE_LIMITS, ...limits })).toEqual({ kind: "refused", reason });
    }
  });

  it("reads packed parts as stored ones", () => {
    const spec = { sheets: [{ name: "S", rows: row(1, text("A1", "packed ".repeat(50))) }] };
    const parts = partsOf(spec).map((part) => ({ ...part, pack: (plain: Buffer) => deflateRawSync(plain) }));
    expect(cellsOf(read(zip(parts)).sheets[0]!)).toEqual(cellsOf(read(book(spec)).sheets[0]!));
  });

  it("a part over its cap is «too-large», a damaged one «damaged-book»", () => {
    const parts = partsOf({ sheets: [{ name: "S", rows: "" }] });
    const file = zip(parts.map((part) => ({ ...part, pack: (plain: Buffer) => deflateRawSync(plain) })));
    for (const [answer, reason] of [
      ["too-large", "too-large"],
      ["damaged", "damaged-book"],
    ] as const) {
      const unzip = { ...zlibUnzip, inflate: () => answer };
      expect(readWith(file, unzip)).toEqual({ kind: "refused", reason });
    }
  });

  it("checks the elements of the package", () => {
    const file = Buffer.from(oneSheet(row(1, num("A1", "1"))));
    const directory = file.indexOf("PK\u0001\u0002");
    const changed = (at: number, byte: number) => {
      const copy = Buffer.from(file);
      copy[at] = copy[at]! ^ byte;
      return reasonOf(copy);
    };
    expect(changed(directory + 8, 1)).toBe("password-protected");
    // Method, CRC, packed and unpacked size, offset of the first element.
    for (const at of [10, 16, 20, 24, 42]) expect(changed(directory + at, 1), String(at)).not.toBe("book");
    const twice: Part[] = [...partsOf({ sheets: [{ name: "S", rows: "" }] })];
    expect(reasonOf(zip([...twice, twice[1]!]))).toBe("damaged-book");
    expect(reasonOf(book({ sheets: [{ name: "S", rows: "" }] }))).toBe("book");
  });
});
