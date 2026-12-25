import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-08@main-flows FR 8 (#2558): a row without a currency is never silently lent a foreign one. SYNTHETIC rows.
 */
const parse = (lines: readonly string[], statement: StatementOptions = {}) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { today: "2026-12-25", ...statement },
  );
const single = (code: string): StatementOptions => ({
  account: { currencies: [code], multiCurrency: false },
});
const events = (lines: readonly string[], statement?: StatementOptions) =>
  parse(lines, statement).events.events;

describe("IMP-08@main-flows FR 8: the account a file is uploaded for lends nothing to a file with several", () => {
  const BARE = [
    "Дата;Рахунок;Опис;Сума",
    "13.03.2026;Моно;Кава;-45.00",
    "14.03.2026;Готівка;Ринок;-120.50",
    "16.03.2026;Моно;Аптека;-80.00",
    "17.03.2026;Готівка;Хліб;-30.00",
  ];

  it("IMP-08@main-flows FR 8: two accounts, bound — no row takes its currency", () => {
    const read = events(BARE, single("EUR"));
    expect(read.map((e) => e.account)).toEqual(["a0", "a1", "a0", "a1"]);
    for (const e of read) {
      expect(e.currency).toBeNull();
      expect(e.legs[0]!.currency).toBeNull();
      expect(e.flags).toContain("currency-missing");
      expect(e.currencyAbsent).toBeUndefined();
    }
  });

  it("IMP-08@main-flows FR 8: a file with one account, bound, keeps the lent currency", () => {
    const read = events(["Дата;Опис;Сума", "13.03.2026;Кава;-45.00"], single("EUR"));
    expect(read.map((e) => e.currency)).toEqual(["EUR"]);
  });

  it("IMP-08@main-flows FR 8: the three-decimal doubt is the same bound and unbound", () => {
    const lines = [
      "Date;Account;Description;Amount;Balance",
      "2026-11-13;Synthetic A;x;-1,234;5598.766",
      "2026-11-14;Synthetic B;y;-203,343;5395.423",
      "2026-11-15;Synthetic A;z;633,942;6029.365",
      "2026-11-16;Synthetic B;v;-98,495;5930.870",
      "2026-11-17;Synthetic A;w;-1,500;5929.370",
    ];
    const bound = parse(lines, single("KWD"));
    const unbound = parse(lines);
    expect(bound.analysis).toEqual(unbound.analysis);
    expect(bound.events.events).toEqual(unbound.events.events);
    // An account with two decimals does not hide the doubt either: its rows are not all in its currency.
    const other = parse(lines, single("UAH"));
    expect(other.analysis).toEqual(unbound.analysis);
    expect(other.events.events).toEqual(unbound.events.events);
  });
});

