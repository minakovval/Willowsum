import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { chooseHolds, isHoldPair, scoredHold, type HoldCandidate, type HoldSide } from "./holds.ts";

/**
 * IMP-03@PoC FR 5, FR 11, AC7 (the hold part; refunds are in imp03-refunds.test.ts): the rule that finds the final charge
 * of a hold, its scoring and the one-to-one choice. Synthetic names and amounts.
 */
const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
let n = 0;
const side = (
  amount: string,
  date: string,
  counterparty: string | null = "Синтетична кав'ярня",
  text = "",
  account = ACCOUNT,
): HoldSide => ({
  transactionId: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  accountId: account,
  amount: Money.of(amount, "EUR"),
  date,
  counterparty,
  text,
});
const pair = (hold: HoldSide, charge: HoldSide): HoldCandidate => ({ hold, charge });

describe("IMP-03@PoC FR 5 hold part: the window, the amount and the merchant", () => {
  it("IMP-03@PoC FR 5 hold part: a charge up to 10 days after the hold is a pair, 11 days is not, before the hold is not", () => {
    const hold = side("-45.20", "2026-11-01");
    expect(isHoldPair(pair(hold, side("-45.20", "2026-11-11")))).toBe(true); // 10 days
    expect(isHoldPair(pair(hold, side("-45.20", "2026-11-12")))).toBe(false); // 11 days
    expect(isHoldPair(pair(hold, side("-45.20", "2026-10-31")))).toBe(false);
  });

  it("IMP-03@PoC FR 5 hold part: the amount may differ by up to 40 % either way, 41 % does not (−100,00 hold: −60,00 and −140,00 in, −59,99 and −140,01 out)", () => {
    const hold = side("-100.00", "2026-11-01");
    for (const ok of ["-60.00", "-140.00", "-100.00", "-80.00"])
      expect(isHoldPair(pair(hold, side(ok, "2026-11-03"))), ok).toBe(true);
    for (const no of ["-59.99", "-140.01", "-30.00"])
      expect(isHoldPair(pair(hold, side(no, "2026-11-03"))), no).toBe(false);
  });

  it("IMP-03@PoC FR 5 hold part: the same account, currency and merchant; both sides are debits", () => {
    const hold = side("-45.20", "2026-11-01");
    expect(isHoldPair(pair(hold, side("-46.00", "2026-11-03", "  синтетична  КАВ'ЯРНЯ ")))).toBe(true);
    expect(isHoldPair(pair(hold, side("-46.00", "2026-11-03", "Інша кав'ярня")))).toBe(false);
    expect(isHoldPair(pair(hold, side("-46.00", "2026-11-03", null)))).toBe(false);
    expect(
      isHoldPair(
        pair(
          hold,
          side("-46.00", "2026-11-03", "Синтетична кав'ярня", "", "00000000-0000-4000-8000-0000000000a2"),
        ),
      ),
    ).toBe(false);
    expect(isHoldPair(pair(hold, side("46.00", "2026-11-03")))).toBe(false);
    expect(isHoldPair(pair(side("45.20", "2026-11-01"), side("-46.00", "2026-11-03")))).toBe(false);
    const usd: HoldSide = { ...side("-46.00", "2026-11-03"), amount: Money.of("-46.00", "USD") };
    expect(isHoldPair(pair(hold, usd))).toBe(false);
  });
});

describe("IMP-03@PoC FR 4 hold part: evidence and score", () => {
  it("IMP-03@PoC FR 4 hold part: the −45,20 / −46,00 EUR café pair 2 days apart scores with the merchant, the near amount and the days", () => {
    const scored = scoredHold(pair(side("-45.20", "2026-11-01"), side("-46.00", "2026-11-03")))!;
    expect(scored.evidence.map((e) => e.code)).toEqual([
      "same-merchant",
      "hold-amount-close",
      "hold-within-3-days",
    ]);
    expect(scored.score).toBe(70);
  });

  it("IMP-03@PoC FR 4 hold part: a hold marker word in either text adds points; the weakest admitted pair (40 % apart, 10 days) still scores 55 or more", () => {
    const marked = scoredHold(
      pair(side("-45.20", "2026-11-01", undefined, "Card hold"), side("-45.20", "2026-11-01")),
    )!;
    expect(marked.evidence.map((e) => e.code)).toContain("hold-marker");
    expect(marked.score).toBe(40 + 20 + 15 + 10);
    const weakest = scoredHold(pair(side("-100.00", "2026-11-01"), side("-140.00", "2026-11-11")))!;
    expect(weakest.score).toBeGreaterThanOrEqual(55);
    expect(weakest.evidence.map((e) => e.code)).toEqual([
      "same-merchant",
      "hold-amount-differs",
      "hold-within-10-days",
    ]);
  });

  it("IMP-03@PoC EC «холд → списання з іншою сумою до 40 %»: a charge 40 % above the hold is proposed as a hold pair", () => {
    const chosen = chooseHolds([
      scoredHold(pair(side("-50.00", "2026-11-01"), side("-70.00", "2026-11-02")))!,
    ]);
    expect(chosen).toHaveLength(1);
    expect(chosen[0]).toMatchObject({ pairKind: "hold", kind: "hold" });
  });
});

describe("IMP-03@PoC FR 12 hold part: one-to-one", () => {
  it("IMP-03@PoC FR 12 hold part: a charge is taken by one hold; the closer one wins and the other is listed as ambiguous", () => {
    const charge = side("-46.00", "2026-11-03");
    const near = scoredHold(pair(side("-46.00", "2026-11-02"), charge))!;
    const far = scoredHold(pair(side("-45.00", "2026-11-01"), charge))!;
    const chosen = chooseHolds([far, near]);
    expect(chosen).toHaveLength(1);
    expect(chosen[0]!.hold.transactionId).toBe(near.hold.transactionId);
    expect(chosen[0]!.ambiguousWith.map((a) => a.transactionId)).toEqual([far.hold.transactionId]);
  });
});
