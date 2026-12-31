// ENG-03@engine FR 5: when «only the income is signed» does not hold, an unsigned amount is not suggested as an expense.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { decideDirection, type DirectionCell, type DirectionInput, type DirectionRow } from "./decide.ts";

const row = (value: string, sign: DirectionCell["sign"]): DirectionRow => ({
  cells: [{ value: new Decimal(value), sign, word: null }],
  type: null,
  balance: null,
});
const sides = (rows: readonly DirectionRow[], more: Partial<DirectionInput> = {}) =>
  decideDirection({
    rows,
    headers: ["Amount"],
    balanceMeans: "money",
    opening: null,
    closing: null,
    headerContradicts: false,
    dateColumns: [[rows.map((_, i) => `2026-03-0${i + 1}`)]],
    others: [],
    ...more,
  }).rows.map(({ side }) => side);
const plus = [row("10", "plus-sign"), row("5", null)];

describe("sec2849: the guards of the plus rule", () => {
  it("a plus alone suggests the unsigned amount as an expense", () => {
    expect(sides(plus)).toEqual(["in", "out"]);
  });
  it.each([
    ["an opening balance", { opening: new Decimal("100") }],
    ["a closing balance", { closing: new Decimal("115") }],
  ])("%s keeps the two readings of the whole table", (_, more) => {
    expect(sides(plus, more)).toEqual(["in", "in"]);
  });
  it.each(["minus", "parentheses"] as const)("a %s beside the plus says what an expense is", (sign) => {
    expect(sides([...plus, row("-3", sign)])).toEqual(["in", "in", "out"]);
  });
});
