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

describe("fee: a row that no link of the chain checks", () => {
  // The fee of the first row is printed in dollars, the others in euros; the account paid 3,20 for 3,50 USD.
  const file = (
    header: string,
    cell: (fee: string, code: string) => string,
    foreign: number,
    blank = false,
  ) => {
    let left = 100_000;
    const own = rows.map((r, i) => {
      const fee = i === 3 || i === foreign ? 350 : 0;
      const amount = Number(r.amount.replace(",", ""));
      left += amount - (i === foreign ? 320 : fee);
      const code = fee ? (i === foreign ? "USD" : "EUR") : "";
      const printed = blank && i === foreign ? "" : money(left);
      return `${day(i)}; ${r.amount}; ${cell(fee ? money(fee) : "", code)}; ${printed}`;
    });
    return lines(`Date; Payee; Amount; ${header}; Balance`, ...own);
  };
  const beside = (fee: string, code: string) => `${fee} ${code}`;
  const apart = (fee: string, code: string) => `${fee}; ${code}`;
  const marked = (cells: string[][], more: object) => {
    const result = search(cells, more);
    expect(result.chain).toBe("holds");
    expect(result.feeIncluded).toBe(false);
    expect(result.money!.review).toBe(true);
    return result.reading!.operations.flatMap((o, i) => (o.marks.includes("fee-unchecked") ? [i] : []));
  };

  it.each([
    ["in the cell, the first row", file("Fee", beside, 0), 0],
    ["in a column, the first row", file("Fee; Fee currency", apart, 0), 0],
    ["in the cell, a last row without a balance", file("Fee", beside, 9, true), 9],
  ])("ENG-03@engine, FR 8: a fee in other money %s is marked", (_, cells, row) => {
    expect(marked(cells, { chosenCurrency: "EUR" })).toEqual([row]);
    expect(marked(cells, {})).toEqual([row]);
  });

  it("ENG-03@engine, FR 8: newest first, the last row is marked", () => {
    const [header, ...body] = file("Fee", beside, 0);
    expect(marked([header!, ...body.reverse()], { chosenCurrency: "EUR" })).toEqual([9]);
  });

  it("ENG-03@engine, FR 8: a fee in the money of the checked ones needs no mark", () => {
    const cells = lines(
      "Date; Payee; Amount; Fee; Balance",
      ...rows.map((r, i) => `${day(i)}; ${r.amount}; ${r.fee ? `${r.fee} EUR` : ""}; ${r.balance}`),
    );
    const result = search(cells, { chosenCurrency: "EUR" });
    expect(result.feeIncluded).toBe(false);
    expect(result.reading!.operations.some((o) => o.marks.includes("fee-unchecked"))).toBe(false);
  });
});
