import { describe, expect, it } from "vitest";
import { largeStatementCsv } from "./large-statement.ts";

// The generator of the measurement of IMP-19@main-flows FR 2 (plan row G9): deterministic, header plus `rows` records.
describe("large synthetic statement", () => {
  it("is deterministic by seed, has a header and `rows` records, and pads to the asked columns and size", () => {
    const a = largeStatementCsv({ rows: 50, seed: "s" });
    expect(a.equals(largeStatementCsv({ rows: 50, seed: "s" }))).toBe(true);
    expect(a.equals(largeStatementCsv({ rows: 50, seed: "other" }))).toBe(false);
    const lines = a.toString("utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(51);
    expect(lines[0]).toBe("Дата;Сума;Залишок;Опис");
    expect(lines[1]!.split(";")).toHaveLength(4);
    const wide = largeStatementCsv({ rows: 3, columns: 10, padding: 100 }).toString("utf8").split("\n");
    expect(wide[1]!.split(";")).toHaveLength(10);
    expect(wide[1]!.length).toBeGreaterThan(100);
  });
});
