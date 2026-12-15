/**
 * IMP-01@PoC FR 13 with IMP-06@PoC FR 1: the shared strings of an XLSX book have their own size cap
 * (`READ_LIMITS.sharedStringsBytes`). The part's declared size is checked before it is unpacked, and unpacking stops at
 * the cap whatever the package declares; either way the file is refused as too large. Synthetic packages built here.
 */
import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { isolatedStatementParser, type StatementParseError } from "../adapters/isolation/run.ts";
import { FileTooLargeError, READ_LIMITS, readDelimitedFile } from "./read-file.ts";
import { excelRows, excelSheetNames } from "./xlsx.ts";

type Part = {
  name: string;
  xml: string | Buffer;
  /** The unpacked size written in the package, when it differs from the real one. */
  declared?: number;
  /** Stored without compression (method 0). */
  stored?: boolean;
};

function zip(parts: readonly Part[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const p of parts) {
    const raw = typeof p.xml === "string" ? Buffer.from(p.xml, "utf8") : p.xml;
    const data = p.stored ? raw : deflateRawSync(raw, { level: 1 });
    const method = p.stored ? 0 : 8;
    const name = Buffer.from(p.name, "utf8");
    const declared = p.declared ?? raw.length;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(method, 8);
    head.writeUInt32LE(crc32(raw), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(declared, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc32(raw), 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(declared, 24);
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
const sheet = `<worksheet ${NS}><sheetData><row r="1"><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row r="2"><c t="inlineStr"><is><t>2026-03-01</t></is></c><c><v>1.5</v></c></row></sheetData></worksheet>`;

/** A one-sheet book whose shared strings part is `shared` (the strings «Date» and «Amount» first). */
const book = (shared: Omit<Part, "name">): Buffer =>
  zip([
    {
      name: "[Content_Types].xml",
      xml: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
    },
    {
      name: "xl/workbook.xml",
      xml: `<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      xml: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", xml: sheet },
    { name: "xl/sharedStrings.xml", ...shared },
  ]);

const strings = (padding: number): Buffer => {
  const open = `<sst ${NS}><si><t>Date</t></si><si><t>Amount</t></si>`;
  const close = "</sst>";
  // One generated buffer: the unused padding string is filled in place, never built as a JS string first.
  const out = Buffer.alloc(open.length + padding + close.length + 13, "p");
  out.write(open + "<si><t>", 0, "utf8");
  out.write("</t></si>" + close, out.length - 9 - close.length, "utf8");
  return out;
};

describe("IMP-01@PoC FR 13: the shared strings of an XLSX book have a size cap", () => {
  it("IMP-01@PoC FR 13: the cap is its own, under the unpacked-package bound", () => {
    expect(READ_LIMITS.sharedStringsBytes).toBe(160 * 1024 * 1024);
    expect(READ_LIMITS.sharedStringsBytes).toBeLessThan(512 * 1024 * 1024);
  });

  it("IMP-01@PoC FR 13: a book under the cap is read as before", () => {
    const rows = excelRows(book({ xml: strings(1024) }));
    expect(rows[0]).toEqual(["Date", "Amount"]);
    expect(rows[1]).toEqual(["2026-03-01", "1.5"]);
  });

  it("IMP-01@PoC FR 13: a part that declares more than the cap is refused before it is unpacked", () => {
    // The real part is small: only the declared size is over the cap, so the refusal comes from the declaration.
    const file = book({ xml: strings(16), declared: READ_LIMITS.sharedStringsBytes + 1 });
    expect(() => excelRows(file)).toThrow(FileTooLargeError);
    expect(() => readDelimitedFile(file)).toThrow(FileTooLargeError);
    // The sheet names do not need the shared strings: they are still listed.
    expect(excelSheetNames(file)).toEqual(["S"]);
  });

  it("IMP-01@PoC FR 13: a part that unpacks past the cap is refused, whatever size it declares", () => {
    const file = book({ xml: strings(READ_LIMITS.sharedStringsBytes), declared: 1024 });
    expect(file.length).toBeLessThan(2 * 1024 * 1024);
    expect(() => excelRows(file)).toThrow(FileTooLargeError);
  }, 20_000);

  it("IMP-01@PoC FR 13: a stored (uncompressed) part over the cap is refused too", () => {
    const file = book({ xml: strings(READ_LIMITS.sharedStringsBytes), stored: true, declared: 1024 });
    expect(() => excelRows(file)).toThrow(FileTooLargeError);
  }, 20_000);

  it("IMP-01@PoC FR 13: in the parse worker such a book is refused as FILE_TOO_LARGE", async () => {
    const file = book({ xml: strings(16), declared: READ_LIMITS.sharedStringsBytes + 1 });
    const err = await isolatedStatementParser()
      .parse(file)
      .catch((e: unknown) => e);
    expect((err as StatementParseError).code).toBe("FILE_TOO_LARGE");
  }, 30_000);
});
