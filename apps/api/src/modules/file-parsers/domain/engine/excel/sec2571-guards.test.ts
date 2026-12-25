// Security review of #2571: guards of the package and the book that no other test noticed when removed.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { readWorkbook } from "../index.ts";
import { num, oneSheet, partsOf, row, zip } from "./testing.ts";

const reasonOf = (file: Uint8Array): string => {
  const found = readWorkbook(file, zlibUnzip);
  return found.kind === "refused" ? found.reason : "book";
};
const parts = partsOf({ sheets: [{ name: "S", rows: row(1, num("A1", "1")) }] });
const changed = (name: string, change: (content: string) => string): Uint8Array =>
  zip(parts.map((part) => (part.name === name ? { ...part, content: change(String(part.content)) } : part)));

describe("guards of a hostile book", () => {
  it("an element inside the data of another one refuses the package", () => {
    const inner = Buffer.from(zip([{ name: "inner", content: "inner data" }]));
    const innerStart = inner.readUInt32LE(inner.length - 6);
    const outer = Buffer.from(zip([...parts, { name: "outer", content: inner.subarray(0, innerStart) }]));
    expect(reasonOf(outer)).toBe("book");
    const entry = Buffer.from(inner.subarray(innerStart, inner.length - 22));
    entry.writeUInt32LE(outer.indexOf(inner.subarray(0, innerStart)), 42);
    const end = Buffer.from(outer.subarray(outer.length - 22));
    end.writeUInt16LE(parts.length + 2, 8);
    end.writeUInt16LE(parts.length + 2, 10);
    end.writeUInt32LE(end.readUInt32LE(12) + entry.length, 12);
    expect(reasonOf(Buffer.concat([outer.subarray(0, outer.length - 22), entry, end]))).toBe("damaged-book");
  });

  it("an element with another name in its own header refuses the package", () => {
    const file = Buffer.from(zip(parts));
    file[30] = file[30]! ^ 1;
    expect(reasonOf(file)).toBe("damaged-book");
  });

  it("a declaration of a document type refuses the book also inside CDATA", () => {
    const cell = '<row><c t="str"><v><![CDATA[<!DOCTYPE a>]]></v></c></row>';
    expect(reasonOf(oneSheet(cell))).toBe("damaged-book");
  });

  it("one part listed as two sheets, or one relation id named twice, refuses the book", () => {
    const relations = "xl/_rels/workbook.xml.rels";
    const again = (id: string) => (xml: string) =>
      xml.replace(
        "</Relationships>",
        `<Relationship Id="${id}" Type="x/worksheet" Target="worksheets/SHEET1.xml"/></Relationships>`,
      );
    expect(reasonOf(changed(relations, again("rId1")))).toBe("damaged-book");
    const twice = zip(
      partsOf({ sheets: [{ name: "S", rows: "" }] }).map((part) => {
        if (part.name === relations) return { ...part, content: again("rId2")(String(part.content)) };
        if (part.name !== "xl/workbook.xml") return part;
        const content = String(part.content).replace("</sheets>", '<sheet name="T" r:id="rId2"/></sheets>');
        return { ...part, content };
      }),
    );
    expect(reasonOf(twice)).toBe("damaged-book");
  });

  it("more cell styles than Excel allows refuse the book", () => {
    const styles = (count: number) =>
      changed("xl/styles.xml", () => `<styleSheet><cellXfs>${"<xf/>".repeat(count)}</cellXfs></styleSheet>`);
    expect(reasonOf(styles(65_535))).toBe("book");
    expect(reasonOf(styles(65_536))).toBe("too-large");
  });
});
