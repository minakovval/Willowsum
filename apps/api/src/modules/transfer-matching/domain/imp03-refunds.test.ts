import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  chooseRefunds,
  isRefundPair,
  scoredRefund,
  type RefundCandidate,
  type RefundSide,
} from "./refunds.ts";

/**
 * IMP-03@PoC FR 5, FR 10, AC8 (refund part; holds are not covered here): the rule that finds a purchase's refund,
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

describe("IMP-03@PoC FR 5 refund part: the window, the amount and the merchant", () => {
  it("IMP-03@PoC FR 5 refund part: a refund up to 120 days after the purchase is a pair, 121 days is not, before the purchase is not", () => {
    const purchase = side("-80.00", "2026-01-01");
    expect(isRefundPair(pair(purchase, side("80.00", "2026-05-01")))).toBe(true); // 120 days
    expect(isRefundPair(pair(purchase, side("80.00", "2026-05-02")))).toBe(false); // 121 days
    expect(isRefundPair(pair(purchase, side("80.00", "2025-12-31")))).toBe(false);
  });

  it("IMP-03@PoC FR 5 refund part: the same or a smaller amount; a larger refund is not a pair", () => {
    const purchase = side("-80.00", "2026-01-01");
    expect(isRefundPair(pair(purchase, side("80.00", "2026-01-10")))).toBe(true);
    expect(isRefundPair(pair(purchase, side("30.01", "2026-01-10")))).toBe(true);
    expect(isRefundPair(pair(purchase, side("80.01", "2026-01-10")))).toBe(false);
  });

  it("IMP-03@PoC FR 4 refund part: the same merchant (case and spaces ignored) is needed; another merchant, none, or another account is not a pair", () => {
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

describe("IMP-03@PoC FR 3, FR 4 refund part: the score and the partial refund", () => {
  it("IMP-03@PoC FR 4 refund part: a full refund in 20 days scores merchant 40 + exact amount 50 + within 30 days 15 = 100", () => {
    const scored = scoredRefund(pair(side("-80.00", "2026-01-01"), side("80.00", "2026-01-21")));
    expect(scored?.score).toBe(100);
    expect(scored?.evidence.map((e) => e.code)).toEqual(["same-merchant", "exact-amount", "refund-30-days"]);
  });

  it("IMP-03@PoC FR 4 refund part: a partial refund after 100 days is a proposal (40 + 25 + 10 = 75) with the part not given back", () => {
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

  it("IMP-03@PoC FR 12 refund part: one-to-one — a refund of two equal purchases pairs with the closer one and lists the other as ambiguous", () => {
    const far = side("-80.00", "2026-01-01");
    const near = side("-80.00", "2026-01-15");
    const refund = side("80.00", "2026-01-20");
    const chosen = chooseRefunds([scoredRefund(pair(far, refund))!, scoredRefund(pair(near, refund))!]);
    expect(chosen).toHaveLength(1);
    expect(chosen[0]?.outflow.transactionId).toBe(near.transactionId);
    expect(chosen[0]?.ambiguousWith.map((a) => a.transactionId)).toEqual([far.transactionId]);
  });
});
