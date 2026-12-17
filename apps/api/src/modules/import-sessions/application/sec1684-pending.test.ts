import { describe, expect, it } from "vitest";
import { CleanupPending, cleanupImport, type CleanupPorts } from "./rollback-cleanup.ts";

const MADE = "00000000-0000-4000-8000-00000000a001";

describe("IMP-16@main-flows FR 2: an account not taken away yet keeps the batch «застосовано»", () => {
  it("IMP-16@main-flows FR 2: the accounts module answering «postings pending» for the removal stops the cleanup (retried), never counts the account as gone", async () => {
    const ports: CleanupPorts = {
      accountsHolding: async () => new Set<string>(),
      restoreOpening: async () => ({ kind: "set" }),
      removeWallet: async () => ({ kind: "already" }),
      removeAccount: async () => ({ kind: "postings-pending" }),
      removeCategories: async () => ({ categories: [], groups: [] }),
    };
    await expect(
      cleanupImport(ports, { accounts: [{ accountId: MADE }], categories: [], openings: [] }),
    ).rejects.toBeInstanceOf(CleanupPending);
  });
});
