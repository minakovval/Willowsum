import { describe, expect, it } from "vitest";
import { accountCurrencies, currencyFor } from "./apply.ts";
import type { Decided, FileReview } from "./review.ts";

/** #2379: which currency a row with none of its own takes. Invented ids; no file, no database. */
const reviews = [] as readonly FileReview[];
const chosen = (fileId: string, account: string, accountId: string, heldCurrency?: string | null) =>
  ({
    slot: `file-account:${fileId}:${account}`,
    fileId,
    decidedBy: "u",
    decidedAt: new Date(0),
    decision: {
      kind: "file-account",
      fileId,
      account,
      action: "existing",
      accountId,
      ...(heldCurrency === undefined ? {} : { heldCurrency }),
    },
  }) satisfies Decided;

describe("IMP-08@main-flows FR 8: the currencies of a batch's accounts (#2379)", () => {
  it("IMP-08@main-flows FR 8: an existing account's currency holds for its own file only; other files keep theirs", () => {
    const by = accountCurrencies(reviews, [chosen("f1", "a0", "acc", "USD")]);
    expect(currencyFor(by, "f1", "acc", null)).toBe("USD");
    expect(currencyFor(by, "f2", "acc", "EUR")).toBe("EUR");
  });

  it("IMP-08@main-flows FR 8: several currencies, or two choices that differ, give none — the file's is not put in its place", () => {
    const several = accountCurrencies(reviews, [chosen("f1", "a0", "acc", null)]);
    expect(currencyFor(several, "f1", "acc", "EUR")).toBeNull();
    const differ = accountCurrencies(reviews, [
      chosen("f1", "a0", "acc", "USD"),
      chosen("f1", "a1", "acc", "EUR"),
    ]);
    expect(currencyFor(differ, "f1", "acc", "EUR")).toBeNull();
  });
});
