// The state of a row (ENG-07 FR 10): taken from a state column alone, proven by the balance only as «moved or not».
import { describe, expect, it } from "vitest";

import { DomainError } from "@willowsum/domain-kernel";

import { AMOUNTS, input, money, search, signed } from "./fixtures.test-helper.ts";
import type { SearchResult, TableAnswers } from "./search.ts";

type Row = readonly [cents: number, state: string, balance?: "as-if-passed" | "repeated" | "none"];

/** Date, payee, amount, state and the balance from 1000,00 moved by the rows in `moving` states. */
function file(rows: readonly Row[], moving: readonly string[] = ["Booked", ""], header = "Status") {
  let balance = 100000;
  const body = rows.map(([cents, state, shown], i) => {
    const moved = moving.includes(state);
    if (moved) balance += cents;
    const kind = shown ?? (moved ? "repeated" : "none");
    const printed =
      kind === "none" ? "" : money(kind === "as-if-passed" && !moved ? balance + cents : balance);
    return [`2026-03-${String(i + 1).padStart(2, "0")}`, `Shop ${i}`, money(cents), state, printed];
  });
  return [
    ["Date", "Payee", "Amount", header, "Balance"],
    ["", "Opening balance", "", "", "1000,00"],
    ...body,
    ["", "Closing balance", "", "", money(balance)],
  ];
}

const booked = (n: number, state = "Booked"): Row[] =>
  Array.from({ length: n }, (_, i) => [AMOUNTS[i % AMOUNTS.length]!, state]);

const run = (cells: string[][], states?: TableAnswers["states"], answers: Partial<TableAnswers> = {}) =>
  search(cells, {
    answers: { table: input(cells).table.firstRecord, ...answers, ...(states && { states }) },
  });
/** Without balances the person names the columns. */
const NO_BALANCE = { roles: { amount: 2, balance: null } };

const stateFields = (result: SearchResult) =>
  result.open.flatMap((field) => (field.field === "state" ? [field] : []));
const pending = (result: SearchResult) => result.reading!.operations.filter((operation) => operation.pending);
const moved = (result: SearchResult) =>
  result.reading!.operations.filter((operation) => !operation.pending).map(({ record }) => record);
const notPassing = (result: SearchResult) =>
  result.report.filter((row) => row.reason === "state-not-passing").map((row) => row.record);

