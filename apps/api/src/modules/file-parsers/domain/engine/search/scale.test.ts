// How the search grows: by rows, and on tables far wider than a statement (ENG-06 FR 3: a bound by sets, not time).
import { performance } from "node:perf_hooks";

import { describe, expect, it } from "vitest";

import { expectLinearGrowth } from "../../../growth.test-helper.ts";
import { findTables } from "../table/find.ts";
import { input, money, search, statement } from "./fixtures.test-helper.ts";
import { searchTable } from "./search.ts";

/** 12 figure columns: amount, balance and ten of noise. */
const wide = (rows: number) =>
  statement(
    Array.from({ length: rows }, (_, i) => -100 - ((i * 37) % 9001)),
    (i) => Math.floor(i / 20),
  ).map((row, i) => [...row, ...Array.from({ length: 10 }, (_, k) => money(1 + ((i * (k + 3)) % 997)))]);

/** The search, with the count of cells it reads: the same on every machine. */
function counted(rows: string[][]) {
  let reads = 0;
  const watched = rows.map(
    (row) =>
      new Proxy(row, {
        get(target, key, self) {
          if (typeof key === "string" && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key, self) as unknown;
        },
      }),
  );
  const [table] = findTables(rows);
  return { result: searchTable(input(rows, { cells: watched, table: table! })), reads: () => reads };
}

const timed = <T>(run: () => T): [T, number] => {
  const start = performance.now();
  return [run(), performance.now() - start];
};

describe("growth", () => {
  it("ENG-06@engine FR 3: 5,000 rows of 12 figure columns, about linear in rows", () => {
    const small = wide(1250);
    const large = wide(5000);
    search(small);
    const [, quarter] = timed(() => search(small));
    const [result, full] = timed(() => search(large));
    console.info(`search: 1250 rows ${quarter.toFixed(0)} ms, 5000 rows ${full.toFixed(0)} ms`);
    expect(result.amount).toBe(2);
    expect(result.balance).toBe(3);
    // The work itself: as many sets for four times the rows, and four times the cells read.
    const [few, many] = [counted(small), counted(large)];
    expect(many.result.checkedSets).toBeLessThanOrEqual(few.result.checkedSets * 1.1);
    expect(many.reads()).toBeLessThan(few.reads() * 4.4);
    // By ratio only: how long it takes depends on the machine.
    expect(full).toBeLessThan(quarter * 10 + 200);
  }, 60_000);

  it.each([
    ["columns that all differ", (i: number, k: number) => money(1 + ((i * (k + 7)) % 991) + k)],
    ["columns that are disjoint pairs", (i: number, k: number) => (i % 2 === k % 2 ? money(1 + i + k) : "")],
  ])("ENG-06@engine edge case 11: 512 %s end through the bound", (_, cell) => {
    const table = (columns: number) =>
      Array.from({ length: 200 }, (_, i) => [
        "13.01.2026",
        ...Array.from({ length: columns }, (_, k) => cell(i, k)),
      ]);
    const [few, rows] = [table(127), table(511)];
    let result!: ReturnType<typeof search>;
    expectLinearGrowth(
      4,
      () => search(few),
      () => (result = search(rows)),
    );
    console.info(`search: 512 columns, ${result.checkedSets} sets`);
    expect(result.exhausted).toBe(true);
    expect(result.reading).toBeNull();
  });
});
