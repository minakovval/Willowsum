import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import type { HistoryReadOptions } from "../domain/index.ts";
import { parseHistory } from "./parse-history.ts";

/**
 * BUD-21@PoC FR 28 (#2515, #2549): a row takes a currency column only when it is of the sum's side — by the names, or,
 * where they do not say, by the place beside the sum; else the sum stays and the currency is marked, never written
 * silently. Every name, sum and date is invented.
 */
const parse = (header: string, rows: readonly string[], corrections: HistoryReadOptions = {}) =>
  parseHistory(
    new TextEncoder().encode(
      [`Date,Category,${header}`, ...rows.map((r, i) => `2026-10-0${i + 5},Food,${r}`)].join("\n") + "\n",
    ),
    {},
    corrections,
  );
const read = (header: string, rows: readonly string[], corrections: HistoryReadOptions = {}) =>
  parse(header, rows, corrections).rows.map((r) => [r.amount, r.currency]);

const BOUGHT = [
  ["-8.34", "CAD"],
  ["-10.00", "CAD"],
];
const CHARGED = [
  ["-6.16", "USD"],
  ["-7.40", "USD"],
];
const TWO = ["-8.34,CAD,-6.16,USD", "-10.00,CAD,-7.40,USD"];
const swap = (rows: readonly string[]) =>
  rows.map((r) => {
    const [a, b, c, d] = r.split(",");
    return [c, d, a, b].join(",");
  });

/** Two sums, each with its currency beside it: the side whose names are not in any list is told by the place. */
const BESIDE = [
  ["Orig amount", "Orig currency", "Total", "Currency"],
  ["Kwota transakcji", "Waluta transakcji", "Kwota", "Waluta"],
  ["Foreign amount", "Foreign currency", "Total", "Currency"],
  ["Foreign amount", "Foreign currency", "Debit", "Currency"],
  ["Foreign amount", "Foreign currency", "Списано", "Currency"],
  ["Foreign amount", "Foreign currency", "Paid", "Currency"],
  ["Foreign amount", "Foreign currency", "Settlement amount", "Settlement currency"],
  ["Foreign amount", "Foreign currency", "Charged amount", "Charged currency"],
  ["Сума покупки", "Валюта покупки", "Сума списання", "Валюта списання"],
  ["Purchase", "Purchase currency", "Amount", "Currency"],
  ["Operation", "Operation currency", "Amount", "Currency"],
  ["Local", "Local currency", "Amount", "Currency"],
  ["Transaction", "Transaction currency", "Amount", "Currency"],
  ["Kwota operacji", "Waluta operacji", "Amount", "Currency"],
] as const;

describe.each(BESIDE)("BUD-21@PoC FR 28: «%s», «%s», «%s», «%s» (#2549)", (p, pc, c, cc) => {
  const orders = [
    { header: [p, pc, c, cc].join(","), rows: TWO, bought: 3, charged: 5 },
    { header: [c, cc, p, pc].join(","), rows: swap(TWO), bought: 5, charged: 3 },
  ];
  it.each(orders)("BUD-21@PoC FR 28: the sum picked keeps its own currency ($header)", (o) => {
    expect(read(o.header, o.rows, { amountColumn: o.bought })).toEqual(BOUGHT);
    expect(read(o.header, o.rows, { amountColumn: o.charged })).toEqual(CHARGED);
    const system = parse(o.header, o.rows);
    expect(system.rows.map((r) => [r.amount, r.currency])).toEqual(
      system.amountColumn!.chosen === o.bought ? BOUGHT : CHARGED,
    );
  });
  it.each(orders)("BUD-21@PoC AC53: a gap in the charge lends no other side's currency ($header)", (o) => {
    const gaps = [o.rows[0]!, o.rows[1]!, o.rows[0]!].map((r, i) =>
      i === 1
        ? r
            .split(",")
            .map((x, j) => (j === o.charged - 3 ? "" : x))
            .join(",")
        : r,
    );
    for (const r of parse(o.header, gaps).rows.filter((x) => x.amount !== null))
      expect(r.currency).toBe(["-8.34", "-10.00"].includes(r.amount!) ? "CAD" : "USD");
  });
});

describe("BUD-21@PoC FR 28: a third sum or currency does not stop telling the sides (#2515)", () => {
  it.each([
    ["Tax amount", ["0.50", "0.60"]],
    ["Card currency", ["USD", "USD"]],
  ])("BUD-21@PoC FR 28: beside «%s»", (third, cells) => {
    const header = `Foreign amount,Foreign currency,Amount,Currency,${third}`;
    const rows = TWO.map((r, i) => `${r},${cells[i]}`);
    expect(read(header, rows)).toEqual(CHARGED);
    expect(read(header, rows, { amountColumn: 3 })).toEqual(BOUGHT);
  });
});

/** Nothing proves whose the currency is: the sum stays, the currency is none and the row is marked. */
const unsure = (header: string, rows: readonly string[], amountColumn: number, sums: readonly string[]) => {
  const p = parse(header, rows, { amountColumn });
  expect(p.rows.map((r) => r.amount)).toEqual(sums);
  for (const r of p.rows) {
    expect(r.currency).toBeNull();
    expect(r.flags).toContain("currency-missing");
  }
  return p;
};

