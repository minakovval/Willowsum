import { describe, expect, it } from "vitest";
import { analyzeTable } from "../domain/analysis.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-02@PoC FR 4 (#2327, security review of #2420): the zero column gives way to no other kind of sum. SYNTHETIC rows. */
const parse = (header: string, rows: readonly string[]) =>
  parseStatement(
    new TextEncoder().encode(
      [`Date,Description,${header}`, ...rows.map((r, i) => `2${4 + i}/08/2026,SAMPLE ${i},${r}`)].join("\n") +
        "\n",
    ),
    {},
    { rules: {}, today: "2026-12-22" },
  );
const legs = (p: ReturnType<typeof parse>) =>
  p.events.events.map((e) => [e.legs[0]?.amount, e.legs[0]?.currency ?? null]);

describe("IMP-02@PoC FR 4: a zero amount is not replaced by a sum of another kind", () => {
  it.each([
    [
      "the original amount beside the row's currency",
      "Amount,Currency,Original Amount,Original Currency",
      ["0.00,EUR,100.00,USD", "0.00,EUR,200.00,USD", "-10.00,EUR,-11.00,USD"],
      "EUR",
    ],
    [
      "the original amount alone",
      "Amount (EUR),Original Amount",
      ["0.00,100.00", "0.00,200.00", "-10.00,-11.00"],
      "EUR",
    ],
    [
      "a sum in another currency",
      "Amount (EUR),Amount (USD)",
      ["0.00,100.00", "0.00,200.00", "-10.00,-11.00"],
      "EUR",
    ],
    [
      "a converted sum beside the row's currency",
      "Amount,Currency,Amount (USD)",
      ["0.00,EUR,100.00", "0.00,EUR,200.00", "-10.00,EUR,-11.00"],
      "EUR",
    ],
    [
      "rupees beside the foreign purchase's currency",
      "Intl.Amount,Currency,Amount(in Rs)",
      ["0.00,USD,100.00", "0.00,USD,200.00", "-10.00,USD,-850.00"],
      "USD",
    ],
    [
      "a sum with a currency's symbol beside another currency",
      "Transaction Amount,Currency,Amount (₹)",
      ["0.00,USD,100.00", "0.00,USD,200.00", "-10.00,USD,-850.00"],
      "USD",
    ],
    [
      "a bare amount beside the operation's currency",
      "Transaction Amount,Transaction Currency,Amount",
      ["0.00,USD,100.00", "0.00,USD,200.00", "-10.00,USD,-850.00"],
      "USD",
    ],
    [
      "a sum in another currency, both named by a symbol",
      "Amount (€),Amount ($)",
      ["0.00,100.00", "0.00,200.00", "-10.00,-11.00"],
      null,
    ],
    [
      "a bare amount beside one named by a symbol",
      "Сума (₴),Сума операції",
      ["0.00,100.00", "0.00,200.00", "-10.00,-11.00"],
      null,
    ],
    [
      "a sum with the fee on a row where the amount is not zero",
      "Transaction Amount,Fee,Amount",
      ["0.00,0.00,-20.00", "0.00,0.00,-30.00", "-10.00,1.00,-11.00"],
      null,
    ],
    ["a tax", "Amount,Tax Amount", ["0.00,5.00", "0.00,5.00", "-10.00,5.00"], null],
    ["what is available", "Amount,Amount Available", ["0.00,500.00", "0.00,500.00", "-10.00,490.00"], null],
    [
      "a total with the fee",
      "Amount,Fee,Total Amount",
      ["0.00,1.00,-1.00", "0.00,2.00,-2.00", "-10.00,0.00,-10.00"],
      null,
    ],
    [
      "a sum with the fee, named as an amount",
      "Transaction Amount,Fee,Amount",
      ["0.00,1.00,-1.00", "0.00,2.00,-2.00", "-10.00,0.00,-10.00"],
      null,
    ],
  ])("IMP-02@PoC FR 4: %s", (_, header, rows, currency) => {
    expect(legs(parse(header, rows))).toEqual([
      ["0.00", currency],
      ["0.00", currency],
      ["-10.00", currency],
    ]);
  });

  it("IMP-02@PoC FR 4: rupees beside a currency column in rupees are the amount", () => {
    const p = parse("Intl.Amount,Currency,Amount(in Rs)", ["0,INR,141.28", "0,INR,449.00"]);
    expect(legs(p)).toEqual([
      ["141.28", "INR"],
      ["449.00", "INR"],
    ]);
  });

  it("IMP-02@PoC FR 4: a fee beside the rupees does not keep the zeros", () => {
    const p = parse("Intl.Amount,Fee,Amount(in Rs)", ["0,1.00,141.28", "0,0.00,449.00"]);
    expect(legs(p).map(([amount]) => amount)).toEqual(["141.28", "449.00"]);
  });

  it("IMP-02@PoC FR 4: «Amount (incl. reward points)» is the amount, one operation per row", () => {
    const p = parse("Amount (incl. reward points),Other", ["-5.00,1", "-6.00,2", "-10.00,3"]);
    expect(legs(p).map(([amount]) => amount)).toEqual(["-5.00", "-6.00", "-10.00"]);
  });
});

describe("IMP-02@PoC FR 4: the bounds of the zero column's rules", () => {
  const roles = (p: ReturnType<typeof parse>) => p.analysis.columns.map((c) => c.role.chosen.value);

  it("IMP-02@PoC FR 4: exactly half of the rows zero — the chosen column stays", () => {
    const p = parse("Intl.Amount,Amount(in Rs)", ["5.00,1.00", "0,2.00", "0,3.00", "6.00,4.00"]);
    expect(roles(p)[2]).toBe("amount");
  });

  it("IMP-02@PoC FR 4: a balance without a balance's word that is zero on some rows is still a balance", () => {
    const p = parse("Amount,Other", ["-5.00,0.00", "5.00,5.00", "-5.00,0.00"]);
    expect(roles(p)[3]).toBe("balance");
  });

  it("IMP-02@PoC FR 4: a zero column named as a balance is still checked against the sums", () => {
    const p = parse("Amount,Balance", ["-5.00,0.00", "-6.00,0.00", "-7.00,0.00"]);
    expect(roles(p)[3]).toBe("balance");
    expect(p.checks.flags.map((f) => f.code)).toContain("checksum-mismatch");
  });

  it("IMP-02@PoC FR 4: beside zero sums only, a zero column keeps its reading", () => {
    expect(roles(parse("Amount,Other", ["0.00,0.00", "0.00,0.00"]))[3]).toBe("balance");
  });

  it.each([
    ["the amount", ["Intl.Amount", "Amount(in Rs)"], ["0", "5.00"], "amount", 1],
    ["a zero balance", ["Amount", "Other"], ["5.00", "0.00"], "balance", 2],
  ] as const)("BUD-21@PoC FR 28: a history table keeps %s", (_, header, cells, role, column) => {
    const rows = [["Date", ...header], ...["24", "25", "26"].map((d) => [`${d}/08/2026`, ...cells])];
    const chosen = (history: boolean) =>
      analyzeTable(rows, 0, 0, { history }).columns[column]!.role.chosen.value;
    expect(chosen(true)).toBe(role);
    expect(chosen(false)).toBe("ignore");
  });
});
