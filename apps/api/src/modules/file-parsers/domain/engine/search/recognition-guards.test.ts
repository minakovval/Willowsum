// What a marked balance, a split chain and a loose fee must not prove silently. Synthetic rows only.
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, money, openFields, search } from "./fixtures.test-helper.ts";

const size = (cents: number): string => money(Math.abs(cents));

/** An account below zero in every row; `balance` prints the running balance. */
function overdrawn(amount: (cents: number) => string, balance: (cents: number) => string): string[][] {
  let left = -9_000_000;
  const rows = AMOUNTS.map((cents, i) => {
    left += cents;
    return [day(i), `Shop ${i}`, amount(cents), balance(left)];
  });
  return [["Date", "Text", "Amount", "Balance"], ...rows];
}

/** Two wallets in turn, each with its own running balance in one column. */
function wallets(headers: readonly string[], codes: readonly string[], beside = ""): string[][] {
  const left = [100_000, 900_000];
  const rows = AMOUNTS.map((cents, i) => {
    left[i % 2]! += cents;
    return [day(i), `Shop ${i}`, money(cents), codes[i % 2]!, `${money(left[i % 2]!)}${beside}`];
  });
  return [["Date", "Text", ...headers], ...rows];
}

const certain = (rows: string[][]) =>
  (search(rows).reading?.operations ?? []).filter((o) => o.marks.length === 0 && o.currency !== null);

describe("ENG-03@engine, FR 3, FR 5: a balance marked as a debit", () => {
  it.each(["DB", "DR"])(
    "ENG-03@engine, FR 5: «%s» beside every balance never turns the signs round",
    (mark) => {
      const marked = (cents: number) => `${size(cents)} ${cents < 0 ? mark : "CR"}`;
      for (const rows of [overdrawn(marked, marked), overdrawn(money, marked)]) {
        const wrong = (search(rows).reading?.operations ?? []).filter(
          ({ amount }, i) => amount !== null && !amount.times("100").equals(String(AMOUNTS[i])),
        );
        expect(wrong).toEqual([]);
        expect(openFields(search(rows))).not.toEqual([]);
      }
    },
  );

  it("ENG-03@engine, FR 5: «CR» beside every balance of a debt never turns the signs round", () => {
    let left = 9_000_000;
    const rows = [
      ["Date", "Text", "Amount", "Balance"],
      ...AMOUNTS.map((cents, i) => [day(i), `Shop ${i}`, money(cents), `${size((left += cents))} CR`]),
    ];
    const result = search(rows, { balanceMeans: "debt" });
    const wrong = (result.reading?.operations ?? []).filter(
      ({ amount }, i) => amount !== null && !amount.times("100").equals(String(AMOUNTS[i])),
    );
    expect(wrong).toEqual([]);
    expect(openFields(result)).not.toEqual([]);
  });
});

describe("ENG-07@engine, FR 2: whose currency splits the chain", () => {
  it.each([
    ["the amount column", ["Amount (GBP)", "Currency", "Balance"], ""],
    ["the balance column", ["Amount", "Currency", "Balance (GBP)"], ""],
    ["the balance cells", ["Amount", "Currency", "Balance"], " GBP"],
  ])("ENG-07@engine, FR 2: another currency in %s is never replaced silently", (_, headers, beside) => {
    const rows = wallets(headers, ["EUR", "USD"], beside);
    expect(certain(rows).filter(({ currency }) => currency !== "GBP")).toEqual([]);
  });

  it("ENG-07@engine, FR 2: the currency of a fee is not that of the amounts", () => {
    expect(certain(wallets(["Amount", "Fee currency", "Balance"], ["GBP", "CHF"]))).toEqual([]);
  });

  it("ENG-07@engine, FR 2: codes that agree with the split keep it", () => {
    const rows = wallets(["Amount", "Currency", "Balance"], ["EUR", "USD"]);
    expect(certain(rows)).toHaveLength(AMOUNTS.length);
  });
});
