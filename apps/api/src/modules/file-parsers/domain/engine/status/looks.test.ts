import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { looksOf, type LooksInput } from "./looks.ts";

const d = (v: string) => new Decimal(v);
const ops = (...rows: [string, string | null][]) =>
  rows.map(([amount, balance]) => ({ amount: d(amount), balance: balance === null ? null : d(balance) }));

/** Five operations from 1000 with the balance after each. */
const CHAIN: [string, string][] = [
  ["-10", "990"],
  ["-20", "970"],
  ["-30", "940"],
  ["-40", "900"],
  ["-50", "850"],
];
const input = (operations: LooksInput["operations"], more: Partial<LooksInput> = {}): LooksInput => ({
  operations,
  place: "after",
  means: "money",
  orderUnknown: false,
  opening: null,
  closing: null,
  difference: d("7"),
  ...more,
});
const changed = (at: number, amount: string) =>
  ops(...CHAIN.map(([a, b], i): [string, string] => [i === at ? amount : a, b]));

describe("IMP-17@engine FR 5, IMP-17@engine AC7: what a mismatch looks like", () => {
  it.each([
    ["an operation missing between two rows", input(changed(2, "-23")), "missing"],
    ["a swapped sign", input(changed(2, "30")), "sign"],
    ["the decimal point shifted up", input(changed(2, "-300")), "comma"],
    ["the decimal point shifted down", input(changed(2, "-0.03")), "comma"],
    ["four places are no shifted point", input(changed(2, "-300000")), "missing"],
    [
      "half of the rows off",
      input(ops(["-10", "990"], ["-1", "970"], ["-2", "940"], ["-40", "900"], ["-50", "850"])),
      "half",
    ],
    [
      "only opening and closing, operations missing",
      input(ops(["-10", null], ["-20", null]), {
        place: null,
        opening: d("100"),
        closing: d("63"),
        difference: d("-7"),
      }),
      "missing",
    ],
    [
      "only opening and closing, twice one row",
      input(ops(["-10", null], ["20", null]), {
        place: null,
        opening: d("100"),
        closing: d("70"),
        difference: d("-40"),
      }),
      "sign",
    ],
    [
      "a debt: a missing charge",
      input(ops(["-10", "110"], ["-20", "130"], ["-30", "160"], ["-5", "200"]), { means: "debt" }),
      "missing",
    ],
    [
      "balances printed before the rows",
      input(ops(["-10", "1000"], ["-20", "990"], ["30", "970"], ["-40", "940"]), { place: "before" }),
      "sign",
    ],
    [
      "the place of the balance not proven: rows mostly off",
      input(ops(["-1", "990"], ["-2", "970"], ["-3", "940"], ["-4", "900"]), { place: null }),
      "half",
    ],
    [
      "the order unknown: the figures of the file alone",
      input(changed(2, "30"), { orderUnknown: true, difference: d("-60") }),
      "sign",
    ],
  ] as const)("%s", (_, given, looks) => {
    expect(looksOf(given)).toBe(looks);
  });

  it("property: one amount with a swapped sign or a shifted point is never taken for a missing operation", () => {
    let seed = 7;
    const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const scales = ["-1", "10", "100", "1000", "0.1", "0.01", "0.001"] as const;
    for (let run = 0; run < 500; run++) {
      const amounts = Array.from({ length: 1 + next(12) }, () =>
        d(String((1 + next(10_000_000)) * (next(2) === 0 ? 1 : -1))).times("0.01"),
      );
      const at = next(amounts.length);
      const by = scales[next(scales.length)]!;
      // Without the balances of rows only the sign is told by the difference (the owner's rule).
      const rows = by !== "-1" || next(2) === 0;
      let balance = d("0");
      const made = amounts.map((amount, i) => {
        balance = balance.plus(amount);
        return { amount: i === at ? amount.times(by) : amount, balance: rows ? balance : null };
      });
      const difference = amounts[at]!.minus(made[at]!.amount);
      const found = looksOf(input(made, { opening: d("0"), closing: balance, difference }));
      expect([run, found]).not.toEqual([run, "missing"]);
    }
  });
});
