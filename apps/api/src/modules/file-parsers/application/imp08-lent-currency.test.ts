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
