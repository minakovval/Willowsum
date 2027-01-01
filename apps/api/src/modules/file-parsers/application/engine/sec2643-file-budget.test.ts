// ENG-08@engine FR 5: one bound of work for the whole file, whatever is read twice. Every file here is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { findTables, newWork, readingsToShow, readOnce } from "../../domain/engine/index.ts";
import { compose, type Source } from "./compose.ts";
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

  it("ENG-08@engine FR 5: a file read again with the signs asked goes on from what the first reading left", () => {
    const cells = [
      ["Money at the end", "995.00"],
      ["Date", "Description", "Amount"],
      ["2026-06-13", "Item a", "10.00"],
      ["2026-06-14", "Item b", "5.00"],
      ["2026-06-15", "Item c", "-30.00"],
      ["2026-06-16", "Item d", "20.00"],
    ];
    const source: Source = {
      cells,
      sheets: [{ name: "", start: 0 }],
      tables: findTables(cells),
      excel: () => new Set(),
      numeric: () => false,
      rowOf: (record) => record + 1,
    };
    const spentBy = (asked: object) => {
      const work = newWork();
      const answers = { tables: { "2": { roles: { amount: 2, balance: null } } } };
      const given = {
        uploadedOn: "2026-07-01",
        account: { id: "a", currency: "EUR", holds: "money" as const },
      };
      const made = compose(source, { ...given, ...asked }, answers, (v) => (v ? new Decimal(v) : null), work);
      return { spent: newWork().rows - work.rows, fields: made.open.map(({ field }) => field) };
    };
    const [twice, once] = [spentBy({}), spentBy({ askSigns: true })];
    expect(twice.fields).toEqual(once.fields);
    expect(twice.fields).toContain("direction");
    expect(twice.spent).toBeGreaterThan(once.spent);
  });
});
