// What a possible opening balance leaves open outside the search (ENG-02 FR 2, ENG-07 FR 4). Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import {
  buildLedger,
  findTables,
  layoutOf,
  readingOf,
  splitTable,
  type TableLayout,
  type TableRoles,
} from "../index.ts";

const roles: TableRoles = {
  dateColumn: 0,
  descriptionColumns: [1],
  amountColumns: [2],
  balanceColumn: 3,
  stateColumn: null,
  balanceRecords: new Set(),
  totalRecords: new Set(),
  readDate: (cell) =>
    /^\d{4}-\d\d-\d\d$/.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" },
  readFigure: (cell) =>
    /^-?\d+$/.test(cell) ? { kind: "value", value: new Decimal(cell) } : { kind: "unreadable" },
  readState: () => ({ pending: false, open: false }),
};

function read(rows: readonly string[], more: Partial<TableLayout> = {}) {
  const found = splitTable(["Date;Text;Amount;Balance", ...rows].join("\n"));
  if (found.kind !== "split") throw new Error(found.reason);
  const { records } = found.candidates[0]!;
  const cells = records.map((record) => record.cells);
  const layouts = findTables(cells).map((table) => ({ ...layoutOf(table, roles), ...more }));
  const ledger = buildLedger(cells, layouts);
  return { ledger, reading: readingOf(records, layouts, ledger) };
}

const REST = ["2026-03-14;Cafe;-10;90", "2026-03-15;Book;-5;85", "2026-03-16;Gift;20;105"];

describe("a possible opening balance", () => {
  it("ENG-02@engine FR 2: leaves the reading of a separator unproven", () => {
    expect(read(["2026-03-13;Opening balance;;100", ...REST]).reading.proven).toBe(true);
    expect(read(["2026-03-13;Zzz;100;100", ...REST]).reading.proven).toBe(false);
  });

  it("ENG-07@engine FR 4: dates that are not all true tell no order, so the last row is looked at too", () => {
    const rows = ["2026-03-13;Cafe;-10;90", "2026-03-14;Book;-5;85", "2026-03-15;Zzz;100;100"];
    const asked = (more: Partial<TableLayout>) =>
      read(rows, more).ledger.openChoices.map((choice) => choice.record);
    expect(asked({})).toEqual([]);
    expect(asked({ orderUnknown: true })).toEqual([3]);
  });
});
