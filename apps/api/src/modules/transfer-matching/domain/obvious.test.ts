import { describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import { isObviousPair, obviousPairs, shownConfidence, type ObviousSide } from "./obvious.ts";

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
