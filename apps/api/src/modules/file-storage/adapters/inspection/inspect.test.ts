import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { UNPACK_TIMEOUT_MS } from "../../../../../../../tools/test-guards/budgets.mjs";
import { FileRejectedError, FILE_LIMITS, PARSE_CEILINGS, type RejectionCode } from "../../domain/index.ts";
import {
  cfb,
  csv,
  docx,
  executable,
  html,
  pdf,
  sheetXml,
  SHEET_MAIN,
  xls,
  XLSM_MAIN,
  xlsx,
  zip,
  STATEMENT_ROWS,
} from "../../synthetic-files.ts";
import { inspectFile } from "./inspect.ts";

async function rejectionOf(bytes: Buffer): Promise<RejectionCode> {
  try {
    await inspectFile(bytes);
  } catch (error) {
    if (error instanceof FileRejectedError) return error.code;
    throw error;
  }
  throw new Error("The file was accepted");
}

describe("type by content (ARC-06@poc FR 4, NFR-15@poc FR 18, IMP-01@poc FR 3)", () => {
  it("ARC-06@poc FR 4: CSV, TSV, XLSX and XLS without macros are accepted with the type of their content", async () => {
    await expect(inspectFile(csv())).resolves.toMatchObject({
      format: "csv",
      contentType: "text/csv",
      rows: 3,
      cells: 9,
    });
    await expect(inspectFile(csv(STATEMENT_ROWS, ";"))).resolves.toMatchObject({ format: "csv" });
    await expect(inspectFile(csv(STATEMENT_ROWS, "\t"))).resolves.toMatchObject({
      format: "tsv",
      contentType: "text/tab-separated-values",
    });
    await expect(inspectFile(xlsx())).resolves.toMatchObject({
      format: "xlsx",
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      rows: 3,
      cells: 9,
    });
    await expect(inspectFile(xls())).resolves.toMatchObject({
      format: "xls",
      contentType: "application/vnd.ms-excel",
      rows: 2,
      cells: 4,
      sheets: 1,
    });
  });

  it("IMP-01@poc FR 3: Windows-1251 CSV with quoted fields that hold line breaks is CSV", async () => {
    // А…я (U+0410…U+044F) are 0xC0…0xFF in Windows-1251.
    const cp1251 = (s: string) =>
      Buffer.from([...s].map((ch) => (ch >= "А" && ch <= "я" ? ch.charCodeAt(0) - 0x350 : ch.charCodeAt(0))));
    const text = cp1251('Дата;"Опис"\r\n2026-10-01;"рядок\r\nдругий"\r\n');
    await expect(inspectFile(text)).resolves.toMatchObject({ format: "csv", rows: 2, cells: 4 });
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), csv()]);
    await expect(inspectFile(bom)).resolves.toMatchObject({ format: "csv", rows: 3 });
  });

  it("NFR-15@poc FR 18: ZIP, DOCX, PDF, HTML and an executable are «Формат не підтримується», whatever their name", async () => {
    expect(await rejectionOf(zip([{ name: "statement.csv", data: csv() }]))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(docx())).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(pdf())).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(html())).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(executable())).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(Buffer.from("just one line of text without columns\n"))).toBe(
      "UNSUPPORTED_FORMAT",
    );
    expect(await rejectionOf(Buffer.from("﻿a,b\n", "utf16le"))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(cfb([{ name: "WordDocument", data: Buffer.alloc(5000, 1) }]))).toBe(
      "UNSUPPORTED_FORMAT",
    );
  });

  it("IMP-01@poc FR 14: XLSM, XLTM and XLAM books, also named .xlsx, and any vbaProject.bin are refused", async () => {
    expect(await rejectionOf(xlsx({ main: XLSM_MAIN, vbaProject: true }))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(xlsx({ main: "application/vnd.ms-excel.template.macroEnabled.main+xml" }))).toBe(
      "UNSUPPORTED_FORMAT",
    );
    expect(await rejectionOf(xlsx({ main: "application/vnd.ms-excel.addin.macroEnabled.main+xml" }))).toBe(
      "UNSUPPORTED_FORMAT",
    );
    // A book that says it is a plain workbook but carries a VBA project.
    expect(
      await rejectionOf(
        xlsx({ extraParts: [{ name: "xl/vbaProject.bin", data: Buffer.from("synthetic") }] }),
      ),
    ).toBe("UNSUPPORTED_FORMAT");
  });

  it("IMP-01@poc FR 14: external links, DDE, embedded objects and XML with DOCTYPE or ENTITY are refused before any cell is read", async () => {
    const extra = (name: string, data = "<x/>") => xlsx({ extraParts: [{ name, data }] });
    expect(await rejectionOf(extra("xl/externalLinks/externalLink1.xml"))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(extra("xl/embeddings/oleObject1.bin", "MZ"))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(extra("xl/activeX/activeX1.xml"))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(extra("xl/styles.xml", '<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>'))).toBe(
      "UNSUPPORTED_FORMAT",
    );
    expect(
      await rejectionOf(xlsx({ sheetData: `<row r="1"><c r="A1"><f>cmd|' /C calc'!A0</f></c></row>` })),
    ).toBe("UNSUPPORTED_FORMAT");
  });

  it("IMP-01@poc FR 14: XLS with VBA or macros, Excel 5/95, embedded objects and external links are refused", async () => {
    expect(await rejectionOf(xls({ extra: [{ name: "_VBA_PROJECT_CUR" }] }))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(xls({ extra: [{ name: "Macros" }] }))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(xls({ sheets: [[[1]], [[2]]], sheetKinds: [0, 1] }))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(xls({ sheets: [[[1]], [[2]]], sheetKinds: [0, 6] }))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(xls({ streamName: "Book", version: 0x0500 }))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(xls({ version: 0x0500 }))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(xls({ extra: [{ name: "MBD0001A2B3" }] }))).toBe("UNSUPPORTED_FORMAT");
    expect(await rejectionOf(xls({ externalLink: true }))).toBe("UNSUPPORTED_FORMAT");
  });

  it("IMP-01@poc FR 14: encrypted books are «Файл зашифровано»", async () => {
    expect(await rejectionOf(xls({ filePass: true }))).toBe("ENCRYPTED");
    // An encrypted XLSX is a compound file with EncryptionInfo and EncryptedPackage.
    const encrypted = cfb([
      { name: "EncryptionInfo", data: randomBytes(300) },
      { name: "EncryptedPackage", data: randomBytes(5000) },
    ]);
    expect(await rejectionOf(encrypted)).toBe("ENCRYPTED");
  });

  it("IMP-01@poc FR 14: damaged files are «Файл пошкоджено», without looping", async () => {
    const book = xlsx();
    expect(await rejectionOf(book.subarray(0, book.length - 30))).toBe("CORRUPTED");
    const flipped = Buffer.from(book);
    flipped[60] = flipped[60]! ^ 0xff; // inside the first element's compressed data
    expect(["CORRUPTED", "UNSUPPORTED_FORMAT"]).toContain(await rejectionOf(flipped));
    expect(await rejectionOf(cfb([{ name: "Workbook", data: Buffer.alloc(5000) }], { loopFat: true }))).toBe(
      "CORRUPTED",
    );
    expect(await rejectionOf(xls().subarray(0, 1024))).toBe("CORRUPTED");
  });

  it("IMP-01@poc EC3: a file without transactions is «У файлі немає транзакцій»", async () => {
    expect(await rejectionOf(Buffer.alloc(0))).toBe("NO_TRANSACTIONS");
    expect(await rejectionOf(Buffer.from(" \r\n\r\n"))).toBe("NO_TRANSACTIONS");
    expect(await rejectionOf(xlsx({ rows: [] }))).toBe("NO_TRANSACTIONS");
  });

  it("IMP-01@poc EC2: an encrypted Excel book is refused with the request to remove the password", async () => {
    const err = await inspectFile(xls({ filePass: true })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileRejectedError);
    expect((err as FileRejectedError).rejection.message.uk).toBe(
      "Файл зашифровано. Зніміть пароль і завантажте файл знову",
    );
  });
});