describe("BUD-21@PoC FR 28: one currency column beside a sum named a purchase (#2549)", () => {
  const rows = ["-8.34,CAD,-6.16", "-10.00,CAD,-7.40"];
  it("BUD-21@PoC FR 28: between the two sums it is neither's", () => {
    const header = "Original amount,Currency,Amount";
    const charge = unsure(header, rows, 5, ["-6.16", "-7.40"]);
    // The charge is the account's by its name: the matched account's currency may still be lent (AC 53).
    expect(charge.rows.map((r) => r.currencyUnknown)).toEqual([undefined, undefined]);
    const bought = unsure(header, rows, 3, ["-8.34", "-10.00"]);
    expect(bought.rows.map((r) => r.currencyUnknown)).toEqual([true, true]);
  });

  it.each(["Kwota transakcji,Kwota,Waluta", "Orig amount,Total,Currency"])(
    "BUD-21@PoC FR 28: «%s»: beside the second sum, it is not the purchase's",
    (header) => {
      const both = ["-8.34,-6.16,USD", "-10.00,-7.40,USD"];
      const bought = unsure(header, both, 3, ["-8.34", "-10.00"]);
      expect(bought.rows.map((r) => r.currencyUnknown)).toEqual([true, true]);
      expect(read(header, both, { amountColumn: 4 })).toEqual(CHARGED);
    },
  );

  it("BUD-21@PoC FR 28: the same sum in both columns is no question", () => {
    expect(read("Orig amount,Total,Currency", ["-6.16,-6.16,USD", "-7.40,-7.40,USD"])).toEqual(CHARGED);
  });
});

describe("BUD-21@PoC FR 28: names and place (#2549)", () => {
  it("BUD-21@PoC FR 28: names that contradict the place prove nothing", () => {
    const rows = ["CAD,-6.16,USD,-8.34", "CAD,-7.40,USD,-10.00"];
    unsure("Foreign currency,Amount,Currency,Foreign amount", rows, 4, ["-6.16", "-7.40"]);
  });

  it("BUD-21@PoC FR 28: two currency columns that nothing ties to the sums prove nothing", () => {
    const rows = ["-8.34,-6.16,CAD,USD", "-10.00,-7.40,CAD,USD"];
    unsure("Orig sum,Total,First currency,Second currency", rows, 3, ["-8.34", "-10.00"]);
  });

  it("BUD-21@PoC FR 28: a sum whose name says its currency keeps it in a row with no other sum", () => {
    const rows = ["-21.00,,", "-20.00,18.80,CHF"];
    expect(read("Amount (EUR),Amount (Foreign Currency),Type Foreign Currency", rows)).toEqual([
      ["-21.00", "EUR"],
      ["-20.00", "EUR"],
    ]);
  });

  it("BUD-21@PoC FR 28: a currency column named as the purchase's is not lent to a charge with no purchase", () => {
    const rows = ["-950.50,,EUR", ",-8.40,EUR", "-12.50,,EUR"];
    const got = read("Card amount,Operation amount,Operation currency", rows, { amountColumn: 3 });
    expect([got[0], got[2]]).toEqual([
      ["-950.50", null],
      ["-12.50", null],
    ]);
  });

  it("BUD-21@PoC FR 28: a currency column that repeats the sum's word is the sum's («Total currency»)", () => {
    const rows = ["-6.16,USD,-6.16,USD", "-7.40,USD,-7.40,USD"];
    for (const amountColumn of [3, 5])
      expect(read("Total,Total currency,Amount,Currency", rows, { amountColumn })).toEqual(CHARGED);
  });

  it("BUD-21@PoC FR 28: the currency the person named stays", () => {
    const rows = ["-8.34,CAD,-6.16", "-10.00,CAD,-7.40"];
    expect(
      read("Original amount,Currency,Amount", rows, { columns: [{ column: 4, role: "currency" }] }),
    ).toEqual([
      ["-6.16", "CAD"],
      ["-7.40", "CAD"],
    ]);
  });

  it("BUD-21@PoC FR 28: the reading carries the engine version of the sides", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(28);
  });
});

describe("BUD-21@PoC FR 28: a column that names no sum is no second side of one currency column", () => {
  it.each([
    ["Transaction amount", "Quantity"],
    ["Transaction amount", "Discount"],
    ["Operation amount", "Reward points"],
    ["Purchase amount", "Tip"],
    ["Сума операції", "Бонуси"],
  ])("BUD-21@PoC FR 28: «%s,Currency,%s» keeps the file's currency", (sum, other) => {
    expect(read(`${sum},Currency,${other}`, ["-8.34,USD,1", "-10.00,USD,2"])).toEqual([
      ["-8.34", "USD"],
      ["-10.00", "USD"],
    ]);
  });
});

describe("BUD-21@PoC FR 28: a count, a discount or a limit with two decimals is no second sum either", () => {
  it.each([
    "Quantity",
    "Discount",
    "Бонуси",
    "Tip",
    "Tips",
    "Points",
    "Installments",
    "Store number",
    "Miles",
    "Price",
    "Interest",
    "Limit",
    "Доступно",
    "Знижка",
  ])("BUD-21@PoC FR 28: «Transaction amount,Currency,%s» keeps the file's currency", (other) => {
    expect(read(`Transaction amount,Currency,${other}`, ["-8.34,USD,0.00", "-10.00,USD,1.50"])).toEqual([
      ["-8.34", "USD"],
      ["-10.00", "USD"],
    ]);
  });
});
