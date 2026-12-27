// A currency the engine does not know, or cannot tie to a column, proves nothing (ENG-07 FR 5).
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, money, openFields, search } from "./fixtures.test-helper.ts";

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

/** Two wallets in turn, each balance running by itself; `more` is one more column of the rows. */
function wallets(name: string, more: (cents: number, row: number) => string): string[][] {
  const balances = [100_000, 900_000];
  const rows = AMOUNTS.map((cents, i) => {
    balances[i % 2]! += cents;
    const code = i % 2 ? "USD" : "EUR";
    return [day(i), `Shop ${i}`, money(cents), code, money(balances[i % 2]!), more(cents, i)];
  });
  return [["Date", "Text", "Amount", "Currency", "Balance", name], ...rows];
}

describe("ENG-07@engine, FR 2: wallets beside another money column", () => {
  it("ENG-07@engine, FR 5: an unnamed money that differs leaves the currency open, not the chains", () => {
    const rows = wallets("Value", (cents) => money(cents * 3));
    const asked = search(rows);
    expect(openFields(asked)).toEqual(["currency"]);
    expect(asked.money!.currency).toMatchObject({ value: null, basis: "open" });
    expect(asked.money!.review).toBe(true);
    expect(asked.status!.status).toBe("unverified");
    const answered = search(rows, { answers: { table: 1, currency: { kind: "by-row", rest: null } } });
    expect(openFields(answered)).toEqual([]);
    expect(answered.money!.currency).toMatchObject({ value: null, basis: "person" });
    expect(answered.reading!.operations[1]!.currency).toBe("USD");
  });

  it.each<[string, string, (cents: number, row: number) => string]>([
    ["a reference", "ID", (_, row) => `REF20260113${1000 + row}`],
    ["a copy of the amount", "Value", (cents) => money(cents)],
    ["a column of zeros", "Tax", () => "0,00"],
  ])("ENG-07@engine, FR 2: %s beside them keeps the proof", (_, name, more) => {
    const result = search(wallets(name, more));
    expect(openFields(result)).toEqual([]);
    expect(result.money!.currency).toMatchObject({ value: null, basis: "proof" });
  });
});

describe("ENG-07@engine, FR 5: the currency of a fee is not that of the amounts", () => {
  it.each(["EUR", "USD"])("ENG-07@engine, FR 5: a column «Fee currency» in %s alone proves none", (code) => {
    const result = search(charged(() => code));
    // As in a file that prints no currency at all.
    expect(result.money!.currency).toMatchObject({ value: null, basis: "open" });
    expect(result.reading!.operations.every(({ currency }) => currency === null)).toBe(true);
  });

  it("ENG-07@engine, FR 5: a column «Currency» beside it still proves the amounts'", () => {
    const rows = charged(() => "EUR").map((row, i) => [...row, i ? "EUR" : "Currency"]);
    expect(search(rows).money!.currency).toMatchObject({ value: "EUR", basis: "proof" });
  });
});
