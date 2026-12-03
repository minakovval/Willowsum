import { describe, expect, it } from "vitest";
import { workbook } from "../../../../../test/xlsx.test-helper.ts";
import { isolatedStatementParser } from "./run.ts";

describe("IMP-09@PoC FR 2: the raw table is read in the isolated parse worker", () => {
  it("IMP-09@PoC FR 2: a window comes back from the worker with the chosen sheet's cells as text", async () => {
    const w = await isolatedStatementParser().readTable(async () => workbook([["a"]], [["б", "в"]]), {
      sheet: "Другий",
      from: 1,
      rows: 10,
    });
    expect(w.rows).toEqual([{ row: 1, cells: ["б", "в"] }]);
  });

  it("IMP-09@PoC EC1, EC2: a text file and an unknown sheet come back as their own refusals", async () => {
    const parser = isolatedStatementParser();
    await expect(
      parser.readTable(async () => new TextEncoder().encode("a;b\n"), { from: 1, rows: 10 }),
    ).rejects.toMatchObject({ code: "NOT_A_SHEET" });
    await expect(
      parser.readTable(async () => workbook([["a"]]), { sheet: "Немає", from: 1, rows: 10 }),
    ).rejects.toMatchObject({ code: "UNKNOWN_SHEET" });
  });
});
