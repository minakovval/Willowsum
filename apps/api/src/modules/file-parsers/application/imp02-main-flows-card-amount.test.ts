import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * A table that prints two amounts per row — the card's (the account's) and the operation's: the card's is the amount,
 * the operation's pair is the original one, and the account's currency is never taken from the operations (owner,
 * 2026-12-22). Every name, amount and date is invented.
 */
const parse = (lines: readonly string[]) => parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"));

const view = (p: ReturnType<typeof parse>) =>
  p.events.events.map((e) => [
    e.legs[0]?.amount ?? null,
    e.currency,
    e.original?.amount ?? null,
    e.original?.currency ?? null,
  ]);
const unread = (p: ReturnType<typeof parse>) =>
  p.events.events.flatMap((e, i) => (e.legs.length === 0 ? [i] : []));

// prettier-ignore
const BANK = [
  "Дата,Опис,Source,Сума в валюті картки,Курс,Operation amount,Залишок після операції,Валюта операції,Валюта картки",
  // A UAH card: purchases in UAH, EUR and USD.
  "01.03.2026,Market A,Card One,-100.00,—,-100.00,900.00,UAH,UAH",
  "02.03.2026,Market B,Card One,-50.00,—,-50.00,850.00,UAH,—",
  "03.03.2026,Cafe C,Card One,-30.00,—,-30.00,820.00,UAH,—",
  "04.03.2026,Shop D,Card One,-430.00,43.0000,-10.00,390.00,EUR,—",
  "05.03.2026,Shop E,Card One,-82.00,41.0000,-2.00,308.00,USD,EUR",
  "06.03.2026,Kiosk F,Card One,—,—,-8.00,300.00,UAH,—",
  // A EUR card; a purchase in UAH, its rate printed the other way round.
  "01.03.2026,Bakery G,Card Two,-4.00,—,-4.00,96.00,EUR,—",
  "02.03.2026,Bakery H,Card Two,-5.00,—,-5.00,91.00,EUR,—",
  "03.03.2026,Bakery I,Card Two,-6.00,—,-6.00,85.00,EUR,—",
  "04.03.2026,Metro J,Card Two,-10.00,45.0000,-450.00,75.00,UAH,—",
  // No card amount anywhere, operations in one currency of its own.
  "01.03.2026,Stall K,Pocket,—,—,-3.00,—,GBP,—",
  "02.03.2026,Stall L,Pocket,—,—,-7.00,—,GBP,—",
  // Card amount empty, operations in another currency than any card.
  "07.03.2026,Hotel M,Card One,—,—,-90.00,—,CHF,—",
];

describe("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the card's amount is the amount; the account's currency is not the operations'", () => {
  const p = parse(BANK);

  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: amount, currency and the original pair of every row", () => {
    expect(view(p)).toEqual([
      ["-100.00", "UAH", "-100.00", "UAH"],
      ["-50.00", "UAH", "-50.00", "UAH"],
      ["-30.00", "UAH", "-30.00", "UAH"],
      ["-430.00", "UAH", "-10.00", "EUR"],
      ["-82.00", "UAH", "-2.00", "USD"],
      ["-8.00", "UAH", null, null],
      ["-4.00", "EUR", "-4.00", "EUR"],
      ["-5.00", "EUR", "-5.00", "EUR"],
      ["-6.00", "EUR", "-6.00", "EUR"],
      ["-10.00", "EUR", "-450.00", "UAH"],
      // No card amount and no currency of the account: the operation's amount in its own currency.
      ["-3.00", "GBP", null, null],
      ["-7.00", "GBP", null, null],
      [null, "UAH", "-90.00", "CHF"],
    ]);
    expect(p.events.events[9]!.flags).toContain("rate-inverted");
    expect(p.events.events[10]!.currencyOfOperation).toBe(true);
    expect(p.events.events[12]!.flags).toContain("amount-unreadable");
  });

  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: each account's currency, derived, and unknown where no amounts are equal — never the sparse column's two values", () => {
    expect(p.checks.accounts!.accounts.map((a) => [a.name, a.currency, a.currencyDerived ?? false])).toEqual([
      ["Card One", "UAH", true],
      ["Card Two", "EUR", true],
      ["Pocket", null, false],
    ]);
    expect(p.events.currencies).toEqual(["EUR", "UAH"]);
  });

  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the legs of an account add up to its printed balances to the last minor unit", () => {
    for (const [name, rows] of [
      ["Card One", [0, 1, 2, 3, 4, 5]],
      ["Card Two", [6, 7, 8, 9]],
    ] as const) {
      const events = rows.map((i) => p.events.events[i]!);
      for (let i = 1; i < events.length; i++) {
        const next = new Decimal(events[i - 1]!.balance!).plus(new Decimal(events[i]!.legs[0]!.amount));
        expect([name, i, next.eq(new Decimal(events[i]!.balance!))]).toEqual([name, i, true]);
      }
    }
  });

  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: fewer than three equal rows, or a contradiction, leave the currency unknown", () => {
    const head = "Дата,Опис,Сума в валюті картки,Operation amount,Валюта операції";
    const two = parse([
      head,
      "01.03.2026,a,-1.00,-1.00,UAH",
      "02.03.2026,b,-2.00,-2.00,UAH",
      "03.03.2026,c,-43.00,-1.00,EUR",
    ]);
    const clash = parse([
      head,
      "01.03.2026,a,-1.00,-1.00,UAH",
      "02.03.2026,b,-2.00,-2.00,UAH",
      "03.03.2026,c,-3.00,-3.00,UAH",
      "04.03.2026,d,-4.00,-4.00,EUR",
    ]);
    for (const p of [two, clash]) {
      expect(p.checks.currency).toBeNull();
      expect(p.checks.currencyDerived).toBeUndefined();
      // The card's amounts stay the amounts: its currency is the one the person names for the account.
      expect(p.events.events.map((e) => e.legs[0]!.amount)[0]).toBe("-1.00");
      expect(p.events.events.every((e) => e.currency === null)).toBe(true);
    }
  });

  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the amount and its currency are of one side — a card amount never takes the operation's currency", () => {
    const p = parse([
      "Дата,Опис,Сума в валюті картки,Сума в валюті операції,Валюта операції",
      "01.03.2026,a,-430.00,-10.00,EUR",
      "02.03.2026,b,—,-11.00,EUR",
      "03.03.2026,c,—,-12.00,EUR",
      "04.03.2026,d,—,-13.00,EUR",
      "05.03.2026,e,—,-14.00,EUR",
    ]);
    expect(view(p)).toEqual([
      ["-430.00", null, "-10.00", "EUR"],
      ["-11.00", "EUR", null, null],
      ["-12.00", "EUR", null, null],
      ["-13.00", "EUR", null, null],
      ["-14.00", "EUR", null, null],
    ]);
    // Four operations in euros do not make the account a euro one, and fill no wallet.
    expect(p.events.currencies).toEqual([]);
    expect(p.checks.currency).toBeNull();
    expect(p.checks.detected?.currency).toBeUndefined();
  });
});

