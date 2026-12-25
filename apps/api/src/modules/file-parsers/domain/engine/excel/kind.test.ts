import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { fileKind as kindWith, MAX_TEXT_BYTES, readWorkbook as readWith } from "../index.ts";
import { num, oneSheet, row, zip } from "./testing.ts";

const fileKind = (file: Uint8Array) => kindWith(file, zlibUnzip);
const readWorkbook = (file: Uint8Array) => readWith(file, zlibUnzip);
const bytes = (text: string): Uint8Array => Buffer.from(text, "utf8");
const utf16 = (text: string): Uint8Array => Buffer.from(`\ufeff${text}`, "utf16le");
const reasonOf = (file: Uint8Array): string => {
  const found = fileKind(file);
  return found.kind === "refused" ? found.reason : found.kind;
};

/** A compound file with directory entries of these streams in its second 512 bytes. */
function compound(...streams: string[]): Uint8Array {
  const file = Buffer.alloc(1536);
  file.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  streams.forEach((name, i) => {
    const at = 512 + i * 128;
    file.write(name, at, "utf16le");
    file.writeUInt16LE(name.length * 2 + 2, at + 64);
    file.writeUInt8(2, at + 66);
  });
  return file;
}

const relations = (target: string) =>
  `<Relationships><Relationship Id="r1" Type="x/officeDocument" Target="${target}"/></Relationships>`;
const goodBook = oneSheet(row(1, num("A1", "1")));

describe("the type of a file by its content", () => {
  it("ENG-13@engine FR 5: a book and a CSV are read", () => {
    expect(reasonOf(goodBook)).toBe("book");
    for (const csv of ["Date;Amount\n2026-03-01;-5\n", "<5 items>;1\n", "<a>,b\n", "BM;1\n", ""]) {
      expect(reasonOf(bytes(csv))).toBe("text");
    }
    expect(reasonOf(utf16("Date\tAmount"))).toBe("text");
  });

  it("IMP-01@engine AC1: an old Excel file is refused before parsing and the rest of the batch is read", () => {
    const batch = [goodBook, compound("Workbook"), bytes("Date;Amount\n")];
    expect(batch.map(reasonOf)).toEqual(["book", "old-excel", "text"]);
    expect(readWorkbook(batch[0]!).kind).toBe("book");
  });

  it("IMP-01@engine FR 1: compound files and bare BIFF streams are told apart", () => {
    expect(reasonOf(compound("Book"))).toBe("old-excel");
    expect(reasonOf(compound("EncryptionInfo", "EncryptedPackage"))).toBe("password-protected");
    expect(reasonOf(compound("WordDocument"))).toBe("unsupported-content");
    expect(reasonOf(compound())).toBe("unsupported-content");
    for (const [low, length] of [
      [0x00, 4],
      [0x02, 6],
      [0x04, 6],
      [0x08, 16],
    ]) {
      expect(reasonOf(Uint8Array.of(0x09, low!, length!, 0, 0, 0, 0x10, 0))).toBe("old-excel");
    }
  });

  it("ENG-13@engine edge case 2: a web page under an Excel name is refused as a web page", () => {
    const pages = [
      "<html><table><tr><td>1</td></tr></table></html>",
      "\ufeff  \r\n<!-- saved -->\n<!DOCTYPE html PUBLIC '-//W3C'>\n<html>",
      '<?xml version="1.0"?>\n<!DOCTYPE HTML>',
      "<TABLE border=1><tr></tr></TABLE>",
      `${" ".repeat(10_000)}<body>`,
      'MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="x"\r\n',
      '<html xmlns:x="urn:schemas-microsoft-com:office:excel">',
    ];
    for (const page of pages) {
      expect(reasonOf(bytes(page)), page.slice(0, 40)).toBe("web-page");
      expect(reasonOf(utf16(page)), page.slice(0, 40)).toBe("web-page");
    }
    expect(readWorkbook(bytes(pages[0]!))).toEqual({ kind: "refused", reason: "unsupported-content" });
  });

  it("IMP-01@engine FR 1: other content is refused whatever its name", () => {
    const excel2003 = '<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook>';
    const others = [
      bytes(excel2003),
      bytes("%PDF-1.7\n"),
      Uint8Array.of(0x1f, 0x8b, 8, 0),
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10),
      Uint8Array.of(0xff, 0xd8, 0xff, 0xe0),
      Uint8Array.of(0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70),
      zip([]),
      zip([{ name: "mimetype", content: "application/vnd.oasis.opendocument.spreadsheet" }]),
      zip([
        { name: "_rels/.rels", content: relations("word/document.xml") },
        { name: "word/document.xml", content: "<w:document/>" },
      ]),
      zip([
        { name: "_rels/.rels", content: relations("xl/workbook.bin") },
        { name: "xl/workbook.bin", content: Uint8Array.of(0x83, 1, 0) },
      ]),
    ];
    for (const file of others) expect(reasonOf(file)).toBe("unsupported-content");
  });

  it("IMP-01@engine FR 1: a cut or broken package is a damaged book, never a throw", () => {
    expect(reasonOf(goodBook.subarray(0, goodBook.length - 5))).toBe("damaged-book");
    expect(reasonOf(bytes("PK\u0003\u0004 and nothing else"))).toBe("damaged-book");
  });

  it("a markup file above the ceiling of texts is left to the text reader", () => {
    const large = Buffer.alloc(MAX_TEXT_BYTES + 1, 0x20);
    large.write("<html>");
    expect(reasonOf(large)).toBe("text");
  });
});
