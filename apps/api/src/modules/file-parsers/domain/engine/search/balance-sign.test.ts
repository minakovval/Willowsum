// A column of «DR»/«CR» beside a balance printed as a size: it is the balance's sign, or nothing is proven by it.
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, money, openFields, search, signed } from "./fixtures.test-helper.ts";

const size = (cents: number): string => money(Math.abs(cents));
const exact = (cents: number): string => (cents / 100).toFixed(2);
const truth = AMOUNTS.map(exact);

interface Layout {
  readonly start: number;
  readonly amounts?: readonly number[];
  readonly amount?: (cents: number) => string;
  /** The column of the amount's own mark, before the balance. */
  readonly ofAmount?: boolean;
  /** The column of the balance's mark, after the balance or before it. */
  readonly ofBalance?: "after" | "before";
  readonly debt?: boolean;
}

function file({ start, amounts = AMOUNTS, amount = size, ofAmount, ofBalance }: Layout, debt = false) {
  let left = start;
  const rows = amounts.map((cents, i) => {
    left += debt ? -cents : cents;
    const mark = left < 0 !== debt ? "DR" : "CR";
    return [
      day(i),
      `Shop ${i}`,
      amount(cents),
      ...(ofAmount ? [cents < 0 ? "DR" : "CR"] : []),
      ...(ofBalance === "before" ? [mark, size(left)] : ofBalance ? [size(left), mark] : [size(left)]),
    ];
  });
  return [
    [
      "Date",
      "Text",
      "Amount",
      ...(ofAmount ? ["Dr/Cr"] : []),
      ...(ofBalance === "before"
        ? ["Balance Dr/Cr", "Balance"]
        : ofBalance
          ? ["Balance", "Dr/Cr"]
          : ["Balance"]),
    ],
    ...rows,
  ];
}

/** Every amount told is true. Without a sign or a mark of its own, the first row stands in no link and is asked. */
function rightOrAsked(result: ReturnType<typeof search>, whole: boolean): void {
  expect(openFields(result)).toEqual(whole ? [] : ["direction"]);
  expect(signed(result)).toEqual(whole ? truth : [null, ...truth.slice(1)]);
}

describe("ENG-06@engine, FR 3: a column of DR/CR that is the sign of the balance", () => {
  it.each<[string, Layout]>([
    ["overdrawn, unsigned amounts", { start: -9_000_000, ofBalance: "after" }],
    ["overdrawn, signed amounts", { start: -9_000_000, amount: money, ofBalance: "after" }],
    ["the mark before the balance", { start: -9_000_000, amount: money, ofBalance: "before" }],
    ["the amount has its own mark", { start: -9_000_000, ofAmount: true, ofBalance: "after" }],
  ])("ENG-06@engine, FR 3: %s is read with its sign", (_, layout) => {
    const result = search(file(layout));
    expect(result.status?.status).not.toBe("mismatch");
    rightOrAsked(result, layout.amount === money || layout.ofAmount === true);
    expect(result.reading!.operations[0]!.balance!.isNegative()).toBe(true);
  });

  // With a column of marks a crossing is not solved: the file is asked about or told loudly, never read wrong.
  it("ENG-07@engine, FR 5: a balance that crosses zero never gives a silent wrong amount", () => {
    const rows = file({ start: 20_000, ofBalance: "after" });
    for (const answers of [undefined, { table: 1, roles: { amount: 2, balance: 3 } }]) {
      const result = search(rows, answers ? { answers } : {});
      expect(openFields(result)).not.toEqual([]);
      const amounts = result.reading ? signed(result) : [];
      expect(amounts.filter((amount, i) => amount !== null && amount !== truth[i])).toEqual([]);
    }
  });

  it("ENG-06@engine, FR 3: a card in credit, marked «CR», is read with its sign", () => {
    const result = search(file({ start: -9_000_000, ofBalance: "after" }, true), { balanceMeans: "debt" });
    rightOrAsked(result, false);
  });

  it.each(["after", "before"] as const)(
    "ENG-07@engine, FR 5: marks of one side that may be the amounts' or the balance's stay open (%s)",
    (ofBalance) => {
      const spent = AMOUNTS.map((cents) => -Math.abs(cents));
      // Money left and only spending: the same marks may say «overdrawn and repaid».
      const rows = file({ start: 9_000_000, amounts: spent });
      const marked = rows.map((row, i) =>
        ofBalance === "after"
          ? [...row, i ? "DR" : "Dr/Cr"]
          : [...row.slice(0, 3), i ? "DR" : "Dr/Cr", row[3]!],
      );
      const result = search(marked);
      expect(openFields(result)).toContain("direction");
      expect(signed(result).every((amount) => amount === null)).toBe(true);
    },
  );

  it.each<[string, Layout]>([
    ["signs", { start: -9_000_000, amount: money }],
    ["marks", { start: -9_000_000, ofAmount: true }],
  ])("ENG-07@engine, FR 5: balances without a sign never turn the printed %s of the amounts", (_, layout) => {
    const result = search(file(layout));
    expect(openFields(result)).toEqual(["direction"]);
    expect(signed(result).every((amount) => amount === null)).toBe(true);
    // The question can be answered as the file prints it.
    const answers = { table: 1, direction: [{ field: "table", value: "as-marked" } as const] };
    expect(signed(search(file(layout), { answers }))).toEqual(truth);
  });

  it("ENG-07@engine, FR 5: balances without a sign never turn a pair of columns", () => {
    const rows = file({ start: -9_000_000 }).map((row, i) => {
      const [out, own] = [AMOUNTS[i - 1]! < 0, row[2]!];
      return [row[0]!, row[1]!, ...(i === 0 ? ["Debit", "Credit"] : out ? [own, ""] : ["", own]), row[3]!];
    });
    const result = search(rows);
    expect(openFields(result)).toEqual(["direction"]);
    expect(signed(result).every((amount) => amount === null)).toBe(true);
  });

  it("ENG-07@engine, FR 5: the column of the amount's own mark keeps its proof", () => {
    const result = search(file({ start: 9_000_000, ofAmount: true }));
    expect(openFields(result)).toEqual([]);
    expect(signed(result)).toEqual(truth);
    expect(result.direction!.rule!.basis).toBe("proof");
  });
});

describe("ENG-07@engine, FR 2: the cost of the column of marks", () => {
  it("ENG-07@engine, FR 2: the cells read grow with the rows, not with their square", () => {
    const work = (count: number): number => {
      let reads = 0;
      const amounts = Array.from({ length: count }, (_, i) => AMOUNTS[i % AMOUNTS.length]!);
      const rows = file({ start: -900_000_000, amounts, ofBalance: "after" }).map(
        (row) =>
          new Proxy(row, {
            get: (target, key, self) => {
              reads++;
              return Reflect.get(target, key, self) as unknown;
            },
          }),
      );
      expect(search(rows).chain).toBe("holds");
      return reads;
    };
    expect(work(1000) / work(100)).toBeLessThan(13);
  });
});