describe("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: an amount header that names the account's currency (#2305)", () => {
  const head = "Date,Payee,Amount (EUR),Amount (Foreign Currency),Type Foreign Currency,Exchange Rate";

  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: every row is in the header's currency, the purchase kept as the original", () => {
    const p = parse([
      head,
      "2026-08-01,Shop One,-42.00,,,",
      "2026-08-02,Shop Two,-31.50,,,",
      "2026-08-03,Cafe Three,-10.00,9.40,CHF,0.94",
    ]);
    expect(view(p)).toEqual([
      ["-42.00", "EUR", null, null],
      ["-31.50", "EUR", null, null],
      ["-10.00", "EUR", "9.40", "CHF"],
    ]);
    expect(p.checks.currency).toBe("EUR");
    expect(p.events.events.flatMap((e) => e.flags)).not.toContain("currency-missing");
  });

  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: two foreign currencies — the rows without a purchase are in EUR with no flag", () => {
    const p = parse([
      head,
      "2026-08-01,Shop One,-42.00,,,",
      "2026-08-02,Shop Two,-20.00,23.00,USD,1.15",
      "2026-08-03,Cafe Three,-10.00,9.40,CHF,0.94",
    ]);
    expect(p.events.events.map((e) => e.currency)).toEqual(["EUR", "EUR", "EUR"]);
    expect(p.events.events[0]!.flags).toEqual([]);
  });
});

describe("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the card amount beside the operation's, in monobank's shapes", () => {
  const rows = (card: string) => [
    `"04.03.2026","Shop","5732","-430.00","-10.00","EUR","43.0000","—","—","570.00"`,
    `"03.03.2026","${card}","5411","-30.00","-30.00","UAH","—","—","—","1000.00"`,
    `"02.03.2026","b","5411","-50.00","-50.00","UAH","—","—","—","1030.00"`,
    `"01.03.2026","a","5411","-100.00","-100.00","UAH","—","—","—","1080.00"`,
  ];
  const quoted = (h: string[]) => h.map((c) => `"${c}"`).join(",");
  const UA = (code: string) =>
    quoted([
      "Дата i час операції",
      "Деталі операції",
      "MCC",
      `Сума в валюті картки${code}`,
      "Сума в валюті операції",
      "Валюта",
      "Курс",
      `Сума комісій${code}`,
      `Сума кешбеку${code}`,
      "Залишок після операції",
    ]);
  const EN = (code: string) =>
    quoted([
      "Date and time",
      "Description",
      "MCC",
      `Card currency amount${code}`,
      "Operation amount",
      "Operation currency",
      "Exchange rate",
      `Commission${code}`,
      `Cashback amount${code}`,
      "Balance",
    ]);

  it.each([
    ["the English header with a code", EN(", (UAH)"), false],
    ["the Ukrainian header without a code", UA(""), true],
    ["the English header without a code", EN(""), true],
    ["the Ukrainian header with a code", UA(" (UAH)"), false],
  ] as const)(
    "IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: %s reads UAH and keeps the purchase beside",
    (_, head, derived) => {
      const p = parse([head, ...rows("c")]);
      expect(view(p)[0]).toEqual(["-430.00", "UAH", "-10.00", "EUR"]);
      expect(p.events.currencies).toEqual(["UAH"]);
      expect(p.checks.currency).toBe("UAH");
      expect(p.checks.currencyDerived ?? false).toBe(derived);
    },
  );

  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the header's code wins over the equal amounts, and holds when none is in it", () => {
    const p = parse([EN(", (EUR)"), ...rows("c")]);
    expect(p.checks.currency).toBe("EUR");
    expect(p.checks.currencyDerived).toBeUndefined();
  });

  it.each([
    ["the header's code", UA(" (UAH)"), "UAH"],
    ["the equal amounts", UA(""), "UAH"],
    ["no evidence", UA(""), null],
  ] as const)(
    "IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the statement's bounds follow the account's currency — %s",
    (_, head, code) => {
      const p = parse([head, ...(code === null ? rows("c").slice(0, 1) : rows("c"))]);
      expect(p.checks.bounds.currency).toBe(code);
      if (code !== null) {
        expect([p.checks.bounds.opening, p.checks.bounds.closing]).toEqual(["1180.00", "570.00"]);
        expect(p.checks.controls.find((c) => c.kind === "balance-chain")?.status).toBe("verified");
      }
    },
  );
});

