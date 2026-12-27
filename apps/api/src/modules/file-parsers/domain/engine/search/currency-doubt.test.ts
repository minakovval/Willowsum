// A currency the engine does not know, or cannot tie to a column, proves nothing (ENG-07 FR 5).
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, money, search } from "./fixtures.test-helper.ts";

/** Every row pays a fee of 1,00 beside its amount; `said` is the text of the fee's currency. */
function charged(said: (row: number) => string, beside = false): string[][] {
  let balance = 100_000;
  const rows = AMOUNTS.map((cents, i) => {
    balance += cents - 100;
    const fee = beside && said(i) ? `1,00 ${said(i)}` : "1,00";
    return [day(i), `Shop ${i}`, money(cents), money(balance), fee, ...(beside ? [] : [said(i)])];
  });
  return [["Date", "Text", "Amount", "Balance", "Fee", ...(beside ? [] : ["Fee currency"])], ...rows];
}

const marked = (cells: string[][]): number[] =>
  search(cells).reading!.operations.flatMap(({ marks }, i) => (marks.includes("fee-unchecked") ? [i] : []));

describe("ENG-07@engine, FR 5: a fee beside a currency the engine does not know", () => {
  it.each(["RMB", "NIS", "CNH", "₿", "DEM"])(
    "ENG-07@engine, FR 5: «%s» on a row no link checks is marked",
    (unknown) => {
      expect(marked(charged((row) => (row === 0 ? unknown : "EUR")))).toEqual([0]);
      expect(marked(charged((row) => (row === 0 ? unknown : "")))).toEqual([0]);
    },
  );

  it.each(["RMB", "₿"])("ENG-07@engine, FR 5: «%s» beside the number of the fee is marked", (unknown) => {
    expect(marked(charged((row) => (row === 0 ? unknown : ""), true))).toEqual([0]);
  });

  it("ENG-07@engine, FR 5: the text the checked fees print themselves raises no mark", () => {
    expect(marked(charged(() => "RMB"))).toEqual([]);
    expect(marked(charged(() => ""))).toEqual([]);
    expect(marked(charged(() => "EUR"))).toEqual([]);
  });
});
