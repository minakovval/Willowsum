import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-01@PoC FR 5 (part of #2293): a header printed again inside the table holds no values of a column. Invented rows. */
const read = (...lines: string[]) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { account: { currencies: ["EUR"], multiCurrency: false } },
  );

describe("IMP-01@PoC FR 5: a repeated header is no value of a column (#2293)", () => {
  // A repeated header is a row of the table, but its words are no values of a column (`repeatsHeader`).
  const SHOP = "SAMPLE SHOP;-10.00";
  const CAFE = "SAMPLE CAFE;-5.50";
  const OUT = ["-10.00 EUR", "-5.50 EUR"];
  it.each([
    ["no mark at all", "Date;Description;Amount", [SHOP, CAFE], OUT],
    [
      "a sign column",
      "Date;Description;Amount;D/C",
      ["SHOP;10.00;D", "PAY;5.50;C"],
      ["-10.00 EUR", "5.50 EUR"],
    ],
    [
      "a currency column",
      "Date;Description;Amount;Currency",
      [`${SHOP};USD`, `${CAFE};USD`],
      ["-10.00 USD", "-5.50 USD"],
    ],
    ["a status column", "Date;Description;Amount;Status", [`${SHOP};Pending`, `${CAFE};Booked`], OUT],
    [
      "a type column",
      "Date;Type;Description;Amount",
      ["Debit;SHOP;10.00", "Credit;PAY;5.50"],
      ["-10.00 EUR", "5.50 EUR"],
    ],
    [
      "a merchant code",
      "Date;Description;MCC;Commission;Amount",
      ["SHOP;5411;0.00;-10.00", "CAFE;5812;0.00;-5.50"],
      OUT,
    ],
    [
      "debit and credit",
      "Date;Description;Debit;Credit",
      ["SHOP;10.00;", "PAY;;5.50"],
      ["-10.00 EUR", "5.50 EUR"],
    ],
    [
      "a thousands point",
      "Date;Description;Amount",
      ["SHOP;-1.000", "CAFE;-5,50"],
      ["-1000 EUR", "-5.50 EUR"],
    ],
  ])(
    "IMP-01@PoC FR 5: a small table under a repeated header is read as alone: %s",
    (_, header, cells, expected) => {
      const rows = cells.map((c, i) => `1${4 + i}.11.2026;${c}`);
      const out = read(header, rows[0]!, "", header, ...rows);
      const second = out.events.events.filter((e) => e.row === 5 || e.row === 6);
      expect(second.map((e) => `${e.legs[0]?.amount} ${e.legs[0]?.currency}`)).toEqual(expected);
      // The repeated header stays a row of the table, as no operation.
      expect(out.events.events.find((e) => e.row === 4)?.legs).toEqual([]);
    },
  );

  it("IMP-01@PoC FR 5: a repeated header opens no account of its own", () => {
    const out = read(
      "Date;Description;Amount;Account",
      "13.11.2026;SAMPLE BAR;-3.00;Main",
      "",
      "Date;Description;Amount;Account",
      "14.11.2026;SAMPLE SHOP;-10.00;Main",
      "15.11.2026;SAMPLE CAFE;-5.50;Main",
      "16.11.2026;SAMPLE BAR;-2.50;Spare",
      "17.11.2026;SAMPLE BAR;-2.50;Spare",
    );
    expect(out.checks.accounts?.accounts.map((a) => a.name)).toEqual(["Main", "Spare"]);
  });

  it("IMP-01@PoC FR 5: a repeated header is no currency of the card — an empty card amount is not the operation's", () => {
    const header = "Date;Description;Card amount;Card currency;Operation amount;Operation currency";
    const out = parseStatement(
      new TextEncoder().encode(
        [
          header,
          "13.11.2026;SAMPLE BAR;-3.00;EUR;-3.00;EUR",
          header,
          "14.11.2026;SAMPLE SHOP;-5.50;EUR;-5.50;EUR",
          "15.11.2026;SAMPLE CAFE;;;-7.00;USD",
          "16.11.2026;SAMPLE PAY;20.00;EUR;20.00;EUR",
        ].join("\n") + "\n",
      ),
      {},
      { account: { currencies: ["USD"], multiCurrency: false } },
    );
    expect(out.analysis.table.headerRow).toBe(1);
    const row = out.events.events.find((e) => e.row === 5)!;
    expect([row.legs, row.currency, row.currencyOfOperation]).toEqual([[], "EUR", undefined]);
    expect(row.flags).toContain("amount-unreadable");
  });

  it("IMP-01@PoC FR 5: a repeated header is no second currency of the column — an empty cell takes the column's one", () => {
    const header = "Date;Description;Amount;Currency";
    const out = read(
      header,
      "13.11.2026;SAMPLE BAR;-3.00;EUR",
      header,
      "14.11.2026;SAMPLE SHOP;-10.00;EUR",
      "15.11.2026;SAMPLE CAFE;-5.50;",
    );
    const row = out.events.events.find((e) => e.row === 5)!;
    expect([row.legs, row.currencyAbsent]).toEqual([[{ amount: "-5.50", currency: "EUR" }], undefined]);
  });

  it("IMP-01@PoC FR 5: compact dates are read under a header printed twice", () => {
    const header = "Date;Description;Amount";
    const out = read(header, "20261113;SAMPLE BAR;-3.00", header, "20261114;SAMPLE SHOP;-10.00");
    expect(out.events.events.map((e) => e.date)).toEqual(["2026-11-13", null, "2026-11-14"]);
  });

  it("IMP-01@PoC FR 5: accounts in columns stay accounts under a header printed twice", () => {
    const header = "Date;Description;Cash;Bank";
    const rows = [
      "13.11.2026;SAMPLE BAR;-3.00;",
      "14.11.2026;SAMPLE SHOP;;-10.00",
      "15.11.2026;SAMPLE CAFE;-5.50;",
      "16.11.2026;SAMPLE PAY;;20.00",
    ];
    const told = (out: ReturnType<typeof read>) =>
      out.events.events.map((e) => [e.date, e.legs, e.account, e.flags]);
    const twice = read(header, rows[0]!, rows[1]!, header, rows[2]!, rows[3]!);
    expect(twice.checks.accounts?.accounts.map((a) => a.name)).toEqual(["Cash", "Bank"]);
    expect(told(twice)).toEqual(told(read(header, ...rows)));
  });

  it.each([
    [
      "another currency",
      ["Date;Description;Amount (EUR)", "13.11.2026;SAMPLE BAR;-3.00"],
      ["Date;Description;Amount (USD)", "14.11.2026;SAMPLE SHOP;-10.00"],
    ],
    [
      "debit and credit swapped",
      ["Date;Description;Debit;Credit", "13.11.2026;SAMPLE BAR;3.00;", "13.11.2026;SAMPLE PAY;;8.00"],
      ["Date;Description;Credit;Debit", "14.11.2026;SAMPLE PAY;10.00;", "14.11.2026;SAMPLE CAFE;;5.50"],
    ],
  ])(
    "IMP-01@PoC FR 5: a header with another title is no repeated one, its rows are not read silently: %s",
    (_, first, second) => {
      const out = read(...first, ...second);
      const below = out.events.events.filter((e) => e.row > first.length + 1);
      expect(below.length).toBe(second.length - 1);
      for (const e of below) {
        expect(e.legs).toEqual([]);
        expect(e.flags).toContain("amount-unreadable");
      }
    },
  );

  it("IMP-01@PoC FR 5: a history file offers its date and amount columns under a header printed twice", () => {
    const header = "Date;Description;Amount;Category";
    const out = parseHistory(
      new TextEncoder().encode([header, "20261113;SAMPLE BAR;-3.00;Food", header, header].join("\n") + "\n"),
    );
    expect(out.dateSource?.chosen).toEqual([1]);
    expect(out.amountColumn?.chosen).toBe(3);
  });
});
