import { describe, expect, it } from "vitest";

import { decideNumberColumn, readNumberCell } from "./column.ts";

describe("security review of ENG-03 numbers", () => {
  it("ENG-03@engine FR 4: a total equal in both readings proves nothing", () => {
    const { rule } = decideNumberColumn({ cells: ["1.234", "-1.234"], totals: [{ cell: "0" }] });
    expect(rule).toMatchObject({ basis: "open", because: "no-proof" });
  });

  it("ENG-03@engine FR 7: an Excel number longer than an amount is unreadable, never rounded", () => {
    for (const cell of ["9".repeat(21), "9".repeat(63), `0.${"1".repeat(19)}`]) {
      const of = decideNumberColumn({ cells: [cell], excel: true });
      expect(readNumberCell(of, cell).reading.kind, cell).toBe("unreadable");
    }
  });

  it("an Excel zero has no sign, as a zero written as text", () => {
    const { reading } = readNumberCell(decideNumberColumn({ cells: ["-0"], excel: true }), "-0");
    expect(reading.kind === "value" && reading.value.isNegative()).toBe(false);
  });

  it("the shared answer for an unreadable cell cannot be changed", () => {
    const answer = readNumberCell(decideNumberColumn({ cells: ["5"] }), "abc");
    expect([answer, answer.reading, answer.marks].every(Object.isFrozen)).toBe(true);
  });
});
