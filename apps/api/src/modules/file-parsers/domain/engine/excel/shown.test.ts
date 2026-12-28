// The cells of a book as its screen shows them (ENG-13@engine FR 7). Every value here is invented.
import { describe, expect, it } from "vitest";

import type { FoundTable } from "../table/find.ts";
import { shownBook } from "./shown.ts";
import { CELL_KINDS } from "./values.ts";

const STYLES = ["General", '"-"0.00', '0.00" DR"', '0.00" XY"'].map((code) => ({ code, shows: null }));
const TABLE = { firstRecord: 1, lastRecord: 2, columns: 4 } as FoundTable;

/** An opening line, a header, two rows: a plain number, a shown minus, letters and an unknown format. */
const CELLS = [
  ["Opening", "100", "", ""],
  ["1.5E+3", "45.5", "7", "3"],
  ["12.50", "2", "8", "4"],
];
const kinds = CELLS.map((cells, record) =>
  Uint8Array.from(cells, (value) =>
    value && !(record === 0 && value === "Opening") ? CELL_KINDS.number : CELL_KINDS.text,
  ),
);
const styleIndexes = [Uint16Array.of(0, 1, 0, 0), Uint16Array.of(0, 1, 2, 3), Uint16Array.of(0, 1, 2, 3)];
const book = shownBook({ cells: CELLS, kinds, styleIndexes }, STYLES, [TABLE]);
const signs = book.signs(TABLE);

describe("a book as shown", () => {
  it("ENG-13@engine FR 7: a shown minus signs the value and letters are kept beside it", () => {
    expect(book.cells[1]).toEqual(["1.5E+3", "-45.5", "7", "3"]);
    expect(book.cells[2]).toEqual(["12.50", "-2", "8", "4"]);
    expect(signs.word(1, 2)).toBe("DR");
    expect(signs.word(1, 1)).toBeNull();
    expect([...signs.marked]).toEqual([1, 2]);
  });

  it("ENG-13@engine edge case 7: a format that cannot be told leaves its column as stored and open", () => {
    expect([...signs.unknown]).toEqual([3]);
  });

  it("ENG-13@engine FR 7: a figure above the table is shown with its sign, and the input is not changed", () => {
    expect(book.cells[0]).toEqual(["Opening", "-100", "", ""]);
    expect(CELLS[0]![1]).toBe("100");
  });
});
