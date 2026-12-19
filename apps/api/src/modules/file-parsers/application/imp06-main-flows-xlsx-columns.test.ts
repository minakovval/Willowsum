import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/** A small XLSX book built here (stored ZIP parts, inline strings): the module reads it without any other module's helper. */
function xlsx(options: { rows: readonly (readonly string[])[] }): Buffer {
  const esc = (v: string): string => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const sheetData = options.rows
    .map(
      (cells, r) =>
        `<row r="${r + 1}">${cells.map((c) => `<c t="inlineStr"><is><t>${esc(c)}</t></is></c>`).join("")}</row>`,
    )
    .join("");
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const parts = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets><sheet name="Виписка" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetData}</sheetData></worksheet>`,
    },
  ];
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const raw = Buffer.from(part.data, "utf8");
    const name = Buffer.from(part.name, "utf8");
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(raw.length, 20);
    record.writeUInt32LE(raw.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    locals.push(local, name, raw);
    central.push(record, name);
    offset += local.length + name.length + raw.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** IMP-06@main-flows AC1: an XLSX table with the columns of a user's own sheet. Synthetic rows only. */
const BOOK = xlsx({
  rows: [
    ["Дата", "Сума", "Рахунок", "Категорія", "Нотатка"],
    ["02.11.2025", "-1284,60", "Моно чорна", "Продукти", "Тижневі закупи"],
    ["03.11.2025", "-45,00", "Готівка", "Кафе", "Обід"],
    ["04.11.2025", "-30,00", "готівка", "Кафе", ""],
    ["05.11.2025", "-80,00", "Моно чорна", "Аптека", "Ліки"],
  ],
});

describe("IMP-06@main-flows AC1: the columns of an XLSX are read by their roles", () => {
  it("IMP-06@main-flows AC1: «Дата», «Сума», «Рахунок», «Категорія», «Нотатка» — the row of 2 Nov 2025, −1 284,60 has its account, its category and its note from the file", () => {
    const out = parseStatement(new Uint8Array(BOOK));
    const roles = out.analysis.columns.map((c) => c.role.chosen.value);
    expect(roles.slice(0, 2)).toEqual(["date", "amount"]);
    // The category column is the user's own; the note is read as the row's text (the engine has no role of its own for it).
    expect(out.checks.userColumns).toEqual([{ column: 4, role: "category" }]);
    expect(out.checks.accounts?.accounts.map((a) => [a.name, a.source, a.rowCount])).toEqual([
      ["Моно чорна", "column", 2],
      ["Готівка", "column", 2],
    ]);
    const first = out.events.events[0]!;
    expect(first).toMatchObject({ date: "2025-11-02", account: "a0", category: "Продукти" });
    expect(first.legs[0]!.amount).toBe("-1284.60");
    expect(first.description).toContain("Тижневі закупи");
  });
});