describe("ZIP package limits while unpacking (ARC-06@poc FR 4, NFR-15@poc FR 18)", () => {
  it("ARC-06@poc FR 4: more than 1 000 elements is refused", async () => {
    const parts = Array.from({ length: FILE_LIMITS.zipEntries + 1 }, (_, i) => ({
      name: `x/${i}.txt`,
      data: "a",
    }));
    expect(await rejectionOf(zip(parts))).toBe("ARCHIVE_LIMIT");
    const ok = Array.from({ length: FILE_LIMITS.zipEntries - 5 }, (_, i) => ({
      name: `xl/media/${i}.txt`,
      data: "ab",
    }));
    await expect(inspectFile(xlsx({ extraParts: ok }))).resolves.toMatchObject({ format: "xlsx" });
  });

  it("ARC-06@poc FR 4: an element compressed over 100:1 is refused, also when its declared size lies", async () => {
    const bomb = Buffer.alloc(1024 * 1024, 0x20); // 1 MiB of spaces deflates far beyond 100:1
    expect(await rejectionOf(xlsx({ extraParts: [{ name: "xl/styles.xml", data: bomb }] }))).toBe(
      "ARCHIVE_LIMIT",
    );
    expect(
      await rejectionOf(xlsx({ extraParts: [{ name: "xl/styles.xml", data: bomb, declaredSize: 1000 }] })),
    ).toBe("ARCHIVE_LIMIT");
  });

  it(
    "ARC-06@poc FR 4: more than 512 MiB after unpacking is refused while unpacking",
    async () => {
      // Elements of runs of one random byte compress about 25:1 — under the ratio — and together pass 512 MiB.
      const chunk = Buffer.alloc(8 * 1024 * 1024);
      const runs = randomBytes(chunk.length / 64);
      for (let at = 0; at < chunk.length; at += 64) chunk.fill(runs[at / 64]!, at, at + 64);
      const parts = Array.from({ length: 66 }, (_, i) => ({ name: `xl/media/part${i}.xml`, data: chunk }));
      const book = xlsx({ extraParts: parts });
      expect(book.length).toBeLessThan(FILE_LIMITS.fileBytes);
      expect(await rejectionOf(book)).toBe("ARCHIVE_LIMIT");
    },
    UNPACK_TIMEOUT_MS,
  );

  it("ARC-06@poc FR 4: overlapping elements are a damaged package", async () => {
    const book = xlsx();
    // Point the second central record at the first element's local header.
    const eocd = book.length - 22;
    const dir = book.readUInt32LE(eocd + 16);
    const second = dir + 46 + book.readUInt16LE(dir + 28);
    const copy = Buffer.from(book);
    copy.writeUInt32LE(0, second + 42);
    expect(await rejectionOf(copy)).toBe("CORRUPTED");
  });
});

