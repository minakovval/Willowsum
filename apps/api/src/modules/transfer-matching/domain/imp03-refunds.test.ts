import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  chooseRefunds,
  fittingPurchases,
  isRefundPair,
  scoredRefund,
  type RefundCandidate,
  type RefundSide,
} from "./refunds.ts";

/**
 * IMP-03@poc FR 5, FR 10, AC8 (refund part; holds are not covered here): the rule that finds a purchase's refund,
 * its scoring and the one-to-one choice. Synthetic names and amounts.
 */
const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
let n = 0;
const side = (
  amount: string,
  date: string,
  counterparty: string | null = "Синтетичний маркет",
  account = ACCOUNT,
): RefundSide => ({
  transactionId: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  accountId: account,
  amount: Money.of(amount, "EUR"),
  date,
  counterparty,
});
const pair = (out: RefundSide, inn: RefundSide): RefundCandidate => ({ outflow: out, inflow: inn });

describe("IMP-03@poc FR 5 refund part: the window, the amount and the merchant", () => {
  it("IMP-03@poc FR 5 refund part: a refund up to 120 days after the purchase is a pair, 121 days is not, before the purchase is not", () => {
    const purchase = side("-80.00", "2026-01-01");
    expect(isRefundPair(pair(purchase, side("80.00", "2026-05-01")))).toBe(true); // 120 days
    expect(isRefundPair(pair(purchase, side("80.00", "2026-05-02")))).toBe(false); // 121 days
    expect(isRefundPair(pair(purchase, side("80.00", "2025-12-31")))).toBe(false);
  });

  it("IMP-03@poc FR 5 refund part: the same or a smaller amount; a larger refund is not a pair", () => {
    const purchase = side("-80.00", "2026-01-01");
    expect(isRefundPair(pair(purchase, side("80.00", "2026-01-10")))).toBe(true);
    expect(isRefundPair(pair(purchase, side("30.01", "2026-01-10")))).toBe(true);
    expect(isRefundPair(pair(purchase, side("80.01", "2026-01-10")))).toBe(false);
  });

  it("IMP-03@poc FR 4 refund part: the same merchant (case and spaces ignored) is needed; another merchant, none, or another account is not a pair", () => {
    const purchase = side("-80.00", "2026-01-01");
    expect(isRefundPair(pair(purchase, side("80.00", "2026-01-10", "  синтетичний   МАРКЕТ ")))).toBe(true);
    expect(isRefundPair(pair(purchase, side("80.00", "2026-01-10", "Інший магазин")))).toBe(false);
    expect(isRefundPair(pair(purchase, side("80.00", "2026-01-10", null)))).toBe(false);
    expect(isRefundPair(pair(side("-80.00", "2026-01-01", null), side("80.00", "2026-01-10", null)))).toBe(
      false,
    );
    expect(
      isRefundPair(
        pair(purchase, side("80.00", "2026-01-10", undefined, "00000000-0000-4000-8000-0000000000a2")),
      ),
    ).toBe(false);
  });
});

describe("IMP-03@poc FR 3, FR 4 refund part: the score and the partial refund", () => {
  it("IMP-03@poc FR 4 refund part: a full refund in 20 days scores merchant 40 + exact amount 50 + within 30 days 15 = 100", () => {
    const scored = scoredRefund(pair(side("-80.00", "2026-01-01"), side("80.00", "2026-01-21")));
    expect(scored?.score).toBe(100);
    expect(scored?.evidence.map((e) => e.code)).toEqual(["same-merchant", "exact-amount", "refund-30-days"]);
  });

  it("IMP-03@poc FR 4 refund part: a partial refund after 100 days is a proposal (40 + 25 + 10 = 75) with the part not given back", () => {
    const [chosen] = chooseRefunds([
      scoredRefund(pair(side("-80.00", "2026-01-01"), side("30.00", "2026-04-11")))!,
    ]);
    expect(chosen?.score).toBe(75);
    expect(chosen?.evidence.map((e) => e.code)).toEqual([
      "same-merchant",
      "partial-refund",
      "refund-after-30-days",
    ]);
    expect(chosen?.shortfall.amount.toFixed(2)).toBe("50.00");
    expect(chosen?.pairKind).toBe("refund");
  });

  it("IMP-03@poc FR 12 refund part: one-to-one — a refund of two equal purchases pairs with the closer one and lists the other as ambiguous", () => {
    const far = side("-80.00", "2026-01-01");
    const near = side("-80.00", "2026-01-15");
    const refund = side("80.00", "2026-01-20");
    const chosen = chooseRefunds([scoredRefund(pair(far, refund))!, scoredRefund(pair(near, refund))!]);
    expect(chosen).toHaveLength(1);
    expect(chosen[0]?.outflow.transactionId).toBe(near.transactionId);
    expect(chosen[0]?.ambiguousWith.map((a) => a.transactionId)).toEqual([far.transactionId]);
  });
});

describe("IMP-03@poc FR 31: the order of the purchases a refund offers — the suggested one first", () => {
  /** The ids of the list for a refund of 80.00 on 12 March, in the order offered. */
  const offered = (refund: RefundSide, purchases: readonly RefundSide[]) => {
    const scored = purchases.map((p) => scoredRefund(pair(p, refund))!);
    const [proposal] = chooseRefunds(scored);
    return fittingPurchases(proposal!, scored).map((c) => c.outflow.transactionId);
  };
  const ids = (...sides: RefundSide[]) => sides.map((s) => s.transactionId);
  const refund = () => side("80.00", "2026-03-12");

  it("IMP-03@poc AC64 FR 31: the same amount, though older than 30 days, stands before a nearer dearer one; the rest nearest first", () => {
    const equal = side("-80.00", "2026-01-20");
    const older = side("-100.00", "2026-01-01");
    const nearer = side("-120.00", "2026-03-10");
    expect(offered(refund(), [older, equal, nearer])).toEqual(ids(equal, nearer, older));
  });

  it("IMP-03@poc AC35 FR 31: of two purchases of the same amount the nearer one; a dearer one between them stands after it", () => {
    const far = side("-80.00", "2026-03-01");
    const dearer = side("-90.00", "2026-03-11");
    const near = side("-80.00", "2026-03-10");
    expect(offered(refund(), [far, dearer, near])).toEqual(ids(near, dearer, far));
  });

  it("IMP-03@poc AC63 FR 31: no purchase of the same amount — the nearest before the refund", () => {
    const far = side("-90.00", "2026-03-01");
    const near = side("-500.00", "2026-03-09");
    expect(offered(refund(), [far, near])).toEqual(ids(near, far));
  });

  it("IMP-03@poc FR 31: a purchase of the refund's own day counts as before it", () => {
    const before = side("-80.00", "2026-03-11");
    const sameDay = side("-80.00", "2026-03-12");
    expect(offered(refund(), [before, sameDay])).toEqual(ids(sameDay, before));
  });

  it("IMP-03@poc FR 31: equal dates are ordered by id, whatever order they come in", () => {
    const first = side("-80.00", "2026-03-10");
    const second = side("-80.00", "2026-03-10");
    const third = side("-90.00", "2026-03-10");
    const back = refund();
    for (const input of [
      [first, second, third],
      [third, second, first],
      [second, third, first],
    ])
      expect(offered(back, input)).toEqual(ids(first, second, third));
  });
});
