import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/** Reviewer's cases for the card's amount beside the operation's. Every name, amount and date is invented. */
const parse = (lines: readonly string[], options: StatementOptions = {}) =>
  parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"), {}, options);
const legs = (p: ReturnType<typeof parse>) =>
  p.events.events.map((e) => (e.legs[0] ? [e.legs[0].amount, e.legs[0].currency] : null));
const HEAD = "Дата,Опис,Сума в валюті картки,Сума в валюті операції,Валюта операції";

describe("IMP-06@main-flows FR 1: which column is the card's amount", () => {
  it("IMP-06@main-flows FR 1: a sum converted to one currency is never the amount beside a plain «Amount»", () => {
    const p = parse([
      "Date,Description,Amount,Currency,Foreign amount,Foreign currency,Amount in EUR",
      "2026-03-01,a,-100.00,UAH,,,-2.30",
      "2026-03-02,b,-50.00,UAH,-1.20,USD,-1.15",
      "2026-03-03,c,-10.00,UAH,,,-0.20",
    ]);
    expect(legs(p)).toEqual([
      ["-100.00", "UAH"],
      ["-50.00", "UAH"],
      ["-10.00", "UAH"],
    ]);
  });

  it.each(["Account amount balance", "Balance (account amount)"])(
    "IMP-06@main-flows FR 1: a balance whose header holds the words of a card amount stays the balance — %s",
    (header) => {
      const p = parse([
        `Date,Details,Transaction amount,Transaction currency,${header}`,
        "2026-03-01,a,-10.00,EUR,90.00",
        "2026-03-02,b,-20.00,EUR,70.00",
        "2026-03-03,c,5.00,EUR,75.00",
      ]);
      expect(legs(p)).toEqual([
        ["-10.00", "EUR"],
        ["-20.00", "EUR"],
        ["5.00", "EUR"],
      ]);
    },
  );
});

