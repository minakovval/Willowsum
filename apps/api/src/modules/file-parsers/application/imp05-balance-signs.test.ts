import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@poc FR 5 (#2487): «balance + amount = next balance» ties the two columns, not the direction of a positive
 * amount. Where the file does not show that the balance is money, neither the chain nor «opening + rows = closing»
 * confirms a sign; the amounts stay as printed. Synthetic statements only.
 */
const account = (kind: string | undefined, currency = "GBP"): StatementOptions => ({
  account: { currencies: [currency], multiCurrency: false, ...(kind ? { kind } : {}) },
});
const parse = (lines: readonly string[], statement: StatementOptions = account("current"), rules = {}) =>
  parseStatement(new TextEncoder().encode(lines.join("\n")), {}, { ...statement, ...rules });
type Parsed = ReturnType<typeof parse>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]!.amount);
const bases = (p: Parsed) => p.checks.signs.rows.map((r) => r.basis);
const card = (p: Parsed) => p.checks.flags.some((f) => f.code === "card-sign");
const corpus = (name: string, statement: StatementOptions) =>
  parseStatement(
    readFileSync(new URL(`../../../../import-corpus/files/${name}`, import.meta.url)),
    {},
    statement,
  );

const HEADER = "Date,Description,Amount,Balance";
/** Rows of amount and balance, one a day, oldest first. */
const file = (...rows: readonly (readonly [string, string])[]) => [
  HEADER,
  ...rows.map(([amount, balance], i) => `2026-10-0${i + 1},SAMPLE ${i},${amount},${balance}`),
];
const newestFirst = ([header, ...rows]: readonly string[]) => [header!, ...rows.reverse()];
const RUNNING = file(["100.00", "100.00"], ["20.00", "120.00"], ["5.00", "125.00"]);
const RUNNING_REFUND = file(["100.00", "100.00"], ["20.00", "120.00"], ["-5.00", "115.00"]);
const SAVINGS = file(["100.00", "600.00"], ["20.00", "620.00"]);
const MIXED = file(["100.00", "600.00"], ["-20.00", "580.00"], ["50.00", "630.00"]);
const DEBT_CARD = file(["32.23", "-240.59"], ["12.64", "-227.95"], ["-19.00", "-246.95"]);

describe("IMP-05@poc FR 5: a balance that may be a debt or a running total confirms no sign (#2487)", () => {
  it("IMP-05@poc FR 5: gb-card-debt on a credit card — every sign «не підтверджено», «знак картки», amounts as printed", () => {
    const p = corpus("gb-card-debt.csv", account("credit-card"));
    expect(amounts(p)[1]).toBe("32.23");
    expect(p.checks.signs.unconfirmed).toHaveLength(12);
    expect(new Set(bases(p))).toEqual(new Set(["card"]));
    expect(card(p)).toBe(true);
  });

  it("IMP-05@poc AC10: ua-own-running-total on a current account — every sign «не підтверджено»", () => {
    const p = corpus("ua-own-running-total.csv", account("current", "UAH"));
    expect(amounts(p)[1]).toBe("236.70");
    expect(p.checks.signs.unconfirmed).toHaveLength(12);
  });

  it("IMP-05@poc FR 5: all amounts positive — the chain confirms none, also on a savings account", () => {
    for (const kind of ["current", "savings", "loan", undefined])
      expect(parse(SAVINGS, account(kind)).checks.signs.unconfirmed).toEqual([2, 3]);
    expect(parse(file(["100.00", "600.00"]), account("current")).checks.signs.unconfirmed).toEqual([2]);
  });

  it("IMP-05@poc FR 5: opening + rows = closing alone confirms none either", () => {
    const lines = ["Opening balance,500.00", "Closing balance,620.00", "", "Date,Description,Amount"];
    const p = parse([...lines, "2026-10-01,SAMPLE A,100.00", "2026-10-02,SAMPLE B,20.00"]);
    expect(p.checks.controls.find((c) => c.kind === "balance-equation")!.status).toBe("verified");
    expect(p.checks.signs.unconfirmed).toHaveLength(2);
  });

  it("IMP-05@poc FR 5: statement totals named debits and credits still confirm", () => {
    const lines = ["Total debits,0.00", "Total credits,120.00", "", ...SAVINGS];
    expect(bases(parse(lines))).toEqual(["totals", "totals"]);
  });

  it("IMP-05@poc FR 5: a running total that starts from zero, most rows positive, both date orders — printed signs confirm none", () => {
    for (const lines of [RUNNING_REFUND, newestFirst(RUNNING_REFUND)])
      expect(parse(lines).checks.signs.unconfirmed).toHaveLength(3);
    expect(parse(newestFirst(RUNNING)).checks.signs.unconfirmed).toHaveLength(3);
  });

  it("IMP-05@poc FR 6: a credit card, most rows positive — the chain confirms none and «знак картки» is set", () => {
    const p = parse(DEBT_CARD, account("credit-card"));
    expect(p.checks.signs.unconfirmed).toHaveLength(3);
    expect(card(p)).toBe(true);
  });

  it("IMP-05@poc FR 5: an ordinary account with both signs, a card with negative purchases and a debit and credit pair keep the chain", () => {
    expect(bases(parse(MIXED))).toEqual(["printed-both-signs", "balance-chain", "balance-chain"]);
    const purchases = file(["-10.00", "-110.00"], ["-20.00", "-130.00"], ["50.00", "-80.00"]);
    expect(parse(purchases, account("credit-card")).checks.signs.unconfirmed).toEqual([]);
    const pair = ["Date,Description,Debit,Credit,Balance", "2026-10-01,SAMPLE A,,100.00,100.00"];
    expect(parse([...pair, "2026-10-02,SAMPLE B,,20.00,120.00"]).checks.signs.unconfirmed).toEqual([]);
  });

  it("IMP-05@poc FR 6: a debt the chain confirms by inverting it is known — the chain proves the signs of a loan and a card", () => {
    // Unequal amounts: equal ones would chain as printed too, read newest first.
    const payments = file(["10.00", "90.00"], ["20.00", "70.00"], ["30.00", "40.00"]);
    const refunds = file(["10.00", "90.00"], ["20.00", "70.00"], ["-5.00", "75.00"]);
    for (const [lines, kind] of [
      [payments, "loan"],
      [refunds, "credit-card"],
    ] as const) {
      const p = parse(lines, account(kind));
      expect(p.checks.cardDebt).toEqual({ status: "inverted" });
      expect(bases(p).slice(1)).toEqual(["balance-chain", "balance-chain"]);
      expect(p.checks.signs.unconfirmed).not.toContain(3);
      expect(p.checks.signs.unconfirmed).not.toContain(4);
    }
  });

  it("IMP-05@poc FR 5: a sign a recipe chose is not questioned", () => {
    const p = parse(RUNNING, account("current"), {
      rules: { sign: { mode: "as-printed" } },
    });
    expect(bases(p).slice(1)).toEqual(["balance-chain", "balance-chain"]);
    // The oldest row has no link: all positive, the printed sign alone confirms none, as before.
    expect(p.checks.signs.unconfirmed).toEqual([2]);
  });

  it("IMP-05@poc FR 5: the parse engine's version grows with the change", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(21);
  });
});