describe("ceilings of a statement file (IMP-01@poc FR 13)", () => {
  it(
    "IMP-01@poc AC2: 100 001 rows are refused naming the 100 000-row ceiling and advising to split, without plan hints",
    async () => {
      const rows = Array.from({ length: 100_001 }, (_, i) => [`2026-10-01`, `${i}.00`, "Синтетика"]);
      for (const file of [csv(rows), xlsx({ sheetData: sheetXml(rows) })]) {
        const err = await inspectFile(file).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(FileRejectedError);
        const { rejection } = err as FileRejectedError;
        expect(rejection.code).toBe("TOO_MANY_ROWS");
        expect(rejection.ceiling).toEqual({ name: "rows", limit: 100_000 });
        expect(rejection.message.uk).toContain("100 000");
        expect(rejection.message.uk).toContain("Розділіть файл");
        expect(rejection.message.uk).not.toMatch(/план|тариф|Plus|Family/i);
        expect(rejection.message.en).not.toMatch(/plan|upgrade/i);
      }
      // A legacy sheet has at most 65 536 rows: the book's rows are counted across its sheets.
      const xlsRows = (n: number) => Array.from({ length: n }, (_, i) => [i]);
      expect(await rejectionOf(xls({ sheets: [xlsRows(60_000), xlsRows(40_001)] }))).toBe("TOO_MANY_ROWS");
      await expect(inspectFile(csv(rows.slice(0, 100_000)))).resolves.toMatchObject({ rows: 100_000 });
    },
    UNPACK_TIMEOUT_MS,
  );

  it(
    "IMP-01@poc FR 13: more than 10 million cells and more than 20 XLS sheets are refused",
    async () => {
      const wide = Array.from({ length: 99_000 }, () => Array.from({ length: 102 }, () => "1"));
      expect(await rejectionOf(csv(wide))).toBe("TOO_MANY_CELLS");
      const sheets = Array.from({ length: 21 }, () => [[1]]);
      expect(await rejectionOf(xls({ sheets }))).toBe("TOO_MANY_SHEETS");
      await expect(inspectFile(xls({ sheets: sheets.slice(0, 20) }))).resolves.toMatchObject({ sheets: 20 });
    },
    UNPACK_TIMEOUT_MS,
  );
});

