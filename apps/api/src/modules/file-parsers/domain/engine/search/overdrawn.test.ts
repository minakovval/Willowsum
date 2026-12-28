// Marks of the amounts against balances printed without a sign (ENG-06@engine FR 3). Every row here is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import type { DirectionInput } from "../direction/decide.ts";
import { belowZero, markedSides, marksAgainstBalance, type MarkColumn } from "./overdrawn.ts";

const AMOUNTS = [-10, -5, 100, -20, -7, 15, -3, -8];
const dec = (value: number) => new Decimal(String(value));

/** Unsigned amounts and balances of an account that starts at `start`. */
function input(start: number, word: (amount: number) => string | null = () => null): DirectionInput {
  let balance = start;
  return {
    rows: AMOUNTS.map((amount) => ({
      cells: [{ value: dec(Math.abs(amount)), sign: null, word: word(amount) }],
      type: null,
      balance: dec(Math.abs((balance += amount))),
    })),
    headers: ["Amount"],
    balanceMeans: "money",
    opening: null,
    closing: null,
    headerContradicts: false,
    dateColumns: [[AMOUNTS.map((_, i) => `2026-05-1${i}`)]],
    others: [],
  };
}
const column = (out: string, into: string, beside = true): MarkColumn => ({
  marks: AMOUNTS.map((amount) => (amount < 0 ? out : into)),
  beside,
});

describe("marks against unsigned balances", () => {
  it.each([
    ["D", "C"],
    ["DR.", "CR."],
  ])("ENG-06@engine FR 3: «%s» and «%s» that every link refutes are told as against", (out, into) => {
    expect(marksAgainstBalance(input(-2000), [column(out, into)], true)?.says).toBe("against");
  });

  it("ENG-06@engine FR 3: words beside the amount are weighed the same way", () => {
    const words = (amount: number) => (amount < 0 ? "Debit" : "Credit");
    expect(marksAgainstBalance(input(-2000, words), [], true)?.says).toBe("against");
    expect(marksAgainstBalance(input(1000, words), [], true)).toBeNull();
  });

  it("ENG-06@engine FR 3: bare marks the balances prove are taken only beside the amount", () => {
    expect(marksAgainstBalance(input(1000), [column("D", "C")], true)?.says).toBe("with");
    expect(marksAgainstBalance(input(1000), [column("D", "C", false)], true)).toBeNull();
    expect(marksAgainstBalance(input(1000), [column("D", "C")], false)).toBeNull();
  });

  it("ENG-06@engine FR 3: a column with a row of no mark, or a signed balance, says nothing", () => {
    const gap = { marks: ["D", "D", "", "D", "D", "C", "D", "D"], beside: true };
    expect(marksAgainstBalance(input(-2000), [gap], true)).toBeNull();
    const signed = input(-2000);
    const rows = signed.rows.map((row) => ({ ...row, balance: row.balance!.negated() }));
    expect(marksAgainstBalance({ ...signed, rows }, [column("D", "C")], true)).toBeNull();
  });

  it("ENG-05@engine FR 7: below zero turns every balance and keeps a printed minus", () => {
    const turned = belowZero({ ...input(-2000), opening: dec(2000), closing: dec(-1938) });
    expect(turned.rows.map(({ balance }) => balance!.toFixed())).toEqual([
      "-2010",
      "-2015",
      "-1915",
      "-1935",
      "-1942",
      "-1927",
      "-1930",
      "-1938",
    ]);
    expect([turned.opening!.toFixed(), turned.closing!.toFixed()]).toEqual(["-2000", "-1938"]);
  });

  it("ENG-06@engine FR 3: marks that too few rows prove are not adopted", () => {
    const few = {
      ...input(1000),
      rows: input(1000).rows.slice(0, 2),
      dateColumns: [[["2026-05-10", "2026-05-11"]]],
    };
    expect(marksAgainstBalance(few, [{ marks: ["D", "D"], beside: true }], true)).toBeNull();
  });

  /** Two debits whose balances rise from the first row to the second. */
  const two = (more: readonly object[], dates: readonly string[]): DirectionInput => ({
    ...input(0),
    rows: [100, 110].map((balance, i) => ({
      cells: [{ value: dec(10), sign: null, word: "Debit" }],
      type: null,
      balance: dec(balance),
      ...more[i],
    })),
    dateColumns: [[dates]],
  });

  it("ENG-06@engine FR 3: without an order of the dates one of the two orders does not refute the marks", () => {
    expect(marksAgainstBalance(two([], ["2026-05-10", "2026-05-10"]), [], true)).toBeNull();
  });

  it("ENG-06@engine FR 3: a step between the balances of two accounts tells nothing about the marks", () => {
    const parts = two([{ part: "a" }, { part: "b" }], ["2026-05-10", "2026-05-11"]);
    expect(marksAgainstBalance(parts, [], true)).toBeNull();
  });

  it.each([
    ["two texts nobody reads are asked", "Dt", "CRDT", "against"],
    ["words of a state are no marks", "Booked", "Pending", undefined],
    ["a whole word the balances agree with names both sides", "Debit", "XX", undefined],
  ])("ENG-06@engine FR 3: %s", (_, out, into, says) => {
    expect(marksAgainstBalance(input(1000), [column(out, into)], true)?.says).toBe(says);
  });

  it("ENG-06@engine FR 3: a text that stands in one row only is no mark", () => {
    const whole = input(1000);
    const short = {
      ...whole,
      rows: whole.rows.slice(0, 5),
      dateColumns: [[whole.dateColumns[0]![0]!.slice(0, 5)]],
    };
    const marks = { ...column("Dt", "CRDT"), marks: column("Dt", "CRDT").marks.slice(0, 5) };
    expect(marksAgainstBalance(short, [marks], true)).toBeNull();
  });

  /** Three amounts, the second with a printed plus, each with the word given. */
  const plussed = (words: readonly (string | null)[]): DirectionInput => ({
    ...input(1000),
    rows: input(1000)
      .rows.slice(0, 3)
      .map((row, i) => ({
        ...row,
        type: null,
        cells: [{ value: dec(10), sign: i === 1 ? ("plus-sign" as const) : null, word: words[i]! }],
      })),
  });

  it.each([
    ["words of the amounts", ["Debit", null, "Debit"], [], ["out", "in", "out"]],
    [
      "a column of marks",
      [null, null, null],
      [{ marks: ["D", "", "D"], beside: true }],
      ["out", "in", "out"],
    ],
    ["nothing else", [null, null, null], [], [null, "in", null]],
  ])("ENG-06@engine FR 3: a printed plus is the side of its row beside %s", (_, words, columns, sides) => {
    expect(markedSides(plussed(words), columns)).toEqual(sides);
  });
});
