import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { readFeeBasis } from "../domain/fees.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * #2270 point 1 (Рішення власника (2026-12-22)): a fee must not come off an amount that is already net. An amount header
 * that says «net» means the fee is in the amount; balances that are in the file but could not be checked leave the basis
 * unknown. #2310: a name written as one word that looks net never gets the default «excluded». Synthetic rows only.
 */
const ARS: StatementOptions = { account: { currencies: ["ARS"], multiCurrency: false } };
const parse = (rows: readonly string[], options: StatementOptions = ARS) =>
  parseStatement(new TextEncoder().encode(rows.join("\n") + "\n"), {}, options);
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

  it("IMP-02@poc AC11: «NET_CREDIT_AMOUNT» / «NET_DEBIT_AMOUNT» columns — no fee taken off, the payout is an outflow (#2283)", () => {
    const p = parse(mercadoPago("NET_CREDIT_AMOUNT", "NET_DEBIT_AMOUNT"));
    expect(p.events.events.map((e) => e.legs[0]?.amount)).toEqual(["1900.00", "3800.00", "-5000.00"]);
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
    "TOTALNETSALES",
    "TOTALNETPAID",
    "TOTALNETPAYOUT",
    "AMOUNTNETFEES",
    "SUBNETAMOUNT",
    "NETSALESNETWORK",
  ])("IMP-02@poc FR 5: «%s» may say net — the fee is never taken off in silence (#2375)", (header) => {
    const p = parse(sales(header, false));
    expect(basis(p)).not.toContain(false);
  });

  it.each([
    ["Subnetto", undefined],
    ["Netsales network", undefined],
    ["Planeta", false],
  ])("IMP-02@poc FR 5: «%s» reads as before (#2375)", (header, expected) => {
    expect(basis(parse(sales(header as string, false)))).toEqual([expected, expected]);
  });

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

  // #2283: the payout reads as an outflow, so the balances of this shape are checked and tell the basis.
  it("IMP-02@poc FR 5: a report shaped like Mercado Pago under headers that do not say net — the balances tell", () => {
    const p = parse(mercadoPago("CREDIT_AMOUNT", "DEBIT_AMOUNT"));
    expect(chain(p)).toBe("verified");
    expect(basis(p)).toEqual([true, true]);
    expect(flagged(p)).toEqual([false, false]);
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

const amounts = (p: ReturnType<typeof parse>) => feeRows(p).map((e) => e.legs[0]!.amount);
const PRINTED = ["1900.00", "3800.00"];

describe("IMP-02@poc FR 5: a net amount named in one word (#2310)", () => {
  it.each([
    "NETCREDITAMOUNT",
    "NETAMOUNTUAH",
    "IMPORTENETO",
    "MONTONETO",
    "importenetto",
    "AMOUNTNET",
    "NetCreditAmount",
    "netCreditAmountUah",
    "NETTOTALAMOUNT",
    "NETOIMPORTEARS",
    "NETTOMONTO",
    "NETVALOR",
    "NETTOMONTANT",
    "NETTOKWOTA",
    "NETOIMPORTO",
    "NETTOSUMME",
    "NETSUM",
    "NETOSUMA",
    "NETAMT",
    "NETTOBETRAGEUR",
    "NETDEBITAMOUNT",
    "NETVALUEUSD",
    "VALORNETOEUR",
    "Amount NETCREDITAMOUNT",
    "TOTALAMOUNTNET",
  ])("IMP-02@poc FR 5: «%s» without balances — the fee is not taken off a second time", (header) => {
    const p = parse(sales(header, false));
    expect(basis(p)).toEqual([true, true]);
    expect(amounts(p)).toEqual(PRINTED);
  });

  it.each([
    "NETSALESAMOUNT",
    "NETOPAGADO",
    "nettobetragx",
    "NETAMOUNTXQZ",
    "SALDONETO",
    "IMPORTEVENTANETTO",
    "NETSALESAMOUNT (ARS)",
    "NETSALESAMOUNT_UAH",
    "Netsales amount",
    "NETSalesAmount",
    "NetsalesAmount",
    "NETSALES_AMOUNT",
    "NETSALESAMOUNT (грн)",
    "Amount NETSALESAMOUNT",
    "SUMANETA",
    "IMPORTENETA",
    "VENTANETA",
    "Cantidad neta",
    "SOMMANETTA",
    "VALEURNETTE",
  ])("IMP-02@poc FR 5: «%s» may be net or not — without balances the fee rows are flagged", (header) => {
    const p = parse(sales(header, false));
    expect(flagged(p)).toEqual([true, true]);
    expect(basis(p)).toEqual([undefined, undefined]);
    expect(amounts(p)).toEqual(PRINTED);
  });

  it.each([
    "NetworkAmount",
    "NETWORKAMOUNT",
    "NETBANKINGAMOUNT",
    "NETFLIXAMOUNT",
    "NETHERLANDSAMOUNT",
    "NETTINGAMOUNT",
    "INTERNETAMOUNT",
    "MAGNETAMOUNT",
    "Network payment amount",
    "Internet payment amount",
    "Netflix payment amount",
    "Internet amount",
    "Planeta amount",
  ])("IMP-02@poc FR 5: «%s» is an ordinary header — the amount excludes the fee, as before", (header) => {
    const p = parse(sales(header, false));
    expect(basis(p)).toEqual([false, false]);
    expect(flagged(p)).toEqual([false, false]);
  });

  it.each([
    "TOTALNETAMOUNT",
    "TRANSACTIONNETAMOUNT",
    "GESAMTNETTOBETRAG",
    "SALDONETOUSD",
    "MONTONETODEBITO",
    "AMOUNTNETOFFEES",
    "SALESNET",
    "PAYOUTNETUSD",
  ])("IMP-02@poc FR 5: «%s» has the net inside the word — never a silent second fee", (header) => {
    const p = parse(sales(header, false));
    expect(flagged(p)).toEqual([true, true]);
    expect(basis(p)).toEqual([undefined, undefined]);
    expect(amounts(p)).toEqual(PRINTED);
  });

  it.each([
    "INTERNETORDERAMOUNT",
    "INTERNETAMOUNTUSD",
    "ETHERNETAMOUNT",
    "CABINETAMOUNT",
    "PLANETAMOUNT",
    "Internet",
    "Netzentgelt",
    "NETELLERAMOUNT",
  ])("IMP-02@poc FR 5: «%s» only holds the letters «net» — no flag, as before", (header) => {
    const p = parse(sales(header, false));
    expect(basis(p)).toEqual([false, false]);
    expect(flagged(p)).toEqual([false, false]);
  });

  it.each(["SALDONETAEUR", "SUBNETTO", "NETWORKNETAMOUNT", "NETZNETTOBETRAG"])(
    "IMP-02@poc FR 5: «%s» looks net behind a currency code, an ordinary word or another word — flagged",
    (header) => {
      expect(flagged(parse(sales(header, false)))).toEqual([true, true]);
    },
  );

  it.each([
    "MAGNETO",
    "MAGNETOUSD",
    "KABINET",
    "Moneta",
    "MONETAUSD",
    "PLANETAUSD",
    "INTRANET",
    "EXTRANET",
    "SUBNET",
    "Nettoyage",
    "Netzbetrag",
  ])("IMP-02@poc FR 5: «%s» is an ordinary word — no flag", (header) => {
    const p = parse(sales(`${header} Amount`, false));
    expect(basis(p)).toEqual([false, false]);
    expect(flagged(p)).toEqual([false, false]);
  });

  it("IMP-02@poc FR 5: balances come first over an unclear name, either way", () => {
    expect(basis(parse(sales("NETSALESAMOUNT", true)))).toEqual([true, true]);
    const p = parse([
      "Date,Description,NETSALESAMOUNT,Fee,Balance",
      "2026-05-14,Synthetic sale 1,1900.00,100.00,11800.00",
      "2026-05-15,Synthetic sale 2,3800.00,200.00,15400.00",
    ]);
    expect(basis(p)).toEqual([false, false]);
  });

  // The role analysis reads no debit and credit pair from names written as one word: the pair is read under ordinary
  // names, and the two names are then put on its columns.
  const named = (credit: string, debit: string) => {
    const p = parse(pair("Credit", "Debit"));
    expect(p.analysis.sign!.chosen.value).toBe("debit-credit");
    const headers: Record<string, string> = { credit, debit };
    const columns = p.analysis.columns.map((c) => ({
      ...c,
      header: headers[c.role.chosen.value] ?? c.header,
    }));
    // The file declares no figures: no balances at all.
    const none = { opening: null, closing: null, debitTotal: null, creditTotal: null, operations: null };
    const figures = { ...none, period: null, currency: null, rows: [] };
    return readFeeBasis(p.events, figures, { columns, sign: p.analysis.sign });
  };

  it("IMP-02@poc AC11: a pair of one-word net names — the fee is in the amount", () => {
    expect(named("NETCREDITAMOUNT", "NETDEBITAMOUNT")).toEqual({ basis: "included", by: "header" });
  });

  it.each([
    ["NETCREDITAMOUNT", "Debit"],
    ["Credit", "NETDEBITAMOUNT"],
    ["NETSALESCREDIT", "NETSALESDEBIT"],
    ["Net Credit", "NETSALESDEBIT"],
    ["NETSALESCREDIT", "Debit"],
    ["Credit", "NETSALESDEBIT"],
  ])("IMP-02@poc FR 5: a pair «%s», «%s» — the header does not tell", (credit, debit) => {
    expect(named(credit, debit)).toEqual({ basis: null, by: "header" });
  });
});

describe("IMP-02@poc FR 5: guards of the fee basis (security review of #2282, #2310)", () => {
  it("IMP-02@poc FR 5: «NetCreditAmount» in camelCase says net", () => {
    expect(basis(parse(sales("NetCreditAmount", false)))).toEqual([true, true]);
  });

  it("IMP-02@poc FR 5: a break elsewhere, the fee rows' links hold only with the fee taken off — taken off", () => {
    const p = parse([
      "Date,Description,Amount,Fee,Balance",
      "2026-05-14,Synthetic sale 1,1000.00,0.00,11000.00",
      "2026-05-15,Synthetic sale 2,2000.00,100.00,12900.00",
      "2026-05-16,Synthetic sale 3,500.00,0.00,99999.00",
    ]);
    expect(basis(p)).toEqual([false]);
  });

  it("IMP-02@poc FR 5: a real break in the fee row's currency is not settled by a net header because another currency verifies", () => {
    const p = parse(
      [
        "Date,Description,Net Amount,Currency,Fee,Balance",
        "2026-05-14,Synthetic A,10.00,EUR,0.00,110.00",
        "2026-05-15,Synthetic B,20.00,EUR,0.00,130.00",
        "2026-05-14,Synthetic C,1900.00,ARS,0.00,11900.00",
        "2026-05-15,Synthetic D,3800.00,ARS,200.00,99999.00",
      ],
      { account: { currencies: ["EUR", "ARS"], multiCurrency: true } },
    );
    expect(p.checks.flags.some((f) => f.code === "checksum-mismatch")).toBe(true);
    expect(flagged(p)).toEqual([true]);
  });
});
