import { describe, expect, it } from "vitest";

import { typedDates, type SheetCell } from "./dates.ts";
import { CELL_KINDS } from "./values.ts";

const typed = (text: string): SheetCell => ({ text, kind: CELL_KINDS.date });
const worded = (text: string): SheetCell => ({ text, kind: CELL_KINDS.text });
const empty: SheetCell = { text: "", kind: CELL_KINDS.empty };

describe("typed dates", () => {
  it("ENG-13@engine FR 2: all typed with a day after 12 is proven; empty cells and «-» do not count", () => {
    expect(typedDates([typed("2026-04-03"), empty, worded("-"), typed("2026-04-25 10:30:00")])).toEqual({
      state: "proven",
      cells: ["2026-04-03", "", "", "2026-04-25 10:30:00"],
    });
  });

  it("ENG-13@engine edge case 8: all typed and every day up to 12 is an open field with both readings", () => {
    const found = typedDates([typed("2026-04-03 08:00:00"), typed("2026-05-05")]);
    expect(found).toEqual({
      state: "open",
      options: [
        {
          order: "stored",
          cells: [
            { kind: "typed", iso: "2026-04-03 08:00:00" },
            { kind: "typed", iso: "2026-05-05" },
          ],
        },
        {
          order: "swapped",
          cells: [
            { kind: "typed", iso: "2026-03-04 08:00:00" },
            { kind: "typed", iso: "2026-05-05" },
          ],
        },
      ],
      examples: [{ row: 0, stored: "2026-04-03 08:00:00", swapped: "2026-03-04 08:00:00" }],
    });
  });

  it("ENG-13@engine edge case 5: typed and text dates give the question with «3 квітня» and «4 березня»", () => {
    const found = typedDates([typed("2026-04-03"), typed("2026-06-05"), worded("25/03/2026")]);
    if (found.state !== "open") throw new Error(found.state);
    expect(found.examples[0]).toEqual({ row: 0, stored: "2026-04-03", swapped: "2026-03-04" });
    for (const { cells } of found.options) expect(cells[2]).toEqual({ kind: "text", text: "25/03/2026" });
  });

  it("ENG-13@engine edge case 4: text dates alone are left to the reader of text dates, nothing is proven", () => {
    expect(typedDates([worded("03/04/2026"), worded("05/04/2026")])).toEqual({ state: "text" });
    expect(typedDates([worded("03/04/2026")], { otherColumns: [[typed("2026-04-25")]] }).state).toBe("text");
  });

  it("ENG-13@engine FR 2: a day after 12 among text dates proves nothing for typed cells", () => {
    const found = typedDates([typed("2026-04-25"), worded("03/04/2026"), typed("2026-04-02")]);
    if (found.state !== "open") throw new Error(found.state);
    expect(found.options[1].cells[0]).toEqual({ kind: "typed", iso: "2026-04-25" });
    expect(found.options[1].cells[2]).toEqual({ kind: "typed", iso: "2026-02-04" });
  });

  it("ENG-13@engine FR 2: the period or a proven second date column confirms the stored order", () => {
    const cells = [typed("2026-04-03"), typed("2026-04-05")];
    const april = { from: "2026-04-01", to: "2026-04-30" };
    expect(typedDates(cells, { period: april }).state).toBe("proven");
    // Both readings fit a whole year, and a period the stored dates leave proves nothing.
    expect(typedDates(cells, { period: { from: "2026-01-01", to: "2026-12-31" } }).state).toBe("open");
    expect(typedDates(cells, { period: { from: "2026-03-01", to: "2026-03-31" } }).state).toBe("open");
    expect(typedDates(cells, { otherColumns: [[typed("2026-04-04"), typed("2026-04-15")]] }).state).toBe(
      "proven",
    );
    for (const other of [
      [typed("2026-04-04")],
      [typed("2026-04-15"), worded("16/04/2026")],
      [worded("25/04/2026")],
    ]) {
      expect(typedDates(cells, { otherColumns: [other] }).state).toBe("open");
    }
  });

  it("ENG-13@engine FR 2: an impossible typed date and a formula are no typed cells", () => {
    expect(typedDates([typed("2026-02-31")]).state).toBe("text");
    const found = typedDates([typed("2026-04-25"), { text: "=A1", kind: CELL_KINDS.formula }]);
    expect(found.state).toBe("open");
  });
});
