// Several currencies in one balance column, each with its own running balance. Synthetic rows only.
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, money, openFields, search } from "./fixtures.test-helper.ts";

const CODES = ["EUR", "USD", "GBP"] as const;

/** Rows of `count` currencies in turn, each balance running by itself from its own start. */
function several(count: number, column = "Currency"): string[][] {
  const balances = CODES.map((_, i) => 100_000 * (i + 1) * (i + 1));
  const rows = AMOUNTS.map((amount, i) => {
    const part = i % count;
    balances[part]! += amount;
    return [day(i), `Shop ${i}`, money(amount), CODES[part]!, money(balances[part]!)];
  });
  return [["Date", "Text", "Amount", column, "Balance"], ...rows];
}

const status = (rows: string[][]) => search(rows).status!;

describe("ENG-07@engine, FR 2: a running balance of each currency in one column", () => {
  it.each([2, 3])("ENG-07@engine, FR 2: %i currencies are chained apart and nothing breaks", (count) => {
    const result = search(several(count));
    expect(openFields(result)).toEqual([]);
    expect(result.status!.status).toBe("unverified");
    expect(result.chain).toBe("holds");
    expect(result.reading!.operations.map((o) => o.amount!.toFixed(2))).toEqual(
      AMOUNTS.map((cents) => money(cents).replace(",", ".")),
    );
    expect(result.money!.currency).toMatchObject({ value: null, basis: "proof" });
    expect(result.reading!.operations[1]!.currency).toBe("USD");
  });

  it("ENG-07@engine, FR 2: newest first is read the same way", () => {
    const [header, ...rows] = several(2);
    expect(status([header!, ...rows.reverse()]).status).toBe("unverified");
  });

  it("ENG-07@engine, FR 4: a row missing inside one currency stays a mismatch with its difference and place", () => {
    const rows = several(2);
    const [gone] = rows.splice(9, 1);
    const group = status(rows).groups[0]!;
    expect(group.status).toBe("mismatch");
    expect(group.difference!.value).toBe(gone![2]!.replace(",", ".").replace(/\.00$/, ""));
    // The link of that currency across the gap.
    expect(group.review).toEqual([7, 10]);
  });

  it("ENG-07@engine, FR 8: a column that is not a currency of the rows never splits the chain", () => {
    expect(status(several(2, "Original currency")).status).toBe("mismatch");
    const branches = several(2).map((row, i) =>
      i ? [...row.slice(0, 3), i % 2 ? "North" : "South", row[4]!] : row,
    );
    expect(status(branches).status).toBe("mismatch");
    // One balance, a purchase currency beside it: the chain stays whole and breaks at its missing row.
    let balance = 100_000;
    const rows = AMOUNTS.map((amount, i) => {
      balance += amount;
      return [day(i), `Shop ${i}`, money(amount), i % 2 ? "EUR" : "USD", money(balance)];
    });
    rows.splice(8, 1);
    expect(status([["Date", "Text", "Amount", "Currency", "Balance"], ...rows]).status).toBe("mismatch");
  });

  it("ENG-07@engine, FR 2: one currency cannot be answered for rows that print their own", () => {
    expect(() =>
      search(several(2), { answers: { table: 1, currency: { kind: "one", code: "EUR" } } }),
    ).toThrow();
  });
});
