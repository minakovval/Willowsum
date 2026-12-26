import { describe, expect, it } from "vitest";

import { input, lines, money, search } from "./fixtures.test-helper.ts";

// balance = previous + amount - fee. All data invented.
let balance = 100_000;
const rows = [-1250, -300, 50000, -4210, -99, -15000, 2500, -760, -3300, -45].map((amount, i) => {
  const fee = i % 3 === 0 ? 100 : 0;
  balance += amount - fee;
  return { moved: amount - fee, amount: money(amount), fee: fee ? money(fee) : "", balance: money(balance) };
});
const day = (i: number) => `${15 + i}.03.2026; Shop ${i}`;

describe("fee: a doubt about its currency and a chain that holds", () => {
  const plain = lines(
    "Date; Payee; Amount; Fee (EUR); Balance",
    ...rows.map((r, i) => `${day(i)}; ${r.amount}; ${r.fee}; ${r.balance}`),
  );
  const twins = lines(
    "Date; Payee; Amount; Currency; Original; Currency; Fee; Balance",
    ...rows.map(
      (r, i) =>
        `${day(i)}; ${r.amount}; EUR; ${r.amount}; ${i === 1 ? "CHF" : "EUR"}; ${r.fee}; ${r.balance}`,
    ),
  );

  const other = lines(
    "Date; Payee; Amount; Fee (USD); Balance; Amount (EUR)",
    ...rows.map((r, i) => `${day(i)}; ${r.amount}; ${r.fee}; ${r.balance}; ${r.amount}`),
  );

  it.each([
    ["a currency of the amounts that differs", other, 4, {}],
    ["no account named", plain, 4, {}],
    ["a rate line above", plain, 4, { chosenCurrency: "EUR", lines: ["Exchange rate 1 EUR = 1,10 USD"] }],
    ["two currency columns", twins, 7, { chosenCurrency: "EUR" }],
  ])("ENG-03@engine, FR 8: no false mismatch with %s", (_, cells, column, more) => {
    const result = search(cells, {
      ...more,
      answers: { table: input(cells).table.firstRecord, roles: { amount: 2, balance: column } },
    });
    expect(result.chain).toBe("holds");
    expect(result.feeIncluded).toBe(false);
    expect(result.reading!.operations.map((operation) => operation.amount?.toFixed(2))).toEqual(
      rows.map((r) => (r.moved / 100).toFixed(2)),
    );
    expect(result.status?.status).not.toBe("mismatch");
  });
});
