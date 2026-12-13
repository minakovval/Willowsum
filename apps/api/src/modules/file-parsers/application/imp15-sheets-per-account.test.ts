import { generateMainFlows } from "@willowsum/synthetic";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-15@main-flows FR 1 (defect #1723): a workbook with a sheet for each account is read whole — every sheet its own
 * account — on the G20 part 1 fixture `sheets-by-account.xlsx` (3 sheets, 60 rows in its truth.json).
 */
const fixture = generateMainFlows().files.find((f) => f.file.path === "sheets-by-account.xlsx")!;

describe("IMP-15@main-flows FR 1: sheet per account (#1723)", () => {
  it("IMP-15@main-flows FR 1: the fixture has 3 account sheets and 60 rows", () => {
    expect(fixture.file.sheets).toHaveLength(3);
    expect(fixture.file.rowCount).toBe(60);
  });

  it("IMP-15@main-flows AC2: every sheet is an account of its own, with its rows, from the sheet", () => {
    const out = parseStatement(fixture.bytes);
    const accounts = out.checks.accounts;
    expect(accounts).toBeDefined();
    expect(accounts!.accounts.map((a) => [a.name, a.rowCount])).toEqual(
      fixture.file.sheets.map((s) => [s.name, s.rows]),
    );
  });

  it("IMP-15@main-flows FR 1: all 60 rows are read, each tagged with its sheet's account", () => {
    const out = parseStatement(fixture.bytes);
    expect(out.events.events).toHaveLength(60);
    const perKey = new Map<string | null | undefined, number>();
    for (const e of out.events.events) perKey.set(e.account, (perKey.get(e.account) ?? 0) + 1);
    expect([...perKey.values()].sort()).toEqual(fixture.file.sheets.map((s) => s.rows).sort());
    expect(perKey.has(undefined) || perKey.has(null)).toBe(false);
  });
});
