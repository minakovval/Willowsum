import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * The amount written is the one charged, in the currency of the account (owner, 2026-12-22, 10:13 and 10:41 UTC):
 * never the purchase's currency, never a converted sum. #2341, #2336. Every name, amount and date is invented.
 */
const parse = (lines: readonly string[]) => parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"));
const view = (p: ReturnType<typeof parse>) =>
  p.events.events.map((e) => [
    e.legs[0]?.amount ?? null,
    e.currency,
    e.original?.amount ?? null,
    e.original?.currency ?? null,
  ]);
const money = (p: ReturnType<typeof parse>) => p.events.events.map((e) => [e.legs[0]?.amount, e.currency]);
const roles = (p: ReturnType<typeof parse>) => p.analysis.columns.map((c) => c.role.chosen.value);

const cardRows = [
  "2026-10-05,TOPUP,Invoice 118,EUR,2400.00,EUR,2400.00",
  "2026-10-06,CARD_PAYMENT,Northwind Hosting,USD,59.00,EUR,-54.28",
  "2026-10-07,CARD_PAYMENT,Cafe Tilleul,EUR,18.40,EUR,-18.40",
  "2026-10-08,CARD_PAYMENT,Fenwick Tools,GBP,72.50,EUR,-83.38",
  "2026-10-09,CARD_PAYMENT,Northwind Hosting,USD,9.00,EUR,-8.28",
];
const charged = [
  ["2400.00", "EUR", "2400.00", "EUR"],
  ["-54.28", "EUR", "59.00", "USD"],
  ["-18.40", "EUR", "18.40", "EUR"],
  ["-83.38", "EUR", "72.50", "GBP"],
  ["-8.28", "EUR", "9.00", "USD"],
];

describe("IMP-02@PoC FR 3, IMP-06@PoC FR 1: the charged amount in the account's currency, the purchase beside it (#2341)", () => {
  it.each([
    ["Orig currency,Orig amount", "Payment currency"],
    ["Orig currency,Orig amount", "Account currency"],
    ["Orig currency,Orig amount", "Currency"],
    ["Original currency,Original amount", "Payment currency"],
  ])("IMP-02@PoC FR 3: %s with «%s»", (purchase, account) => {
    const p = parse([`Date completed (UTC),Type,Description,${purchase},${account},Amount`, ...cardRows]);
    expect(view(p)).toEqual(charged);
  });

  it("IMP-02@PoC FR 3: a full card export with a fee and a balance", () => {
    const p = parse([
      "Date completed (UTC),Type,Description,Orig currency,Orig amount,Payment currency,Amount,Fee,Balance",
      ...cardRows.map(
        (r, i) =>
          `${r},${["0.00,2400.00", "-0.22,2345.50", "0.00,2327.10", "-0.33,2243.39", "-0.03,2235.08"][i]}`,
      ),
    ]);
    expect(view(p)).toEqual(charged);
  });

  it.each([
    ["Importe en origen,Divisa origen", "Moneda de la cuenta"],
    ["Importe origen,Moneda origen", "Divisa de la cuenta"],
  ])("IMP-02@PoC FR 3: the charge in a debit and a credit column (%s; %s)", (purchase, account) => {
    const p = parse([
      `Fecha,Concepto,${purchase},Cargo,Abono,${account}`,
      '05/10/2026,Nomina ejemplo,"18,000.00",MXN,,"18,000.00",MXN',
      '14/10/2026,Hotel Tilleul,155.50,EUR,"3,290.00",,MXN',
      "17/10/2026,Fonda Girasoles,392.00,MXN,392.00,,MXN",
      "21/10/2026,Padaria Ipe,205.60,BRL,683.00,,MXN",
    ]);
    expect(view(p)).toEqual([
      ["18000.00", "MXN", "18000.00", "MXN"],
      ["-3290.00", "MXN", "155.50", "EUR"],
      ["-392.00", "MXN", "392.00", "MXN"],
      ["-683.00", "MXN", "205.60", "BRL"],
    ]);
  });

  it.each([
    ["Kwota transakcji;Waluta transakcji", "Kwota na rachunku"],
    ["Kwota operacji;Waluta operacji", "Kwota w walucie rachunku"],
    ["Kwota transakcji;Waluta transakcji", "Importe en la cuenta"],
  ])(
    "IMP-02@main-flows FR 1: several accounts, each row in its own account's currency (%s; %s)",
    (purchase, account) => {
      const p = parse([
        `Data operacji;Rachunek;Opis operacji;${purchase};${account};Waluta rachunku;Saldo po operacji`,
        "14.09.2026;PL00 0001;Piekarnia Pod Lipa;-375,30;PLN;-375,30;PLN;7824,70",
        "15.09.2026;PL00 0002;Quillbyte Cloud;-44,80;USD;-39,10;EUR;1860,90",
        "17.09.2026;PL00 0003;Quillbyte Cloud;-20,70;USD;-20,70;USD;1379,30",
        "22.09.2026;PL00 0001;Hotel Tilleul;-20,00;EUR;-85,40;PLN;7739,30",
        "24.09.2026;PL00 0002;Fenwick Tools;-30,00;GBP;-34,60;EUR;1826,30",
      ]);
      expect(view(p)).toEqual([
        ["-375.30", "PLN", "-375.30", "PLN"],
        ["-39.10", "EUR", "-44.80", "USD"],
        ["-20.70", "USD", "-20.70", "USD"],
        ["-85.40", "PLN", "-20.00", "EUR"],
        ["-34.60", "EUR", "-30.00", "GBP"],
      ]);
    },
  );

  it("IMP-02@PoC FR 3: a lone purchase-named column stays the amount", () => {
    const p = parse([
      "Data operacji;Opis operacji;Kwota transakcji;Waluta transakcji",
      "14.09.2026;Piekarnia;-375,30;PLN",
      "15.09.2026;Kiosk;-4,80;PLN",
    ]);
    expect(money(p)).toEqual([
      ["-375.30", "PLN"],
      ["-4.80", "PLN"],
    ]);
  });
});

