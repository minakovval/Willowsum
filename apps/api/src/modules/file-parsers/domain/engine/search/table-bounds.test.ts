// Guards of the search: a row taken for a header line, and files of many tables. Synthetic data only.
import { describe, expect, it } from "vitest";

import { findTables } from "../table/find.ts";
import { AMOUNTS, day, input, money, openFields, search, signed, statement } from "./fixtures.test-helper.ts";
import { searchTable } from "./search.ts";

/** The first row is written in words, so the table finder takes it for a header line. */
const HEADED = [["Jan 5", "Shop", "credit 5", "credit 9"], ...statement(AMOUNTS)];
const period = ["2026-01-01", "2026-02-28"] as const;

describe("a row taken for a header line", () => {
  it("ENG-06@engine FR 3: its money is not left out of a proven result", () => {
    expect(findTables(HEADED)[0]).toMatchObject({ headerRecords: [0], firstRecord: 1 });
    const result = search(HEADED, { period });
    expect(openFields(result)).toContain("amount");
    expect(result.reading).toBeNull();
  });

  it("ENG-06@engine FR 3: with a person's roles it is an operation whose direction is asked", () => {
    const answers = { table: 1, roles: { amount: 2, balance: 3 } };
    const result = search(HEADED, { period, answers });
    expect(result.reading!.operations.map(({ record }) => record)).toEqual([...HEADED.keys()]);
    expect(openFields(result)).toContain("direction");
    const direction = [{ field: "table", value: "as-marked" }] as const;
    const answered = search(HEADED, { period, answers: { ...answers, direction } });
    expect(signed(answered)[0]).toBe("5.00");
  });

  it("ENG-06@engine FR 3: a header line that holds money but no readable date stops the proof", () => {
    let balance = 900;
    const held = statement([100, ...AMOUNTS]).map(([date, text, amount], i) => {
      balance += [100, ...AMOUNTS][i]!;
      return [date!, text!, amount!, money(balance)];
    });
    const rows = [["Montag", "Shop", "credit 5", "credit 9"], ...held];
    expect(findTables(rows)[0]).toMatchObject({ headerRecords: [0], firstRecord: 1 });
    expect(search(rows, { period }).amount).toBeNull();
  });
});

describe("a file of many tables", () => {
  /** Tables of 8 rows under headers of other widths, so each is a table of its own. */
  const tables = (count: number): string[][] =>
    Array.from({ length: count }, (_, i) => {
      const more = i % 2 ? [["Note"], ["x"]] : [[], []];
      const rows = statement(AMOUNTS.slice(0, 8)).map((row) => [...row, ...more[1]!]);
      return [["Date", "Text", "Amount", "Balance", ...more[0]!], ...rows];
    }).flat();

  it("ENG-06@engine FR 3: a search reads the records of its own table only", () => {
    const cells = tables(40);
    const found = findTables(cells);
    expect(found).toHaveLength(40);
    const last = found.at(-1)!;
    const seen = new Set<number>();
    const watched = new Proxy(cells, {
      get(target, key, self) {
        if (typeof key === "string" && /^\d+$/.test(key)) seen.add(Number(key));
        return Reflect.get(target, key, self) as unknown;
      },
    });
    const result = searchTable(input(cells, { cells: watched, table: last }));
    expect(result.amount).toBe(2);
    expect(Math.min(...seen)).toBe(Math.min(...last.headerRecords));
    expect(result.reading!.operations[0]!.record).toBe(last.firstRecord);
    expect(result.reading!.operations[0]!.date).toBe(day(0).split(".").reverse().join("-"));
  });
});

describe("guards of the proof", () => {
  it("ENG-06@engine FR 3: a set whose chain an unread record breaks still rivals the proven one", () => {
    // Column 4 holds the amounts without their signs, and a date stands in one of its cells.
    const rows = statement(AMOUNTS).map((row, i) => [
      ...row,
      i === 10 ? "12.01.2026" : row[2]!.replace("-", ""),
    ]);
    const result = search(rows);
    expect(openFields(result)).toContain("amount");
    expect(result.reading).toBeNull();
  });

  it("ENG-06@engine FR 3: two balances that the amounts move alike stay open", () => {
    const rows = statement(AMOUNTS);
    let held = 80_000;
    const cells = rows.map((row, i) => [...row, money((held += AMOUNTS[i]!))]);
    const result = search(cells);
    expect(openFields(result)).toEqual(["balance"]);
    expect(result.balance).toBeNull();
  });

  it("ENG-06@engine FR 4: a header that names a price gives no proven direction", () => {
    const table = (name: string) => [["Date", "Text", name, "Balance"], ...statement(AMOUNTS)];
    expect(search(table("Amount")).direction!.rows.every((row) => row.rule.basis === "proof")).toBe(true);
    expect(search(table("Price")).direction?.rows.some((row) => row.rule.basis === "proof") ?? false).toBe(
      false,
    );
  });
});
