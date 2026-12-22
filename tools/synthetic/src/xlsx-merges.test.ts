import { describe, expect, it } from "vitest";
import { xlsx } from "./family/index.ts";

// ARC-03@poc FR 6: the synthetic XLSX writer can mark merged ranges (a bank's title row over all columns, IMP-06 corpus).
const sheetXml = (file: Buffer) => {
  const s = file.toString("latin1");
  const start = s.indexOf("<worksheet");
  return s.slice(start, s.indexOf("</worksheet>", start) + "</worksheet>".length);
};

describe("ARC-03@poc FR 6: merged cells in the synthetic XLSX writer", () => {
  const rows = [[{ kind: "text", value: "Title" } as const], [{ kind: "text", value: "Date" } as const]];

  it("writes each merged range after the sheet data", () => {
    const xml = sheetXml(xlsx("S", rows, ["A1:J1"]));
    expect(xml).toMatch(/<\/sheetData><mergeCells count="1"><mergeCell ref="A1:J1"\/><\/mergeCells><\/worksheet>$/);
  });

  it("keeps the bytes of a workbook without merges unchanged", () => {
    expect(sheetXml(xlsx("S", rows))).not.toContain("mergeCells");
    expect(xlsx("S", rows).equals(xlsx("S", rows, []))).toBe(true);
  });
});
