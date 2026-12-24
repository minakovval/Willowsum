import { describe, expect, it } from "vitest";
import { accountFor, reissuedFor, REISSUED_MAX, type AccountCandidate } from "./account-match.ts";

/**
 * IMP-08@poc FR 2, AC 17 (Рішення власника (2026-11-26, чат), row 230b: «У користувача може бути багато рахунків в
 * одному банку»): the file's account is picked by the card or IBAN tail first, by the bank only when that bank has one
 * account; several accounts of the bank and no tail match — no pick, «Створити рахунок».
 */
const MONO = "Універсал Банк (monobank)";
const black: AccountCandidate = { accountId: "a-black", institution: MONO, last4: "1234" };
const white: AccountCandidate = { accountId: "a-white", institution: MONO, last4: "5678" };
const pumb: AccountCandidate = { accountId: "a-pumb", institution: "ПУМБ", last4: "5678" };
const cash: AccountCandidate = { accountId: "a-cash", institution: null, last4: null };

describe("IMP-08@poc FR 2 (row 230b): the account of a file among several of one bank", () => {
  it("IMP-08@poc AC 17: two accounts in one bank, the mask matches the second — the second is picked", () => {
    expect(accountFor({ bank: MONO, mask: "…5678" }, [black, white, cash])).toEqual({
      kind: "picked",
      accountId: "a-white",
      by: "number",
    });
    // The tail decides before the bank: the file names no bank.
    expect(accountFor({ mask: "…1234" }, [black, white])).toEqual({
      kind: "picked",
      accountId: "a-black",
      by: "number",
    });
  });

  it("IMP-08@poc AC 17: two accounts in one bank, no mask match — no pick, no account fits («Створити рахунок»)", () => {
    expect(accountFor({ bank: MONO, mask: "…9021" }, [black, white, cash])).toEqual({ kind: "none" });
  });

  it("IMP-08@poc FR 2: the bank alone picks only the bank's one account; several — the person picks", () => {
    expect(accountFor({ bank: "ПУМБ" }, [black, pumb])).toEqual({
      kind: "picked",
      accountId: "a-pumb",
      by: "only-bank",
    });
    expect(accountFor({ bank: MONO }, [black, white])).toEqual({ kind: "several" });
    expect(accountFor({ bank: "Revolut Bank UAB" }, [black, white])).toEqual({ kind: "none" });
  });

  it("IMP-08@poc FR 2: the same tail on two accounts — the one of the file's bank, else the person picks", () => {
    expect(accountFor({ bank: "«пумб»", mask: "…5678" }, [white, pumb])).toEqual({
      kind: "picked",
      accountId: "a-pumb",
      by: "number",
    });
    expect(accountFor({ mask: "…5678" }, [white, pumb])).toEqual({ kind: "several" });
  });

  it("IMP-08@poc FR 2 (review of #718): the one account with the tail is of another bank than the file names — no pick, «Створити рахунок»", () => {
    const pumbOther: AccountCandidate = { accountId: "a-pumb-9", institution: "ПУМБ", last4: "9999" };
    // A ПУМБ statement ••1234 next to «Monobank Чорна» ••1234: the tail does not make it Monobank's.
    expect(accountFor({ bank: "ПУМБ", mask: "…1234" }, [black, pumbOther])).toEqual({ kind: "none" });
    // An account with no bank recorded is no contradiction; a file with no bank neither.
    const noBank: AccountCandidate = { accountId: "a-nobank", institution: null, last4: "1234" };
    expect(accountFor({ bank: "ПУМБ", mask: "…1234" }, [noBank])).toEqual({
      kind: "picked",
      accountId: "a-nobank",
      by: "number",
    });
    expect(accountFor({ mask: "…1234" }, [black, pumbOther])).toEqual({
      kind: "picked",
      accountId: "a-black",
      by: "number",
    });
    // The same bank written otherwise is the same bank.
    expect(accountFor({ bank: "«пумб»", mask: "…9999" }, [black, pumbOther])).toEqual({
      kind: "picked",
      accountId: "a-pumb-9",
      by: "number",
    });
    // A name typed by hand for an account («Інша установа») that is part of the printed one is no contradiction.
    const revolut: AccountCandidate = { accountId: "a-rev-4417", institution: "Revolut", last4: "4417" };
    expect(accountFor({ bank: "Revolut Bank UAB", mask: "…4417" }, [revolut, black])).toEqual({
      kind: "picked",
      accountId: "a-rev-4417",
      by: "number",
    });
    expect(accountFor({ bank: MONO, mask: "…4417" }, [{ ...revolut, institution: "monobank" }])).toEqual({
      kind: "picked",
      accountId: "a-rev-4417",
      by: "number",
    });
  });

  it("IMP-08@poc FR 2: a short or generic hand-typed name is not «the same bank» as every printed one", () => {
    for (const typed of ["А", "Банк", "Bank", "АТ", "UAB"]) {
      const acc: AccountCandidate = { accountId: "a-x-4417", institution: typed, last4: "4417" };
      for (const printed of ["Універсал Банк (monobank)", "АТ «ПУМБ»", "Revolut Bank UAB"]) {
        expect(accountFor({ bank: printed, mask: "…4417" }, [acc])).toEqual({ kind: "none" });
      }
    }
  });

  it("IMP-08@poc FR 2: a tail no account has — the bank's one account only when it has no number", () => {
    const unnumbered: AccountCandidate = { accountId: "a-rev", institution: "Revolut Bank UAB", last4: null };
    const numbered: AccountCandidate = { ...unnumbered, last4: "4417" };
    expect(accountFor({ bank: "revolut bank uab", mask: "…5678" }, [unnumbered])).toEqual({
      kind: "picked",
      accountId: "a-rev",
      by: "only-bank",
    });
    expect(accountFor({ bank: "Revolut Bank UAB", mask: "…5678" }, [numbered])).toEqual({ kind: "none" });
  });

  it("IMP-08@poc FR 2: a file that names neither a bank nor a number has nothing to match by", () => {
    expect(accountFor({}, [black])).toBeNull();
    expect(accountFor({ mask: "1234 5678 9012 3456" }, [black])).toBeNull();
  });
});

describe("IMP-08@main-flows FR 7, AC31: the accounts a re-issued card may belong to", () => {
  const old: AccountCandidate = { accountId: "a-old", institution: MONO, last4: "4417" };
  it("IMP-08@main-flows FR 7: a new tail of a bank the space has accounts of offers those accounts", () => {
    expect(reissuedFor({ bank: MONO, mask: "…9031" }, [old, pumb, cash])).toEqual(["a-old"]);
    expect(reissuedFor({ bank: MONO, mask: "…9031" }, [old, black, white])).toEqual([
      "a-old",
      "a-black",
      "a-white",
    ]);
  });
  it("IMP-08@main-flows AC31: no offer when an account ends in the tail, the file names no bank or tail, or the bank is another", () => {
    expect(reissuedFor({ bank: MONO, mask: "…1234" }, [old, black])).toEqual([]);
    expect(reissuedFor({ mask: "…9031" }, [old])).toEqual([]);
    expect(reissuedFor({ bank: MONO }, [old])).toEqual([]);
    expect(reissuedFor({ bank: MONO, mask: "…9031" }, [pumb, cash])).toEqual([]);
  });
  it("IMP-08@main-flows FR 7: at most five accounts are offered", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      accountId: `a${i}`,
      institution: MONO,
      last4: `000${i}`,
    }));
    expect(reissuedFor({ bank: MONO, mask: "…9031" }, many)).toHaveLength(REISSUED_MAX);
  });
});
