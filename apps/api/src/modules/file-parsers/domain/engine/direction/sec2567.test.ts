// Security edges of the direction (ENG-03 FR 3, FR 5, FR 6; ENG-06 FR 4). Synthetic rows only.
import { Decimal } from "@willowsum/domain-kernel";
import { expect, it } from "vitest";

import {
  answerDirection,
  decideDirection,
  MAX_TYPE_VALUES,
  type DirectionInput,
  type DirectionRow,
} from "./decide.ts";

const dec = (text: string) => new Decimal(text);
const cell = (text: string) =>
  text === ""
    ? null
    : { value: dec(text), sign: text.startsWith("-") ? ("minus" as const) : null, word: null };
const row = (amount: string | string[], type: string | null = null, balance: string | null = null) => ({
  cells: [amount].flat().map(cell),
  type,
  balance: balance === null ? null : dec(balance),
});
type Row = DirectionRow;
const input = (rows: readonly Row[], more: Partial<DirectionInput> = {}): DirectionInput => ({
  rows,
  headers: rows[0]!.cells.length === 2 ? ["Debit", "Credit"] : ["Amount"],
  balanceMeans: "money",
  opening: null,
  closing: null,
  headerContradicts: false,
  dateColumns: [[rows.map((_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10))]],
  others: [],
  ...more,
});
/** Balances after each change, from 1000. */
function chained(rows: readonly Row[], changes: readonly string[]): Row[] {
  let balance = dec("1000");
  return rows.map((r, i) => ({ ...r, balance: (balance = balance.plus(changes[i]!)) }));
}

it("ENG-03@engine FR 5: a type value never answers for a row without a type", () => {
  const amounts = ["500", "1", "2", "3", "4", "5", "6"];
  const rows = amounts.map((a, i) => row(a, i === 0 ? null : "\u00000"));
  const found = decideDirection(input(chained(rows, ["500", "-1", "-2", "-3", "-4", "-5", "-6"])));
  expect(found.types.map((t) => t.rule.value)).toEqual(["out"]);
  expect(found.rows[0]).toMatchObject({ amount: null, marks: ["direction-not-stated"] });
});

it.each([
  ["neutral among types", [row("5", "Neutral"), row("7", "Sale")], 0],
  ["neutral among signed amounts", [row("-5", "Neutral"), row("7", "Sale")], 0],
  ["neutral beside two columns", [row(["5", ""], "Neutral"), row(["", "7"], "Sale")], 0],
  ["«credit» with a minus beside an unknown word", [row("-50", "кредит"), row("7", "Комісія")], 0],
  ["«credit» in the debit column", [row(["5", ""], "credit"), row(["", "7"], "credit")], 0],
])("ENG-03@engine FR 6, edge cases 1 and 7: %s asks «витрата чи дохід»", (_, rows, at) => {
  const found = decideDirection(input(rows));
  expect(found.rows[at]).toMatchObject({ amount: null, marks: ["check-side"] });
  expect(found.review).toBe(true);
  expect(found.types.some((t) => t.value === "Neutral")).toBe(false);
});

it.each([
  ["too many types", Array.from({ length: MAX_TYPE_VALUES + 1 }, (_, i) => row("1", `Shop ${i}`))],
  ["types set aside by a minus", [row("-1", "Sale"), row("-2", "Fee")]],
])("ENG-03@engine FR 5, edge case 12: %s do not hide «one direction»", (_, rows) => {
  const done = answerDirection(decideDirection(input(rows)), { field: "table", value: "as-marked" });
  expect(done.marks).toEqual(["one-direction"]);
  expect(done.review).toBe(true);
});

it("ENG-03@engine FR 5: the ends prove no type against the printed balances", () => {
  const rows = [row("10", "A"), row("20", "B"), row("30", "A"), row("5", "B")];
  const ends = { opening: dec("0"), closing: dec("15") };
  const values = (made: Row[]) => decideDirection(input(made, ends)).types.map((t) => t.rule.value);
  expect(values(rows)).toEqual(["in", "out"]);
  // The balances say the opposite for both, or do not add up at all.
  expect(values(chained(rows, ["-10", "20", "-30", "5"]))).toEqual([null, null]);
  expect(values(chained(rows, ["10", "-20", "31", "-5"]))).toEqual([null, null]);
  // A link of two rows with a type seen nowhere else does not hide the break.
  const hidden = chained([...rows, row("0", "C"), row("1", "A")], ["10", "-20", "31", "-5", "0", "1"]);
  hidden[4] = { ...hidden[4]!, balance: null };
  const found = decideDirection(input(hidden, { opening: dec("0"), closing: dec("16") }));
  expect(found.types.every((t) => t.rule.basis === "open")).toBe(true);
});

it("ENG-03@engine FR 5: a zero row does not hide a broken chain from the ends", () => {
  const rows = [row("10"), row("-20"), row("30"), row("0"), row("5")].map((r, i) =>
    i === 3 ? { ...r, cells: [{ value: dec("0"), sign: null, word: "neutral" }] } : r,
  );
  const made = chained(rows, ["10", "-20", "31", "0", "5"]);
  made[3] = { ...made[3]!, balance: null };
  const found = decideDirection(input(made, { opening: dec("0"), closing: dec("25") }));
  expect(found.rule!.basis).toBe("open");
});

