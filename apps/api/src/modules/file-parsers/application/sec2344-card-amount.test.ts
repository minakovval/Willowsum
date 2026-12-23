import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/** Security review of #2344: the money invariants of the card's amount. Every name, amount and date is invented. */
const parse = (lines: readonly string[], options: StatementOptions = {}) =>
  parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"), {}, options);
const legs = (p: ReturnType<typeof parse>) =>
  p.events.events.map((e) => (e.legs[0] ? [e.legs[0].amount, e.legs[0].currency] : null));
const UAH = { account: { currencies: ["UAH"], multiCurrency: false } } as StatementOptions;
const HEAD = "Date,Description,Card amount,Original amount,Original currency";
const BILLING = "Date,Description,Billing amount,Billing currency,Transaction amount,Transaction currency";

describe("IMP-06@main-flows FR 1: the bank's conversion is never the amount, however the amount is printed", () => {
  it.each([
    ["whole numbers", ["15000", "5000", "1000"], ["15000", "5000", "1000"]],
    ["grouped whole numbers", ['"15,000"', '"5,000"', '"1,000"'], ["15000", "5000", "1000"]],
    ["brackets", ["(150)", "(50)", "(10)"], ["-150", "-50", "-10"]],
    ["a trailing minus", ["150-", "50-", "10-"], ["-150", "-50", "-10"]],
    ["a code after the number", ["150.00 JPY", "50.00 JPY", "10.00 JPY"], ["150.00", "50.00", "10.00"]],
  ])("IMP-06@main-flows FR 1: «Amount» beside «Amount in EUR» — %s", (_, cells, expected) => {
    const p = parse([
      "Date,Description,Amount,Currency,Foreign amount,Foreign currency,Amount in EUR",
      `2026-03-01,a,${cells[0]},JPY,,,3.30`,
      `2026-03-02,b,${cells[1]},JPY,1,USD,1.15`,
      `2026-03-03,c,${cells[2]},JPY,,,0.20`,
    ]);
    expect(legs(p)).toEqual(expected.map((a) => [a, "JPY"]));
  });
});

describe("IMP-02@main-flows FR 1: a currency the row prints for its card amount is never replaced", () => {
  const marked = (mark: string) => [
    HEAD,
    `2026-03-01,a,-457.50 ${mark},-100.00,EUR`,
    `2026-03-02,b,-138.06 ${mark},-30.00,EUR`,
    `2026-03-03,c,-84.48 ${mark},-18.00,EUR`,
  ];

  it.each([
    ["no account", {}, []],
    ["an account of another currency", UAH, ["currency-not-in-account"]],
  ])("IMP-02@main-flows FR 1: the amount's own code — %s", (_, options, flags) => {
    const p = parse(marked("AED"), options);
    expect(legs(p).map((l) => l?.[1])).toEqual(["AED", "AED", "AED"]);
    expect(p.events.events[0]!.flags).toEqual(flags);
  });

  it("IMP-02@main-flows FR 1: the amount's own code wins over equal operations in another currency", () => {
    const p = parse([
      HEAD,
      "2026-03-01,a,-7.50 AED,-7.50,EUR",
      "2026-03-02,b,-8.06 AED,-8.06,EUR",
      "2026-03-03,c,-4.48 AED,-4.48,EUR",
    ]);
    expect(legs(p).map((l) => l?.[1])).toEqual(["AED", "AED", "AED"]);
  });

  it.each([
    ["BGN", "currency-unknown"],
    ["$", "currency-ambiguous"],
  ])("IMP-02@main-flows FR 1: a card currency column of «%s» is asked, not replaced", (mark, flag) => {
    for (const operation of ["-11.00,CHF", "-10.00,EUR"]) {
      const p = parse([BILLING, ...[1, 2, 3].map((d) => `2026-03-0${d},a,-10.00,${mark},${operation}`)], UAH);
      expect(p.events.events.map((e) => [e.currency, e.flags])).toEqual([1, 2, 3].map(() => [null, [flag]]));
    }
  });

  it("IMP-02@main-flows FR 1: a code no longer held in the card amount's header is asked, not replaced", () => {
    const p = parse(
      [
        "Date,Description,Card amount (BGN),Original amount,Original currency",
        "2026-03-01,a,-10.00,-11.00,EUR",
        "2026-03-02,b,-20.00,-22.00,EUR",
      ],
      UAH,
    );
    expect(p.events.events.map((e) => [e.currency, e.flags])).toEqual([
      [null, ["currency-unknown"]],
      [null, ["currency-unknown"]],
    ]);
  });

  it("IMP-02@main-flows FR 1: a code printed on some amounts stays theirs beside equal rows without one", () => {
    const p = parse([
      HEAD,
      "2026-03-01,a,-10.00,-10.00,UAH",
      "2026-03-02,b,-11.00,-11.00,UAH",
      "2026-03-03,c,-12.00,-12.00,UAH",
      "2026-03-04,d,-5.00 EUR,-6.00,CHF",
      "2026-03-05,e,-7.00 USD,-6.00,CHF",
    ]);
    expect(legs(p).map((l) => l?.[1])).toEqual(["UAH", "UAH", "UAH", "EUR", "USD"]);
  });

  it("IMP-02@main-flows FR 1: a row's code against the header's leaves the currency unknown", () => {
    const p = parse([
      "Date,Description,Billing amount (EUR),Billing currency,Transaction amount,Transaction currency",
      "2026-03-01,a,-10.00,USD,-11.00,CHF",
      "2026-03-02,b,-20.00,,-22.00,CHF",
    ]);
    expect(p.events.events.map((e) => [e.currency, e.flags])).toEqual([
      [null, ["currency-missing"]],
      [null, ["currency-missing"]],
    ]);
  });

  it("IMP-02@main-flows FR 1: one code printed against the caller's account leaves the empty cells unknown", () => {
    const p = parse([BILLING, "2026-03-01,a,-10.00,USD,-11.00,CHF", "2026-03-02,b,-20.00,,-22.00,CHF"], UAH);
    expect(p.events.events.map((e) => e.currency)).not.toContain("UAH");
  });
});

