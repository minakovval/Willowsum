// ENG-03@engine FR 8: a fee the printed balances prove to be inside the amount. All data invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineOperation } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-12-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const OPENING = 5_000_000;
const money = (cents: number): string => (cents / 100).toFixed(2);

interface Row {
  /** What the account moved by. */
  readonly moved: number;
  readonly fee: number | null;
  readonly foreign: boolean;
}

/** Twelve operations, oldest first: one income, every third in euros, a fee of 2,50 on the rows 0, 4 and 7. */
const ROWS: readonly Row[] = Array.from({ length: 12 }, (_, i) => {
  const moved = i === 5 ? 90_000 : -(1500 + ((i * 733) % 9000));
  const fee = [0, 4, 7].includes(i) ? 250 : null;
  const foreign = i % 3 === 2;
  return { moved: foreign ? moved * 40 : moved, fee, foreign };
});
const CHARGED = ROWS.map((row) => row.fee !== null);
const NONE = ROWS.map(() => false);

interface File {
  readonly rows?: readonly Row[];
  /** What the balance moves by besides `moved`. */
  readonly beside?: (row: Row, i: number) => number;
  readonly feeHeader?: string;
  /** The bank's own balance before the first row is printed above the table. */
  readonly opening?: boolean;
  readonly balance?: boolean;
  readonly unsigned?: boolean;
  /** The column of the purchase amount; null — the table has none. */
  readonly purchase?: ((row: Row) => number) | null;
}

/** What the card paid for, before the fee: in euros a fortieth of what the account moved by. */
const bought = (row: Row) => (row.foreign ? row.moved / 40 : row.moved + (row.fee ?? 0));

function file({
  rows = ROWS,
  beside = () => 0,
  feeHeader = "Commission (UAH)",
  opening = true,
  balance = true,
  unsigned = false,
  purchase = bought,
}: File = {}): string[] {
  let left = OPENING;
  const body = rows.map((row, i) => {
    left += row.moved + beside(row, i);
    return [
      `${10 + i}.03.2026`,
      `Shop ${i}`,
      money(unsigned ? Math.abs(row.moved) : row.moved),
      ...(purchase ? [money(purchase(row))] : []),
      // A currency of the operation that is not the fee's: the engine then doubts the fee's currency.
      row.foreign ? "EUR" : "UAH",
      row.fee === null ? "—" : money(row.fee),
      ...(balance ? [money(left)] : []),
    ].join(";");
  });
  const header = [
    "Date",
    "Description",
    "Card currency amount (UAH)",
    ...(purchase ? ["Operation amount"] : []),
    "Operation currency",
    feeHeader,
    ...(balance ? ["Balance"] : []),
  ].join(";");
  const above = opening ? [`;Opening balance;;${money(OPENING)}`, `;Closing balance;;${money(left)}`] : [];
  return [...above, header, ...body];
}

function read(lines: readonly string[], answers: EngineAnswers = {}) {
  const reading = readEngineFile(new TextEncoder().encode(lines.join("\n")), INPUT, answers, zlibUnzip);
  const operations: EngineOperation[] = reading.tables.flatMap((table) => table.operations);
  return {
    reading,
    amounts: operations.map((own) => (own.amount === null ? null : Number(own.amount))),
    fees: operations.map((own) => (own.fee === null ? null : Number(own.fee))),
    unchecked: operations.map((own) => own.marks.includes("fee-unchecked")),
  };
}

/** The person names the columns where a chain that does not hold leaves the amount open. */
const named = (record: number, balance: number | null): EngineAnswers => ({
  tables: { [record]: { roles: { amount: 2, balance } } },
});

const MOVED = ROWS.map((row) => row.moved / 100);
const FEES = ROWS.map((row) => (row.fee === null ? null : row.fee / 100));
const NO_FEES = ROWS.map(() => null);

describe("ENG-03 a fee the balances prove to be in the amount", () => {
  it.each([
    ["beside a purchase in another currency", {}],
    ["with no other column of money", { purchase: null }],
  ])("ENG-03@engine FR 8: is recorded and not marked, %s", (_, more) => {
    const own = read(file(more));
    expect(own.fees).toEqual(FEES);
    expect(own.unchecked).toEqual(NONE);
    expect(own.amounts).toEqual(MOVED);
  });

  it("ENG-03@engine FR 8: stays marked in the oldest row where no balance before it is printed", () => {
    const own = read(file({ opening: false }));
    expect(own.fees).toEqual([null, ...FEES.slice(1)]);
    expect(own.unchecked).toEqual([true, ...NONE.slice(1)]);
    expect(own.amounts).toEqual(MOVED);
  });

  it("ENG-03@engine FR 8: is proven beside a fee that stands alone, which stays marked", () => {
    const rows: Row[] = [...ROWS, { moved: 0, fee: 250, foreign: false }];
    const own = read(file({ rows, purchase: null }), named(3, 5));
    expect(own.fees).toEqual([...FEES, null]);
    expect(own.unchecked).toEqual([...NONE, true]);
    expect(own.amounts).toEqual([...MOVED, 0]);
  });

  it("ENG-03@engine FR 8: beside the amount, is taken off the balance as before", () => {
    const own = read(
      file({ beside: (row) => -(row.fee ?? 0), purchase: (row) => bought({ ...row, fee: null }) }),
    );
    expect(own.fees).toEqual(FEES);
    expect(own.amounts).toEqual(ROWS.map((row) => (row.moved - (row.fee ?? 0)) / 100));
  });

  it.each([
    [
      "some fees are in the amounts and some beside them",
      { beside: (_: Row, i: number) => (i === 4 ? -250 : 0) },
      named(3, 5),
    ],
    ["the table has no balance", { balance: false, opening: false }, named(1, null)],
    [
      "a link beside a fee row is broken",
      { beside: (_: Row, i: number) => (i === 8 ? -100 : 0) },
      named(3, 5),
    ],
    ["the fee is in another currency", { feeHeader: "Commission (USD)" }, {}],
  ])("ENG-03@engine FR 8: stays marked where %s", (_, more, answers) => {
    const own = read(file({ purchase: null, ...more }), answers);
    expect(own.fees).toEqual(NO_FEES);
    expect(own.unchecked).toEqual(CHARGED);
  });

  it("ENG-03@engine FR 8: stays marked in a row where the gross column does not give the amount", () => {
    const own = read(file({ purchase: (row) => bought(row) + (row === ROWS[4] ? 100 : 0) }));
    expect(own.fees).toEqual(FEES.map((fee, i) => (i === 4 ? null : fee)));
    expect(own.unchecked).toEqual(ROWS.map((_, i) => i === 4));
    expect(own.amounts).toEqual(MOVED);
  });

  it("ENG-03@engine FR 8: a fee of zero is no fee and no mark", () => {
    const rows = ROWS.map((row, i) => (i === 1 ? { ...row, fee: 0 } : row));
    const own = read(file({ rows }));
    expect(own.fees[1]).toBeNull();
    expect(own.unchecked).toEqual(NONE);
  });

  it("ENG-03@engine FR 8: is recorded beside amounts printed without a sign", () => {
    // Nothing signs the oldest row, so its fee stays unproven.
    const own = read(file({ unsigned: true, purchase: null }));
    expect(own.fees).toEqual([null, ...FEES.slice(1)]);
    expect(own.unchecked).toEqual([true, ...NONE.slice(1)]);
    expect(own.amounts).toEqual([null, ...MOVED.slice(1)]);
  });
});
