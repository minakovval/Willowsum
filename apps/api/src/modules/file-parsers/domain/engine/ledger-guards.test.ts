import { inspect } from "node:util";

import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { buildLedger, NothingToImportError, type TableLayout } from "./index.ts";

const HEADER = ["Date", "Description", "Out", "In", "Balance", "State"];
const layout = (length: number, headers: number[] = [0]): TableLayout => ({
  headerRecords: new Set(headers),
  firstRecord: 1,
  lastRecord: length - 1,
  columns: 6,
  dateColumn: 0,
  amountColumns: [2, 3],
  balanceColumn: 4,
  stateColumn: 5,
  descriptionColumns: [1],
  balanceRecords: new Set(),
  totalRecords: new Set(),
  readDate: (cell) => {
    if (cell === "") return { kind: "empty" };
    return /^\d{4}-\d{2}-\d{2}$/.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" };
  },
  readFigure: (cell) => {
    if (cell === "") return { kind: "empty" };
    return /^-?\d+(\.\d+)?$/.test(cell)
      ? { kind: "value", value: new Decimal(cell) }
      : { kind: "unreadable" };
  },
  readState: (value) => ({ pending: value === "pending", open: value !== "done" }),
});
const row = (date: string, out = "", income = "", balance = "", state = "") => [
  date,
  "Text",
  out,
  income,
  balance,
  state,
];
const read = (body: string[][], headers?: number[]) =>
  buildLedger([HEADER, ...body], layout(body.length + 1, headers));
const DATED = row("2026-03-01", "-1");

describe("ENG-02@engine FR 4, ENG-07@engine FR 7: guards of the ledger", () => {
  it("an unreadable amount or balance is unrecognised with its own reason, and its open state is listed", () => {
    const ledger = read([DATED, row("2026-03-02", "-1", "?"), row("2026-03-02", "-1", "", "?", "hold")]);
    expect(ledger.records.slice(2).map((record) => [record.class, record.reason])).toEqual([
      ["unrecognised", "amount-unreadable"],
      ["unrecognised", "balance-unreadable"],
    ]);
    expect(ledger.openStates).toEqual([{ value: "hold", records: [3] }]);
  });

  it("the chain adds every amount column, exactly, beyond the precision of a float", () => {
    const chain = (balance: string) =>
      read([row("2026-03-01", "-1", "", "9007199254740992"), row("", "-0.10", "1.10", balance)], [0, 2])
        .records[2]?.class;
    // A single undated record: no longer a header, but unrecognised (FR 4).
    expect(chain("9007199254740993")).toBe("unrecognised");
    expect(chain("9007199254740992")).toBe("header");
    const small = (balance: string) =>
      read([row("2026-03-01", "-1", "", "0"), row("", "0.1", "0.2", balance)], [0, 2]).records[2]?.class;
    expect(small("0.3")).toBe("unrecognised");
  });

  it("a record with another number of cells stops the date from being passed down", () => {
    const ledger = read([DATED, ["2026-03-05", "a", "-1"], row("", "-2"), row("", "-3")]);
    expect(ledger.records.slice(3).map((record) => record.reason)).toEqual([
      "no-date-above",
      "no-date-above",
    ]);
  });
});

describe("ENG-07@engine FR 7: what a would-be header hides", () => {
  it("a dated would-be header with an unreadable amount waits for a person", () => {
    const ledger = read([DATED, row("2026-03-02", "1,2x"), DATED], [0, 2]);
    expect(ledger.records[2]).toMatchObject({ class: "unrecognised", reason: "amount-unreadable" });
  });

  it("an undated pending would-be header with an amount is a pending operation", () => {
    const ledger = read([DATED, row("", "-12.50", "", "", "pending"), DATED], [0, 2]);
    expect(ledger.records[2]).toMatchObject({ class: "operation", marks: ["pending"], date: null });
  });

  it("a pending would-be header with an amount and an unreadable date or balance waits for a person", () => {
    const pending = [row("02/03", "-5", "", "", "pending"), row("", "-5", "", "?", "pending")];
    const ledger = read([DATED, ...pending], [0, 2, 3]);
    expect(ledger.records.slice(2).map((record) => [record.class, record.reason])).toEqual([
      ["unrecognised", "date-unreadable"],
      ["unrecognised", "balance-unreadable"],
    ]);
  });

  it("neither text nor a pending operation without a balance parts the chain; pending text stays a header", () => {
    for (const between of [row(""), row("", "-3", "", "", "pending")]) {
      const chained = [row("2026-03-01", "-1", "", "90"), between, row("02/03", "-5", "", "85")];
      expect(read(chained, [0, 3]).records[3]?.reason).toBe("date-unreadable");
    }
    expect(read([DATED, row("", "", "", "", "pending")], [0, 2]).records[2]?.class).toBe("header");
  });

  it("undated operations take the date of a dated would-be header, not an older one", () => {
    const ledger = read([DATED, row("2026-03-05"), row("", "-2"), row("", "-3")], [0, 2]);
    expect(ledger.records.slice(3).map((record) => record.date)).toEqual(["2026-03-05", "2026-03-05"]);
  });
});

describe("AGENTS.md privacy: the error of an unreadable file", () => {
  it("does not print cell texts when it is logged or serialised", () => {
    const body = [["?", "Text", "x", "", "", "SYNTHETIC-CELL"]];
    let failed: unknown;
    try {
      read(body);
    } catch (error) {
      failed = error;
    }
    expect(failed).toBeInstanceOf(NothingToImportError);
    expect((failed as NothingToImportError).ledger.openStates[0]?.value).toBe("SYNTHETIC-CELL");
    expect(inspect(failed, { depth: 6 }) + JSON.stringify(failed)).not.toContain("SYNTHETIC-CELL");
  });
});