const spent = [
  ["2026-10-05,Shop A", "-8.34", "CAD", "-6.16"],
  ["2026-10-06,Shop B", "-80.01", "MXN", "-4.41"],
  ["2026-10-07,Shop C", "-9.35", "CAD", "-6.91"],
  ["2026-10-08,Shop D", "-15.60", "USD", "-15.60"],
] as const;
const two = (paid: string, converted: string, rows: ReadonlyArray<readonly string[]> = spent) =>
  parse([`Date,Description,${paid},Currency,${converted}`, ...rows.map((r) => r.join(","))]);
const paidMoney = [
  ["-8.34", "CAD"],
  ["-80.01", "MXN"],
  ["-9.35", "CAD"],
  ["-15.60", "USD"],
];

describe("IMP-02@PoC FR 3, IMP-06@PoC FR 1: a converted sum is never the amount (#2336)", () => {
  it.each([
    ["Amount Paid", "Amount (USD)"],
    ["Amount Paid", "USD Amount"],
    ["Paid", "Amount (USD)"],
    ["Local Amount", "Amount (USD)"],
    ["Amount", "Amount (USD)"],
    ["Amount Paid", "Amount in USD"],
    ["Zeta", "Amount (USD)"],
  ])("IMP-02@PoC FR 3: «%s» beside «%s» writes the paid amount", (paid, converted) => {
    const p = two(paid, converted);
    expect(money(p)).toEqual(paidMoney);
    // Where the converted column was the one first chosen it becomes ignored, never a balance.
    if (paid !== "Amount" && converted !== "Amount in USD") expect(roles(p)[4]).toBe("ignore");
  });

  it("IMP-02@PoC FR 3: an exchange rate between them changes nothing", () => {
    const p = parse([
      "Date,Description,Amount Paid,Currency,Exchange Rate,Amount (USD)",
      "2026-10-05,Shop A,-8.34,CAD,0.73908,-6.16",
      "2026-10-06,Shop B,-80.01,MXN,0.055081,-4.41",
      "2026-10-07,Shop C,-9.35,CAD,0.739,-6.91",
      "2026-10-08,Shop D,-15.60,USD,1,-15.60",
    ]);
    expect(money(p)).toEqual(paidMoney);
  });

  it("IMP-02@PoC FR 3: no row in the converted currency — the header says it is what was paid", () => {
    expect(money(two("Total Paid", "Amount (USD)", spent.slice(0, 3)))).toEqual(paidMoney.slice(0, 3));
  });

  it("IMP-02@PoC FR 3: «Original Amount» beside the converted one stays the purchase pair", () => {
    expect(view(two("Original Amount", "Amount (USD)"))[0]).toEqual(["-6.16", "USD", "-8.34", "CAD"]);
  });
});