describe("content types of the parts present in a book (IMP-01@poc FR 3, FR 14, issue #2300)", () => {
  const PKG = "http://schemas.openxmlformats.org/package/2006/content-types";
  const SML = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const WORKSHEET = `${SML}.worksheet+xml`;
  const RELS = `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`;
  const XML = `<Default Extension="xml" ContentType="application/xml"/>`;
  const MAIN = `<Override PartName="/xl/workbook.xml" ContentType="${SHEET_MAIN}"/>`;
  const SHEET = `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${WORKSHEET}"/>`;
  const PLAIN = RELS + XML + MAIN + SHEET;
  const BINARY_MAIN = "application/vnd.ms-excel.sheet.binary.macroEnabled.main";
  const FORBIDDEN = {
    vbaProject: "application/vnd.ms-office.vbaProject",
    oleObject: "application/vnd.openxmlformats-officedocument.oleObject",
    externalLink: `${SML}.externalLink+xml`,
    activeX: "application/vnd.ms-office.activeX+xml",
    macrosheet: "application/vnd.ms-excel.macrosheet+xml",
  };

  const part = (name: string, data: string | Buffer = "<x/>") => ({ name, data });
  /** A book whose content types are written by hand: `types` is the inside of `<Types>`. */
  const book = (types: string, extra: { name: string; data: string | Buffer }[] = []) =>
    zip([
      part(
        "[Content_Types].xml",
        `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${PKG}">${types}</Types>`,
      ),
      part("_rels/.rels", "<Relationships/>"),
      part("xl/workbook.xml", "<workbook/>"),
      part(
        "xl/worksheets/sheet1.xml",
        `<worksheet><sheetData>${sheetXml(STATEMENT_ROWS)}</sheetData></worksheet>`,
      ),
      ...extra,
    ]);
  const accepted = (file: Buffer) =>
    expect(inspectFile(file)).resolves.toMatchObject({ format: "xlsx", rows: 3, cells: 9, sheets: 1 });
  const refused = async (file: Buffer) => expect(await rejectionOf(file)).toBe("UNSUPPORTED_FORMAT");

  it("IMP-01@poc FR 3: a declared type that no part has does not refuse the book", async () => {
    await accepted(book(PLAIN + `<Default Extension="bin" ContentType="${BINARY_MAIN}"/>`));
  });

  it("IMP-01@poc FR 3: the main part and the sheets may get their type from a Default", async () => {
    await accepted(book(RELS + `<Default Extension="XML" ContentType="${SHEET_MAIN}"/>` + SHEET));
    // The sheets from a Default: every other .xml part then has an Override.
    await accepted(book(RELS + `<Default Extension="xml" ContentType="${WORKSHEET}"/>` + MAIN));
  });

  it("IMP-01@poc FR 3: PartName and Extension are matched without regard to ASCII case", async () => {
    await accepted(
      book(
        RELS +
          XML +
          `<Override PartName="/XL/Workbook.XML" ContentType="${SHEET_MAIN}"/>` +
          `<Override PartName="/xl/Worksheets/Sheet1.xml" ContentType="${WORKSHEET}"/>`,
      ),
    );
  });

  it("IMP-01@poc FR 14: a binary part under a macro Default is refused", async () => {
    const types = PLAIN + `<Default Extension="bin" ContentType="${BINARY_MAIN}"/>`;
    await refused(book(types, [part("xl/code.bin", "synthetic")]));
    await refused(book(types, [part("xl/code.BIN", "synthetic")]));
  });

  it("IMP-01@poc FR 14: a macroEnabled main part typed by a Default is refused", async () => {
    await refused(book(RELS + `<Default Extension="xml" ContentType="${XLSM_MAIN}"/>` + SHEET));
  });

  it.each(Object.entries(FORBIDDEN))(
    "IMP-01@poc FR 14: a %s part is refused, typed by a Default or an Override, in any case of the name",
    async (_, type) => {
      const payload = [part("xl/Payload.Dat", "synthetic")];
      await refused(book(PLAIN + `<Default Extension="dAT" ContentType="${type}"/>`, payload));
      await refused(book(PLAIN + `<Override PartName="/XL/payload.DAT" ContentType="${type}"/>`, payload));
      // An Override of a forbidden type is refused even when the package has no such part.
      await refused(book(PLAIN + `<Override PartName="/xl/absent.dat" ContentType="${type}"/>`));
    },
  );

  it("IMP-01@poc FR 14: a part without any type is left to its name and content", async () => {
    await accepted(book(PLAIN, [part("xl/note.dat", "synthetic")]));
    const compound = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(64)]);
    await refused(book(PLAIN, [part("xl/code.dat", compound)]));
    await refused(book(PLAIN, [part("xl/vbaProject.bin", "synthetic")]));
  });

  it("IMP-01@poc FR 14: exactly one part is the main part", async () => {
    await refused(book(RELS + `<Default Extension="xml" ContentType="${SHEET_MAIN}"/>`));
    await refused(
      book(PLAIN + `<Override PartName="/xl/other.xml" ContentType="${SHEET_MAIN}"/>`, [
        part("xl/other.xml"),
      ]),
    );
    await refused(book(RELS + XML + SHEET));
    expect(
      await rejectionOf(book(PLAIN + `<Override PartName="/xl/absent.xml" ContentType="${SHEET_MAIN}"/>`)),
    ).toBe("CORRUPTED");
  });

  it("IMP-01@poc FR 14: a worksheet outside xl/worksheets/ is refused, however it is typed", async () => {
    const data = [part("xl/data/s2.dat", "<worksheet/>")];
    await refused(book(PLAIN + `<Default Extension="dat" ContentType="${WORKSHEET}"/>`, data));
    await refused(book(PLAIN + `<Override PartName="/XL/data/s2.dat" ContentType="${WORKSHEET}"/>`, data));
    await refused(
      book(PLAIN + `<Override PartName="/xl/worksheets/absent.xml" ContentType="${WORKSHEET}"/>`),
    );
  });

  it.each([
    ["two Defaults of one extension", PLAIN + `<Default Extension="XML" ContentType="application/xml"/>`],
    [
      "two Overrides of one part",
      PLAIN + `<Override PartName="/XL/WORKBOOK.xml" ContentType="${SHEET_MAIN}"/>`,
    ],
    ["an attribute twice", PLAIN + `<Default Extension="dat" ContentType="a/b" ContentType="c/d"/>`],
    ["percent-encoding in a PartName", PLAIN + `<Override PartName="/xl/a%62.dat" ContentType="a/b"/>`],
    ["a character reference", PLAIN + `<Default Extension="d&#97;t" ContentType="a/b"/>`],
    ["an entity", PLAIN + `<Default Extension="dat" ContentType="a/b&amp;c"/>`],
    ["a PartName without the leading slash", PLAIN + `<Override PartName="xl/a.dat" ContentType="a/b"/>`],
    ["an unknown element", PLAIN + `<Other/>`],
    [
      "an element of another namespace",
      PLAIN + `<x:Override xmlns:x="urn:x" PartName="/xl/a.dat" ContentType="a/b"/>`,
    ],
    [
      "a namespace of its own on an element",
      PLAIN + `<Override xmlns="urn:x" PartName="/xl/a.dat" ContentType="a/b"/>`,
    ],
    ["a nested element", RELS + XML + MAIN + `<Default Extension="dat" ContentType="a/b">${SHEET}</Default>`],
    ["a CDATA section", PLAIN + `<![CDATA[x]]>`],
    ["a «>» that would cut a tag short", PLAIN + `<Default Extension="dat" x=">" ContentType="a/b"/>`],
    ["text between the elements", PLAIN + "text"],
    ["a line break inside a value", PLAIN + `<Default Extension="dat" ContentType="a/\nb"/>`],
    ["a second root", PLAIN + `</Types><Types>`],
  ])("IMP-01@poc FR 14: a list of types with %s is refused", async (_, types) => {
    await refused(book(types));
  });

  it("IMP-01@poc FR 14: a list of types outside the package namespace is refused", async () => {
    await refused(
      zip([
        part("[Content_Types].xml", `<Types>${PLAIN}</Types>`),
        part("xl/workbook.xml"),
        part("xl/worksheets/sheet1.xml"),
      ]),
    );
  });

  it("IMP-01@poc FR 14: parts whose names differ only in case are a damaged package", async () => {
    expect(await rejectionOf(book(PLAIN, [part("xl/Workbook.xml", "<workbook/>")]))).toBe("CORRUPTED");
  });

  it("IMP-01@poc FR 14: a percent-encoded extension of a part is refused", async () => {
    await refused(
      book(PLAIN + `<Default Extension="bin" ContentType="${BINARY_MAIN}"/>`, [part("xl/code.b%69n", "x")]),
    );
  });
});

