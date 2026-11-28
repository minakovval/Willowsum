import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { accountMergeDuplicate, type MergeSideRow } from "./account-merge.ts";

/** Deduplication of «Об'єднати з іншим рахунком», pure. The API's scenario is in apps/api/test/fin12-merge.it.test.ts. */
const row = (id: string, over: Partial<MergeSideRow> = {}): MergeSideRow => ({
  id,
  subaccountId: "sub-kept",
  amount: Money.of("-12.50", "EUR"),
  date: "2026-10-03",
  description: "Silpo",
  status: "posted",
  hidden: false,
  mergedInto: null,
  split: null,
  transfer: null,
  ...over,
});

describe("accountMergeDuplicate", () => {
  it("FIN-12@PoC EC2: the same date, amount and description on the kept account is the duplicate", () => {
    const kept = [row("k2"), row("k1")];
    expect(
      accountMergeDuplicate(row("m", { subaccountId: "sub-merged" }), "sub-kept", kept, new Set())?.id,
    ).toBe("k1");
  });

  it("FIN-12@PoC EC2: another date, amount, description, currency or status is not a duplicate", () => {
    const moved = row("m");
    for (const k of [
      row("a", { date: "2026-10-04" }),
      row("b", { amount: Money.of("-12.51", "EUR") }),
      row("c", { description: "ATB" }),
      row("d", { amount: Money.of("-12.50", "UAH"), subaccountId: "sub-uah" }),
      row("e", { status: "pending" }),
    ])
      expect(accountMergeDuplicate(moved, "sub-kept", [k], new Set())).toBeNull();
  });

  it("FIN-12@PoC EC2: each kept transaction takes one duplicate; hidden, merged, split or transfer ones none", () => {
    expect(accountMergeDuplicate(row("m"), "sub-kept", [row("k1")], new Set(["k1"]))).toBeNull();
    for (const k of [
      row("a", { hidden: true }),
      row("b", { mergedInto: "x" }),
      row("c", { split: {} }),
      row("d", { transfer: {} }),
    ])
      expect(accountMergeDuplicate(row("m"), "sub-kept", [k], new Set())).toBeNull();
    expect(accountMergeDuplicate(row("m", { hidden: true }), "sub-kept", [row("k1")], new Set())).toBeNull();
  });

  it("FIN-12@PoC EC2: no description on both sides matches", () => {
    expect(
      accountMergeDuplicate(
        row("m", { description: null }),
        "sub-kept",
        [row("k", { description: null })],
        new Set(),
      )?.id,
    ).toBe("k");
  });
});
