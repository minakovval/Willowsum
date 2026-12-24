import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-02@PoC FR 3, FR 9, FR 10 (#2410): a currency in the amount column's name, written in other ways or beside a
 * purchase's columns, never yields to the row's currency in silence. Every name, amount and date is invented.
 */
const parse = (lines: readonly string[], currencies: readonly string[] = ["CAD"]) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    {
      account: { currencies: [...currencies], multiCurrency: currencies.length > 1 },
      today: "2026-12-22",
    },
  );
const money = (p: ReturnType<typeof parse>) => p.events.events.map((e) => [e.legs[0]?.amount, e.currency]);
const simple = (header: string, code = "CAD", cells = ["-6.16", "-7.20", "12.00"]) =>
  parse(
    [
      `Date,Description,${header},Currency`,
      ...cells.map((c, i) => `2026-10-0${i + 5},shop ${i},${c},${code}`),
    ],
    [code],
  );
const asked = (p: ReturnType<typeof parse>) => {
  for (const e of p.events.events) {
    expect(e.currency).toBeNull();
    expect(e.flags).toContain("currency-ambiguous");
    expect(e.currencyAbsent).toBe(true);
  }
};

describe("IMP-02@PoC FR 10: a currency the amount's name writes against the rows' currency is asked about", () => {
  it.each([
    "Amount ($)",
    "Сума (грн)",
    "Сума в гривнях",
    "Amount_USD",
    "AMOUNT USD",
    "Amount USD equiv",
    "Amount(in Rs)",
  ])("IMP-02@PoC FR 10: «%s» beside rows in EUR", (header) => {
    asked(simple(header, "EUR"));
  });

  it.each(["Сума (грн)", "Сума в гривнях", "Amount_USD", "AMOUNT USD", "Amount USD equiv"])(
    "IMP-02@PoC FR 10: «%s» beside rows in CAD",
    (header) => {
      asked(simple(header));
    },
  );

  it.each([
    ["Amount ($)", "CAD"],
    ["Amount ($)", "USD"],
    ["Amount (kr)", "NOK"],
    ["Amount (¥)", "JPY"],
    ["Amount(in Rs)", "INR"],
    ["Amount_USD", "USD"],
    ["AMOUNT USD", "USD"],
    ["Сума в гривнях", "UAH"],
  ])("IMP-02@PoC FR 9: «%s» and rows in %s agree — no question", (header, code) => {
    const p = simple(header, code, ["-6", "-7", "12"]);
    expect(money(p)).toEqual([
      ["-6", code],
      ["-7", code],
      ["12", code],
    ]);
    for (const e of p.events.events) expect(e.flags).not.toContain("currency-ambiguous");
  });

  it.each(["Amount ALL", "Amount TOP", "AMOUNT ALL"])(
    "IMP-02@PoC FR 9: «%s» is a word, no currency — the rows keep their own",
    (header) => {
      expect(money(simple(header))).toEqual([
        ["-6.16", "CAD"],
        ["-7.20", "CAD"],
        ["12.00", "CAD"],
      ]);
    },
  );

  it("IMP-02@PoC FR 9: KWD under a name that says KWD keeps its three decimals", () => {
    expect(money(simple("Amount_KWD", "KWD", ["-1006.160", "-2007.205", "1000.000"]))).toEqual([
      ["-1006.160", "KWD"],
      ["-2007.205", "KWD"],
      ["1000.000", "KWD"],
    ]);
  });

  it("IMP-02@PoC FR 9: JPY under «Amount (¥)» keeps whole yen, and a card's own currency column asks nothing", () => {
    expect(money(simple("Amount (¥)", "JPY", ["-600", "-1200", "900"]))).toEqual([
      ["-600", "JPY"],
      ["-1200", "JPY"],
      ["900", "JPY"],
    ]);
    expect(money(simple("Card Amount (CAD)"))).toEqual([
      ["-6.16", "CAD"],
      ["-7.20", "CAD"],
      ["12.00", "CAD"],
    ]);
  });

  it("IMP-02@PoC FR 9: of amounts in two currencies, the one read is checked against its own name", () => {
    const p = parse(
      [
        "Date,Description,Amount (CAD),Amount (USD),Currency",
        "2026-10-05,shop a,-6.16,-4.50,CAD",
        "2026-10-06,shop b,-7.20,-5.26,CAD",
      ],
      ["CAD"],
    );
    expect(money(p)).toEqual([
      ["-6.16", "CAD"],
      ["-7.20", "CAD"],
    ]);
  });

  it("IMP-02@PoC FR 9: a name with a currency and no currency column takes an agreeing account only (#2462)", () => {
    const rows = ["Date,Description,Amount_USD", "2026-10-05,shop,-6.16", "2026-10-06,shop,-7.00"];
    expect(money(parse(rows, ["USD"]))).toEqual([
      ["-6.16", "USD"],
      ["-7.00", "USD"],
    ]);
    const p = parse(rows);
    expect(money(p)).toEqual([
      ["-6.16", null],
      ["-7.00", null],
    ]);
    for (const e of p.events.events) expect(e.flags).toContain("currency-missing");
  });

  it("IMP-02@PoC FR 9: the sides of a pair are checked by their own names; a zero side asks nothing extra", () => {
    const pair = (code: string) =>
      parse(
        [
          "Date,Description,Debit (USD),Credit (USD),Currency",
          `2026-10-05,shop,6.16,0.00,${code}`,
          `2026-10-06,shop,0.00,50.00,${code}`,
        ],
        [code],
      );
    expect(money(pair("USD"))).toEqual([
      ["-6.16", "USD"],
      ["50.00", "USD"],
    ]);
    asked(pair("CAD"));
  });

  it.each(["Amount (USD)", "Amount_USD", "Amount ($)"])(
    "IMP-02@PoC FR 3: «%s» beside the purchase's columns is checked against the account's currency column",
    (header) => {
      const currency = header === "Amount ($)" ? "EUR" : "CAD";
      const p = parse(
        [
          `Date,Description,Original amount,Original currency,Currency,${header}`,
          `2026-10-05,shop,-8.34,GBP,${currency},-6.16`,
          `2026-10-06,shop,-9.00,GBP,${currency},-6.90`,
          `2026-10-07,shop,-3.00,GBP,${currency},-2.20`,
        ],
        [currency],
      );
      asked(p);
      expect(p.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-6.16", "-6.90", "-2.20"]);
    },
  );

  it("IMP-02@PoC FR 3: «Amount ($)» beside the purchase's columns of a CAD card asks nothing", () => {
    const p = parse([
      "Date,Description,Original amount,Original currency,Currency,Amount ($)",
      "2026-10-05,shop,-8.34,GBP,CAD,-6.16",
      "2026-10-06,shop,-9.00,GBP,CAD,-6.90",
    ]);
    expect(money(p)).toEqual([
      ["-6.16", "CAD"],
      ["-6.90", "CAD"],
    ]);
  });
});

describe("IMP-02@PoC FR 10: sums in rupees under «Amount(in Rs)» beside a column of zeros (#2410)", () => {
  it.each([["USD", "INR"], ["USD"], ["INR"]])(
    "IMP-02@PoC FR 10: rows in USD, account %s %s — the rupee sum or a marked row, never a silent 0 USD",
    (...currencies) => {
      const p = parse(
        [
          "Date,Description,Intl.Amount,Currency,Amount(in Rs)",
          "2026-10-05,shop a,0.00,USD,120.00",
          "2026-10-06,shop b,0.00,USD,75.50",
          "2026-10-07,shop c,0.00,USD,310.00",
        ],
        currencies,
      );
      expect(p.events.events.map((e) => e.legs[0]?.amount)).toEqual(["120.00", "75.50", "310.00"]);
      for (const e of p.events.events)
        expect(e.flags.some((f) => f === "currency-ambiguous" || f === "currency-not-in-account")).toBe(true);
    },
  );
});

describe("IMP-02@PoC FR 9: «Debit»/«Credit» beside «Transaction Currency» keep the printed currency (#2435)", () => {
  const rows = (headers: string, extra = "") =>
    parse(
      [
        `Date,Description,${headers}`,
        `2026-04-01,row 1,210.00,0.00,EUR${extra}`,
        `2026-04-02,row 2,0.00,50.00,USD${extra}`,
      ],
      ["UAH"],
    );
  it.each(["Debit,Credit,Transaction Currency", "Transaction Debit,Transaction Credit,Transaction Currency"])(
    "IMP-02@PoC FR 9: «%s» — the printed currency, never silently the account's",
    (headers) => {
      const p = rows(headers);
      expect(money(p)).toEqual([
        ["-210.00", "EUR"],
        ["50.00", "USD"],
      ]);
    },
  );

  it("IMP-02@PoC FR 9: beside an account currency column that one stays the rows' currency", () => {
    const p = rows("Debit,Credit,Transaction Currency,Account Currency", ",UAH");
    expect(money(p)).toEqual([
      ["-210.00", "UAH"],
      ["50.00", "UAH"],
    ]);
  });
});
