import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-15@main-flows FR 7 with IMP-05 FR 7 (security review of #1618): the wide format's events carry numbers of their
 * own (row × columns + column + 1), so a question about an amount must be about the cell of the event with that number —
 * a reading chosen for it replaces that event's amount at apply. Synthetic file.
 */
const parse = (lines: readonly string[]) =>
  parseStatement(new TextEncoder().encode(lines.join("\n")), {}, { rules: {} });

const WIDE_AMBIGUOUS = [
  "Дата;Моно чорна;Готівка;Revolut",
  "13.03.2026;-1.500;-7.250;-2.000",
  "14.03.2026;-3.125;-9.875;-4.500",
  "15.03.2026;-5.750;-6.250;-8.125",
  "16.03.2026;-1.375;-2.625;-3.875",
];

describe("IMP-15@main-flows FR 7: the amount questions of a wide file", () => {
  it("IMP-15@main-flows FR 7: each amount question quotes the cell of the event with its number, never another row's", () => {
    const out = parse(WIDE_AMBIGUOUS);
    expect(out.checks.accounts?.source).toBe("wide");
    const amounts = new Map(out.events.events.map((e) => [e.row, e.legs[0]!.amount]));
    const questions = out.checks.clarifications.filter((c) => c.kind === "amount");
    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      if (q.kind !== "amount") continue;
      // The engine's own reading of the event is one of the question's readings.
      expect(q.readings.map((r) => r.value)).toContain(amounts.get(q.row));
    }
  });

  it("IMP-15@main-flows FR 7: every column's ambiguous amount is asked, not only the cells under the analysis' amount column", () => {
    const out = parse(WIDE_AMBIGUOUS);
    const asked = new Set(out.checks.clarifications.flatMap((c) => (c.kind === "amount" ? [c.row] : [])));
    expect([...asked].sort((a, b) => a - b)).toEqual(out.events.events.map((e) => e.row));
  });
});
