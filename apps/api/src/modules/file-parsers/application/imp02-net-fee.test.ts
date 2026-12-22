import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * #2270 point 1 (Рішення власника (2026-12-22)): a fee must not come off an amount that is already net. An amount header
 * that says «net» means the fee is in the amount; balances that are in the file but could not be checked leave the basis
 * unknown. Synthetic rows only.
 */
const ARS: StatementOptions = { account: { currencies: ["ARS"], multiCurrency: false } };
const parse = (rows: readonly string[]) =>
  parseStatement(new TextEncoder().encode(rows.join("\n") + "\n"), {}, ARS);
const feeRows = (p: ReturnType<typeof parse>) => p.events.events.filter((e) => e.fee !== null);
const basis = (p: ReturnType<typeof parse>) => feeRows(p).map((e) => e.feeIncluded);
const flagged = (p: ReturnType<typeof parse>) => feeRows(p).map((e) => e.flags.includes("fee-basis-unknown"));
const chain = (p: ReturnType<typeof parse>) =>
  p.checks.controls.find((c) => c.kind === "balance-chain")!.status;

/** Two sales with a fee and a payout; the amounts are net (opening balance 10 000,00). */
const sales = (header: string, withBalance: boolean) => [
  `Date,Description,${header},Fee${withBalance ? ",Balance" : ""}`,
  `2026-05-14,Synthetic sale 1,1900.00,100.00${withBalance ? ",11900.00" : ""}`,
  `2026-05-15,Synthetic sale 2,3800.00,200.00${withBalance ? ",15700.00" : ""}`,
  `2026-05-19,Synthetic payout,-5000.00,0.00${withBalance ? ",10700.00" : ""}`,
];
/** A debit and credit pair without balances, a fee on each side. */
const pair = (credit: string, debit: string) => [
  `Date,Description,${credit},${debit},Fee`,
  "2026-05-14,Synthetic sale 1,1900.00,,100.00",
  "2026-05-19,Synthetic payout,,510.00,10.00",
];
const TOTAL = ",Total,700.00,300.00,";

/** The shape of the Mercado Pago report: a debit and credit pair of net columns, a fee, a balance and a total row. */
const mercadoPago = (credit: string, debit: string) => [
  `DATE,DESCRIPTION,${credit},${debit},MP_FEE_AMOUNT,BALANCE_AMOUNT`,
  "2026-05-14,Synthetic sale 1,1900.00,0.00,100.00,11900.00",
  "2026-05-15,Synthetic sale 2,3800.00,0.00,200.00,15700.00",
  "2026-05-19,Synthetic payout,0.00,5000.00,0.00,10700.00",
  "total,,5700.00,5000.00,300.00,",
];