it("ENG-06@engine FR 4: a running total proves nothing newest first either", () => {
  const steps = ["10", "12", "8", "15", "11", "9", "14", "7"].map(dec);
  let total = dec("0");
  const totals = steps.map((step) => (total = total.plus(step)).toFixed());
  const oldest = chained(
    totals.map((t) => row(`-${t}`)),
    totals.map((t) => `-${t}`),
  );
  const others = [steps];
  expect(decideDirection(input(oldest, { others })).rule!.basis).toBe("open");
  expect(decideDirection(input(oldest)).rule!.basis).toBe("proof");
  const dates = input(oldest).dateColumns[0]![0]!;
  const newest = input([...oldest].reverse(), {
    others: [[...others[0]!].reverse()],
    dateColumns: [[[...dates].reverse()]],
  });
  expect(decideDirection(newest).rule!.basis).toBe("open");
});

it("ENG-06@engine FR 4: rows of zero do not make up the six links", () => {
  const changes = ["-10", "-20", "30", "-40", "0", "0", "0"];
  const found = decideDirection(
    input(
      chained(
        changes.map((c) => row(c)),
        changes,
      ),
    ),
  );
  expect(found.rule!.basis).toBe("open");
});

it("ENG-03@engine FR 5, FR 6: a row the bank calls neutral may move no money, so the ends prove no type beside it", () => {
  // The truth is an income of 30 and a neutral row that moved nothing; +60 − 30 adds up to the same.
  const rows = [row("60", "Neutral"), row("30", "Alpha")];
  const found = decideDirection(input(rows, { opening: dec("0"), closing: dec("30") }));
  expect(found.types.map((t) => [t.value, t.rule.basis])).toEqual([["Alpha", "open"]]);
  expect(found.rows.map((r) => r.amount)).toEqual([null, null]);
});

/** The balance printed before each operation; null on the rows that print none. */
function chainedBefore(rows: readonly Row[], changes: readonly string[], hidden: readonly number[]): Row[] {
  let balance = dec("1000");
  return rows.map((r, i) => {
    const before = balance;
    balance = balance.plus(changes[i]!);
    return { ...r, balance: hidden.includes(i) ? null : before };
  });
}

it.each([["Sale"], [null]])(
  "ENG-03@engine FR 5: a row one possible reading of the balances leaves unchecked has no direction (type %s)",
  (type) => {
    // Read after or before the operation the balances add up alike, but only the first reading checks the last row.
    const changes = ["1", "1", "2", "1", "3", "1", "1", "1", "1", "-1"];
    const rows = changes.map((c) => row(c.replace("-", ""), type));
    const found = decideDirection(input(chainedBefore(rows, changes, [2, 4])));
    expect(found.unlinked).toEqual([0, 9]);
    expect(found.rows[9]).toMatchObject({ amount: null, marks: ["direction-open"] });
    expect(found.rows[8]!.amount?.toFixed()).toBe("1");
    expect(answerDirection(found, { field: "row", row: 9, value: "out" }).rows[9]!.amount?.toFixed()).toBe(
      "-1",
    );
  },
);

it("ENG-03@engine FR 5: a reading that fails only because a type holds both sides still stops the proof", () => {
  // The truth, oldest first. A is mostly out, but once +4 inside a sum; the balance read as «before» fits whole types.
  const operations: [string, string, boolean][] = [
    ["-1", "A", true],
    ["1", "B", true],
    ["-1", "A", true],
    ["-1", "B", false],
    ["4", "A", false],
    ["1", "B", true],
    ["-1", "A", true],
    ["1", "B", true],
    ["-2", "A", false],
    ["2", "B", false],
    ["-1", "A", true],
    ["4", "B", false],
    ["-1", "A", false],
  ];
  const made = chained(
    operations.map(([c, type]) => row(c.replace("-", ""), type)),
    operations.map(([c]) => c),
  ).map((r, i) => (operations[i]![2] ? r : { ...r, balance: null }));
  const found = decideDirection(input(made));
  expect(found.types.map((t) => t.rule.basis)).toEqual(["open", "open"]);
  expect(found.rows.every((r) => r.amount === null)).toBe(true);
});

it("ENG-03@engine FR 5: a neutral row of zero does not switch off the ends' veto on the chain", () => {
  const changes = ["-10", "20", "-30", "40", "50", "-60", "70", "80", "0"];
  const rows = changes.map((c, i) =>
    row(c.replace("-", ""), i === 8 ? "Neutral" : c.startsWith("-") ? "Fee" : "Sale"),
  );
  const made = chained(rows, changes);
  const basis = (closing: string) =>
    decideDirection(input(made, { opening: dec("1000"), closing: dec(closing) })).types.map(
      (t) => t.rule.basis,
    );
  expect(basis("1160")).toEqual(["proof", "proof"]);
  expect(basis("5")).toEqual(["open", "open"]);
});
