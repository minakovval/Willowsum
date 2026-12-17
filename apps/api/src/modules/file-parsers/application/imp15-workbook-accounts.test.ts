import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";
import { workbookAccounts } from "./workbook-accounts.ts";

/** IMP-15@main-flows AC10, AC7: a workbook read sheet by sheet. Synthetic package built here. */
function zip(parts: readonly { name: string; xml: string }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const p of parts) {
    const raw = Buffer.from(p.xml, "utf8");
    const data = deflateRawSync(raw);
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
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const sheetXml = (rows: string[][]) =>
  `<worksheet ${NS}><sheetData>${rows
    .map(
      (r, i) =>
        `<row r="${i + 1}">${r.map((c) => `<c t="inlineStr"><is><t>${esc(c)}</t></is></c>`).join("")}</row>`,
    )
    .join("")}</sheetData></worksheet>`;

function book(sheets: Record<string, string[][]>): Buffer {
  const names = Object.keys(sheets);
  return zip([
    {
      name: "xl/workbook.xml",
      xml: `<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      xml: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="x" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
    },
    ...names.map((n, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, xml: sheetXml(sheets[n]!) })),
  ]);
}

const body = [
  ["Дата", "Опис", "Сума"],
  ["01.03.2026", "Кава", "-45,00"],
  ["02.03.2026", "Ринок", "-12,00"],
];

describe("IMP-15@main-flows: accounts of a workbook", () => {
  it("IMP-15@main-flows AC10, IMP-06@main-flows AC2: «2023», «2024», «2025» are one table, «Зведення» without transactions is skipped", () => {
    const found = workbookAccounts(
      book({
        "2023": body,
        "2024": body,
        "2025": body,
        Зведення: [
          ["Рік", "Разом"],
          ["2023", "завжди"],
        ],
      }),
    );
    expect(found.tables.map((t) => t.sheets)).toEqual([["2023", "2024", "2025"]]);
    expect(found.sheets.skipped).toEqual([{ sheet: "Зведення", reason: "no-transactions" }]);
    expect(found.tables[0]!.accounts.source).toBeNull();
  });

  it("IMP-15@main-flows AC7: a sheet in the wide format gives its account columns", () => {
    const found = workbookAccounts(
      book({
        Рух: [
          ["Дата", "Моно чорна", "Готівка", "Revolut EUR"],
          ["01.03.2026", "-45,00", "", ""],
          ["02.03.2026", "", "-120,50", "-3,00"],
        ],
      }),
    );
    expect(found.tables[0]!.accounts.source).toBe("wide");
    expect(found.tables[0]!.accounts.slices.map((s) => s.name)).toEqual([
      "Моно чорна",
      "Готівка",
      "Revolut EUR",
    ]);
  });

  it("IMP-15@main-flows FR 8, IMP-06@main-flows EC1: the file's card tells that «2024» and «2025» continue «2023» and that «Зведення» has no transactions", () => {
    const bytes = book({
      "2023": body,
      "2024": body,
      "2025": body,
      Зведення: [
        ["Рік", "Разом"],
        ["2023", "завжди"],
      ],
    });
    const out = parseStatement(bytes);
    expect(out.checks.sheets).toEqual([
      { sheet: "2024", reason: "continuation" },
      { sheet: "2025", reason: "continuation" },
      { sheet: "Зведення", reason: "no-transactions" },
    ]);
    // A skipped sheet makes no account row.
    expect(out.checks.accounts).toBeUndefined();
  });

  it("IMP-15@main-flows FR 8: a workbook of one sheet, and a table that is no workbook, have no sheet notes", () => {
    expect(parseStatement(book({ Рух: body })).checks.sheets).toBeUndefined();
    expect(
      parseStatement(new TextEncoder().encode("Дата;Сума\n01.03.2026;-1,00")).checks.sheets,
    ).toBeUndefined();
  });
});