describe("IMP-02@poc FR 5: an amount header that says «net» has the fee in it (#2270)", () => {
  it("IMP-02@poc AC11: without balances — the fee is in the amount, nothing is taken off", () => {
    const p = parse(sales("Net Amount", false));
    expect(basis(p)).toEqual([true, true]);
    expect(feeRows(p).map((e) => e.legs[0]!.amount)).toEqual(["1900.00", "3800.00"]);
  });

  it("IMP-02@poc AC11: a balance column and a total row — nothing is taken off", () => {
    const p = parse([...sales("Net Amount", true), TOTAL]);
    expect(chain(p)).toBe("not-checked");
    expect(basis(p).slice(0, 2)).toEqual([true, true]);
  });

  // Only the two sales are asserted: under these headers the role analysis reads the payout as a zero row (#2283),
  // so this does not cover the payouts of the Mercado Pago shape.
  it("IMP-02@poc AC11: the sales rows of «NET_CREDIT_AMOUNT» / «NET_DEBIT_AMOUNT» columns — no fee taken off; payouts not covered (#2283)", () => {
    const p = parse(mercadoPago("NET_CREDIT_AMOUNT", "NET_DEBIT_AMOUNT"));
    expect(
      feeRows(p)
        .slice(0, 2)
        .map((e) => e.legs[0]!.amount),
    ).toEqual(["1900.00", "3800.00"]);
    expect(basis(p).slice(0, 2)).toEqual([true, true]);
  });

  it.each([
    "Importe neto",
    "Netto Amount",
    "Nettobetrag",
    "NetAmount",
    "NET_AMOUNT",
    "Amount (net)",
    "Чиста сума",
    "NETAMOUNT",
    "netamount",
    "NETAmount",
    "Сума нетто",
    "Сума (чиста)",
  ])("IMP-02@poc FR 5: «%s» says net", (header) => {
    expect(basis(parse(sales(header, false)))).toEqual([true, true]);
  });

  it.each(["Amount", "Network Amount", "Internet Amount", "Magnet amount"])(
    "IMP-02@poc FR 5: «%s» does not say net — without balances the amount excludes the fee",
    (header) => {
      const p = parse(sales(header, false));
      expect(basis(p)).toEqual([false, false]);
      expect(flagged(p)).toEqual([false, false]);
    },
  );

  it.each([
    ["Net Credit", "Debit"],
    ["Credit", "Net Debit"],
  ])("IMP-02@poc FR 5: a pair «%s», «%s» — one side says net: the fee rows are flagged", (credit, debit) => {
    const p = parse(pair(credit, debit));
    expect(p.analysis.sign!.chosen.value).toBe("debit-credit");
    expect(flagged(p)).toEqual([true, true]);
    expect(basis(p)).toEqual([undefined, undefined]);
  });

  it("IMP-02@poc AC11: both sides of a debit and credit pair say net — nothing is taken off", () => {
    const p = parse(pair("Net Credit", "Net Debit"));
    expect(p.analysis.sign!.chosen.value).toBe("debit-credit");
    expect(basis(p)).toEqual([true, true]);
    expect(feeRows(p).map((e) => e.legs[0]!.amount)).toEqual(["1900.00", "-510.00"]);
  });

  it("IMP-02@poc FR 5: one row with its balance — a net header tells, an ordinary one is flagged", () => {
    const one = (header: string) => parse(sales(header, true).slice(0, 2));
    expect(basis(one("Net Amount"))).toEqual([true]);
    expect(flagged(one("Amount"))).toEqual([true]);
  });

  it("IMP-02@poc FR 5: balances that follow the amounts less the fee win over a net header", () => {
    const p = parse([
      "Date,Description,Net Amount,Fee,Balance",
      "2026-05-14,Synthetic sale 1,1900.00,100.00,11800.00",
      "2026-05-15,Synthetic sale 2,3800.00,200.00,15400.00",
      "2026-05-19,Synthetic payout,-5000.00,0.00,10400.00",
    ]);
    // The checks count the fees taken off, so they agree.
    expect(chain(p)).toBe("verified");
    expect(basis(p)).toEqual([false, false]);
  });

  it("IMP-02@poc FR 5: balances that agree with neither reading are never guessed from a net header", () => {
    const p = parse([
      "Date,Description,Net Amount,Fee,Balance",
      "2026-05-14,Synthetic sale 1,1900.00,100.00,11900.00",
      "2026-05-15,Synthetic sale 2,3800.00,200.00,99999.00",
    ]);
    expect(flagged(p)).toEqual([true, true]);
  });
});

describe("IMP-02@poc FR 5: balances that could not be checked leave the basis unknown (#2270)", () => {
  it("IMP-02@poc AC11: an ordinary amount header, a balance column and a total row — the fee rows are flagged", () => {
    const p = parse([...sales("Amount", true), TOTAL]);
    expect(chain(p)).toBe("not-checked");
    expect(flagged(p).slice(0, 2)).toEqual([true, true]);
    expect(basis(p).slice(0, 2)).toEqual([undefined, undefined]);
    // The payout's fee is zero: it is no fee row.
    expect(p.events.events[2]!.flags).toEqual([]);
  });

  it("IMP-02@poc FR 5: a report shaped like Mercado Pago under headers that do not say net is flagged", () => {
    const p = parse(mercadoPago("CREDIT_AMOUNT", "DEBIT_AMOUNT"));
    expect(flagged(p).slice(0, 2)).toEqual([true, true]);
  });

  it("IMP-02@poc FR 5: a declared closing balance alone is a balance that could not be checked", () => {
    const p = parse([...sales("Amount", false), "Closing balance,,10700.00,"]);
    expect(p.checks.bounds.closing).toBe("10700.00");
    expect(flagged(p).slice(0, 2)).toEqual([true, true]);
  });

  it("IMP-02@poc FR 5: a declared opening balance alone is a balance that could not be checked", () => {
    const p = parse(["Opening balance,,10000.00,", ...sales("Amount", false)]);
    expect(p.checks.bounds.opening).toBe("10000.00");
    expect(flagged(p)).toEqual([true, true]);
  });

  it("IMP-02@poc FR 5: an ordinary header and no balances stays «excluded» (2026-11-19)", () => {
    const p = parse(sales("Amount", false));
    expect(basis(p)).toEqual([false, false]);
    expect(flagged(p)).toEqual([false, false]);
  });
});
