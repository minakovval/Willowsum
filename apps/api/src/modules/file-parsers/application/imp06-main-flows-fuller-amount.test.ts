import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-06@main-flows FR 1: of the card's amount and the operation's, the card's is the amount however empty it is
 * (owner, 2026-12-22) — and stays one amount column, not the wide format of IMP-15 FR 6. SYNTHETIC rows: the card's
 * amount is empty in a third of them, the operation's amount in none.
 */
const lines = ["Дата,Опис,Сума в валюті картки,Валюта картки,Сума в валюті операції,Валюта операції"];
for (let i = 1; i <= 20; i++) {
  const foreign = i % 4 === 0;
  const pending = i % 3 === 0;
  lines.push(
    `${String(i).padStart(2, "0")}.03.2026,Shop ${i},${pending ? "" : `-${i * 40}.00`},${pending ? "" : "UAH"},${foreign ? `-${i}.00` : `-${i * 40}.00`},${foreign ? "EUR" : "UAH"}`,
  );
}
const bytes = () => new TextEncoder().encode(lines.join("\n") + "\n");

describe("IMP-06@main-flows FR 1: the card's amount column beside a fuller operation amount", () => {
  it("IMP-06@main-flows FR 1: one event per row, the card's amount in the card's currency, the operation beside, no amount from the description", () => {
    const p = parseStatement(bytes(), {}, { rules: {} });
    const amount = p.analysis.columns.find((c) => c.role.chosen.value === "amount")!;
    expect(amount.header).toBe("Сума в валюті картки");
    expect(amount.role.evidence.map((e) => e.code)).toContain("header-word");
    expect(p.events.events).toHaveLength(20);
    expect(p.events.events[0]!.legs).toEqual([{ amount: "-40.00", currency: "UAH" }]);
    expect(p.events.events[2]!.legs).toEqual([{ amount: "-120.00", currency: "UAH" }]);
    expect(p.events.events[3]!.legs).toEqual([{ amount: "-160.00", currency: "UAH" }]);
    expect(p.events.events[3]!.original).toEqual({ amount: "-4.00", currency: "EUR" });
    // No card amount and an operation in another currency: the person sees the row.
    expect(p.events.events[11]!.legs).toEqual([]);
    expect(p.events.events.every((e) => e.description?.startsWith("Shop "))).toBe(true);
  });
});
