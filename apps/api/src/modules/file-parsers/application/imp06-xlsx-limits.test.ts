/**
 * IMP-06@PoC FR 1 with IMP-01@PoC FR 13: an XLSX sheet read as text gets the limits a CSV gets — a cell at most
 * `TABLE_LIMITS.maxCellChars` characters, all the text at most `READ_LIMITS.fileBytes`, checked while shared strings
 * are expanded. Synthetic packages built here.
 */
import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { TABLE_LIMITS, TableLimitError } from "../domain/table.ts";
import { FileTooLargeError, READ_LIMITS, readDelimitedFile } from "./read-file.ts";
import { excelRows } from "./xlsx.ts";

type Part = { name: string; xml: string };
function zip(parts: readonly Part[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const p of parts) {
    const raw = Buffer.from(p.xml, "utf8");
    const data = deflateRawSync(raw, { level: 9 });
    const name = Buffer.from(p.name, "utf8");
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(raw), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(raw), 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(head, name, data);
    central.push(entry, name);
    offset += head.length + name.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const book = (sheetData: string, shared: string): Buffer =>
  zip([
    {
      name: "[Content_Types].xml",
      xml: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    },
    {
      name: "xl/workbook.xml",
      xml: `<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      xml: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      xml: `<worksheet ${NS}><sheetData>${sheetData}</sheetData></worksheet>`,
    },
    { name: "xl/sharedStrings.xml", xml: `<sst ${NS}>${shared}</sst>` },
  ]);

const header = `<row r="1"><c t="inlineStr"><is><t>Date</t></is></c><c t="inlineStr"><is><t>Amount</t></is></c></row>`;
/** `rows` rows of `cols` cells, every one pointing at shared string 0. */
const references = (rows: number, cols: number): string =>
  Array.from(
    { length: rows },
    (_, r) => `<row r="${r + 2}">${'<c t="s"><v>0</v></c>'.repeat(cols)}</row>`,
  ).join("");
const sharedOf = (text: string) => `<si><t>${text}</t></si>`;

describe("IMP-06@PoC FR 1: an XLSX sheet has the cell-length and total-text limits of a CSV", () => {
  it("IMP-06@PoC FR 1: a sheet whose text is over 25 MiB is refused as too large", () => {
    // 30 000 characters × 1 000 cells = 30 million characters, over 25 MiB; the package itself is a few KiB.
    const cell = "x".repeat(30_000);
    const file = book(header + references(2, 500), sharedOf(cell));
    expect(file.length).toBeLessThan(64 * 1024);
    expect(() => excelRows(file)).toThrow(FileTooLargeError);
    expect(() => readDelimitedFile(file)).toThrow(FileTooLargeError);
  });

  it("IMP-06@PoC FR 1: a cell over 32 768 characters is refused while the sheet is read", () => {
    const file = book(header + references(1, 1), sharedOf("y".repeat(TABLE_LIMITS.maxCellChars + 1)));
    let thrown: unknown;
    try {
      excelRows(file);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TableLimitError);
    expect((thrown as TableLimitError).ceiling).toBe("cell-length");
  });

  it("IMP-06@PoC FR 1: a sheet just under 25 MiB of text is still read", () => {
    const cell = "z".repeat(TABLE_LIMITS.maxCellChars);
    // 2 + 700 cells of 32 768 characters ≈ 22.9 million characters: under 25 MiB.
    const rows = excelRows(
      book(header + references(1, 350) + references(1, 350).replace('r="2"', 'r="3"'), sharedOf(cell)),
    );
    expect(rows.length).toBe(3);
    expect(rows[1]![349]).toBe(cell);
    expect(READ_LIMITS.fileBytes).toBe(25 * 1024 * 1024);
  });

  it("IMP-06@PoC FR 1: the 25 MiB bound counts UTF-8 bytes, so a Cyrillic sheet of 13 million characters is refused", () => {
    // 410 cells × 32 000 «ж» = 13.1 million characters, 26.2 million UTF-8 bytes: over 25 MiB as a CSV would be.
    const file = book(header + references(1, 410), sharedOf("ж".repeat(32_000)));
    expect(() => excelRows(file)).toThrow(FileTooLargeError);
    expect(() => readDelimitedFile(file)).toThrow(FileTooLargeError);
  });

  it("IMP-06@PoC FR 1: quotes doubled in the delimited text do not take it past 25 MiB", () => {
    // 410 cells of 32 000 quotes: 13.1 million characters in the sheet, 26.2 million bytes once each quote is doubled.
    const file = book(header + references(1, 410), sharedOf('"'.repeat(32_000)));
    expect(excelRows(file)).toHaveLength(2);
    // `readDelimitedFile` goes through `excelAsDelimited`, so one call checks both; quoting 13 million characters
    // takes about 2 s per call (measured), and two calls plus the package build went past the 5 s default on CI.
    expect(() => readDelimitedFile(file)).toThrow(FileTooLargeError);
  }, 20_000);
});
