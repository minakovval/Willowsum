import { describe, expect, it } from "vitest";
import { cleanupImport, type CleanupPorts } from "./rollback-cleanup.ts";

/**
 * Security review of PR #1684 (G4): the cancel puts an opening balance back only over the figure the batch left, against
 * ports in memory. Synthetic data.
 */
const OWN = "00000000-0000-4000-8000-00000000a003";
const MADE = "00000000-0000-4000-8000-00000000a001";

function ports(seen: Parameters<CleanupPorts["restoreOpening"]>[0][], changed: boolean): CleanupPorts {
  return {
    accountsHolding: async () => new Set<string>(),
    restoreOpening: async (i) => {
      seen.push(i);
      return { kind: changed ? "changed" : "set" };
    },
    removeWallet: async () => ({ kind: "already" }),
    removeAccount: async () => ({ kind: "removed" }),
    removeCategories: async () => ({ categories: [], groups: [] }),
  };
}

describe("IMP-16@main-flows FR 3: only the batch's own balance goes back", () => {
  it("IMP-16@main-flows FR 3: the figure the batch left is passed as the one expected, and a balance changed since stays and is counted", async () => {
    const seen: Parameters<CleanupPorts["restoreOpening"]>[0][] = [];
    const counts = await cleanupImport(ports(seen, true), {
      accounts: [],
      categories: [],
      openings: [{ accountId: OWN, currency: "UAH", before: "250.00", after: "900.00" }],
    });
    expect(seen).toEqual([{ accountId: OWN, currency: "UAH", amount: "250.00", expected: "900.00" }]);
    expect(counts).toEqual({ balancesKept: 1 });
  });

  it("IMP-16@main-flows FR 3: a batch that left no opening event expects none (null), so one set since stays", async () => {
    const seen: Parameters<CleanupPorts["restoreOpening"]>[0][] = [];
    await cleanupImport(ports(seen, false), {
      accounts: [{ accountId: MADE }],
      categories: [],
      openings: [{ accountId: MADE, currency: "UAH", before: null, after: null }],
    });
    expect(seen).toEqual([{ accountId: MADE, currency: "UAH", amount: null, expected: null }]);
  });
});
