import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";
import { readDelimitedFile } from "./read-file.ts";

/**
 * IMP-01@PoC (XLSX reading only; XLS is not read): an XLSX book becomes a table on the server — the first sheet's cells as text (shared and inline
 * strings, numbers as printed, dates read by their cell format), then the same reading as a CSV. Synthetic books only,
 * built here as ZIP packages (stored and deflated parts).
 */
const crc = (data: Buffer): number => {
  let c = ~0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};

function zip(parts: readonly { name: string; xml: string; deflate?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const p of parts) {
    const raw = Buffer.from(p.xml, "utf8");
    const data = p.deflate ? deflateRawSync(raw) : raw;
    const name = Buffer.from(p.name, "utf8");
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(p.deflate ? 8 : 0, 8);
    head.writeUInt32LE(crc(raw), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(p.deflate ? 8 : 0, 10);
    entry.writeUInt32LE(crc(raw), 16);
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
const book = (sheet: string, extra: { name: string; xml: string }[] = [], deflate = true): Buffer =>
  zip(
    [
      {
        name: "xl/workbook.xml",
        xml: `<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Виписка" sheetId="1" r:id="rId1"/><sheet name="Другий" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        xml: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        xml: `<worksheet ${NS}><sheetData>${sheet}</sheetData></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        xml: `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>other</t></is></c></row></sheetData></worksheet>`,
      },
      ...extra,
    ].map((p) => ({ ...p, deflate })),
  );

const shared = (...strings: string[]) => ({
  name: "xl/sharedStrings.xml",
  xml: `<sst ${NS}>${strings.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`,
});
const styles = {
  name: "xl/styles.xml",
  xml: `<styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>`,
};
const text = (bytes: Uint8Array) => readDelimitedFile(bytes).rows;

describe("IMP-01@PoC (XLSX reading only; XLS is not read): an XLSX book is read as a table on the server", () => {
  it("IMP-01@PoC (XLSX reading only; XLS is not read): shared strings, inline strings and numbers become the cells of the first sheet, in their columns and rows, with an empty cell between", () => {
    const sheet =
      `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Сума</t></is></c></row>` +
      `<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="str"><v>Кав&apos;ярня &amp; Ко</v></c><c r="D2"><v>-85.5</v></c></row>` +
      `<row r="3"><c r="A3" t="s"><v>2</v></c><c r="D3"><v>1.2E-3</v></c></row>` +
      `<row r="4"><c r="D4"><v>0.30000000000000004</v></c></row>`;
    const rows = text(book(sheet, [shared("Дата", "Контрагент", "т;екст")]));
    expect(rows).toEqual([
      ["Дата", "Контрагент", "", "Сума"],
      ["т;екст", "Кав'ярня & Ко", "", "-85.5"],
      ["т;екст", "", "", "0.0012"],
      ["", "", "", "0.3"],
    ]);
  });

  it("IMP-01@PoC (XLSX reading only; XLS is not read): a date cell (a built-in or a custom date format) is read as a date, a time as its time; a plain number is not", () => {
    const sheet = `<row r="1"><c r="A1" s="1"><v>46096</v></c><c r="B1" s="2"><v>46097.5</v></c><c r="C1" s="0"><v>46096</v></c></row>`;
    expect(text(book(sheet, [styles]))).toEqual([["2026-03-15", "2026-03-16 12:00:00", "46096"]]);
  });

  it("IMP-01@PoC (XLSX reading only; XLS is not read): a stored (not deflated) book reads the same, and the table goes through the statement engine like a CSV", () => {
    const rows = [
      ["Дата", "Контрагент", "Сума в валюті картки (UAH)"],
      ["13.03.2026", "Магазин Тест", "-85,00"],
      ["14.03.2026", "Аптека Тест", "-20,00"],
    ];
    const cells = (r: readonly string[], n: number) =>
      r.map((c, i) => `<c r="${"ABC"[i]}${n}" t="inlineStr"><is><t>${c}</t></is></c>`).join("");
    const sheet = rows.map((r, n) => `<row r="${n + 1}">${cells(r, n + 1)}</row>`).join("");
    const { events } = parseStatement(
      book(sheet, [], false),
      {},
      { account: { currencies: ["UAH"], multiCurrency: false } },
    ).events;
    expect(events.map((e) => [e.date, e.legs[0]!.amount, e.counterparty])).toEqual([
      ["2026-03-13", "-85.00", "Магазин Тест"],
      ["2026-03-14", "-20.00", "Аптека Тест"],
    ]);
  });

  it("IMP-01@PoC (XLSX reading only; XLS is not read): a package without a readable first sheet is refused, never guessed", () => {
    const broken = zip([{ name: "xl/workbook.xml", xml: `<workbook ${NS}><sheets></sheets></workbook>` }]);
    expect(() => readDelimitedFile(broken)).toThrow();
  });
});
