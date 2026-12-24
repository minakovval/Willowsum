import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@PoC FR 7 (#2491), BUD-21@PoC FR 28 (#2494): beside a purchase, a charge that is empty or printed as words in
 * any number of rows stays the row's sum. Every name, amount and date is invented.
 */
const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n") + "\n");
const day = (i: number) => `2026-10-${String(i + 1).padStart(2, "0")}`;
const lines = (header: string, row: (i: number, charge: string) => string, n: number, cell: string) => [
  header,
  ...Array.from({ length: 20 }, (_, i) => `${day(i)},Shop,${row(i, i < n ? cell : "-6.16")}`),
];
const statement = (l: readonly string[]) => parseStatement(bytes(l)).events.events;
const sum = (e: ReturnType<typeof statement>[number]) => e.legs[0]?.amount ?? null;
const money = (e: ReturnType<typeof statement>[number]) => [
  sum(e),
  e.currency,
  e.original?.amount,
  e.original?.currency,
];
const legs = (l: readonly string[]) => statement(l).map(money);

const PAIRS = [
  [
    "Date,Description,Original amount,Original currency,Amount,Currency",
    (_: number, c: string) => `-8.34,CAD,${c},USD`,
  ],
  [
    "Date,Description,Amount,Currency,Original amount,Original currency",
    (_: number, c: string) => `${c},USD,-8.34,CAD`,
  ],
  [
    "Date,Description,Original amount,Original currency,Amount (USD)",
    (_: number, c: string) => `-8.34,CAD,${c}`,
  ],
] as const;

describe("IMP-05@PoC FR 7: the charge stays the row's sum beside a purchase (#2491)", () => {
  for (const [cell, name] of [
    ["", "empty"],
    ["pending", "words"],
  ] as const)
    for (const n of [1, 5, 10, 19, 20])
      it(`IMP-05@PoC FR 7: ${n} of 20 charged cells ${name} leave the pair as it is`, () => {
        for (const [header, row] of PAIRS) {
          const got = legs(lines(header, row, n, cell));
          expect(got.slice(0, n)).toEqual(Array(n).fill([null, "USD", "-8.34", "CAD"]));
          expect(got.slice(n)).toEqual(Array(20 - n).fill(["-6.16", "USD", "-8.34", "CAD"]));
          for (const e of statement(lines(header, row, n, cell)).slice(0, n))
            expect(e.flags).toContain("amount-unreadable");
        }
      });

  it("IMP-05@PoC FR 7: the only currency column named as the purchase's is not the charge's", () => {
    const header = "Date,Description,Original amount,Amount,Operation currency";
    const got = statement(lines(header, (_, c) => `-8.34,${c},CAD`, 5, ""));
    expect(got.map(money)).toEqual([
      ...Array(5).fill([null, null, "-8.34", "CAD"]),
      ...Array(15).fill(["-6.16", null, "-8.34", "CAD"]),
    ]);
    expect(got[19]!.flags).toContain("currency-missing");
  });

  it("IMP-05@PoC FR 7: a row without the charge can be filled from a column of the file", () => {
    const header = "Date,Description,Original amount,Original currency,Amount,Currency,Cashback";
    const got = statement(lines(header, (i, c) => `-8.34,CAD,${c},USD,${i + 3}.50`, 5, ""));
    expect(sum(got[0]!)).toBeNull();
    expect(got[0]!.fillers?.map((f) => f.header)).toEqual(["Cashback"]);
  });

  it("IMP-05@PoC FR 7: a file without a purchase reads words in the sum's column as before", () => {
    const got = statement(lines("Date,Description,Amount,Currency", (_, c) => `${c},USD`, 10, "pending"));
    // Half of the cells are words: no column is the amount, as on main.
    expect(got.filter((e) => sum(e) === null)).toHaveLength(20);
    expect(got.every((e) => e.original == null)).toBe(true);
  });

  it("IMP-05@PoC FR 7: the reading's version is raised, so a stored file is read again", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(19);
  });
});

describe("BUD-21@PoC FR 28: words in the charged cells do not move a history row to the purchase (#2494)", () => {
  for (const n of [1, 5, 10, 19])
    it(`BUD-21@PoC FR 28: ${n} of 20 charged cells with words are unread, the rest keep the charge`, () => {
      for (const [header, row] of PAIRS) {
        const p = parseHistory(bytes(lines(header, row, n, "pending")));
        expect(p.rows.map((r) => [r.amount, r.currency])).toEqual([
          ...Array(n).fill([null, "USD"]),
          ...Array(20 - n).fill(["-6.16", "USD"]),
        ]);
        for (const r of p.rows.slice(0, n)) expect(r.flags).toContain("amount-unreadable");
      }
    });
});

describe("IMP-05@PoC FR 7: of two currency columns each sum keeps the one its name gives it (#2491)", () => {
  const PURCHASE = ["Operation currency", "Foreign currency", "Purchase currency", "Валюта покупки"];
  const ACCOUNT = ["Account currency", "Card currency", "Billing currency", "Валюта картки"];
  it.each(PURCHASE.flatMap((p) => ACCOUNT.map((a) => [p, a] as const)))(
    "IMP-05@PoC FR 7: «%s» beside «%s»: the charge is in the account's currency",
    (p, a) => {
      for (const n of [0, 5, 20]) {
        for (const [header, row] of [
          [`Original amount,${p},Amount,${a}`, (c: string) => `-8.34,CAD,${c},USD`],
          [`Amount,${a},Original amount,${p}`, (c: string) => `${c},USD,-8.34,CAD`],
        ] as const) {
          const got = legs(lines(`Date,Description,${header}`, (_, c) => row(c), n, ""));
          expect(got).toEqual([
            ...Array(n).fill([null, "USD", "-8.34", "CAD"]),
            ...Array(20 - n).fill(["-6.16", "USD", "-8.34", "CAD"]),
          ]);
        }
      }
    },
  );
});
