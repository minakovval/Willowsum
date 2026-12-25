import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/** IMP-05@poc FR 5 (#2487), security review of #2509: tests for the guards no other test held. Synthetic only. */
const parse = (lines: readonly string[], kind?: string, currencies = ["GBP"]) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n")),
    {},
    { account: { currencies, multiCurrency: currencies.length > 1, ...(kind ? { kind } : {}) } },
  );
type Parsed = ReturnType<typeof parse>;
const bases = (p: Parsed) => p.checks.signs.rows.map((r) => r.basis);
const unclear = (p: Parsed) =>
  p.events.events.filter((e) => e.flags.includes("sign-unclear")).map((e) => e.row);
const rows = (...cells: readonly string[]) => cells.map((c, i) => `2026-10-0${i + 1},SAMPLE ${i},${c}`);

describe("IMP-05@poc FR 5: guards of the balance doubt (#2509)", () => {
  it("IMP-05@poc FR 5: a debit and credit pair with inflows only keeps the chain as its basis", () => {
    const p = parse(["Date,Description,Debit,Credit,Balance", ...rows(",100.00,600.00", ",20.00,620.00")]);
    expect(bases(p)[1]).toBe("balance-chain");
  });

  it("IMP-05@poc FR 5: a zero amount among positive ones has no sign to question", () => {
    const p = parse([
      "Date,Description,Amount,Balance",
      ...rows("100.00,600.00", "0.00,600.00", "20.00,620.00"),
    ]);
    expect(p.checks.signs.unconfirmed).toEqual([2, 4]);
  });

  it("IMP-05@poc FR 5: one currency's total runs from zero, its rows of one day in any order", () => {
    const p = parse(
      [
        "Date,Description,Amount,Currency,Balance",
        "2026-10-01,A,20.00,USD,120.00",
        "2026-10-01,B,100.00,USD,100.00",
        "2026-10-01,C,-5.00,USD,115.00",
        "2026-10-01,D,6.00,EUR,506.00",
        "2026-10-02,E,7.00,EUR,513.00",
      ],
      "current",
      ["USD", "EUR"],
    );
    expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4, 5, 6]);
  });

  it("IMP-05@poc FR 5: a currency of zeros only does not make the other one's balance start from zero", () => {
    const p = parse(
      [
        "Date,Description,Amount,Currency,Balance",
        "2026-10-01,A,0.00,EUR,0.00",
        "2026-10-02,B,0.00,EUR,0.00",
        "2026-10-01,C,100.00,USD,600.00",
        "2026-10-02,D,20.00,USD,620.00",
        "2026-10-03,E,-5.00,USD,615.00",
      ],
      "current",
      ["USD", "EUR"],
    );
    expect(p.checks.signs.unconfirmed).toEqual([]);
  });

  it("IMP-05@poc FR 6: with no account kind, a masked card in the file makes it a credit card", () => {
    const table = [
      "Date,Description,Amount,Balance",
      ...rows("32.23,-240.59", "12.64,-227.95", "-19.00,-246.95"),
    ];
    const p = parse(["Card,**** **** **** 1234", "", ...table]);
    expect(p.checks.signs.unconfirmed).toHaveLength(3);
    expect(p.checks.flags.map((f) => f.code)).toContain("card-sign");
    expect(parse(table).checks.signs.unconfirmed).toEqual([]);
  });

  it("IMP-05@poc FR 5: a word that denies the sign is not silenced by a chain that proves none", () => {
    const head = "Date,Description,Direction,Amount,Balance";
    const total = [head, ...rows("Debit,100.00,100.00", "Debit,20.00,120.00", "Credit,-5.00,115.00")];
    expect(unclear(parse(total, "current"))).toEqual([2, 3, 4]);
    const card = [head, ...rows("Debit,32.23,-240.59", "Debit,12.64,-227.95", "Credit,-19.00,-246.95")];
    expect(unclear(parse(card, "credit-card"))).toEqual([2, 3, 4]);
  });

  it("IMP-05@poc FR 6: a debt confirmed by inverting still proves the sign against a word", () => {
    const head = "Date,Description,Direction,Amount,Balance";
    const p = parse(
      [head, ...rows("Debit,10.00,90.00", "Debit,20.00,70.00", "Credit,-5.00,75.00")],
      "credit-card",
    );
    expect(p.checks.cardDebt).toEqual({ status: "inverted" });
    expect(unclear(p)).toEqual([2]);
  });
});