describe("IMP-02@PoC FR 3, FR 10: a sum of a column that names one currency is never written silently in another", () => {
  const asked = (p: ReturnType<typeof parse>, row: number, pair: readonly string[]) => {
    const e = p.events.events[row]!;
    expect(e.currency).toBeNull();
    expect(e.flags).toContain("currency-ambiguous");
    expect(e.currencyMark?.candidates).toEqual(pair);
  };

  it.each([
    ["the second column is a balance", two("Balance", "Amount (USD)")],
    [
      "the amounts differ where the currency is the converted one",
      two("Amount Paid", "Amount (USD)", [
        ...spent.slice(0, 3),
        ["2026-10-08,Shop D", "-15.60", "USD", "-15.50"],
      ]),
    ],
    [
      "no row in the converted currency and a name that says nothing",
      two("Zeta", "Amount (USD)", spent.slice(0, 3)),
    ],
    [
      "two columns could be the paid amount",
      parse([
        "Date,Description,Amount Paid,Total,Currency,Amount (USD)",
        "2026-10-05,Shop A,-8.34,-8.34,CAD,-6.16",
        "2026-10-06,Shop B,-80.01,-80.01,MXN,-4.41",
      ]),
    ],
    [
      "the paid amounts lost their minus",
      two("Amount Paid", "Amount (USD)", [
        ["2026-10-05,Shop A", "8.34", "CAD", "-6.16"],
        ["2026-10-06,Shop B", "80.01", "MXN", "-4.41"],
        ["2026-10-07,Refund C", "9.35", "CAD", "6.91"],
        ["2026-10-08,Shop D", "15.60", "USD", "-15.60"],
      ]),
    ],
    [
      "the paid column is empty where the converted one is not",
      two("Local Amount", "Amount (USD)", [...spent.slice(0, 3), ["2026-10-08,Shop D", "", "USD", "-15.60"]]),
    ],
    ["a tax", two("Tax Amount", "Amount (USD)", spent.slice(0, 3))],
    ["a tip", two("Tip amount", "Amount (USD)", spent.slice(0, 3))],
    ["a discount", two("Discount amount", "Amount (USD)", spent.slice(0, 3))],
    ["a running total", two("Running total", "Amount (USD)", spent.slice(0, 3))],
    [
      "a zero row proves nothing",
      two("Tax", "Amount (USD)", [...spent.slice(0, 3), ["2026-10-08,Shop D", "0.00", "USD", "0.00"]]),
    ],
    [
      "only the converted column",
      parse([
        "Date,Description,Currency,Amount (USD)",
        "2026-10-05,Shop A,CAD,-6.16",
        "2026-10-06,Shop B,MXN,-4.41",
      ]),
    ],
  ])("IMP-02@PoC FR 10: %s — the currency is asked", (_name, p) => {
    asked(p, 0, ["USD", "CAD"]);
    asked(p, 1, ["USD", "MXN"]);
  });

  it.each([
    ["8.34", "80.01", "15.60"],
    ["-8.34", "-80.01", ""],
  ])("IMP-02@PoC FR 10: a row main reads right keeps its sum and sign (%s, %s, «%s»)", (a, b, own) => {
    const p = two("Amount Paid", "Amount (USD)", [
      ["2026-10-05,Shop A", a, "CAD", "-6.16"],
      ["2026-10-06,Shop B", b, "MXN", "-4.41"],
      ["2026-10-08,Shop D", own, "USD", "-15.60"],
    ]);
    expect(money(p)[2]).toEqual(["-15.60", "USD"]);
  });

  it("IMP-02@PoC FR 10: a row in the header's currency has no mark", () => {
    const e = two("Balance", "Amount (USD)").events.events[3]!;
    expect([e.currency, e.flags]).toEqual(["USD", []]);
  });

  it("IMP-02@PoC FR 10: a debit and a credit column that name a currency ask too", () => {
    const p = parse([
      "Date,Description,Debit (EUR),Credit (EUR),Currency",
      "2026-10-05,Shop A,8.34,,CAD",
      "2026-10-06,Salary,,100.00,EUR",
    ]);
    asked(p, 0, ["EUR", "CAD"]);
    expect([p.events.events[1]!.currency, p.events.events[1]!.flags]).toEqual(["EUR", []]);
  });

  it("IMP-02@PoC FR 10: a currency printed with the amount is the row's own", () => {
    const p = parse([
      "Date,Description,Amount (EUR),Currency",
      "2026-10-05,Shop A,-8.34 CAD,CAD",
      "2026-10-06,Shop B,-5.00 CAD,CAD",
    ]);
    expect(money(p)).toEqual([
      ["-8.34", "CAD"],
      ["-5.00", "CAD"],
    ]);
  });
});

describe("BUD-21@PoC: the words of a charge and a purchase change nothing in a history file", () => {
  it.each([
    "Orig amount,Orig currency,Amount,Payment currency",
    "Importe origen,Divisa origen,Importe en la cuenta,Divisa de la cuenta",
    "Kwota transakcji,Waluta transakcji,Kwota na rachunku,Waluta rachunku",
  ])("BUD-21@PoC FR 28: %s — an amount keeps its own currency", (names) => {
    const bytes = new TextEncoder().encode(
      [
        `Date,Category,Account,${names}`,
        "2026-10-05,Food,Card,-8.34,CAD,-6.16,USD",
        "2026-10-06,Food,Card,-80.01,MXN,-4.41,USD",
      ].join("\n"),
    );
    const money = (p: ReturnType<typeof parseHistory>) => p.rows.map((r) => [r.amount, r.currency]);
    expect(money(parseHistory(bytes))).toEqual([
      ["-6.16", "USD"],
      ["-4.41", "USD"],
    ]);
    expect(money(parseHistory(bytes, {}, { amountColumn: 4 }))).toEqual([
      ["-8.34", "CAD"],
      ["-80.01", "MXN"],
    ]);
  });
});