describe("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: «Сумма платежа» beside «Сумма операции»", () => {
  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the payment side is the account's", () => {
    const p = parse([
      "Дата операции,Описание,Сумма операции,Валюта операции,Сумма платежа,Валюта платежа",
      "01.03.2026,a,-100.00,RUB,-100.00,RUB",
      "02.03.2026,b,-10.00,EUR,-950.00,RUB",
    ]);
    expect(view(p)).toEqual([
      ["-100.00", "RUB", "-100.00", "RUB"],
      ["-950.00", "RUB", "-10.00", "EUR"],
    ]);
  });
});

describe("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: «Billing Amount» beside «Txn Amount», each with its currency", () => {
  const rows = [
    ["2026-09-15,Market,AED,-457.50,AED,-457.50", "9542.50"],
    ["2026-09-16,Hotel,THB,-1226.42,AED,-138.06", "9404.44"],
    ["2026-09-17,Cafe,EUR,-19.94,AED,-84.48", "9319.96"],
    ["2026-09-18,Salary,AED,5000.00,AED,5000.00", "14319.96"],
  ] as const;
  const head = "Date,Details,Txn CCY,Txn Amount,Billing CCY,Billing Amount";

  it.each([
    ["without a balance", [head, ...rows.map((r) => r[0])]],
    ["with a balance", [`${head},Balance`, ...rows.map((r) => r.join(","))]],
  ])(
    "IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the billed amounts are the account's, the purchases beside — %s",
    (_, lines) => {
      const p = parse(lines);
      expect(view(p)).toEqual([
        ["-457.50", "AED", "-457.50", "AED"],
        ["-138.06", "AED", "-1226.42", "THB"],
        ["-84.48", "AED", "-19.94", "EUR"],
        ["5000.00", "AED", "5000.00", "AED"],
      ]);
      expect(p.checks.currency).toBe("AED");
    },
  );
});

describe("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: two amount and currency pairs beside a card's last digits", () => {
  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: the billing pair is the account's, and the digits are no rate", () => {
    const p = parse([
      "Transaction Date,Merchant Name,Transaction Amount,Transaction Currency,Billing Amount,Billing Currency,Card Last 4 Digits",
      "01/10/2026,Grocer,-2500.00,INR,-110.00,AED,0042",
      "04/10/2026,Electronics,-1400.00,AED,-1400.00,AED,0042",
      "09/10/2026,Cafe,-35.00,USD,-128.80,AED,0042",
    ]);
    expect(view(p)).toEqual([
      ["-110.00", "AED", "-2500.00", "INR"],
      ["-1400.00", "AED", "-1400.00", "AED"],
      ["-128.80", "AED", "-35.00", "USD"],
    ]);
    expect(p.events.events.flatMap((e) => e.flags)).toEqual([]);
  });
});

describe("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: rows without a card amount on an account of unknown currency", () => {
  it("IMP-06@main-flows FR 1, IMP-02@main-flows FR 1: an account whose operations are all in one currency stays unknown", () => {
    const p = parse([
      "Дата,Опис,Source,Сума в валюті картки,Operation amount,Валюта операції",
      "01.03.2026,a,Card One,—,-11.00,EUR",
      "02.03.2026,b,Card One,—,-12.00,EUR",
      "03.03.2026,c,Card One,—,-13.00,EUR",
      "04.03.2026,d,Card Two,-5.00,-5.00,UAH",
      "05.03.2026,e,Card Two,-6.00,-6.00,UAH",
      "06.03.2026,f,Card Two,-7.00,-7.00,UAH",
    ]);
    expect(unread(p)).toEqual([]);
    expect(p.checks.accounts!.accounts.map((a) => [a.name, a.currency])).toEqual([
      ["Card One", null],
      ["Card Two", "UAH"],
    ]);
    expect(p.events.currencies).toEqual(["UAH"]);
  });
});