describe("the sheets the reader can take are the sheets that are checked (IMP-01@poc FR 13, FR 14, issue #2300)", () => {
  const SML = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const sheet = `<worksheet><sheetData>${sheetXml(STATEMENT_ROWS)}</sheetData></worksheet>`;
  const dde = `<worksheet><sheetData><row r="1"><c r="A1"><f>cmd|' /C calc'!A0</f></c></row></sheetData></worksheet>`;
  const rel = (id: string, target: string) => `<Relationship Id="${id}" Type="x" Target="${target}"/>`;
  const ref = (id: string) => `<sheet name="${id}" sheetId="1" r:id="${id}"/>`;
  const FIRST = rel("rId1", "worksheets/sheet1.xml");
  const TWO = ref("rId1") + ref("rId2");

  interface Options {
    readonly extra?: readonly { name: string; data: string | Buffer }[];
    readonly sheets?: string;
    readonly first?: string | Buffer;
  }
  /** A book with these relationships and sheet entries; every extra part is typed as plain XML. */
  const book = (rels: string | Buffer, { extra = [], sheets = ref("rId1"), first = sheet }: Options = {}) =>
    zip([
      {
        name: "[Content_Types].xml",
        data:
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/xl/workbook.xml" ContentType="${SHEET_MAIN}"/>` +
          `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SML}.worksheet+xml"/></Types>`,
      },
      { name: "xl/workbook.xml", data: `<workbook xmlns:r="x"><sheets>${sheets}</sheets></workbook>` },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: typeof rels === "string" ? `<Relationships>${rels}</Relationships>` : rels,
      },
      { name: "xl/worksheets/sheet1.xml", data: first },
      ...extra,
    ]);
  const under = (rows: number) => ({ ...PARSE_CEILINGS, rows });
  const tooMany = async (file: Buffer, rows: number) => {
    const err = await inspectFile(file, under(rows)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileRejectedError);
    expect((err as FileRejectedError).rejection.code).toBe("TOO_MANY_ROWS");
  };

  it.each([
    ["a relative target", "worksheets/sheet1.xml"],
    ["an absolute target", "/xl/worksheets/sheet1.xml"],
    ["an escaped character in the target", "worksheets/a&amp;b.xml"],
    ["a numeric reference in the target", "worksheets/sheet&#49;.xml"],
  ])("IMP-01@poc FR 14: a book whose sheet has %s is accepted", async (_, target) => {
    const extra = [{ name: "xl/worksheets/a&b.xml", data: sheet }];
    await expect(inspectFile(book(rel("rId1", target), { extra }))).resolves.toMatchObject({
      format: "xlsx",
    });
  });

  it.each(["chartsheet", "dialogsheet"])(
    "IMP-01@poc FR 3: an ordinary book with a %s is accepted",
    async (kind) => {
      const extra = [{ name: `xl/${kind}s/sheet1.xml`, data: `<${kind}><sheetViews/></${kind}>` }];
      const rels = FIRST + rel("rId2", `${kind}s/sheet1.xml`);
      await expect(inspectFile(book(rels, { extra, sheets: TWO }))).resolves.toMatchObject({ rows: 3 });
    },
  );

  it("IMP-01@poc FR 14: relationships that no sheet entry names may lead anywhere", async () => {
    const rels = FIRST + rel("rId2", "styles.xml") + rel("rId3", "theme/theme1.xml");
    await expect(inspectFile(book(rels))).resolves.toMatchObject({ format: "xlsx" });
  });

  it.each([
    ["another folder", "other/s.xml", "xl/other/s.xml"],
    ["an absolute path elsewhere", "/other/s.xml", "other/s.xml"],
    ["a folder under xl/worksheets/", "worksheets/more/s.xml", "xl/worksheets/more/s.xml"],
    ["a path written with references", "other&#47;s.xml", "xl/other/s.xml"],
    ["a part that is not XML by name", "worksheets/s.dat", "xl/worksheets/s.dat"],
  ])("IMP-01@poc FR 13, FR 14: a sheet in %s is checked like any other", async (_, target, name) => {
    const rels = FIRST + rel("rId2", target);
    const safe = book(rels, { extra: [{ name, data: sheet }], sheets: TWO });
    await expect(inspectFile(safe)).resolves.toMatchObject({ rows: 6, cells: 18, sheets: 2 });
    await tooMany(safe, 5);
    expect(await rejectionOf(book(rels, { extra: [{ name, data: dde }], sheets: TWO }))).toBe(
      "UNSUPPORTED_FORMAT",
    );
  });

  it.each([
    ["a part the book does not have", "other/absent.xml", "xl/other/s.xml"],
    ["«..», which the reader does not resolve", "worksheets/../other/s.xml", "xl/other/s.xml"],
    ["a part named with «..»", "worksheets/../other/s.xml", "xl/worksheets/../other/s.xml"],
    ["two leading slashes", "//xl/worksheets/sheet1.xml", "/xl/worksheets/sheet1.xml"],
    ["a part of another case", "Worksheets/sheet1.xml", "xl/other/s.xml"],
  ])("IMP-01@poc FR 14: a sheet that leads to %s is refused", async (_, target, name) => {
    const file = book(rel("rId1", target), { extra: [{ name, data: sheet }] });
    expect(await rejectionOf(file)).toBe("UNSUPPORTED_FORMAT");
  });

  it("IMP-01@poc FR 14: every sheet entry counts, also one in a comment", async () => {
    const extra = [{ name: "xl/other/s.xml", data: dde }];
    const commented = `<!-- ${ref("rId2")} -->` + ref("rId1");
    const rels = FIRST + rel("rId2", "other/s.xml");
    expect(await rejectionOf(book(rels, { extra, sheets: commented }))).toBe("UNSUPPORTED_FORMAT");
    // The reader takes a relationship written in a comment too.
    const hidden = `<!-- ${rel("rId1", "other/s.xml")} -->`;
    expect(await rejectionOf(book(hidden, { extra }))).toBe("UNSUPPORTED_FORMAT");
  });

  it("IMP-01@poc FR 14: two relationships of one Id are refused", async () => {
    expect(await rejectionOf(book(FIRST + rel("rId&#49;", "worksheets/sheet1.xml")))).toBe(
      "UNSUPPORTED_FORMAT",
    );
  });

  /** UTF-16 by its mark, plain bytes after it: what the reader, which reads UTF-8, sees as plain text. */
  const marked = (mark: readonly number[], text: string) =>
    Buffer.concat([Buffer.from(mark), Buffer.from(Buffer.byteLength(text) % 2 ? `${text} ` : text)]);
  const MARKS = [
    ["FF FE", [0xff, 0xfe]],
    ["FE FF", [0xfe, 0xff]],
  ] as const;

  it.each(MARKS)(
    "IMP-01@poc FR 13, FR 14: a sheet marked %s that holds plain bytes is checked as the reader reads it",
    async (_, mark) => {
      const ascii = `<worksheet><sheetData>${sheetXml([["a"], ["b"], ["c"]])}</sheetData></worksheet>`;
      const extra = [{ name: "xl/worksheets/sheet2.xml", data: sheet }];
      const file = book(FIRST, { extra, first: marked(mark, ascii) });
      await expect(inspectFile(file)).resolves.toMatchObject({ rows: 6, cells: 12 });
      await tooMany(file, 5);
      expect(await rejectionOf(book(FIRST, { extra, first: marked(mark, dde) }))).toBe("UNSUPPORTED_FORMAT");
    },
  );

  it("IMP-01@poc FR 14: the relationships are read as the reader decodes them, whatever their byte order mark", async () => {
    const rels = marked([0xff, 0xfe], `<Relationships>${rel("rId1", "other/s.xml")}</Relationships>`);
    expect(await rejectionOf(book(rels, { extra: [{ name: "xl/other/s.xml", data: dde }] }))).toBe(
      "UNSUPPORTED_FORMAT",
    );
  });

  it("IMP-01@poc FR 3: a sheet written in UTF-16 is accepted and counted", async () => {
    const le = Buffer.from(`\uFEFF${sheet}`, "utf16le");
    for (const first of [le, Buffer.from(le).swap16()])
      await expect(inspectFile(book(FIRST, { first }))).resolves.toMatchObject({ rows: 3, cells: 9 });
  });

  it("IMP-01@poc FR 14: a part marked UTF-16 with half a character at its end is refused", async () => {
    const odd = Buffer.from([0xfe, 0xff, 0x00, 0x3c, 0x00]);
    expect(await rejectionOf(book(FIRST, { first: odd }))).toBe("UNSUPPORTED_FORMAT");
  });
});
