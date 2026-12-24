import { describe, expect, it } from "vitest";
import { FILL_COLUMN, fillStatement } from "../../../../test/fixtures/fill-amount.ts";
import { parseStatement } from "./parse-statement.ts";
import { userTableDmyBytes } from "./user-table-dmy.fixture.ts";

/**
 * IMP-05@main-flows FR 10, FR 11: what the parse holds for an empty amount — the values of the columns of no role, never
 * an amount of its own. Synthetic data only.
 */
const UAH = { account: { currencies: ["UAH"], multiCurrency: false } } as const;
const rowOf = (bytes: Uint8Array, row: number, options: Parameters<typeof parseStatement>[2] = UAH) =>
  parseStatement(bytes, {}, options).events.events.find((e) => e.row === row)!;

describe("IMP-05@main-flows FR 10: the columns a person may take an empty amount from", () => {
  it("IMP-05@main-flows FR 10: only a row with an empty amount carries them, and the row stays without an amount", () => {
    const row = rowOf(fillStatement(), 3);
    expect([row.legs, row.fillers]).toEqual([
      [],
      [{ column: FILL_COLUMN, header: "SUM in EUR", amount: "-5.00" }],
    ]);
    expect(rowOf(fillStatement(), 2).fillers).toBeUndefined();
  });

  it("IMP-05@main-flows FR 11: an unreadable amount cell and an empty filler offer nothing", () => {
    expect(rowOf(fillStatement(), 5).fillers).toBeUndefined();
    expect(rowOf(fillStatement(), 6).fillers).toBeUndefined();
  });

  it.each([
    ["Amount,Tax Amount", ["฿ 450,21.00", "฿ 1200,57.00"]],
    ["Withdrawal,Deposit,UTR No", ["฿ 450,,500000000001", ",฿ 1200,500000000002"]],
    ["Withdrawal,Deposit,Tax Amount", ["450.00,,21.00", ",฿ 1200,57.00"]],
  ])(
    "IMP-05@main-flows FR 11, AC11 (#2427): a file whose sums did not read («%s») offers nothing in their place",
    (header, cells) => {
      const lines = [`Date,Description,${header}`, ...cells.map((c, i) => `2026-07-1${i},SAMPLE ${i},${c}`)];
      const { events } = parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"), {}, UAH).events;
      expect(events.map((e) => [e.legs, e.flags.includes("amount-unreadable"), e.fillers])).toEqual(
        cells.map(() => [[], true, undefined]),
      );
    },
  );

  it("IMP-05@main-flows FR 10: the parts of a date are never offered", () => {
    const events = parseStatement(userTableDmyBytes()).events.events.filter((e) => e.fillers);
    expect(
      events.map((e) => [e.row, e.fillers!.map((f) => [f.header, f.amount, f.unsure ?? false])]),
    ).toEqual([
      [40, [["SUM in EUR", "-0.50", false]]],
      [41, [["SUM in EUR", "-0.40", false]]],
    ]);
  });

  it("IMP-05@main-flows FR 11: a column that prints one direction only leaves the sign unconfirmed", () => {
    const text = new TextDecoder().decode(fillStatement()).replace(";7.00;", ";-7.00;");
    expect(rowOf(new TextEncoder().encode(text), 3).fillers![0]).toMatchObject({
      amount: "-5.00",
      unsure: true,
    });
  });

  it("IMP-05@main-flows FR 10 (sec2482, NFR-01 FR 5): a number at the 80-character cut of a header is left out whole, not cut to digits no mask finds", () => {
    const number = ["4111", "1111", "1111", "1111"].join(" ");
    const label = "Сума за карткою ".padEnd(70, "а");
    const text = new TextDecoder().decode(fillStatement()).replace("SUM in EUR", `${label} ${number}`);
    expect(rowOf(new TextEncoder().encode(text), 3).fillers![0]!.header.trim()).toBe(label);
  });
});
