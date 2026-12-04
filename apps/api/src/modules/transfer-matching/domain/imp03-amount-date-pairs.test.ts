import { exchangeRate, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { MATCH_WINDOW_DAYS, proposalOf, type PairCandidate } from "./matching.ts";
import { chooseProposals, PROPOSAL_MIN_SCORE, scored, type ScoredProposal } from "./scoring.ts";

/**
 * IMP-03@PoC FR 3, FR 4, FR 5, FR 7, FR 8 — owner decision 2026-12-04 (5б): two rows of a transfer between own accounts
 * that carry no account number (no IBAN, no mask, no marker words) are paired by the amount and the date alone and
 * only offered as a proposal for «Підтвердити» / «Не пара»; nothing is applied. The sides here carry nothing but the
 * account, the amount and the date — the same rows an import without account numbers gives. Synthetic data only.
 */
const CURRENT = "11111111-1111-4111-8111-111111111111";
const SAVINGS = "22222222-2222-4222-8222-222222222222";
const CASH = "33333333-3333-4333-8333-333333333333";

let next = 0;
const id = () => `bbbbbbbb-bbbb-4bbb-8bbb-${String(++next).padStart(12, "0")}`;

function side(accountId: string, amount: string, date: string, transactionId = id()) {
  return { transactionId, accountId, amount: Money.of(amount, "EUR"), date };
}

function pair(out: ReturnType<typeof side>, into: ReturnType<typeof side>): PairCandidate {
  return { outflow: out, inflow: into };
}

const score = (c: PairCandidate): ScoredProposal | null => {
  const p = proposalOf(c, null);
  return p && scored(p);
};

describe("IMP-03@PoC FR 4: a pair without account numbers is a proposal by the amount and the date (owner decision 2026-12-04, 5б)", () => {
  it("IMP-03@PoC FR 4: the same amount, opposite signs, two own accounts, no account numbers — a proposal on the evidence of the amount and the date only", () => {
    const p = score(pair(side(CURRENT, "-250.00", "2026-05-04"), side(SAVINGS, "250.00", "2026-05-05")));
    expect(p).toMatchObject({ pairKind: "transfer", kind: "same-currency", score: 85, confidence: "high" });
    expect(p?.evidence.map((e) => e.code)).toEqual(["exact-amount", "days-apart"]);
    expect(p!.score).toBeGreaterThanOrEqual(PROPOSAL_MIN_SCORE);
  });

  it("IMP-03@PoC FR 4: the same sign on both rows is no pair", () => {
    const twoCredits = pair(side(CURRENT, "250.00", "2026-05-04"), side(SAVINGS, "250.00", "2026-05-04"));
    const twoDebits = pair(side(CURRENT, "-250.00", "2026-05-04"), side(SAVINGS, "-250.00", "2026-05-04"));
    expect(proposalOf(twoCredits, null)).toBeNull();
    expect(proposalOf(twoDebits, null)).toBeNull();
  });

  it("IMP-03@PoC FR 5: the window of a transfer without an account identifier is 3 days — 3 days apart a proposal, 4 days none", () => {
    expect(MATCH_WINDOW_DAYS).toBe(3);
    const three = score(pair(side(CURRENT, "-250.00", "2026-05-04"), side(SAVINGS, "250.00", "2026-05-07")));
    expect(three).toMatchObject({ score: 70, confidence: "medium" });
    const credit3DaysEarlier = score(
      pair(side(CURRENT, "-250.00", "2026-05-07"), side(SAVINGS, "250.00", "2026-05-04")),
    );
    expect(credit3DaysEarlier).toMatchObject({ score: 70 });
    expect(
      proposalOf(pair(side(CURRENT, "-250.00", "2026-05-04"), side(SAVINGS, "250.00", "2026-05-08")), null),
    ).toBeNull();
  });

  it("IMP-03@PoC FR 2: the same account (one currency) gives no pair", () => {
    expect(
      proposalOf(pair(side(CURRENT, "-250.00", "2026-05-04"), side(CURRENT, "250.00", "2026-05-04")), null),
    ).toBeNull();
  });

  it("IMP-03@PoC FR 7: two equal matches without account numbers — one open proposal marked «неоднозначно з…», no silent pick of the other", () => {
    const out = side(CURRENT, "-250.00", "2026-05-04");
    const a = side(SAVINGS, "250.00", "2026-05-05");
    const b = side(CASH, "250.00", "2026-05-05");
    const candidates = [pair(out, a), pair(out, b)].map((c) => score(c)!);
    expect(candidates.map((c) => c.score)).toEqual([85, 85]);
    const chosen = chooseProposals(candidates);
    // FR 12: one-to-one — the debit is a side of one open proposal; FR 7: the other match is named next to it.
    expect(chosen).toHaveLength(1);
    const other = chosen[0]!.inflow.transactionId === a.transactionId ? b : a;
    expect(chosen[0]!.ambiguousWith).toEqual([{ transactionId: other.transactionId, score: 85 }]);
  });
});

describe("IMP-03@PoC FR 4: two currencies without account numbers — paired only at the rate of the pair's own currencies", () => {
  const eurOut = {
    transactionId: id(),
    accountId: CURRENT,
    amount: Money.of("-100.00", "EUR"),
    date: "2026-05-04",
  };
  const uahIn = {
    transactionId: id(),
    accountId: SAVINGS,
    amount: Money.of("4500.00", "UAH"),
    date: "2026-05-05",
  };
  const rateOf = (base: string, quote: string) =>
    exchangeRate({ base, quote, rate: "45", date: "2026-05-04", source: "NBU" });

  it("IMP-03@PoC FR 4: −100,00 EUR and +4 500,00 UAH a day apart at the EUR→UAH rate of the day — a proposal", () => {
    expect(proposalOf(pair(eurOut, uahIn), rateOf("EUR", "UAH"))).toMatchObject({
      kind: "cross-currency",
      pairKind: "transfer",
    });
  });

  it("IMP-03@PoC FR 4: the same rows with a rate of another currency pair (USD→UAH, EUR→USD) — no proposal", () => {
    expect(proposalOf(pair(eurOut, uahIn), rateOf("USD", "UAH"))).toBeNull();
    expect(proposalOf(pair(eurOut, uahIn), rateOf("EUR", "USD"))).toBeNull();
  });
});