describe("IMP-06@main-flows FR 1: neighbours of the column choice", () => {
  it("IMP-06@main-flows FR 1: a sum converted to one currency is never the amount beside debit and credit", () => {
    const p = parse([
      "Date,Description,Debit,Credit,Foreign amount,Foreign currency,Amount in EUR",
      "2026-03-01,a,100.00,,,,-2.30",
      "2026-03-02,b,50.00,,-1.20,USD,-1.15",
      "2026-03-03,c,,10.00,,,0.20",
    ]);
    expect(p.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-100.00", "-50.00", "10.00"]);
  });

  it.each([
    ["Сумма операции,Валюта операции", '"Остаток после операции, сумма платежа"'],
    ["Сумма операции,Валюта операции", '"Комиссия, сумма платежа"'],
    ["Transaction amount,Transaction currency", "Available card amount"],
    ["Transaction amount,Transaction currency", "Card amount limit"],
    ["Transaction amount,Transaction currency", "Account amount saldo"],
  ])(
    "IMP-06@main-flows FR 1: a header with more than a card amount's words is not the card's — %s, %s",
    (operation, header) => {
      const p = parse([
        `Date,Details,${operation},${header}`,
        "2026-03-01,a,-10.00,EUR,90.00",
        "2026-03-02,b,-20.00,EUR,70.00",
        "2026-03-03,c,5.00,EUR,75.00",
      ]);
      expect(p.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-10.00", "-20.00", "5.00"]);
    },
  );

  it.each(['"Сума в валюті картки, грн"', '"Card amount, (UAH)"', "Account amount [UAH]"])(
    "IMP-06@main-flows FR 1: a currency after the words leaves the header the card's — %s",
    (header) => {
      const p = parse([
        `Date,Details,${header},Operation amount,Operation currency`,
        "2026-03-01,a,-430.00,-10.00,EUR",
        "2026-03-02,b,-20.00,-20.00,UAH",
      ]);
      expect(p.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-430.00", "-20.00"]);
    },
  );
});

describe("IMP-06@main-flows FR 1: a row without a card amount", () => {
  it("IMP-06@main-flows FR 1: an operation in another currency is never read in the recipe's fixed one", () => {
    const p = parse(
      [
        HEAD,
        "01.03.2026,a,-430.00,-10.00,EUR",
        "02.03.2026,b,-20.00,-20.00,UAH",
        "03.03.2026,c,,-5.00,EUR",
        "04.03.2026,d,,-7.00,UAH",
      ],
      { fixedCurrency: "UAH" },
    );
    expect(legs(p)).toEqual([["-430.00", "UAH"], ["-20.00", "UAH"], null, ["-7.00", "UAH"]]);
    expect(p.events.events[2]!.flags).toContain("amount-unreadable");
  });

  it("IMP-06@main-flows FR 1: operations printed without the card's sign do not make an expense an income", () => {
    const p = parse([
      "Дата,Опис,Сума в валюті картки (UAH),Сума в валюті операції,Валюта операції",
      "01.03.2026,a,-430.00,10.00,EUR",
      "02.03.2026,b,-20.00,20.00,UAH",
      "03.03.2026,c,900.00,900.00,UAH",
      "04.03.2026,d,,5.00,UAH",
    ]);
    expect(legs(p)).toEqual([["-430.00", "UAH"], ["-20.00", "UAH"], ["900.00", "UAH"], null]);
    expect(p.events.events[3]!.flags).toContain("amount-unreadable");
  });
});

describe("IMP-02@main-flows FR 1: the account's currency", () => {
  const CARD = "Дата,Опис,Сума в валюті картки,Валюта картки,Сума в валюті операції,Валюта операції";
  const row = (card: string, code: string, operation: string, of: string) =>
    `01.03.2026,a,${card},${code},${operation},${of}`;

  it("IMP-02@main-flows FR 1: one empty cell in the card currency column leaves the account its currency, as an assumption", () => {
    const p = parse([
      CARD,
      row("-430.00", "UAH", "-10.00", "EUR"),
      row("-431.00", "UAH", "-10.00", "EUR"),
      row("-20.00", "", "-20.00", "UAH"),
      row("-432.00", "UAH", "-10.00", "EUR"),
    ]);
    expect(p.checks.currency).toBe("UAH");
    expect(p.checks.currencyDerived).toBeDefined();
    expect(legs(p).map((l) => l?.[1])).toEqual(["UAH", "UAH", "UAH", "UAH"]);
    expect(p.events.events.flatMap((e) => e.flags)).toEqual([]);
  });

  it.each([
    ["fewer than 3 filled cells", ["UAH", "UAH", "", ""], [null, null, null, null, null]],
    // Filled on most rows: a row keeps the currency it prints; only the empty cell is asked.
    ["two codes", ["UAH", "UAH", "UAH", "EUR"], ["UAH", "UAH", "UAH", "EUR", null]],
  ])(
    "IMP-02@main-flows FR 1: a partly filled column does not tell the currency — %s",
    (_, codes, expected) => {
      const p = parse([
        CARD,
        ...codes.map((c, i) => row(`-43${i}.00`, c, "-10.00", "EUR")),
        row("-440.00", "", "-10.00", "EUR"),
      ]);
      expect(p.checks.currency).toBeNull();
      expect(p.events.events.map((e) => e.currency)).toEqual(expected);
    },
  );

  it("IMP-02@main-flows FR 1: equal amounts in another currency than the column's leave it unknown", () => {
    const p = parse([
      CARD,
      row("-430.00", "UAH", "-10.00", "EUR"),
      row("-431.00", "UAH", "-10.00", "EUR"),
      row("-432.00", "UAH", "-10.00", "EUR"),
      row("-20.00", "", "-20.00", "USD"),
    ]);
    expect(p.checks.currency).toBeNull();
  });

  it.each([
    ["one equal row that agrees with the account", "UAH", "UAH"],
    ["equal rows that do not agree with the account", "USD", null],
  ])("IMP-02@main-flows FR 1: %s", (_, code, expected) => {
    const p = parse([HEAD, "01.03.2026,a,-430.00,-10.00,EUR", `02.03.2026,b,-20.00,-20.00,${code}`], {
      account: { currencies: ["UAH"], multiCurrency: false },
    } as StatementOptions);
    expect(p.checks.currency).toBe(expected);
  });

  it("IMP-02@main-flows FR 1: the recipe's fixed currency holds over equal rows in another one", () => {
    const p = parse(
      [
        HEAD,
        "01.03.2026,a,-20.00,-20.00,UAH",
        "02.03.2026,b,-21.00,-21.00,UAH",
        "03.03.2026,c,-22.00,-22.00,UAH",
        "04.03.2026,d,,-7.00,UAH",
      ],
      { fixedCurrency: "EUR" },
    );
    expect(legs(p)[3]).toBeNull();
    expect(p.checks.currencyDerived).toBeUndefined();
  });

  it("IMP-02@main-flows FR 1: unsigned operations are not read either when the account's currency is unknown", () => {
    const p = parse([HEAD, "01.03.2026,a,-430.00,10.00,EUR", "02.03.2026,b,,5.00,EUR"]);
    expect(legs(p)[1]).toBeNull();
  });

  it("IMP-02@main-flows FR 1: debit and credit beside an empty original currency are no missing currency", () => {
    const p = parse([
      "Date,Description,Debit,Credit,Original amount,Original currency",
      "2026-03-01,Shop,100.00,,,",
      "2026-03-02,Trip,50.00,,1.20,USD",
      "2026-03-03,Pay,,900.00,,",
    ]);
    expect(p.events.events.map((e) => e.currencyAbsent ?? false)).toEqual([false, false, false]);
  });

  it("IMP-02@main-flows FR 1: two equal rows that agree with the caller's account keep its currency", () => {
    const p = parse(
      [
        HEAD,
        "01.03.2026,a,-430.00,-10.00,EUR",
        "02.03.2026,b,-20.00,-20.00,UAH",
        "03.03.2026,c,-21.00,-21.00,UAH",
      ],
      { account: { currencies: ["UAH"], multiCurrency: false } } as StatementOptions,
    );
    expect(p.checks.currency).toBe("UAH");
    expect(p.checks.currencyDerived).toBeUndefined();
    expect(p.events.events.flatMap((e) => e.flags)).toEqual([]);
  });

  it("IMP-02@main-flows FR 1: an empty original currency is no missing currency: the rows are written in the account's", () => {
    const p = parse([
      "Date,Description,Amount,Original amount,Original currency",
      "2026-03-01,Shop,-100.00,,",
      "2026-03-02,Trip,-50.00,-1.20,USD",
      "2026-03-03,Pay,900.00,,",
    ]);
    // The apply gives the account's currency to a row without one, unless the row is marked `currencyAbsent`.
    expect(p.events.events.map((e) => [e.currency, e.currencyAbsent ?? false])).toEqual([
      [null, false],
      [null, false],
      [null, false],
    ]);
  });
});
