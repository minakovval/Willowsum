import { describe, expect, it } from "vitest";
import { dateSources } from "../domain/history-sources.ts";
import { dateColumnOf, inferHints } from "../domain/multi-account.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-06@PoC FR 10: where a date's header and the half-filled rule count. SYNTHETIC values. */
describe("IMP-06@PoC FR 10: the header of a column of short named years", () => {
  const CELLS = ["14-Oct-26", "15-Oct-26", "16-Oct-26", "pending", "pending"];

  const role = (value: string) => ({ chosen: { value }, evidence: [] });

  it("IMP-06@PoC FR 10: a value date's header reads its dates beside status words", () => {
    const rows = CELLS.map((c, i) => `1${i + 4}.10.2026,${c},Synthetic ${i},-${i + 1}.50`);
    const p = parseStatement(
      new TextEncoder().encode(["Date,F valor,Description,Amount", ...rows].join("\n")),
      {},
      { rules: {}, today: "2026-12-22" },
    );
    expect(p.events.events.map((e) => e.valueDate)).toEqual([
      "2026-10-14",
      "2026-10-15",
      "2026-10-16",
      null,
      null,
    ]);
  });

  it("IMP-06@PoC FR 10: a history offers a date's column with status words, not a rare note", () => {
    const rows = CELLS.map((c, i) => [c, i === 2 ? "5 May 10" : ""]);
    const columns: Parameters<typeof dateSources>[2] = [
      { column: 1, header: "Date", role: role("date") },
      { column: 2, header: "Note", role: role("description") },
    ];
    const found = dateSources(rows, [0, 1, 2, 3, 4], columns, "dmy");
    expect(found.map((v) => [v.columns, v.rows])).toEqual([[[1], 3]]);
  });

  it("IMP-06@PoC FR 10: an account's period finds the date column by its header", () => {
    const rows = [["Date", "Amount"], ...CELLS.map((c, i) => [c, `-${i + 1}.50`])];
    expect(dateColumnOf(rows, 0, inferHints(rows, 1))).toBe(0);
  });
});
