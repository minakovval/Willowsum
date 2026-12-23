import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-02@PoC, IMP-05@PoC (#2327): a column that is nearly always zero is not the amount beside the one column of sums,
 * and a balance chain over zero amounts proves nothing. SYNTHETIC rows.
 */
const parse = (lines: readonly string[]) =>
  parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"), {}, { rules: {}, today: "2026-12-22" });
const roles = (p: ReturnType<typeof parse>) => p.analysis.columns.map((c) => c.role.chosen.value);
const amounts = (p: ReturnType<typeof parse>) => p.events.events.map((e) => e.legs[0]?.amount);
const check = (p: ReturnType<typeof parse>, kind: string) => p.checks.controls.find((c) => c.kind === kind)!;

const SUMS = ["141.28", "2634.08", "449.00"];
/** Three rows: `cells(i, sum)` gives the cells after the date and the shop. */
const table = (header: string, cells: (i: number, sum: string) => string) => [
  `Date,Transaction Details,${header}`,
  ...SUMS.map((s, i) => `2${4 + i}/08/2026,SAMPLE SHOP ${i},${cells(i, s)}`),
];

describe("IMP-02@PoC FR 4: a column that is zero is not the amount", () => {
  it.each([
    ["Intl.Amount,Amount(in Rs)", "0"],
    ["Intl.Amount,Amount (in Rs)", "0"],
    ["Intl.Amount,Amount(in Rs)", ""],
    ["Intl.Amount,Amount", "0"],
    ["Intl.Amount,Amount (INR)", "0"],
    ["Original Amount,Amount(in Rs)", "0"],
    ["Other Amount,Amount", "0.00"],
  ])("IMP-02@PoC FR 4: criterion «%s», first column «%s», gives the sums of the second", (header, zero) => {
    const p = parse(table(header, (_, s) => `${zero},${s}`));
    expect(amounts(p)).toEqual(SUMS);
    expect(roles(p)).not.toContain("balance");
    expect(p.checks.flags.map((f) => f.code)).not.toContain("checksum-mismatch");
  });

  it("IMP-02@PoC FR 4: the file of the issue — reward points are neither a balance nor a rate", () => {
    const p = parse([
      "Date,Merchant,Reward Points,Intl.Amount,Amount(in Rs)",
      "24/08/2026,SAMPLE STORE,1,0,141.28",
      "25/08/2026,SAMPLE MARKET,1,0,2634.08",
      "26/08/2026,SAMPLE FUEL,1,0,449.00",
    ]);
    expect(roles(p)).toEqual(["date", "counterparty", "ignore", "ignore", "amount"]);
    expect(amounts(p)).toEqual(SUMS);
    expect(check(p, "balance-chain").status).toBe("not-checked");
  });

  it("IMP-02@PoC FR 4: «Reward Point Header», a number per row, and a direction mark — the sums of the rupee column", () => {
    const p = parse([
      "Date,Sr.No.,Transaction Details,Reward Point Header,Intl.Amount,Amount(in Rs),BillingAmountSign",
      "24/08/2026,7000000001,SAMPLE STORE,1,0,141.28,",
      "25/08/2026,7000000001,SAMPLE MARKET,1,0,2634.08,",
      "26/08/2026,7000000001,SAMPLE REFUND,0,0,449.00,CR",
    ]);
    expect(amounts(p)).toEqual(SUMS);
    expect(roles(p)[3]).toBe("ignore");
  });

  it("IMP-02@PoC FR 4: one foreign purchase among zeros in «Intl.Amount» — the amount is still the rupee column", () => {
    const p = parse(table("Intl.Amount,Amount(in Rs)", (i, s) => `${i === 1 ? "12.50" : "0"},${s}`));
    expect(amounts(p)).toEqual(SUMS);
  });

  it("IMP-02@PoC FR 4: «Amount» zero in a few fee rows beside «Total» stays the amount", () => {
    const p = parse([
      "Date,Description,Amount,Fee,Total",
      "24/08/2026,SAMPLE A,-10.00,0.00,-10.00",
      "25/08/2026,SAMPLE B,0.00,1.00,-1.00",
      "26/08/2026,SAMPLE C,-20.00,0.00,-20.00",
    ]);
    expect(roles(p)[2]).toBe("amount");
  });

  it.each([
    ["a zero column beside only a balance", "Amount,Balance", () => "0,500.00"],
    [
      "two columns of sums",
      "Intl.Amount,Amount(in Rs),Billing Amount",
      (i: number) => `0,${i + 1}.00,${i + 1}.00`,
    ],
    [
      "a sum empty on a row where the first is not zero",
      "Intl.Amount,Amount(in Rs)",
      (i: number) => ["5.00,", "0,2.00", "0,3.00"][i]!,
    ],
    [
      "half of the rows zero, not more",
      "Intl.Amount,Amount(in Rs)",
      (i: number) => ["5.00,1.00", "0,2.00", "6.00,3.00"][i]!,
    ],
    ["a fee by its name", "Amount,Fee Amount", (i: number) => `0,${i + 1}.00`],
  ])("IMP-02@PoC FR 4: the chosen column stays — %s", (_, header, cells) => {
    expect(roles(parse(table(header, cells)))[2]).toBe("amount");
  });

  it("IMP-02@PoC FR 4: a debit and a credit column are not replaced", () => {
    const p = parse(
      table("Intl.Amount,Debit Amount,Credit Amount", (i) => ["0,5.00,", "0,6.00,", "0,,7.00"][i]!),
    );
    expect(roles(p).slice(3)).toEqual(["debit", "credit"]);
  });

  it("IMP-02@PoC FR 4: the card's and the operation's amounts are told as before, a zero card amount too", () => {
    const p = parse([
      "Date,Description,Card amount (EUR),Transaction amount,Transaction currency",
      "24/08/2026,SAMPLE A,0.00,10.00,USD",
      "25/08/2026,SAMPLE B,0.00,20.00,USD",
      "26/08/2026,SAMPLE C,0.00,30.00,USD",
    ]);
    expect(roles(p).slice(2)).toEqual(["amount", "original-amount", "original-currency"]);
  });

  it.each([
    ["Amount,Currency,Original Amount,Original Currency", "original-amount"],
    ["Amount,Currency,Transaction Amount,Transaction Currency", "balance"],
  ])("IMP-02@PoC FR 4: a sum in the operation's currency is not the account's — «%s»", (header, other) => {
    const p = parse(table(header, (i) => `${i === 0 ? "-9.00" : "0.00"},EUR,-${i + 1}0.00,USD`));
    expect(roles(p).slice(2)).toEqual(["amount", "currency", other, "original-currency"]);
    expect(p.events.events.map((e) => [e.legs[0]?.amount, e.legs[0]?.currency])).toEqual([
      ["-9.00", "EUR"],
      ["0.00", "EUR"],
      ["0.00", "EUR"],
    ]);
  });

  it("IMP-02@PoC FR 5: the sum with the fee does not replace the amount beside a charged fee", () => {
    const cells = ["-5.00,1.00,-6.00", "0.00,2.00,-2.00", "0.00,3.00,-3.00"];
    const p = parse(table("Amount,Fee,Total Amount", (i) => cells[i]!));
    expect(roles(p).slice(2, 4)).toEqual(["amount", "fee"]);
    expect(amounts(p)).toEqual(["-5.00", "0.00", "0.00"]);
  });

  it.each([
    ["Intl.Amount,Amount(in Rs),Fee", (_: number, s: string) => `0,${s},1.00`],
    ["Intl.Amount,Transaction Currency,Amount(in Rs)", (_: number, s: string) => `0,INR,${s}`],
  ])("IMP-02@PoC FR 4: a fee or the operation's currency does not keep the zeros — «%s»", (header, cells) => {
    expect(amounts(parse(table(header, cells)))).toEqual(SUMS);
  });
});

describe("BUD-21@PoC FR 28: a history file keeps its reading", () => {
  it("BUD-21@PoC FR 28: the columns of a history file are not swapped", () => {
    const text = table("Intl.Amount,Amount(in Rs)", (_, s) => `0,${s}`).join("\n") + "\n";
    const p = parseHistory(new TextEncoder().encode(text));
    expect(p.columns[2]!.role.chosen.value).toBe("amount");
  });
});

describe("IMP-05@PoC FR 1: a balance chain over zero amounts proves nothing", () => {
  const rows = (opening: string[] = [], balances = ["500.00", "500.00", "500.00"]) => [
    ...opening,
    "Date,Description,Amount,Balance",
    ...balances.map((b, i) => `2${4 + i}/08/2026,SAMPLE ${i},0.00,${b}`),
  ];
  const chainRows = (p: ReturnType<typeof parse>) =>
    p.checks.signs.rows.filter((s) => s.basis === "balance-chain");

  it("IMP-05@PoC FR 1: the chain and the equation are not checked, no row is confirmed", () => {
    const p = parse(rows());
    expect(check(p, "balance-chain").status).toBe("not-checked");
    expect(check(p, "balance-equation").status).toBe("not-checked");
    expect(check(p, "opening-balance").status).toBe("not-checked");
    expect(check(p, "closing-balance").status).toBe("not-checked");
    expect(chainRows(p)).toEqual([]);
  });

  it("IMP-05@PoC FR 1: a break over zero amounts is still a mismatch", () => {
    expect(check(parse(rows([], ["500.00", "600.00", "600.00"])), "balance-chain").status).toBe("mismatch");
  });

  it("IMP-05@PoC FR 1: the printed opening and closing balances are checked as before", () => {
    const p = parse(rows(["Opening balance:,500.00", "Closing balance:,500.00"]));
    expect(check(p, "opening-balance").status).toBe("verified");
    expect(check(p, "closing-balance").status).toBe("verified");
    expect(check(p, "balance-equation").status).toBe("verified");
    expect(chainRows(p)).toEqual([]);
    const off = parse(rows(["Opening balance:,400.00"]));
    expect(check(off, "opening-balance").status).toBe("mismatch");
    // Only one printed end: the other would come from the chain.
    expect(check(off, "balance-equation").status).toBe("not-checked");
  });

  it("IMP-05@PoC FR 1: each currency's series is judged on its own", () => {
    const p = parse([
      "Date,Description,Amount,Currency,Balance",
      "24/08/2026,SAMPLE A,0.00,EUR,100.00",
      "25/08/2026,SAMPLE B,0.00,EUR,100.00",
      "24/08/2026,SAMPLE C,-10.00,USD,90.00",
      "25/08/2026,SAMPLE D,-10.00,USD,80.00",
    ]);
    const series = p.checks.controls.filter((c) => c.kind === "balance-chain");
    expect(series.map((c) => [c.currency, c.status])).toEqual([
      ["EUR", "not-checked"],
      ["USD", "verified"],
    ]);
  });
});