describe("IMP-06@main-flows FR 1: signs of the operations", () => {
  it("IMP-06@main-flows FR 1: an operation of zero is no evidence that operations are printed without a sign", () => {
    const p = parse([
      "Date,Description,Card amount (UAH),Original amount,Original currency",
      "2026-03-01,a,-10.00,-10.00,UAH",
      "2026-03-02,b,,-20.00,UAH",
      "2026-03-03,fee,-1.00,0.00,UAH",
    ]);
    expect(legs(p)).toEqual([
      ["-10.00", "UAH"],
      ["-20.00", "UAH"],
      ["-1.00", "UAH"],
    ]);
  });
});

describe("IMP-02@main-flows FR 1: guards no other test fails without (mutation testing)", () => {
  it("IMP-02@main-flows FR 1: a card currency column of two codes — each row keeps its own", () => {
    const p = parse([
      BILLING,
      "2026-03-01,a,-10.00,EUR,-11.00,CHF",
      "2026-03-02,b,-20.00,USD,-22.00,CHF",
      "2026-03-03,c,-30.00,EUR,-33.00,CHF",
    ]);
    expect(legs(p)).toEqual([
      ["-10.00", "EUR"],
      ["-20.00", "USD"],
      ["-30.00", "EUR"],
    ]);
  });

  it("IMP-02@main-flows FR 1: a card amount with an empty cell of the card currency column may take the account's", () => {
    const p = parse([BILLING, "2026-03-01,a,-10.00,EUR,-11.00,CHF", "2026-03-02,b,-20.00,,-22.00,CHF"]);
    expect([p.events.events[1]!.currency, p.events.events[1]!.currencyAbsent]).toEqual([null, undefined]);
  });

  it("IMP-02@main-flows FR 1: zero amounts are no equal amounts", () => {
    const p = parse([
      HEAD,
      ...[1, 2, 3].map((d) => `2026-03-0${d},a,0.00,0.00,EUR`),
      "2026-03-04,b,-43.00,-1.00,EUR",
    ]);
    expect(p.events.events.map((e) => e.currency)).toEqual([null, null, null, null]);
  });

  it("IMP-06@main-flows FR 1: a balance beside «Amount (UAH)» does not take the card's amount away", () => {
    const p = parse([
      "Date,Description,Amount (UAH),Balance (UAH),Foreign amount,Foreign currency",
      "2026-03-01,a,-100.00,900.00,-2.30,EUR",
      "2026-03-02,b,-50.00,850.00,-1.20,USD",
      "2026-03-03,c,-10.00,840.00,,",
    ]);
    expect(legs(p)).toEqual([
      ["-100.00", "UAH"],
      ["-50.00", "UAH"],
      ["-10.00", "UAH"],
    ]);
  });

  it("IMP-06@main-flows FR 1: a row with an unclear card currency and no card amount is not read in the operation's", () => {
    const p = parse([
      BILLING,
      "2026-03-01,a,-40.00,AED,-10.00,USD",
      "2026-03-02,b,-50.00,EUR,-51.00,USD",
      "2026-03-03,c,-60.00,EUR,-61.00,USD",
      "2026-03-04,d,,$,-5.00,USD",
    ]);
    expect(legs(p)[3]).toBeNull();
    expect(p.events.events[3]!.flags).toContain("amount-unreadable");
  });
});

