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

  it("ENG-06@engine FR 3: without a balance of its own it still stops the proof", () => {
    const rows = [["Jan 5", "Shop", "credit 5", ""], ...statement(AMOUNTS)];
    expect(findTables(rows)[0]).toMatchObject({ headerRecords: [0], firstRecord: 1 });
    const result = search(rows, { period });
    expect(openFields(result)).toContain("amount");
    expect(result.reading).toBeNull();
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

describe("the records of a table that does not start the file", () => {
  it("ENG-06@engine FR 3: every place in the ledger is a record of the file", () => {
    const rows = statement(AMOUNTS);
    const cells = [
      ["Date", "Text", "Amount", "Balance"],
      ["Jan 5", "Shop", "credit 5", "credit 9"],
      ...rows.slice(0, 5),
      ["", "more text", "", ""],
      ...rows.slice(5),
      ["", "Total", "1,11", ""],
      ["", "Closing balance", "", rows.at(-1)![3]!],
    ];
    const found = findTables(cells)[0]!;
    const above = 7;
    const intro = Array.from({ length: above }, () => ["Bank"]);
    const moved = {
      ...found,
      headerRecords: found.headerRecords.map((record) => record + above),
      firstRecord: found.firstRecord + above,
      lastRecord: found.lastRecord + above,
      doubts: found.doubts.map((doubt) => ({ ...doubt, record: doubt.record + above })),
    };
    const roles = { amount: 2, balance: 3 };
    const at = (table: typeof found, all: string[][]) =>
      searchTable(input(all, { period, table, answers: { table: table.firstRecord, roles } })).reading!
        .ledger;
    const plain = at(found, cells);
    const later = at(moved, [...intro, ...cells]);
    expect(plain.records.some((record) => record.continuationOf !== null)).toBe(true);
    expect(plain.records.some((record) => record.marks.includes("possible-header"))).toBe(true);
    expect(plain.failedChecks).not.toEqual([]);
    expect(plain.balances).not.toEqual([]);
    expect(later.records).toEqual(
      plain.records.map((record) => ({
        ...record,
        index: record.index + above,
        continuationOf: record.continuationOf === null ? null : record.continuationOf + above,
      })),
    );
    expect(later.failedChecks).toEqual(plain.failedChecks.map((record) => record + above));
    expect(later.balances).toEqual(
      plain.balances.map((balance) => ({ ...balance, record: balance.record + above })),
    );
  });
});

describe("the order of one day after an answer to every row", () => {
  const day = (balanceMeans: "money" | "debt", printed: "after" | "before", cents: readonly number[]) => {
    let held = 100_000;
    const rows = cents.map((amount, i) => {
      const before = held;
      held += balanceMeans === "debt" ? -amount : amount;
      return ["13.01.2026", `Shop ${i}`, money(Math.abs(amount)), money(printed === "after" ? held : before)];
    });
    const direction = cents.map((amount, row) => ({
      field: "row" as const,
      row,
      value: amount < 0 ? ("out" as const) : ("in" as const),
    }));
    return search(rows, { balanceMeans, answers: { table: 0, direction } }).reading!.chronological;
  };

  it("ENG-06@engine FR 6: a debt and a balance printed before its operation are followed too", () => {
    const inFile = [...AMOUNTS.keys()];
    expect(day("debt", "after", AMOUNTS)).toEqual(inFile);
    expect(day("money", "before", AMOUNTS)).toEqual(inFile);
    expect(day("debt", "before", AMOUNTS)).toEqual(inFile);
  });
});