describe("states", () => {
  it("ENG-07@engine, AC 6: two rows outside the chain, answered as pending, leave the file verified", () => {
    const cells = file([...booked(28), [-3000, "Pending"], [-5000, "Pending"]]);
    const asked = run(cells);
    expect(stateFields(asked)).toMatchObject([
      { value: "Pending", record: 30, count: 2, variants: ["pending", "void", "passed"] },
    ]);
    expect(asked.status!.groups[0]!.status).not.toBe("verified");
    expect(pending(asked)).toHaveLength(2);
    const answered = run(cells, [{ value: "Pending", meaning: "pending" }]);
    expect(stateFields(answered)).toEqual([]);
    expect(answered.status!.groups[0]!.status).toBe("verified");
    expect(pending(answered).map((operation) => operation.record)).toEqual([30, 31]);
    expect(moved(answered)).toHaveLength(28);
  });

  it("ENG-07@engine, FR 10: a balance printed on a row outside the chain leaves «pending or not» open", () => {
    for (const shown of ["none", "repeated", "as-if-passed"] as const) {
      const asked = run(file([...booked(20), [-3000, "Pending", shown], ...booked(2)]));
      // Without a balance on the row the chain proves nothing about it.
      const variants = shown === "none" ? ["pending", "void", "passed"] : ["pending", "void"];
      expect(stateFields(asked)).toMatchObject([{ value: "Pending", variants }]);
      expect(pending(asked)).toHaveLength(1);
      expect(asked.status!.groups[0]!.status).toBe("unverified");
    }
  });

  it("ENG-07@engine, FR 10: an unknown value the chain proves as moved is not asked about", () => {
    const result = run(file([...booked(20), [-3000, "Zorg"], ...booked(2)], ["Booked", "Zorg"]));
    expect(stateFields(result)).toEqual([]);
    expect(pending(result)).toEqual([]);
    expect(moved(result)).toHaveLength(23);
    expect(result.status!.groups[0]!.status).toBe("verified");
  });

  it("ENG-07@engine, AC 11: booked is not asked about; the two other values are, and leave the list", () => {
    const rows: Row[] = [...booked(20), [-1500, "Declined", "repeated"], [-2500, "Cancelled", "repeated"]];
    const asked = run(file(rows));
    expect(stateFields(asked)).toMatchObject([
      { value: "Declined", variants: ["void", "pending"] },
      { value: "Cancelled", variants: ["void", "pending"] },
    ]);
    const answered = run(file(rows), [
      { value: "Declined", meaning: "void" },
      { value: "Cancelled", meaning: "void" },
    ]);
    expect(answered.reading!.operations).toHaveLength(20);
    expect(notPassing(answered)).toEqual([22, 23]);
    expect(answered.status!.groups[0]!.status).toBe("verified");
  });

  it("ENG-07@engine, AC 15: without balances an unfamiliar value is asked about with an example row", () => {
    const cells = [
      ["Date", "Payee", "Amount", "Status"],
      ["2026-03-01", "Shop", "-12,00", "Completed"],
      ["2026-03-02", "Cafe", "-13,00", "Declined"],
      ["2026-03-03", "Kiosk", "-14,00", "Completed"],
    ];
    const asked = run(cells, undefined, NO_BALANCE);
    expect(stateFields(asked)).toMatchObject([
      { value: "Declined", record: 2, count: 1, variants: ["void", "pending", "passed"] },
    ]);
    expect(pending(asked).map((operation) => operation.record)).toEqual([2]);
    const answered = run(cells, [{ value: "Declined", meaning: "passed" }], NO_BALANCE);
    expect(stateFields(answered)).toEqual([]);
    expect(answered.reading!.operations.map((operation) => operation.record)).toEqual([1, 2, 3]);
    expect(pending(answered)).toEqual([]);
  });

  it("ENG-07@engine, edge case 5: a balance that holds with one of two pending rows does not add up", () => {
    let balance = 100000;
    const rows = [...booked(20), [-3000, "Pending"] as Row, [-5000, "Pending"] as Row];
    const cells = file(rows, ["Booked", "Pending"]);
    // The balance counts the first pending row and not the second.
    for (const [i, [cents]] of rows.entries()) {
      if (i !== 21) balance += cents;
      cells[i + 2]![4] = money(balance);
    }
    cells.at(-1)![4] = money(balance);
    const result = run(cells);
    expect(result.status!.groups[0]).toMatchObject({ status: "mismatch" });
    expect(result.status!.groups[0]!.difference).not.toBeNull();
  });

  it("ENG-07@engine, edge case 6: «Reversal» without a state column is an operation like the purchase", () => {
    const cells = [
      ["Date", "Description", "Amount"],
      ["2026-03-01", "Shop", "-50,00"],
      ["2026-03-02", "Reversal", "50,00"],
    ];
    const result = run(cells, undefined, { roles: { amount: 2, balance: null } });
    expect(result.reading!.operations.map((operation) => operation.record)).toEqual([1, 2]);
    expect(stateFields(result)).toEqual([]);
  });

  it("ENG-07@engine, edge case 9: an unknown value without balances is shown, not imported silently", () => {
    const cells = [
      ["Date", "Payee", "Amount", "Status"],
      ["2026-03-01", "Shop", "-12,00", "Booked"],
      ["2026-03-02", "Cafe", "-13,00", "Zorg"],
    ];
    const result = run(cells, undefined, NO_BALANCE);
    expect(stateFields(result)).toMatchObject([{ value: "Zorg", variants: ["passed", "pending", "void"] }]);
    expect(result.reading!.operations).toHaveLength(2);
    expect(pending(result).map((operation) => operation.record)).toEqual([2]);
  });

  it("ENG-07@engine, edge case 10: a file of pending rows only is not recorded as booked", () => {
    const result = run(file(booked(20, "Pending"), [], "Status"));
    expect(stateFields(result)).toMatchObject([{ value: "Pending", count: 20 }]);
    // No balance beside a settled row: nothing is read by itself.
    expect(result.reading).toBeNull();
    const told = run(file(booked(20, "Pending"), [], "Status"), [{ value: "Pending", meaning: "pending" }], {
      ...NO_BALANCE,
      direction: [{ field: "table", value: "as-marked" }],
    });
    expect(pending(told)).toHaveLength(20);
    expect(moved(told)).toEqual([]);
    expect(told.status!.status).toBe("unverified");
  });

  it("ENG-07@engine, edge case 11: «Hold» outside the chain is asked about as pending or not passing", () => {
    const result = run(file([...booked(20), [-3000, "Hold", "repeated"], ...booked(3)]));
    expect(stateFields(result)).toMatchObject([{ value: "Hold", variants: ["pending", "void"] }]);
  });

  it("ENG-07@engine, FR 10: a pending operation without a date is an operation without a date", () => {
    const cells = file([...booked(20), [-1250, "Pending"]]);
    cells[22]![0] = "";
    const answered = run(cells, [{ value: "Pending", meaning: "pending" }]);
    expect(pending(answered)).toMatchObject([{ record: 22, date: null }]);
    expect(signed(answered).at(-1)).toBe("-12.50");
    expect(answered.status!.groups[0]!.status).toBe("verified");
  });

  it("ENG-07@engine, FR 10: two state columns are read as one value", () => {
    const cells = [
      ["Date", "Payee", "Amount", "Status", "State"],
      ["2026-03-01", "Shop", "-12,00", "Booked", "Booked"],
      ["2026-03-02", "Cafe", "-13,00", "Booked", "Declined"],
    ];
    const result = run(cells);
    expect(stateFields(result)).toMatchObject([{ value: "Booked | Declined", variants: expect.anything() }]);
    expect(stateFields(result)).toHaveLength(1);
  });

  it("ENG-07@engine, FR 4: a printed figure that only rows set aside could explain never leaves «verified»", () => {
    const rows: Row[] = [...booked(20), [-30000, "Declined"]];
    const out = booked(20).filter(([cents]) => cents < 0).length;
    const read = (debits: number) => {
      const cells = [["Number of debits", String(debits)], ...file(rows)];
      return search(cells, {
        around: [0],
        answers: { table: input(cells).table.firstRecord, states: [{ value: "Declined", meaning: "void" }] },
      }).status!.groups[0]!;
    };
    expect(read(out)).toMatchObject({ status: "verified" });
    expect(read(out + 1)).toMatchObject({ status: "unverified", reason: "state-figure" });
    expect(read(out + 2)).toMatchObject({ status: "mismatch" });
  });

  it("ENG-07@engine, FR 10: the chain does not book a row without a date", () => {
    const cells = file([...booked(20), [-3000, "Zorg"], ...booked(2)], ["Booked", "Zorg"]);
    cells[22]![0] = "";
    const result = run(cells);
    expect(stateFields(result)).toMatchObject([{ value: "Zorg" }]);
    expect(pending(result)).toMatchObject([{ record: 22, date: null }]);
    expect(result.status!.groups[0]!.status).not.toBe("verified");
  });

  it("ENG-07@engine, FR 10: an answer that names no value, repeats one or is ruled out is refused", () => {
    const cells = file([...booked(20), [-3000, "Hold", "repeated"], ...booked(2)]);
    const refused: TableAnswers["states"][] = [
      [{ value: "Nothing", meaning: "void" }],
      [
        { value: "Hold", meaning: "void" },
        { value: "Hold", meaning: "void" },
      ],
      [{ value: "Hold", meaning: "passed" }],
      [{ value: "Booked", meaning: "void" }],
      [{ value: "Hold", meaning: "maybe" as never }],
    ];
    for (const states of refused) {
      expect(() => run(cells, states)).toThrow(DomainError);
      expect(() => run(cells, states)).not.toThrow(/Hold|Nothing|Booked/);
    }
  });

  it("ENG-07@engine, FR 10: an empty state is an operation as any other", () => {
    const cells = file([...booked(20), [-700, ""]]);
    const result = run(cells);
    expect(stateFields(result)).toEqual([]);
    expect(moved(result)).toHaveLength(21);
  });
});
