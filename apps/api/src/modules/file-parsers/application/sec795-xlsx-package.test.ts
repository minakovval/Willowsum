/**
 * sec795 (security review of PR #795, IMP-01@PoC item 4; ARC-06@PoC FR 4): the XLSX reader reads the same package
 * file-storage's inspection checked — the same end record and no part twice — so no part escapes the ZIP bounds and
 * the format checks done before the file was stored. Synthetic packages built here.
 */
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { UNPACK_TIMEOUT_MS } from "../../../../../../tools/test-guards/budgets.mjs";
import { parseStatement } from "./parse-statement.ts";
import { excelRows } from "./xlsx.ts";

const crc = (data: Buffer): number => {
  let c = ~0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};
type Part = { name: string; xml: string };
function pieces(parts: readonly Part[], base: number) {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = base;
  for (const p of parts) {
    const raw = Buffer.from(p.xml, "utf8");
    const data = deflateRawSync(raw, { level: 9 });
    const name = Buffer.from(p.name, "utf8");
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc(raw), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc(raw), 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(head, name, data);
    central.push(entry, name);
    offset += head.length + name.length + data.length;
  }
  return {
    locals: Buffer.concat(locals),
    dir: Buffer.concat(central),
    dirOffset: offset,
    count: parts.length,
  };
}
const eocd = (count: number, dirLen: number, dirOffset: number, comment: number) => {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(dirLen, 12);
  end.writeUInt32LE(dirOffset, 16);
  end.writeUInt16LE(comment, 20);
  return end;
};
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const book = (sheetData: string, shared?: string): Part[] => [
  {
    name: "[Content_Types].xml",
    xml: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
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
  ...(shared ? [{ name: "xl/sharedStrings.xml", xml: `<sst ${NS}>${shared}</sst>` }] : []),
];
const plain = (parts: Part[]) => {
  const p = pieces(parts, 0);
  return Buffer.concat([p.locals, p.dir, eocd(p.count, p.dir.length, p.dirOffset, 0)]);
};
const benignSheet = `<row r="1"><c t="inlineStr"><is><t>Дата</t></is></c><c t="inlineStr"><is><t>Сума</t></is></c></row><row r="2"><c t="inlineStr"><is><t>2026-01-02</t></is></c><c><v>-10.5</v></c></row>`;

describe("sec795: the parsed package is the inspected package", () => {
  it("an end record inside the comment of the real one is not taken (the inspected directory is read)", () => {
    const benign = pieces(book(benignSheet), 0);
    const realEnd = eocd(benign.count, benign.dir.length, benign.dirOffset, 0);
    const commentStart = benign.locals.length + benign.dir.length + 22;
    const other = pieces(book(`<row r="1"><c t="inlineStr"><is><t>other</t></is></c></row>`), commentStart);
    const inner = eocd(other.count, other.dir.length, other.dirOffset, 0);
    const comment = Buffer.concat([other.locals, other.dir, inner, Buffer.from([0])]);
    realEnd.writeUInt16LE(comment.length, 20);
    const file = Buffer.concat([benign.locals, benign.dir, realEnd, comment]);
    expect(excelRows(file)[0]?.[0]).toBe("Дата");
  });

  it("a package with two parts of one name is refused", () => {
    const parts = book(benignSheet);
    const twice = [
      ...parts,
      { name: "xl/worksheets/sheet1.xml", xml: `<worksheet ${NS}><sheetData/></worksheet>` },
    ];
    expect(() => excelRows(plain(twice))).toThrow("duplicate part");
  });

  it("a plain package is still read", () => {
    expect(excelRows(plain(book(benignSheet)))[1]).toEqual(["2026-01-02", "-10.5"]);
  });
});

describe("sec795: the reader's own bounds (mutation survivors of PR #795)", () => {
  it("a row number past the sheet's last row is refused", () => {
    expect(() => excelRows(plain(book(`<row r="1048577"><c><v>1</v></c></row>`)))).toThrow("row");
  });

  it("a column past the sheet's last column (XFD) is refused", () => {
    expect(() => excelRows(plain(book(`<row r="1"><c r="XFE1"><v>1</v></c></row>`)))).toThrow("column");
  });

  it(
    "a part that unpacks past the reader's cap is refused, not read",
    () => {
      const parts = book(benignSheet).map((p) =>
        p.name === "xl/worksheets/sheet1.xml" ? { ...p, xml: " ".repeat(257 * 1024 * 1024) } : p,
      );
      expect(() => excelRows(plain(parts))).toThrow();
    },
    UNPACK_TIMEOUT_MS,
  );

  it("a row with no bank status carries no bankStatus key (the parse's answer stays bounded, #627)", () => {
    const file = Buffer.from("Дата;Контрагент;Сума\r\n13.03.2026;Магазин Тест;-85,00\r\n", "utf8");
    const { events } = parseStatement(
      file,
      {},
      { account: { currencies: ["UAH"], multiCurrency: false } },
    ).events;
    expect(events).toHaveLength(1);
    expect(Object.keys(events[0]!)).not.toContain("bankStatus");
  });
});
