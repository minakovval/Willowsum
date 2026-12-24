import { describe, expect, it } from "vitest";
import {
  combineProposals,
  openingContinues,
  operationsEvidence,
  proposeAccount,
  type AccountEvidence,
} from "./account-proposal.ts";

/**
 * IMP-08@main-flows FR 7 (Рішення власника (2026-12-22): «система має пропонувати і пояснювати вибір»): which existing
 * account a row of «Рахунки» is offered, how surely, and why. An unsure guess is never given as sure. Synthetic.
 */
const A = "account-a";
const B = "account-b";
const imported: AccountEvidence = { accountId: A, reason: { kind: "earlier-import" } };
const ops = (accountId: string, matched: number, checked = matched): AccountEvidence => ({
  accountId,
  reason: { kind: "operations", matched, checked },
});
const balance = (accountId: string): AccountEvidence => ({
  accountId,
  reason: { kind: "balance", date: "2026-03-31" },
});
const number = (accountId: string): AccountEvidence => ({ accountId, reason: { kind: "number" } });
const onlyBank = (accountId: string): AccountEvidence => ({ accountId, reason: { kind: "only-bank" } });
const proposed = (e: readonly AccountEvidence[]) => proposeAccount(e).proposed;

describe("IMP-08@main-flows AC57: the operations the account already holds", () => {
  it("IMP-08@main-flows AC57: 5 matches and 80 % of the checked ones make it sure, with the counts", () => {
    expect(proposed([ops(A, 8, 10)])).toEqual({
      accountId: A,
      sure: true,
      reasons: [{ kind: "operations", matched: 8, checked: 10 }],
    });
    expect(proposed([ops(A, 5, 5)])?.sure).toBe(true);
  });

  it("IMP-08@main-flows AC57: under 80 % or a second account with 3 matches is not sure", () => {
    expect(proposed([ops(A, 7, 10)])?.sure).toBe(false);
    expect(proposed([ops(A, 6, 6), ops(B, 3, 6)])).toBeNull();
  });
});

describe("IMP-08@main-flows AC58: what is only a guess", () => {
  it("IMP-08@main-flows AC58: 3–4 matches, a balance alone and the one bank account are unsure", () => {
    expect(proposed([ops(A, 4, 4)])?.sure).toBe(false);
    expect(proposed([balance(A)])).toMatchObject({ accountId: A, sure: false });
    expect(proposed([onlyBank(A)])).toMatchObject({ accountId: A, sure: false });
  });

  it("IMP-08@main-flows FR 7: a balance with another reason of the same account is sure", () => {
    expect(proposed([balance(A), onlyBank(A)])).toMatchObject({ sure: true });
    expect(proposed([balance(A), ops(A, 3)])).toMatchObject({ sure: true });
  });

  it("IMP-08@main-flows FR 7: a balance is not made sure while another account holds the file's operations", () => {
    expect(proposed([balance(A), ops(A, 3, 20), ops(B, 20)])).toBeNull();
    expect(proposed([balance(A), onlyBank(A), ops(B, 4)])).toBeNull();
  });

  it("IMP-08@main-flows FR 7: a few equal rows of a table are a guess", () => {
    expect(proposed([{ ...imported, weak: true }])).toMatchObject({ accountId: A, sure: false });
  });

  it("IMP-08@main-flows FR 7: the imported table and the number are sure by themselves", () => {
    expect(proposed([imported])?.sure).toBe(true);
    expect(proposed([number(A)])?.sure).toBe(true);
  });
});

describe("IMP-08@main-flows AC59: reasons for different accounts", () => {
  it("IMP-08@main-flows AC59: two equal reasons for two accounts — no proposal", () => {
    expect(proposed([balance(A), balance(B)])).toBeNull();
    expect(proposed([onlyBank(A), balance(B)])).toBeNull();
    expect(proposed([imported, number(B)])).toBeNull();
    expect(proposed([number(A), ops(B, 6)])).toBeNull();
    expect(proposed([])).toBeNull();
  });

  it("IMP-08@main-flows FR 7: a sure reason beats weaker ones for another account", () => {
    expect(proposed([number(A), balance(B)])).toMatchObject({ accountId: A, sure: true });
    expect(proposed([imported, onlyBank(B)])).toMatchObject({ accountId: A, sure: true });
    expect(proposed([ops(A, 9), onlyBank(B)])).toMatchObject({ accountId: A, sure: true });
  });
});

