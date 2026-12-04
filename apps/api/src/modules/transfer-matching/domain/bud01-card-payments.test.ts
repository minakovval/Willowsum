import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { cardPaymentsOf, type CardPaymentProposal } from "./card-payments.ts";
import { proposalOf } from "./matching.ts";

/** BUD-01@PoC FR 7, AC4 (#722 D): which proposals are card payments from an own account, marked at once — no I/O. */
const CURRENT = "11111111-1111-4111-8111-111111111111";
const CARD = "22222222-2222-4222-8222-222222222222";
const SAVINGS = "33333333-3333-4333-8333-333333333333";
const CARD_2 = "44444444-4444-4444-8444-444444444444";

function proposal(
  outId: string,
  outAccount: string,
  inId: string,
  inAccount: string,
  ambiguousWith: CardPaymentProposal["ambiguousWith"] = [],
): CardPaymentProposal {
  const p = proposalOf(
    {
      outflow: {
        transactionId: outId,
        accountId: outAccount,
        amount: Money.of("-1200.00", "EUR"),
        date: "2026-10-13",
      },
      inflow: {
        transactionId: inId,
        accountId: inAccount,
        amount: Money.of("1200.00", "EUR"),
        date: "2026-10-15",
      },
    },
    null,
  );
  if (!p) throw new Error("not a proposal");
  return { ...p, ambiguousWith };
}

const cards = new Set([CARD, CARD_2]);
const all = () => true;

/** The rule with every other input as the AC4 pair needs it: cards, every side fresh, every credit a repayment. */
const marks = (
  proposals: readonly CardPaymentProposal[],
  over: Partial<Parameters<typeof cardPaymentsOf>[1]> = {},
) => cardPaymentsOf(proposals, { cards, fresh: all, repayment: all, candidates: proposals, ...over });

describe("BUD-01@PoC FR 7: a payment to a credit card from a known own account is a transfer at once", () => {
  it("BUD-01@PoC AC4: −1 200 € on the current account and +1 200 € on the card 2 days later — marked", () => {
    const p = proposal("out-1", CURRENT, "in-1", CARD);
    expect(marks([p])).toEqual([p]);
  });

  it("BUD-01@PoC FR 7: a pair between two current accounts is no card payment — it stays a proposal (AC22)", () => {
    expect(marks([proposal("out-1", CURRENT, "in-1", SAVINGS)])).toEqual([]);
  });

  it("BUD-01@PoC FR 7: a debit from the card itself onto another account is no payment to the card", () => {
    expect(marks([proposal("out-1", CARD, "in-1", CURRENT)])).toEqual([]);
  });

  it("BUD-01@PoC FR 7: only a pair with a side just arrived is marked — an older pair the person left unmarked is not", () => {
    const p = proposal("out-1", CURRENT, "in-1", CARD);
    expect(marks([p], { fresh: () => false })).toEqual([]);
    expect(marks([p], { fresh: (id) => id === "in-1" })).toEqual([p]);
    expect(marks([p], { fresh: (id) => id === "out-1" })).toEqual([p]);
  });

  it("BUD-01@PoC FR 7: a debit that fits two credits (two cards, or a card and a current account) is ambiguous — none marked", () => {
    const toCard = proposal("out-1", CURRENT, "in-1", CARD);
    expect(marks([toCard, proposal("out-1", CURRENT, "in-2", CARD_2)])).toEqual([]);
    expect(marks([toCard, proposal("out-1", CURRENT, "in-3", SAVINGS)])).toEqual([]);
    // A card's credit that fits two debits: none either.
    expect(marks([toCard, proposal("out-2", SAVINGS, "in-1", CARD)])).toEqual([]);
  });

  it("BUD-01@PoC FR 7: with one-to-one proposals (IMP-03 FR 12) a debit that also fits a credit that lost the side is still ambiguous — none marked", () => {
    const toCard = proposal("out-1", CURRENT, "in-1", CARD);
    // Only the chosen proposal is left, the other candidate on the same debit is counted from the read's candidates.
    expect(marks([toCard], { candidates: [toCard, proposal("out-1", CURRENT, "in-3", SAVINGS)] })).toEqual(
      [],
    );
    expect(marks([toCard], { candidates: [toCard, proposal("out-2", SAVINGS, "in-1", CARD)] })).toEqual([]);
    expect(marks([toCard], { candidates: [toCard] })).toEqual([toCard]);
  });

  it("BUD-01@PoC FR 7: an account not among the space's cards never counts as one (another space's card is unknown here)", () => {
    expect(marks([proposal("out-1", CURRENT, "in-1", CARD)], { cards: new Set() })).toEqual([]);
  });

  it("BUD-01@PoC FR 7: the card's credit must read as its repayment (IMP-03@PoC FR 15) — a credit that does not is no card payment and stays a proposal (#731 item 2)", () => {
    const p = proposal("out-1", CURRENT, "in-1", CARD);
    expect(marks([p], { repayment: () => false })).toEqual([]);
    // Only the credit's text decides, never the debit's.
    expect(marks([p], { repayment: (id) => id === "out-1" })).toEqual([]);
    expect(marks([p], { repayment: (id) => id === "in-1" })).toEqual([p]);
  });

  it("BUD-01@PoC FR 7: a pair with «неоднозначно з…» (IMP-03@PoC FR 7, `ambiguousWith`) is never marked, even when the read's candidates do not show the other one (#731 item 2)", () => {
    const ambiguous = proposal("out-1", CURRENT, "in-1", CARD, [{ transactionId: "in-9" }]);
    expect(marks([ambiguous], { candidates: [ambiguous] })).toEqual([]);
    const clear = proposal("out-1", CURRENT, "in-1", CARD);
    expect(marks([clear], { candidates: [clear] })).toEqual([clear]);
  });
});