describe("IMP-02@main-flows FR 1: the two guards no other case reaches", () => {
  const parse = (text: string) => parseStatement(new TextEncoder().encode(text));
  const amounts = (text: string) => parse(text).events.events.map((e) => e.legs[0]?.amount ?? null);

  it.each(["(150)", "150-", "-150"])(
    "IMP-02@main-flows FR 1: money under a header that names no amount, printed %s, keeps the conversion out of the amount",
    (cell) => {
      const read = amounts(
        "Date,Description,Paid,Currency,Foreign amount,Foreign currency,Amount in EUR\n" +
          `2026-03-01,a,${cell},UAH,-44.00,USD,-3.30\n2026-03-02,b,${cell},UAH,-55.00,USD,-4.30\n`,
      );
      expect(read).not.toContain("-3.30");
    },
  );

  it("IMP-02@main-flows FR 1: an indicator column tells the sign of a row without a card amount", () => {
    const read = amounts(
      "Date,Description,Card amount,Card currency,Original amount,Original currency,Type\n" +
        "2026-03-01,a,41.00,UAH,-41.00,UAH,Debit\n2026-03-02,b,5.00,UAH,5.00,UAH,Credit\n" +
        "2026-03-03,c,,UAH,55.00,UAH,Debit\n",
    );
    expect(read).toEqual(["-41.00", "5.00", "-55.00"]);
  });
});

describe("IMP-02@main-flows FR 1: shapes of a printed card currency", () => {
  const HEAD = "Date,Description,Card amount,Card currency,Original amount,Original currency";
  const read = (head: string, rows: readonly string[], account?: string) =>
    parseStatement(
      new TextEncoder().encode(
        [head, ...rows.map((r, i) => `2026-03-0${i + 1},s${i},${r}`)].join("\n") + "\n",
      ),
      {},
      account ? { account: { currencies: [account], multiCurrency: false } } : {},
    ).events.events.map((e) => [e.legs[0]?.amount ?? null, e.legs[0]?.currency ?? e.currency]);
  const equalUah = ["-40.00,-40.00,UAH", "-50.00,-50.00,UAH", "-60.00,-60.00,UAH"];

  it("IMP-02@main-flows FR 1: a code after a trailing minus stays the row's", () => {
    const head = "Date,Description,Card amount,Original amount,Original currency";
    const rows = ["40.00- EUR,40.00-,UAH", "50.00- EUR,50.00-,UAH", "60.00- EUR,60.00-,UAH"];
    expect(read(head, rows).map((r) => r[1])).toEqual(["EUR", "EUR", "EUR"]);
  });

  it.each([
    ["BGN", null],
    ["$", null],
    ["€", "EUR"],
  ])(
    "IMP-02@main-flows FR 1: the card amount header's (%s) holds beside one operation currency",
    (mark, to) => {
      const head = `Date,Description,Card amount (${mark}),Original amount,Original currency`;
      expect(read(head, equalUah, "UAH").map((r) => r[1])).toEqual([to, to, to]);
    },
  );

  it.each(["BGN", "$"])(
    "IMP-02@main-flows FR 1: an empty cell beside rows printing %s is asked, not the account's",
    (mark) => {
      const rows = [1, 2, 3, 4].map((n) => `-4${n}.00,${mark},-4${n}.00,USD`);
      expect(read(HEAD, [...rows, "-72.00,,-79.00,USD"], "UAH")[4]).toEqual(["-72.00", null]);
    },
  );

  it("IMP-02@main-flows FR 1: a mark in a partly filled column is asked, not told by the equal rows", () => {
    const rows = ["-10.00,$,-10.00,UAH", "-40.00,,-40.00,UAH", "-50.00,,-50.00,UAH", "-60.00,,-60.00,UAH"];
    expect(read(HEAD, rows, "UAH")[0]).toEqual(["-10.00", null]);
  });

  it("IMP-02@main-flows FR 1: «Сума операції» beside the account's amount is the operation's", () => {
    const head = "Date,Description,Сума в валюті рахунку,Валюта рахунку,Сума операції,Валюта операції";
    const rows = ["-40.00,EUR,-44.00,USD", "-50.00,EUR,-55.00,USD", "-60.00,EUR,-66.00,USD"];
    expect(read(head, rows)).toEqual([
      ["-40.00", "EUR"],
      ["-50.00", "EUR"],
      ["-60.00", "EUR"],
    ]);
  });
});
