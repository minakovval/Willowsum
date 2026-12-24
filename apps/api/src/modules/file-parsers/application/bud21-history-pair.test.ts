import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import { parseHistory } from "./parse-history.ts";

/**
 * BUD-21@PoC FR 28 (#2408; owner, 2026-12-22): a history file that prints a purchase beside the charge — a row's sum
 * and currency come from one side. Every name, amount and date is invented.
 */
const parse = (lines: readonly string[], amountColumn?: number) =>
  parseHistory(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    amountColumn === undefined ? {} : { amountColumn },
  );
const money = (p: ReturnType<typeof parse>) => p.rows.map((r) => [r.amount, r.currency]);

const PAIR = [
  "Date,Category,Account,Original amount,Original currency,Amount,Currency",
  "2026-10-05,Food,Card,-8.34,CAD,-6.16,USD",
  "2026-10-06,Food,Card,-10.00,CAD,-7.30,USD",
];

describe("BUD-21@PoC FR 28: the sum and the currency of a history row come from one side (#2408)", () => {
  it("BUD-21@PoC FR 28: the charge in the account's currency is the row's sum", () => {
    const p = parse(PAIR);
    expect(money(p)).toEqual([
      ["-6.16", "USD"],
      ["-7.30", "USD"],
    ]);
    expect(p.amountColumn!.chosen).toBe(6);
    expect(p.amountColumn!.variants.map((v) => v.column)).toEqual([6, 4]);
  });

  it("BUD-21@PoC FR 28: the person's choice of the purchase's column takes the purchase's currency", () => {
    const p = parse(PAIR, 4);
    expect(money(p)).toEqual([
      ["-8.34", "CAD"],
      ["-10.00", "CAD"],
    ]);
  });

  it("BUD-21@PoC FR 28: a purchase's column with no currency of its own borrows none from the account", () => {
    const lines = [
      "Date,Category,Original amount,Amount,Currency",
      "2026-10-05,Food,-8.34,-6.16,USD",
      "2026-10-06,Food,-10.00,-7.30,USD",
    ];
    expect(money(parse(lines))).toEqual([
      ["-6.16", "USD"],
      ["-7.30", "USD"],
    ]);
    const chosen = parse(lines, 3);
    expect(money(chosen)).toEqual([
      ["-8.34", null],
      ["-10.00", null],
    ]);
    for (const r of chosen.rows) expect(r.currencyUnknown).toBe(true);
  });

  it("BUD-21@PoC FR 28: without a currency of the account the charge is the sum, the purchase keeps its own", () => {
    const lines = [
      "Date,Category,Original amount,Original currency,Amount",
      "2026-10-05,Food,-8.34,CAD,-6.16",
      "2026-10-06,Food,-10.00,CAD,-7.30",
    ];
    expect(money(parse(lines))).toEqual([
      ["-6.16", null],
      ["-7.30", null],
    ]);
    expect(money(parse(lines, 3))).toEqual([
      ["-8.34", "CAD"],
      ["-10.00", "CAD"],
    ]);
  });

  it("BUD-21@PoC FR 28: the charge chosen beside «Payment currency» takes that currency, not the purchase's", () => {
    const lines = [
      "Date,Category,Orig amount,Orig currency,Amount,Payment currency",
      "2026-10-05,Food,-8.34,CAD,-6.16,USD",
      "2026-10-06,Food,-80.01,MXN,-4.41,USD",
    ];
    expect(money(parse(lines, 5))).toEqual([
      ["-6.16", "USD"],
      ["-4.41", "USD"],
    ]);
  });

  it("BUD-21@PoC FR 28: a history file with one sum per row is read as before", () => {
    const p = parse([
      "Date,Category,Amount,Currency",
      "2026-10-05,Food,-6.16,USD",
      "2026-10-06,Food,-7.30,USD",
    ]);
    expect(money(p)).toEqual([
      ["-6.16", "USD"],
      ["-7.30", "USD"],
    ]);
  });

  it("BUD-21@PoC AC53: the system takes the charge also beside the purchase's currency, the purchase stays a choice", () => {
    const lines = [
      "Date,Category,Original amount,Original currency,Amount",
      "2026-10-05,Food,-8.34,CAD,-6.16",
      "2026-10-06,Food,-10.00,CAD,-7.30",
    ];
    const p = parse(lines);
    expect(p.amountColumn!.system).toBe(5);
    expect(p.amountColumn!.variants.map((v) => v.column)).toEqual([5, 3]);
    // The charge's currency is named nowhere: none, not the purchase's and not unknown for good — the account's applies.
    expect(money(p)).toEqual([
      ["-6.16", null],
      ["-7.30", null],
    ]);
    for (const r of p.rows) expect(r.currencyUnknown).toBeUndefined();
  });

  it("BUD-21@PoC AC53: a row with an empty charge stays unread and marked, the purchase does not stand in", () => {
    // The statement reading tells the pair apart while few charges are empty.
    const p = parse([
      "Date,Category,Original amount,Original currency,Amount",
      "2026-10-05,Food,-8.34,CAD,",
      ...Array.from({ length: 9 }, (_, i) => `2026-10-${i + 11},Food,-1${i}.00,CAD,-${i + 2}.30`),
    ]);
    expect(p.amountColumn!.chosen).toBe(5);
    expect(money(p).slice(0, 2)).toEqual([
      [null, null],
      ["-2.30", null],
    ]);
    expect(p.rows[0]!.flags).toContain("amount-unreadable");
  });

  it("BUD-21@PoC AC53: the charge leads where the file's currency column is the purchase's", () => {
    const lines = [
      "Дата,Категорія,Сума в валюті операції,Валюта,Сума в валюті картки",
      "2026-10-05,Food,-8.34,CAD,-6.16",
      "2026-10-06,Food,-10.00,CAD,-7.30",
    ];
    const p = parse(lines);
    expect([p.amountColumn!.system, p.amountColumn!.variants.map((v) => v.column)]).toEqual([5, [5, 3]]);
    expect(money(p)).toEqual([
      ["-6.16", null],
      ["-7.30", null],
    ]);
    expect(money(parse(lines, 3))).toEqual([
      ["-8.34", "CAD"],
      ["-10.00", "CAD"],
    ]);
  });

  it("BUD-21@PoC FR 28: the reading's version is raised, so a stored history file is read again", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(18);
  });
});
