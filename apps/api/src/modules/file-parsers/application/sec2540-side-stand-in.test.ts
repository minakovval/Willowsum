import { describe, expect, it } from "vitest";
import { Decimal } from "@willowsum/domain-kernel";
import { runningTotals } from "../domain/column-guards.ts";
import { parseStatement } from "./parse-statement.ts";

/** Security review of #2540: IMP-02@PoC FR 9 (#2510). SYNTHETIC rows. */
const parse = (header: string, cells: readonly string[]) =>
  parseStatement(
    new TextEncoder().encode(
      [`Дата;Опис;${header}`, ...cells.map((c, i) => `0${i + 1}.10.2026;SAMPLE ${i};${c}`)].join("\n") + "\n",
    ),
    {},
    { today: "2026-12-25", account: { currencies: ["GBP"], multiCurrency: false } },
  );
const amounts = (p: ReturnType<typeof parse>) => p.events.events.map((e) => e.legs[0]?.amount);

describe("IMP-02@PoC FR 9: no stand-in for a side, the other shapes (#2510)", () => {
  it.each([
    ["Debit;Original amount;Total", ["10,00;9,00;10,00", "20,00;19,00;30,00", "5,00;4,00;35,00"]],
    ["Total;Original amount;Debit", ["10,00;9,00;10,00", "30,00;19,00;20,00", "35,00;4,00;5,00"]],
    ["Витрата;Сума кешбеку;Разом", ["10,00;1,00;10,00", "20,00;2,00;30,00", "5,00;1,00;35,00"]],
    ["Витрата;Сума комісії;Разом", ["10,00;;10,00", "20,00;;30,00", "5,00;;35,00"]],
    ["Debit;Amount type;Total", ["10,00;card;10,00", "20,00;card;30,00", "5,00;cash;35,00"]],
  ])("IMP-02@PoC FR 9: «%s» writes no total: the other name is not the row's sum", (header, cells) => {
    const p = parse(header, cells);
    expect(amounts(p)).toEqual([undefined, undefined, undefined]);
    for (const e of p.events.events) expect(e.flags).toContain("amount-unreadable");
  });

  it("IMP-02@PoC FR 9: signed sums a side repeats are the rows' own, not its running total", () => {
    expect(amounts(parse("Debit;Value", ["10,00;-10,00", "20,00;-20,00", "5,00;-5,00"]))).toEqual([
      "-10.00",
      "-20.00",
      "-5.00",
    ]);
  });

  it("IMP-02@PoC FR 9: two rows of a running total with minus signs are still one", () => {
    expect(amounts(parse("Debit;Total", ["10,00;-10,00", "20,00;-30,00"]))).toEqual([undefined, undefined]);
  });

  it("IMP-02@PoC FR 9: a running total with one broken link of two is still one", () => {
    const p = parse("Debit;Total", ["10,00;-10,00", "20,00;-30,00", "5,00;-36,00"]);
    expect(amounts(p)).toEqual([undefined, undefined, undefined]);
  });

  it.each([
    ["Debit;Value", ["0,00;10,00", "0,00;30,00", "0,00;35,00"], "a side of zeros"],
    ["Debit No;Total", ["10,00;10,00", "20,00;30,00", "5,00;35,00"], "a side's number"],
    ["Debit;GBP", ["10,00;10,00", "20,00;30,00", "5,00;35,00"], "a currency's code"],
  ])("IMP-02@PoC FR 9: «%s» %j is read as before: %s", (header, cells) => {
    expect(amounts(parse(header, cells))).toEqual(["10.00", "30.00", "35.00"]);
  });

  it("IMP-02@PoC FR 9: beside a column named as the amount another one stays the balance", () => {
    const p = parse("Debit;Amount;Solde", ["10,00;-10,00;90,00", "20,00;-20,00;70,00", "5,00;-5,00;65,00"]);
    expect(p.analysis.columns.map((c) => c.role.chosen.value).slice(2)).toEqual([
      "debit",
      "amount",
      "balance",
    ]);
  });

  it("IMP-02@PoC FR 9: the table's cells are read once, however many signed columns it has", () => {
    const columns = Array.from({ length: 40 }, () => ({ header: null, cells: ["-1", "-2", "-3"] }));
    let reads = 0;
    const total = runningTotals(columns, new Set([0]), (cell) => {
      reads++;
      return new Decimal(cell).toString();
    });
    columns.forEach((_, i) => total(i));
    expect(reads).toBe(40 * 3);
  });
});
