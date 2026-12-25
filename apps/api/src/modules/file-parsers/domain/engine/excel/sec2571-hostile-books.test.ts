// Security review of #2571: values lost or changed without a word, and input that ends the process or runs for minutes.
import { afterEach, describe, expect, it, vi } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { fileKind, readWorkbook } from "../index.ts";
import { num, oneSheet, partsOf, row, zip, type BookSpec } from "./testing.ts";

const read = (file: Uint8Array) => readWorkbook(file, zlibUnzip);
const changed = (spec: BookSpec, name: string, change: (content: string) => string): Uint8Array =>
  zip(
    partsOf(spec).map((part) =>
      part.name === name ? { ...part, content: change(String(part.content)) } : part,
    ),
  );
const one = (rows: string): BookSpec => ({ sheets: [{ name: "S", rows }] });
const DAMAGED = { kind: "refused", reason: "damaged-book" };

describe("values are never changed or lost without a word", () => {
  it("a 1904 book keeps its dates when Excel adds x15:workbookPr to the extension list", () => {
    const spec: BookSpec = { ...one(row(1, num("A1", "44620", 1))), formats: [14], date1904: true };
    const extension =
      '<extLst><ext uri="{140A7094-0E35-4892-8432-C4D2E57EDEB5}" xmlns:x15="http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"><x15:workbookPr chartTrackingRefBase="1"/></ext></extLst>';
    const found = read(
      changed(spec, "xl/workbook.xml", (xml) => xml.replace("</workbook>", `${extension}</workbook>`)),
    );
    expect(found).toMatchObject({ date1904: true, sheets: [{ records: [{ cells: ["2026-03-01"] }] }] });
  });

  it("an element inside a value, or a value where its type does not look, refuses the book", () => {
    for (const cell of [
      "<c><v>12<x/>34</v></c>",
      '<c t="inlineStr"><is><t>12<x/>34</t></is></c>',
      '<c t="inlineStr"><v>1234</v></c>',
      "<c><is><t>1234</t></is></c>",
    ]) {
      expect(read(oneSheet(`<row>${cell}</row>`)), cell).toEqual(DAMAGED);
    }
    const strings = ["<t>12<x/>34</t>"];
    expect(read(oneSheet('<row><c t="s"><v>0</v></c></row>', { strings }))).toEqual(DAMAGED);
  });
});

describe("hostile sizes", () => {
  afterEach(() => void vi.restoreAllMocks());

  // V8 aborts the process, workers and parent, when `split` would make over 2^27 pieces. The test uses a small input
  // and proves that a long text never reaches `split`.
  it("a long target or range is refused before it is split", () => {
    const long = 5_000;
    const target = (id: string, type: string) =>
      `<Relationships><Relationship Id="${id}" Type="x/${type}" Target="${"/".repeat(long)}"/></Relationships>`;
    const files = [
      changed(one(""), "_rels/.rels", () => target("r", "officeDocument")),
      changed(one(""), "xl/_rels/workbook.xml.rels", () => target("rId1", "worksheet")),
      oneSheet(`<row><c><f t="array" ref="${":".repeat(long)}">1</f></c></row>`),
    ];
    const split = vi.spyOn(String.prototype, "split");
    const found = [...files.map(read), fileKind(files[0]!, zlibUnzip)];
    const longest = Math.max(0, ...split.mock.contexts.map((text) => String(text).length));
    split.mockRestore();
    expect(found).toEqual([DAMAGED, DAMAGED, DAMAGED, DAMAGED]);
    expect(longest).toBeLessThan(long);
  });

  it("many ranges of hidden columns cost no more than their number", { timeout: 30_000 }, () => {
    const cols = `<cols>${'<col min="999" max="999" hidden="1"/>'.repeat(16_381)}<col min="2" max="3" hidden="1"/><col min="3" max="4" hidden="1"/><col min="9" max="8" hidden="1"/></cols>`;
    const sheets = Array.from({ length: 40 }, (_, i) => ({
      name: `S${i}`,
      rows: '<row><c r="SR1"><v>1</v></c></row>',
      before: cols,
    }));
    const some = vi.spyOn(Array.prototype, "some");
    const found = read(zip(partsOf({ sheets })));
    const calls = some.mock.calls.length;
    some.mockRestore();
    expect(found).toMatchObject({ kind: "book" });
    if (found.kind === "book") expect(found.sheets[39]!.hiddenColumns).toEqual([1, 2, 3]);
    expect(calls).toBeLessThan(1_000);
  });
});