describe("IMP-08@main-flows FR 21: the proposal of a row of several files", () => {
  const of = (...e: AccountEvidence[]) => proposeAccount(e);

  it("IMP-08@main-flows FR 7: one account for all proposing files — reasons joined, sure when any is", () => {
    expect(combineProposals([of(number(A)), of(), of(balance(A))]).proposed).toEqual({
      accountId: A,
      sure: true,
      reasons: [{ kind: "number" }, { kind: "balance", date: "2026-03-31" }],
    });
    expect(combineProposals([of(ops(A, 3, 4)), of(ops(A, 4, 4))]).proposed).toEqual({
      accountId: A,
      sure: false,
      reasons: [{ kind: "operations", matched: 4, checked: 4 }],
    });
  });

  it("IMP-08@main-flows AC59: files naming different accounts — none; a file in conflict — not sure", () => {
    expect(combineProposals([of(number(A)), of(number(B))]).proposed).toBeNull();
    expect(combineProposals([of(number(A)), of(number(A), number(B))]).proposed?.sure).toBe(false);
    expect(combineProposals([of(), of()]).proposed).toBeNull();
  });
});

describe("IMP-08@main-flows FR 7: the sample of operations", () => {
  const found = (accountId: string, held: number[], from = "2026-03-01", to = "2026-03-31") => ({
    accountId,
    from,
    to,
    held,
  });
  const dates = ["2026-02-27", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-04-02"];

  it("IMP-08@main-flows AC57: counts only the dates within what the account already has", () => {
    expect(operationsEvidence(dates, [found(A, [1, 2, 3, 4])])).toEqual([
      { accountId: A, matched: 4, checked: 4 },
    ]);
  });

  it("IMP-08@main-flows FR 7: under 3 matches is no evidence; at most 5 accounts, the most matching first", () => {
    expect(operationsEvidence(dates, [found(A, [1, 2])])).toEqual([]);
    const many = ["1", "2", "3", "4", "5", "6"].map((n, i) =>
      found(`acc-${n}`, i === 5 ? [1, 2, 3, 4] : [1, 2, 3]),
    );
    const kept = operationsEvidence(dates, many);
    expect(kept).toHaveLength(5);
    expect(kept[0]).toEqual({ accountId: "acc-6", matched: 4, checked: 4 });
  });
});

describe("IMP-08@main-flows FR 7: the opening balance continues the last statement", () => {
  const last = { end: "2026-03-31", closing: "1520.40", currency: "UAH" };
  const file = { start: "2026-04-01", opening: "1520.4", currency: "UAH" };

  it("IMP-08@main-flows AC58: the same amount, from the end on, at most 45 days later", () => {
    expect(openingContinues(file, last)).toBe(true);
    expect(openingContinues({ ...file, start: "2026-03-31" }, last)).toBe(true);
    expect(openingContinues({ ...file, start: "2026-05-15" }, last)).toBe(true);
    expect(openingContinues({ ...file, start: "2026-05-16" }, last)).toBe(false);
    expect(openingContinues({ ...file, start: "2026-03-30" }, last)).toBe(false);
  });

  it("IMP-08@main-flows FR 7: another amount or currency, a zero balance or a missing figure prove nothing", () => {
    expect(openingContinues({ ...file, opening: "1520.41" }, last)).toBe(false);
    expect(openingContinues({ ...file, currency: "EUR" }, last)).toBe(false);
    expect(openingContinues({ ...file, opening: "0.00" }, { ...last, closing: "0" })).toBe(false);
    expect(openingContinues({ ...file, opening: null }, last)).toBe(false);
    expect(openingContinues({ ...file, start: null }, last)).toBe(false);
    expect(openingContinues(file, { ...last, end: null })).toBe(false);
  });
});
