import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { ibanVerdict, tailOfName } from "../domain/iban-tail.ts";
import { checkDecision, DecisionRefused, type DecisionInput, type FileReview } from "./review.ts";

/**
 * IMP-15@main-flows FR 4 (owner decision 2026-12-18, issue #1616, «5. в»): the IBAN of an account of a file with several
 * accounts is compared with the IBAN saved on the Willowsum account; without one, with the IBAN pinned to the saved import
 * setting of that account. A mismatch blocks the import into that account like the single-account check. Only the last
 * 4 characters are compared. Pure; synthetic data.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const MINE = "00000000-0000-4000-8000-0000000000a1";

const review = (): FileReview =>
  ({
    batchFileId: FILE,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId: null,
    accountCurrency: "UAH",
    suggestedAccountId: null,
    checks: {
      currency: "UAH",
      account: { status: "match", reasons: [] },
      signs: { rows: [], unconfirmed: [], card: null },
      clarifications: [],
      flags: [],
      accounts: {
        source: "column",
        unassigned: 0,
        accounts: [
          { key: "a0", name: "…4821", source: "column", currency: "UAH", period: null, rowCount: 2 },
          { key: "a1", name: "Готівка", source: "column", currency: "UAH", period: null, rowCount: 2 },
        ],
      },
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

const existing = (account: string): DecisionInput => ({
  kind: "file-account",
  fileId: FILE,
  account,
  action: "existing",
  accountId: MINE,
});
const files = new Map([[FILE, review()]]);
const decide = (account: string, tails?: Map<string, { own: string | null; pinned: string | null }>) =>
  checkDecision(existing(account), files, 0, tails);
const tailsOf = (own: string | null, pinned: string | null) => new Map([[MINE, { own, pinned }]]);

describe("IMP-15@main-flows FR 4: the IBAN of an account of a file with several accounts", () => {
  it("IMP-15@main-flows FR 4: the account's own IBAN is compared first; equal tails match", () => {
    expect(ibanVerdict("…4821", { own: "4821", pinned: "0000" })).toBe("match");
    expect(ibanVerdict("…4821", { own: "1190", pinned: "4821" })).toBe("mismatch");
    expect(decide("a0", tailsOf("4821", null)).kind).toBe("file-account");
  });

  it("IMP-15@main-flows FR 4: an account with no IBAN falls back to the IBAN pinned to its import setting", () => {
    expect(ibanVerdict("…4821", { own: null, pinned: "4821" })).toBe("match");
    expect(ibanVerdict("…4821", { own: null, pinned: "1190" })).toBe("mismatch");
    expect(() => decide("a0", tailsOf(null, "1190"))).toThrow(DecisionRefused);
    expect(decide("a0", tailsOf(null, "4821")).kind).toBe("file-account");
  });

  it("IMP-15@main-flows FR 4: with neither IBAN, or with no IBAN in the file, nothing is compared", () => {
    expect(ibanVerdict("…4821", { own: null, pinned: null })).toBe("unknown");
    expect(ibanVerdict("…4821", undefined)).toBe("unknown");
    expect(ibanVerdict("Готівка", { own: "1190", pinned: null })).toBe("unknown");
    expect(decide("a0", tailsOf(null, null)).kind).toBe("file-account");
    expect(decide("a0").kind).toBe("file-account");
    expect(decide("a1", tailsOf("1190", null)).kind).toBe("file-account");
  });

  it("IMP-15@main-flows FR 4: a mismatch blocks the import into that account, named as the decision issue", () => {
    let issue: string | undefined;
    try {
      decide("a0", tailsOf("1190", "4821"));
    } catch (e) {
      issue = (e as DecisionRefused).issue;
    }
    expect(issue).toBe("ACCOUNT_IBAN_MISMATCH");
    // The own IBAN wins over the pinned one: a matching pin does not rescue a differing own IBAN.
  });

  it("IMP-15@main-flows FR 4: tails are compared without case and only for names shown as «…1234»", () => {
    expect(tailOfName("…48ab")).toBe("48AB");
    expect(tailOfName("...48ab")).toBe("48AB");
    expect(tailOfName("Моно")).toBeNull();
    expect(ibanVerdict("…48ab", { own: "48AB", pinned: null })).toBe("match");
  });
});
