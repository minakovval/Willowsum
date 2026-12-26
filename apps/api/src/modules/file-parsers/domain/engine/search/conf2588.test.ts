// Confirmation round of #2588: a column alone is enough only where every row has its own link. Synthetic data only.
import { describe, expect, it } from "vitest";

import { findTables } from "../table/find.ts";
import { enumerate } from "./enumerate.ts";
import { day, lines, money } from "./fixtures.test-helper.ts";
import { readTable } from "./roles.ts";

const tableOf = (cells: readonly (readonly string[])[]) =>
  readTable(cells, findTables(cells)[0]!, new Set(), undefined);

describe("a true set is not dropped in silence", () => {
  it.each([
    ["with a header", lines("Date; Text; Amount; Fee; Balance")],
    ["without a header", []],
  ])("ENG-06@engine FR 3: a fee returned the same day does not hide another fee, %s", (_, header) => {
    // The balance stands on the last row of each day; the fee of the first day is in no checked link.
    let balance = 1_000_000;
    const amounts = [-1250, -300, 50000, -4210, -99, -15000, 2500, -760, -3300, -45, -18000, 7000];
    const rows = amounts.flatMap((amount, i) => {
      const fee = i === 0 ? -95 : 0;
      balance += amount + fee;
      const returned = [
        [day(i), "Fee", "", money(-150), ""],
        [day(i), "Fee returned", "", money(150), ""],
      ];
      const row = [day(i), "Shop", money(amount), fee ? money(fee) : "", money(balance)];
      return i === 6 ? [...returned, row] : [row];
    });
    expect(enumerate(tableOf([...header, ...rows])).survivors).toContainEqual({
      amount: { out: 2, in: 3 },
      balance: 4,
    });
  });
});

it("ENG-06@engine FR 3: past the bound of sums no wrong place of a break is named", () => {
  const some = (i: number) => 100_000 + ((i * 7919 * 3 + i * i * 31) % 9_000_007);
  let balance = 50_000_000_000;
  const rows = Array.from({ length: 40_000 }, (_, i) => {
    const credit = i % 5 === 2;
    balance += (credit ? some(i) : -some(i)) + (i === 28_000 ? 1 : 0);
    return [
      day(i % 900),
      "Shop",
      credit ? "" : money(some(i)),
      credit ? money(some(i)) : "",
      i % 8 === 0 ? money(balance) : "",
    ];
  });
  const seen = enumerate(tableOf([...lines("Date; Text; Debit; Credit; Balance"), ...rows]));
  expect(seen).toMatchObject({ survivors: [], exhausted: false });
  // The true place, or none.
  expect([null, 27_993]).toContain(seen.broken?.from ?? null);
});

describe("ENG-06@engine FR 4: only whole numbers on most rows are row numbers", () => {
  const excluded = (cell: (row: number) => string) => {
    const rows = Array.from({ length: 12 }, (_, i) => [
      day(i),
      "Shop",
      cell(i),
      money(9000 + ((i * 7919) % 997)),
    ]);
    return readTable(rows, findTables(rows)[0]!, new Set(), undefined).figures.get(2)!.excluded;
  };
  it("ENG-06@engine FR 4: amounts with cents that grow by one on every row are money", () => {
    expect(excluded((i) => money(1000 + i * 100))).toBeNull();
  });
  it("ENG-06@engine FR 4: whole amounts that grow by one on a few rows are money", () => {
    expect(excluded((i) => (i % 3 === 0 ? String(10 + i / 3) : ""))).toBeNull();
  });
  it("ENG-06@engine FR 4: whole numbers that grow by one on every row are row numbers", () => {
    expect(excluded((i) => String(i + 1))).toBe("row-number");
  });
});