describe("IMP-08@main-flows FR 8: a row beside a purchase of the same size is the purchase itself", () => {
  const HEADER = "Date;Description;Amount;Original amount;Original currency";
  const row = (cells: string, header = HEADER, statement: StatementOptions = single("UAH")) =>
    events([header, `13.03.2026;Кава;${cells}`], statement)[0]!;

  const withheld = (e: ReturnType<typeof row>, named = "USD") => {
    expect(e.currency).toBeNull();
    expect(e.legs[0]!.currency).toBeNull();
    expect(e.flags).toContain("currency-missing");
    expect(e.currencyNamed).toBe(named);
    expect(e.currencyAbsent).toBeUndefined();
  };

  it("IMP-08@main-flows FR 8: the account's currency is not lent, the purchase's code is named", () => {
    withheld(row("-45.00;-45.00;USD"));
    withheld(row("-45.00;45.00;USD"));
    withheld(row("-45.00;-45.00 USD;", HEADER));
    withheld(row("-45.00;-45.00;USD", HEADER, {}));
  });

  it("IMP-08@main-flows FR 8: the account's own code, another size and zeros are lent", () => {
    expect(row("-45.00;-45.00;USD", HEADER, single("USD")).currency).toBe("USD");
    expect(row("-1850.00;-45.00;USD").currency).toBe("UAH");
    expect(row("0.00;0.00;USD").currency).toBe("UAH");
  });

  it("IMP-08@main-flows FR 8: a currency the header or the file prints stands", () => {
    const headed = "Date;Description;Amount (UAH);Original amount;Original currency";
    expect(row("-45.00;-45.00;USD", headed).currency).toBe("UAH");
    const column = "Date;Description;Amount;Original amount;Original currency;Currency";
    expect(row("-45.00;-45.00;USD;UAH", column).currency).toBe("UAH");
  });

  it("IMP-08@main-flows FR 8: a currency the header prints by its sign stands too", () => {
    const signed = (sign: string) => `Date;Description;Amount (${sign});Original amount;Original currency`;
    expect(row("-45.00;-45.00;USD", signed("₴")).currency).toBe("UAH");
    expect(row("-45.00;-45.00;USD", signed("€"), single("EUR")).currency).toBe("EUR");
    expect(row("-45.00;-45.00;EUR", signed("$"), single("USD")).currency).toBe("USD");
    expect(row("-45.00;-45.00;BGN", signed("₴")).currency).toBe("UAH");
    // No account yet: the purchase's code is not named against the header's one.
    expect(row("-45.00;-45.00;USD", signed("₴"), {}).currencyNamed).toBeUndefined();
    // The header's sign is the purchase's too: which dollar it is, the purchase tells.
    withheld(row("-45.00;-45.00;CAD", signed("$"), single("USD")), "CAD");
  });

  it("IMP-08@main-flows FR 8: a purchase known by its sign only, or by an unknown code, lends no other currency", () => {
    const sign = row("-45.00;$45.00;");
    expect(sign.currency).toBeNull();
    expect(sign.currencyOneOf).toContain("USD");
    expect(sign.currencyOneOf).not.toContain("UAH");
    expect(sign.flags).toEqual(["currency-ambiguous", "currency-missing"]);
    const unknown = row("-45.00;-45.00;BGN");
    expect(unknown.currency).toBeNull();
    expect(unknown.currencyOneOf).toEqual([]);
    expect(unknown.flags).toEqual(["currency-missing", "currency-unknown"]);
  });

  it("IMP-08@main-flows FR 8: a sign the account's currency prints, another size and «no currency» are lent", () => {
    expect(row("-45.00;$45.00;", HEADER, single("USD")).currency).toBe("USD");
    expect(row("-1850.00;$45.00;").currency).toBe("UAH");
    expect(row("-80.00;-45.00;BGN").currency).toBe("UAH");
    for (const none of ["", "-", "—", "N/A"]) expect(row(`-45.00;-45.00;${none}`).currency).toBe("UAH");
    expect(row("-45.00;-45.00;грн").currency).toBe("UAH");
  });

  it("IMP-08@main-flows FR 8: a sign is lent to every currency that prints it, as in a header", () => {
    const signed = (sign: string) => `Date;Description;Amount (${sign});Original amount;Original currency`;
    for (const [sign, code] of [
      ["$", "COP"],
      ["$", "ARS"],
      ["$", "BRL"],
      ["£", "EGP"],
      ["£", "GBP"],
    ] as const) {
      expect(row(`-45.00;${sign}45.00;`, HEADER, single(code)).currency).toBe(code);
      expect(row(`-45.00;${sign}45.00;`, signed(sign), single(code)).currency).toBe(code);
    }
    const pound = row("-45.00;£45.00;");
    expect(pound.currency).toBeNull();
    expect(pound.currencyNamed).toBeUndefined();
    expect(pound.currencyOneOf).toEqual(expect.arrayContaining(["GBP", "EGP"]));
    expect(pound.currencyOneOf).not.toContain("UAH");
  });

  it("IMP-08@main-flows FR 8: a currency's name and a word for «none» in a column of codes refuse no correct row", () => {
    const beside = (mark: string, code: string) =>
      events(
        [
          HEADER,
          `2026-11-13;x;-45.00;-45.00;${mark}`,
          ...[14, 15, 16, 17, 18].map((d) => `2026-11-${d};y;-9.00;-2.00;PLN`),
        ],
        single(code),
      )[0]!.currency;
    for (const mark of ["гривня", "Hryvnia", "0", "n.a.", "немає"]) expect(beside(mark, "UAH")).toBe("UAH");
    expect(beside("R$", "BRL")).toBe("BRL");
    expect(beside("US$", "USD")).toBe("USD");
    for (const mark of ["R$", "BGN", "933", "US Dollar"]) expect(beside(mark, "UAH")).toBeNull();
  });

  it("IMP-08@main-flows FR 8: a currency the balance's header names stands with no card amount in the table", () => {
    const balance = "Date;Description;Amount;Original amount;Original currency;Balance (UAH)";
    const e = row("-45.00;-45.00;USD;955.00", balance);
    expect(e.currency).toBe("UAH");
    expect(e.currencyNamed).toBeUndefined();
  });

  it("IMP-08@main-flows FR 8: the sizes are compared as the balances prove the amounts are written", () => {
    const read = events(
      [
        "Date;Description;Amount;Balance;Original amount;Original currency",
        "2026-11-13;x;-1,234;5598.766;1.234;BHD",
        "2026-11-14;y;-203,343;5395.423;;",
        "2026-11-15;z;633,942;6029.365;;",
        "2026-11-16;v;-98,495;5930.870;;",
      ],
      single("KWD"),
    );
    expect(read.map((e) => e.legs[0]!.amount)).toEqual(["-1.234", "-203.343", "633.942", "-98.495"]);
    withheld(read[0]!, "BHD");
    expect(read.slice(1).map((e) => e.currency)).toEqual(["KWD", "KWD", "KWD"]);
  });

  it("IMP-08@main-flows FR 8: debit and credit columns are judged by the side the money moved on", () => {
    const read = events(
      [
        "Date;Description;Debit;Credit;Original amount;Original currency",
        "13.03.2026;Кава;45.00;;45.00;USD",
        "14.03.2026;Повернення;;45.00;45.00;USD",
        "15.03.2026;Готель;1850.00;;45.00;USD",
        "16.03.2026;Зарплата;;900.00;;",
      ],
      single("UAH"),
    );
    expect(read.map((e) => e.legs[0]!.amount)).toEqual(["-45.00", "45.00", "-1850.00", "900.00"]);
    withheld(read[0]!);
    withheld(read[1]!);
    expect(read.slice(2).map((e) => e.currency)).toEqual(["UAH", "UAH"]);
  });

  it("IMP-08@main-flows FR 8: a history file is read as before", () => {
    const e = row("-45.00;-45.00;USD", HEADER, { ...single("UAH"), history: true });
    expect(e.currency).toBe("UAH");
    expect(e.currencyNamed).toBeUndefined();
  });
});
