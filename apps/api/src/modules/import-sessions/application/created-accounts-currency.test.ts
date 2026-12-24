import { describe, expect, it } from "vitest";
import { accountsToCreate } from "./created-accounts.ts";
import type { Decided, FileReview } from "./review.ts";

const FILE = "00000000-0000-4000-8000-000000000001";
const review = {
  batchFileId: FILE,
  batchId: "00000000-0000-4000-8000-000000000009",
  accountId: null,
  checks: { currency: null },
} as unknown as FileReview;
const at = (kind: string, more: object) =>
  ({
    slot: `${kind}:${FILE}:own`,
    fileId: FILE,
    decision: { kind, fileId: FILE, account: "own", ...more },
  }) as unknown as Decided;

describe("IMP-08@main-flows FR 7: the account is made in the currency the person chose", () => {
  it("IMP-08@main-flows FR 7: a choice made after «Створити рахунок» replaces the currency recorded with it", () => {
    const create = at("file-account", { action: "create", name: "Тестовий рахунок", currency: "EUR" });
    const choice = at("account-currency", { currency: "UAH", multiCurrency: false });
    expect(accountsToCreate([review], [create]).map((a) => a.currency)).toEqual(["EUR"]);
    expect(accountsToCreate([review], [create, choice]).map((a) => a.currency)).toEqual(["UAH"]);
  });
});
