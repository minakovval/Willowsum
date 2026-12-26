// Guards of PR #2595: a code beside another figure proves no currency of the account, and the work of the currency
// pass stays that of the cells. The work is counted, not timed. Synthetic data.
import { afterEach, describe, expect, it, vi } from "vitest";

import { day, input, lines, money, openFields } from "./fixtures.test-helper.ts";
import { searchTable, type SearchInput, type TableAnswers } from "./search.ts";

const read = (cells: string[][], answers: object = {}, more: Partial<SearchInput> = {}) => {
  const own = input(cells, more);
  return searchTable({ ...own, answers: { table: own.table.firstRecord, ...answers } as TableAnswers });
};

/** Purchases in CHF, the debit in another money and its balance: nothing names the money of the account. */
function abroad(debit: string): string[][] {
  let balance = 500_000;
  const rows = Array.from({ length: 24 }, (_, i) => {
    const spent = -(1000 + ((i * 737) % 9001));
    const debited = Math.round(spent * 0.92) - 1;
    balance += debited;
    return [day(i), "Shop", money(spent), "CHF", money(debited), money(balance)];
  });
  return [["Date", "Text", "Amount", "Currency", debit, "Balance"], ...rows];
}

describe("the currency of a purchase is not silently the account's", () => {
  it.each(["Booked", "Billing amount"])("IMP-06@engine FR 3: «%s» with a balance stays open", (debit) => {
    const cells = abroad(debit);
    const open = read(cells);
    expect(open.amount).toBe(4);
    expect(open.chain).toBe("holds");
    expect(open.money!.currency).toMatchObject({ basis: "open", value: null });
    expect(open.money!.review).toBe(true);
    expect(openFields(open)).toContain("currency");
    expect(open.reading!.operations.every((operation) => operation.currency === null)).toBe(true);

    const told = read(cells, { currency: { kind: "one", code: "EUR" } });
    // The first row has no balance before it, so its direction is asked.
    const second = told.reading!.operations[1]!;
    expect(second).toMatchObject({ currency: "EUR", original: { currency: "CHF" } });
    expect(second.original!.amount.toFixed(2)).toBe("17.37");
    expect(second.amount!.toFixed(2)).toBe("-15.99");
  });

  it("IMP-06@engine FR 3: without a balance and without known names the currency is asked too", () => {
    const cells = abroad("Booked").map((row) => row.slice(0, 5));
    cells[0]![2] = "Spent";
    const roles = { amount: 4, balance: null };
    expect(openFields(read(cells, { roles }))).toContain("currency");
    const told = read(cells, { roles, currency: { kind: "one", code: "EUR" } });
    expect(told.money!.currency).toMatchObject({ basis: "person", value: "EUR" });
  });

  it("ENG-06@engine FR 9: a code beside the only figure still proves the currency", () => {
    const cells = lines(
      "Date; Text; Amount; Currency; Fee; Reference",
      "13.01.2026; A; -20,00; CHF; 0,10; 7001",
      "14.01.2026; B; -30,00; CHF; 0,20; 7005",
      "15.01.2026; C; -10,00; CHF; 0,30; 7002",
    );
    const result = read(cells, { roles: { amount: 2, balance: null } });
    expect(result.money!.currency).toMatchObject({ basis: "proof", value: "CHF" });
  });
});

describe("guards no other test fails without", () => {
  const roles = { amount: 2, balance: null };

  it("ENG-06@engine FR 9: rows the balance verifies stay operations beside a differing conversion", () => {
    const cells = abroad("Amount in EUR").map(([date, text, , , debited, balance], i) =>
      i === 0
        ? ["Date", "Text", "Amount", "Amount in EUR", "Balance"]
        : [date!, text!, debited!, money(-500 - i), balance!],
    );
    const result = read(cells, { roles: { amount: 2, balance: 4 } }, { lines: ["Account EUR"] });
    expect(result.chain).toBe("holds");
    const verified = result.reading!.operations.filter((operation) => operation.record > 1);
    expect(verified).toHaveLength(23);
  });

  it("IMP-06@engine FR 3: a chosen account the file never prints is no proof, though the balance holds", () => {
    const cells = abroad("Booked").map(([date, text, , code, debited, balance], i) =>
      i === 0 ? ["Date", "Text", "Amount", "Currency", "Balance"] : [date!, text!, debited!, code!, balance!],
    );
    const result = read(cells, {}, { chosenCurrency: "EUR" });
    expect(result.chain).toBe("holds");
    expect(result.money!.currency).toMatchObject({ basis: "open", value: null });
  });

  it("ENG-06@engine FR 9: a sign against the code of its row leaves the currency of the row open", () => {
    const cells = lines(
      "Date; Text; Amount; Currency",
      "13.01.2026; A; -20,00 €; CHF",
      "14.01.2026; B; -30,00; CHF",
      "15.01.2026; C; -10,00; EUR",
    );
    const { operations } = read(cells, { roles, currency: { kind: "by-row", rest: null } }).reading!;
    expect(operations.map((operation) => operation.currency)).toEqual([null, "CHF", "EUR"]);
    expect(operations[0]!.marks).toContain("row-code-differs");
  });

  it("ENG-06@engine FR 9: a rest against the proven currency is refused", () => {
    const cells = lines(
      "Date; Text; Amount; Currency",
      "13.01.2026; A; -20,00; EUR",
      "14.01.2026; B; -30,00; EUR",
      "15.01.2026; C; -10,00; ",
    );
    const answer = { roles, currency: { kind: "by-row", rest: "CHF" } };
    expect(() => read(cells, answer, { lines: ["Account EUR"] })).toThrow(
      expect.objectContaining({ code: "ANSWER_INVALID" }),
    );
  });
});

describe("the work of the currency pass", () => {
  afterEach(() => vi.restoreAllMocks());

  it("ENG-06@engine FR 3: no look-up by a whole long cell: such keys of one length share a hash", () => {
    const long = (i: number) => "x".repeat(20_000) + String(i).padStart(4, "0");
    const rows = Array.from({ length: 50 }, (_, i) => [
      day(i),
      "Shop",
      money(-1000 - i),
      i % 5 < 3 ? "CHF" : long(i),
    ]);
    const cells = [["Date", "Text", "Amount", "Currency"], ...rows];
    let longKeys = 0;
    const get = Map.prototype.get;
    vi.spyOn(Map.prototype, "get").mockImplementation(function (this: Map<unknown, unknown>, key: unknown) {
      if (typeof key === "string" && key.startsWith("xxxx") && key.length > 1000) longKeys++;
      return Reflect.apply(get, this, [key]) as unknown;
    });
    const result = read(cells, { roles: { amount: 2, balance: null } }, { chosenCurrency: "EUR" });
    vi.restoreAllMocks();
    expect(openFields(result)).toContain("currency");
    expect(longKeys).toBe(0);
  });

  // Quadratic in the spaces this takes minutes, linear under a second: the timeout is the bound.
  it("ENG-06@engine FR 1: cells of spaces do not grow the work of the roles", { timeout: 60_000 }, () => {
    const wide = `${" ".repeat(64_000)}x`;
    let balance = 500_000;
    const rows = Array.from({ length: 20 }, (_, i) => {
      const amount = (i % 3 ? -1 : 1) * (1000 + i * 37);
      balance += amount;
      return [day(i), money(amount), money(balance), ...Array<string>(10).fill(wide)];
    });
    const texts = Array.from({ length: 10 }, (_, i) => `Text ${i}`);
    const result = read([["Date", "Amount", "Balance", ...texts], ...rows]);
    expect(result.amount).toBe(1);
    expect(result.chain).toBe("holds");
  });
});
