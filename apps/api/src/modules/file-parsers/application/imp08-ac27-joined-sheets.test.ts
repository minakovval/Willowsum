import { describe, expect, it } from "vitest";
import { workbook } from "../../../../../../tools/synthetic/src/main-flows/workbook.ts";
import type { XlsxCell } from "../../../../../../tools/synthetic/src/family/xlsx.ts";
import { parseStatement } from "./parse-statement.ts";

const T = (value: string): XlsxCell => ({ kind: "text", value });
const D = (value: string): XlsxCell => ({ kind: "date", value });
const N = (value: string): XlsxCell => ({ kind: "number", value });
const sheet = (name: string, header: readonly string[], y: string) => ({
  name,
  rows: [
    header.map(T),
    [D(`${y}-02-01`), T("Shop"), N("-10.00"), T("")],
    [D(`${y}-03-01`), T("Cafe"), N("-5.00"), T("")],
  ],
});

describe("IMP-08@main-flows AC27: every year sheet the card calls a continuation is read", () => {
  it("IMP-08@main-flows AC27: year sheets with their own «Рахунок» column are read whole, not the first sheet only", () => {
    const h = ["Date", "Description", "Amount", "Рахунок"];
    const out = parseStatement(
      new Uint8Array(workbook([sheet("2024", h, "2024"), sheet("2025", h, "2025")])),
    );
    expect(out.checks.sheets).toEqual([{ sheet: "2025", reason: "continuation" }]);
    expect(out.events.events).toHaveLength(4);
    expect(out.checks.card?.rows).toEqual({ parsed: 4, inTable: 4 });
  });

  it("IMP-08@main-flows AC27: year sheets whose headers differ only in letter case join column by column", () => {
    const out = parseStatement(
      new Uint8Array(
        workbook([
          sheet("2024", ["Date", "Description", "Amount", ""], "2024"),
          sheet("2025", ["date", "description", "amount", ""], "2025"),
        ]),
      ),
    );
    expect(out.events.events.map((e) => e.date)).toEqual([
      "2024-02-01",
      "2024-03-01",
      "2025-02-01",
      "2025-03-01",
    ]);
    expect(out.checks.card?.rows).toEqual({ parsed: 4, inTable: 4 });
  });
});
