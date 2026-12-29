import { describe, expect, it } from "vitest";
import { gapsOf } from "./gap.ts";
import type { EngineRow } from "./readingApi.ts";

/** ENG-08@engine FR 11: a row is called broken only when nothing else explains the balances. All invented. */
const row = (record: number, amount: string, balance: string, over: Partial<EngineRow> = {}): EngineRow => ({
  record,
  row: record + 1,
  class: "operation",
  reason: null,
  marks: [],
  text: null,
  date: null,
  amount,
  fee: null,
  balance,
  currency: "EUR",
  original: null,
  pending: false,
  rateDate: null,
  ...over,
});
const broken = (rows: EngineRow[], tables = [0]) => gapsOf(rows, tables).map((b) => [b.record, b.expected]);
/** A debt: the balance grows when money is spent. */
const debt = [
  row(1, "-10", "100"),
  row(2, "-20", "120"),
  row(3, "-30", "150"),
  row(4, "-5", "155"),
  row(5, "-7", "170"),
];

describe("ENG-08@engine: the break of a running balance", () => {
  it("ENG-08@engine FR11: a balance that grows with spending has one break, in either order of the file", () => {
    expect(broken(debt)).toEqual([[5, "162"]]);
    expect(broken([...debt].reverse())).toEqual([[5, "162"]]);
  });

  it("ENG-08@engine FR11: rows that fit two readings as well claim nothing", () => {
    expect(broken([row(1, "0", "5"), row(2, "0", "5"), row(3, "0", "9")])).toEqual([]);
  });

  it("ENG-08@engine FR11: a sum counted at a rate is not compared", () => {
    const rows = [row(1, "1", "1"), row(2, "2", "3"), row(3, "3", "6")];
    expect(broken([...rows, row(4, "4", "11")])).toEqual([[4, "10"]]);
    expect(broken([...rows, row(4, "4", "11", { rateDate: "2024-05-03" })])).toEqual([]);
  });

  it("ENG-08@engine FR11: the last row of one table and the first of the next are not compared", () => {
    const rows = [row(1, "1", "1"), row(2, "2", "3"), row(3, "3", "6"), row(5, "4", "50"), row(6, "5", "55")];
    expect(broken(rows)).toEqual([[5, "10"]]);
    expect(broken(rows, [0, 5])).toEqual([]);
  });

  it("ENG-08@engine FR11: a fee or a pending row is not compared", () => {
    const rows = [row(1, "1", "1"), row(2, "2", "3"), row(3, "3", "6")];
    expect(broken([...rows, row(4, "4", "9", { fee: "1" })])).toEqual([]);
    expect(broken([...rows, row(4, "4", "6", { pending: true })])).toEqual([]);
    expect(broken([...rows, row(4, "4", "10", { pending: true }), row(5, "5", "11")])).toEqual([]);
  });

  it("ENG-08@engine FR11: a tie, or half of the pairs off, claims nothing", () => {
    expect(broken([5, 5, 5, 5, 9].map((b, i) => row(i + 1, "0", String(b))))).toEqual([]);
    expect(broken([row(1, "10", "100"), row(2, "5", "105"), row(3, "7", "200")])).toEqual([]);
  });
});
