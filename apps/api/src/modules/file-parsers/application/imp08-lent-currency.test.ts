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

  it.each([["Synthetic A"], ["Synthetic B"]])(
    "IMP-05@poc FR 7: balances that hold under both readings leave the question on every row (accounts A and %s)",
    (second) => {
      const lines = [
        "Date;Account;Description;Amount;Balance",
        "2026-11-10;Synthetic A;x;-62,250;937,750",
        `2026-11-11;${second};y;-95,300;842,450`,
        "2026-11-12;Synthetic A;z;-83,490;758,960",
        `2026-11-13;${second};w;-58,250;700,710`,
      ];
      const asked = parse(lines, single("HUF")).checks.clarifications;
      expect(asked.map((c) => (c.kind === "amount" ? c.row : c.kind))).toEqual([2, 3, 4, 5]);
    },
  );

  it("IMP-05@poc FR 7: a fee that may be a fraction or a thousand is not taken", () => {
    const lines = [
      "Date;Account;Description;Amount;Fee;Balance",
      "2026-11-10;Synthetic A;x;-62,250;1,500;937,750",
      "2026-11-11;Synthetic A;y;-95,300;1,500;842,450",
      "2026-11-12;Synthetic A;z;-83,490;1,500;758,960",
    ];
    const read = events(lines, single("HUF"));
    expect(read.map((e) => e.flags.includes("fee-unreadable"))).toEqual([true, true, true]);
  });
});
