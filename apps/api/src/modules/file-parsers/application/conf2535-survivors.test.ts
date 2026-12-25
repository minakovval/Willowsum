import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/** Confirmation of #2535: guards no test held. IMP-05@PoC FR 7 (#2471). SYNTHETIC rows. */
const parse = (currency: string, ...rows: string[]) =>
  parseStatement(
    new TextEncoder().encode(
      [
        "Date;Description;Card amount;Operation amount;Operation currency",
        ...rows.map((r, i) => `2026-03-1${i};S${i};${r}`),
      ].join("\n") + "\n",
    ),
    {},
    { today: "2026-12-22", account: { currencies: [currency], multiCurrency: false } },
  );

describe("IMP-05@PoC FR 7: disagreeing pairs and a yen without a conflict (#2471)", () => {
  it("IMP-05@PoC FR 7: pairs that deny each other each keep the card's amount as their operation's", () => {
    const p = parse("EUR", "-950;-950.000;EUR", "-700;-700,000;EUR", ";-7;EUR");
    expect(p.events.events.slice(0, 2).map((e) => e.original)).toEqual([
      { amount: "-950.00", currency: "EUR" },
      { amount: "-700.00", currency: "EUR" },
    ]);
  });

  it("IMP-05@PoC FR 7: a yen «-8.000» beside a card's comma, with no conflict, is not asked", () => {
    const p = parse("JPY", "-950,50;;JPY", ";-8.000;JPY", ";-7;JPY");
    expect(p.checks.clarifications).toEqual([]);
    expect(p.events.events[1]!.legs[0]!.amount).toBe("-8000");
  });

  it("IMP-05@PoC FR 7: thousands the printed opening and closing balances prove are kept", () => {
    const p = parseStatement(
      new TextEncoder().encode(
        [
          "Opening balance;20000,00;;;",
          "Closing balance;10819,50;;;",
          "Date;Description;Card amount;Operation amount;Operation currency",
          "2026-03-10;A;-950,50;;EUR",
          "2026-03-11;B;;-8.123;EUR",
          "2026-03-12;C;-7,00;;EUR",
          "2026-03-13;D;-100,00;;EUR",
        ].join("\n") + "\n",
      ),
      {},
      { today: "2026-12-22", account: { currencies: ["EUR"], multiCurrency: false } },
    );
    expect(p.events.events.map((e) => [e.legs[0]?.amount, e.flags])).toEqual([
      ["-950.50", []],
      ["-8123", []],
      ["-7.00", []],
      ["-100.00", []],
    ]);
  });
});
