// Findings of the security review of #2612 (ENG-07 FR 2, FR 10): a state the file prints is never passed over, and a
// printed figure that agrees with nothing never stands beside «verified».
import { describe, expect, it } from "vitest";

import { Decimal } from "@willowsum/domain-kernel";

import type { DirectionCell } from "../direction/decide.ts";
import { AMOUNTS, day, input, money } from "./fixtures.test-helper.ts";
import { searchTable, type SearchResult, type TableAnswers } from "./search.ts";
import { signOutside } from "./state.ts";

const run = (cells: string[][], answers: Partial<TableAnswers> = {}, around: number[] = []) => {
  const base = input(cells, { around });
  return searchTable({ ...base, answers: { table: base.table.firstRecord, ...answers } });
};
const SIGNED: Partial<TableAnswers> = {
  roles: { amount: 2, balance: null },
  direction: [{ field: "table", value: "as-marked" }],
};
const plain = (heads: string[], states: (i: number) => string[]) => [
  ["Date", "Payee", "Amount", ...heads],
  ...AMOUNTS.slice(0, 10).map((cents, i) => [day(i), `Shop ${i}`, money(cents), ...states(i)]),
];
const values = (result: SearchResult) =>
  result.open.flatMap((field) => (field.field === "state" ? [field.value] : []));
const pending = (result: SearchResult) =>
  result.reading!.operations.flatMap((operation) => (operation.pending ? [operation.record] : []));

describe("states, security review of #2612", () => {
  it("ENG-07@engine, FR 10: one unknown word does not hide a state column under an unknown header", () => {
    const state = (i: number) => [i === 4 ? "Declined" : i === 5 ? "Expired" : "Completed"];
    const result = run(plain(["Transaction status"], state), SIGNED);
    expect(values(result)).toEqual(["Declined", "Expired"]);
    expect(pending(result)).toEqual([5, 6]);
  });

  it("ENG-07@engine, FR 10: a column of state words beside a named one is read too", () => {
    const result = run(
      plain(["Status", "Qa"], (i) => ["Booked", i === 4 ? "Declined" : "Booked"]),
      SIGNED,
    );
    expect(values(result)).toEqual(["Booked | Declined"]);
    expect(pending(result)).toEqual([5]);
  });

  it("ENG-07@engine, FR 10: a state printed on the second line of an operation is the state of it", () => {
    const cells = plain(["Status"], (i) => [i === 4 ? "" : "Booked"]);
    cells.splice(6, 0, ["", "second line", "", "Declined"]);
    const asked = run(cells, SIGNED);
    expect(asked.open).toMatchObject([{ field: "state", value: "Declined", record: 5 }]);
    expect(pending(asked)).toEqual([5]);
    const told = run(cells, { ...SIGNED, states: [{ value: "Declined", meaning: "void" }] });
    expect(told.reading!.operations.map((operation) => operation.record)).not.toContain(5);
  });

  it("ENG-07@engine, FR 2: turnovers wrong by less than the pending rows do not leave the file verified", () => {
    let balance = 100_000;
    const rows = AMOUNTS.map((cents, i) => {
      balance += cents;
      return [day(i), `Shop ${i}`, money(cents), "Booked", money(balance)];
    });
    const total = (sign: number) =>
      AMOUNTS.filter((cents) => cents * sign > 0).reduce((all, cents) => all + Math.abs(cents), 0);
    const file = (off: number) => [
      ["Total credit", money(total(1) + off)],
      ["Total debit", money(total(-1) + off)],
      ["Date", "Payee", "Amount", "Status", "Balance"],
      ["", "Opening balance", "", "", "1000,00"],
      ...rows,
      [day(20), "Shop 20", "-500,00", "Pending", ""],
      ["", "Closing balance", "", "", money(balance)],
    ];
    const told: Partial<TableAnswers> = { states: [{ value: "Pending", meaning: "pending" }] };
    expect(run(file(0), told, [0, 1]).status!.status).toBe("verified");
    expect(run(file(20_000), told, [0, 1]).status!.status).toBe("unverified");
    // A difference bigger than the pending rows is a real one.
    expect(run(file(90_000), told, [0, 1]).status!.status).toBe("mismatch");
  });

  /** Booked rows that move the balance, then one «Pending» of 30,00 with this balance after it. */
  const moving = (cents: readonly number[], show: (c: number, i: number) => string, repeated = false) => {
    let balance = 100_000;
    const rows = cents.map((c, i) => [day(i), `Shop ${i}`, show(c, i), "Booked", money((balance += c))]);
    const last = [day(cents.length), "Shop", "30,00", "Pending", repeated ? money(balance) : ""];
    return [["Date", "Payee", "Amount", "Status", "Balance"], ...rows, last];
  };

  it("ENG-07@engine, FR 10: a pending row whose sign the file does not tell is asked about, not guessed", () => {
    const bare = (c: number) => money(Math.abs(c));
    const spent = AMOUNTS.slice(0, 12).map((c) => -Math.abs(c));
    const result = run(moving(spent, bare));
    expect(result.reading!.operations.at(-1)).toMatchObject({ pending: true, amount: null });
    expect(result.open.map(({ field }) => field)).toContain("direction");
    // A column with one printed sign whose other rows go both ways tells nothing either.
    const cell = (size: string, sign: "-" | null = null) => ({
      cells: [{ value: new Decimal(size), sign, word: null } as DirectionCell],
      type: null,
    });
    const inside = [cell("-5", "-"), cell("7"), cell("9")];
    const amounts = ["-5", "7", "-9"].map((amount) => new Decimal(amount));
    expect(signOutside(inside, amounts, [cell("3")])).toEqual([null]);
    // Nor does one where nothing beside the size is printed, though all its rows went one way.
    const spentBoth = [new Decimal("-7"), new Decimal("-9")];
    expect(signOutside([cell("7"), cell("9")], spentBoth, [cell("3")])).toEqual([null]);
  });

  it("ENG-07@engine, FR 10: a chain too short to prove rules no state out", () => {
    const cells = moving(AMOUNTS.slice(0, 4), money, true);
    const result = run(cells, { roles: { amount: 2, balance: 4 } });
    expect(result.open).toContainEqual(
      expect.objectContaining({ field: "state", variants: ["pending", "void", "passed"] }),
    );
  });
});
