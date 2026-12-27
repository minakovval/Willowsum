// ENG-08@engine FR 5: one bound of work for the whole file, whatever is read twice. Every file here is invented.
import { describe, expect, it } from "vitest";

import { findTables, newWork, readingsToShow, readOnce } from "../../domain/engine/index.ts";
import { readTable, type TableFile } from "./table.ts";

/** Days and months that read both ways: the shown reading has variants to run. */
const CELLS = [
  ["Date", "Payee", "Amount"],
  ["01/02/2026", "A", "-10.00"],
  ["03/04/2026", "B", "-5.00"],
  ["05/06/2026", "C", "-7.00"],
];
const table = findTables(CELLS)[0]!;
const input = { cells: CELLS, table, uploadedOn: "2026-12-26" };
const file: TableFile = { input, table, holds: "money", texts: [], oldYear: undefined };
const asked = { ...input, balanceMeans: "money" as const, answers: { table: table.firstRecord } };

describe("ENG-08@engine FR 5: the bound of the file's work", () => {
  it("ENG-08@engine FR 5: the search and the variants of a table are both taken off it", () => {
    const [alone, once, shared] = [newWork(), newWork(), newWork()];
    readingsToShow(asked, undefined, alone);
    readOnce(asked, once);
    readTable(file, {}, shared, []);
    expect(alone.rows).toBeLessThan(once.rows);
    expect([shared.rows, shared.walked, shared.cut]).toEqual([alone.rows, alone.walked, alone.cut]);
    // Another table goes on from what is left.
    const left = shared.rows;
    readTable(file, {}, shared, []);
    expect(newWork().rows - left).toBe(left - shared.rows);
  });

  it("ENG-08@engine FR 5: a bound already spent runs no variant and stays spent", () => {
    const spent = newWork({ rows: 0 });
    const { shown } = readTable(file, {}, spent, []);
    const variants = shown.kind === "fields" ? shown.fields.flatMap((field) => field.variants) : null;
    expect(variants).toEqual([]);
    expect(spent.cut).toBe(true);
  });
});
