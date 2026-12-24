import { describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import {
  isAmbiguousPair,
  isObviousPair,
  obviousPairs,
  shownConfidence,
  type ObviousSide,
  type ScoredLink,
} from "./obvious.ts";

/** IMP-03@PoC FR 25–27, FR 30: the pure rule. Every name and amount is synthetic. */
const WORDS = "Переказ між своїми рахунками";
const side = (id: string, amount: string, date: string, over: Partial<ObviousSide> = {}): ObviousSide => ({
  transactionId: id,
  accountId: Number(amount) < 0 ? "a" : "b",
  amount: Money.of(amount, "EUR"),
  date,
  counterparty: null,
  description: WORDS,
  ...over,
});
const out = (over: Partial<ObviousSide> = {}) => side("o", "-500.00", "2026-11-10", over);
const into = (over: Partial<ObviousSide> = {}, amount = "500.00", date = "2026-11-11") =>
  side("i", amount, date, over);
const shop = { accountId: "a", counterparty: "Крамниця Тест", description: null };
const bought = () => side("o", "-80.00", "2026-10-01", shop);
const back = (amount = "80.00", date = "2026-10-31", over: Partial<ObviousSide> = {}) =>
  side("i", amount, date, { ...shop, ...over });

describe("IMP-03@PoC FR 25: «Очевидна пара» — the condition of each kind", () => {
  it("IMP-03@PoC AC23: equal amounts, 1 day apart, both texts name a transfer", () => {
    expect(isObviousPair("transfer", out(), into())).toBe(true);
    expect(isObviousPair("transfer", out({ description: "own account" }), into())).toBe(true);
  });
  it("IMP-03@PoC AC24: 2 calendar days are not obvious", () => {
    expect(isObviousPair("transfer", out(), into({}, "500.00", "2026-11-12"))).toBe(false);
  });
  it("IMP-03@PoC AC25: one text without the words is not obvious; an IBAN does not replace them", () => {
    expect(isObviousPair("transfer", out(), into({ description: "Поповнення ТЕСТ" }))).toBe(false);
    expect(isObviousPair("transfer", out({ description: "UA000000000000000000000000000" }), into())).toBe(
      false,
    );
  });
  it("IMP-03@PoC AC26, AC54: the amounts are equal exactly — no fee and no minor unit of tolerance", () => {
    expect(isObviousPair("transfer", out(), into({}, "498.00"))).toBe(false);
    expect(isObviousPair("transfer", out(), into({}, "499.99"))).toBe(false);
  });
  it("IMP-03@PoC FR 26, AC29: never across currencies", () => {
    expect(isObviousPair("transfer", out(), into({ amount: Money.of("500.00", "USD") }))).toBe(false);
  });
  it("IMP-03@PoC AC31: a full refund of the same merchant on the 30th day", () => {
    expect(isObviousPair("refund", bought(), back())).toBe(true);
  });
  it("IMP-03@PoC AC32, AC33: the 31st day, a partial refund and another merchant are not obvious", () => {
    expect(isObviousPair("refund", bought(), back("80.00", "2026-11-01"))).toBe(false);
    expect(isObviousPair("refund", bought(), back("50.00"))).toBe(false);
    expect(
      isObviousPair("refund", bought(), back("80.00", "2026-10-31", { counterparty: "Крамниця Тест 2" })),
    ).toBe(false);
  });
});

describe("IMP-03@PoC FR 26, FR 27: the guards", () => {
  const eligible = { kind: "transfer" as const, outflow: out(), inflow: into(), blocked: false };
  const link = { firstId: "o", secondId: "i" };
  const run = (over: Partial<Parameters<typeof obviousPairs>[0]> = {}) =>
    obviousPairs({ eligible: [eligible], links: [link], truncated: false, ...over }).length;

  it("IMP-03@PoC FR 26: the only candidate of both sides is joined", () => {
    expect(run()).toBe(1);
  });
  it("IMP-03@PoC AC27, AC28, AC55, AC56: any other candidate of either side, of any kind, blocks", () => {
    expect(run({ links: [link, { firstId: "o", secondId: "i2" }] })).toBe(0);
    expect(run({ links: [link, { firstId: "o2", secondId: "i" }] })).toBe(0);
    expect(run({ links: [link, { firstId: "x", secondId: "o" }] })).toBe(0);
  });
  it("IMP-03@PoC FR 26: a candidate of another amount does not count against a refund, on either side", () => {
    const refund = { kind: "refund" as const, outflow: bought(), inflow: back(), blocked: false };
    const others = [
      { firstId: "dearer", secondId: "i", partialRefund: true },
      { firstId: "o", secondId: "part", partialRefund: true },
    ];
    expect(run({ eligible: [refund], links: [link, ...others] })).toBe(1);
    expect(run({ eligible: [refund], links: [link, ...others, { firstId: "o", secondId: "i2" }] })).toBe(0);
  });
  it("IMP-03@PoC FR 26: for a transfer a partial refund of a side still counts", () => {
    expect(run({ links: [link, { firstId: "o", secondId: "part", partialRefund: true }] })).toBe(0);
  });
  it("IMP-03@PoC AC36: a truncated read proves no uniqueness", () => {
    expect(run({ truncated: true })).toBe(0);
  });
  it("IMP-03@PoC AC38, AC40, AC53: a rejected, hand-set or «Це не переказ» pair stays a proposal", () => {
    expect(run({ eligible: [{ ...eligible, blocked: true }] })).toBe(0);
  });
});

describe("IMP-03@PoC FR 30: confidence words", () => {
  it("IMP-03@PoC AC26, AC27, AC52: a partial or ambiguous pair is at most «середня»", () => {
    expect(shownConfidence("high", { partial: true, ambiguous: false })).toBe("medium");
    expect(shownConfidence("high", { partial: false, ambiguous: true })).toBe("medium");
    expect(shownConfidence("high", { partial: false, ambiguous: false })).toBe("high");
    expect(shownConfidence("low", { partial: true, ambiguous: true })).toBe("low");
  });
});

describe("IMP-03@PoC FR 25: a transfer is named by the description, at the start of a word", () => {
  const named = (description: string) =>
    isObviousPair("transfer", out({ description }), into({ description }));
  it("IMP-03@PoC FR 25: the counterparty is not the description", () => {
    for (const counterparty of ["Airport Transfer Test", "Переказ між своїми рахунками"]) {
      const over = { counterparty, description: "Поповнення ТЕСТ" };
      expect(isObviousPair("transfer", out(over), into(over))).toBe(false);
    }
  });
  it("IMP-03@PoC FR 25: a marker inside another word does not count", () => {
    for (const text of ["Nontransferable TEST", "Банкпереказ ТЕСТ", "selftransfer TEST", "2transfer"])
      expect(named(text), text).toBe(false);
  });
  it("IMP-03@PoC FR 25: inflected forms and punctuation before the word count", () => {
    for (const text of [
      "Зарахування переказу",
      "Комісія (переказів)",
      "TEST:Transfer",
      "Ref/own accounts",
      "З власного рахунку",
      "Überweisung TEST",
    ])
      expect(named(text), text).toBe(true);
  });
});

/** A side on a named account, for the guards below. */
const onAccount = (accountId: string, over: Partial<ObviousSide> = {}) => ({
  accountId,
  counterparty: "Крамниця Тест",
  ...over,
});
const debit = (over: Partial<ObviousSide> = {}) => side("o", "-80.00", "2026-11-10", onAccount("a", over));
const credit = (accountId: string, date: string, over: Partial<ObviousSide> = {}) =>
  side("i", "80.00", date, onAccount(accountId, over));

describe("IMP-03@PoC FR 25, FR 26: «Очевидна пара» fails closed", () => {
  it("IMP-03@PoC FR 25: two transactions without a merchant are no refund", () => {
    for (const none of [null, "", "  "])
      expect(
        isObviousPair(
          "refund",
          debit({ counterparty: none }),
          credit("a", "2026-11-11", { counterparty: none }),
        ),
      ).toBe(false);
  });
  it("IMP-03@PoC FR 25: a transfer is between two accounts, a refund on one", () => {
    expect(isObviousPair("transfer", debit(), credit("a", "2026-11-10"))).toBe(false);
    expect(isObviousPair("refund", debit(), credit("b", "2026-11-10"))).toBe(false);
  });
  it("IMP-03@PoC FR 25: the credit 2 days before the debit is not obvious; 1 day before is", () => {
    expect(isObviousPair("transfer", debit(), credit("b", "2026-11-08"))).toBe(false);
    expect(isObviousPair("transfer", debit(), credit("b", "2026-11-09"))).toBe(true);
  });
  it("IMP-03@PoC FR 25: a credit before the purchase is no refund", () => {
    expect(isObviousPair("refund", debit(), credit("a", "2026-11-09"))).toBe(false);
  });
  it("IMP-03@PoC FR 25: the sides in the wrong order, or two zero amounts, are never a pair", () => {
    expect(isObviousPair("transfer", credit("b", "2026-11-10"), debit())).toBe(false);
    const zero = Money.of("0", "EUR");
    expect(
      isObviousPair("transfer", debit({ amount: zero }), credit("b", "2026-11-10", { amount: zero })),
    ).toBe(false);
  });
  it("IMP-03@PoC FR 26: the only candidate that does not meet the condition is not joined", () => {
    const unequal = credit("b", "2026-11-10", { amount: Money.of("79.99", "EUR") });
    const eligible = [{ kind: "transfer" as const, outflow: debit(), inflow: unequal, blocked: false }];
    expect(obviousPairs({ eligible, links: [{ firstId: "o", secondId: "i" }], truncated: false })).toEqual(
      [],
    );
  });
});

describe("IMP-03@PoC FR 30: an ambiguous pair", () => {
  const link = (firstId: string, secondId: string, score: number, refund = false): ScoredLink => ({
    firstId,
    secondId,
    score,
    refund,
  });
  it("IMP-03@PoC FR 30: another candidate of a side within 5 points, not at 6, not itself, not of other sides", () => {
    const pair = link("o", "i", 90);
    expect(isAmbiguousPair(pair, [pair, link("o", "i2", 85)])).toBe(true);
    expect(isAmbiguousPair(pair, [pair, link("i", "x", 95)])).toBe(true);
    expect(isAmbiguousPair(pair, [pair, link("o", "i2", 84)])).toBe(false);
    expect(isAmbiguousPair(pair, [pair, link("x", "y", 90)])).toBe(false);
  });
  it("IMP-03@PoC FR 30: a refund that fits another purchase, whatever its score", () => {
    const pair = link("o", "i", 90, true);
    expect(isAmbiguousPair(pair, [pair, link("o2", "i", 55, true)])).toBe(true);
    expect(isAmbiguousPair(pair, [pair, link("o2", "i", 55)])).toBe(false);
  });
});
