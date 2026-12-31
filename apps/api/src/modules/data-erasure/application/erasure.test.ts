import { describe, expect, it } from "vitest";
import type { ErasureRecord } from "../domain/index.ts";
import { runErasure, type ErasureDeps } from "./erasure.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-0000000000aa";
const ACCOUNT = "00000000-0000-4000-8000-0000000000bb";
const NOW = Date.parse("2026-11-16T10:00:00Z");

/** Fake ports that record every call in order, so the order of the steps can be pinned. */
function fakeDeps(calls: string[]): ErasureDeps {
  const records: ErasureRecord[] = [
    {
      kind: "requested",
      requestId: "00000000-0000-4000-8000-0000000000cc",
      accountId: ACCOUNT,
      householdIds: [HOUSEHOLD],
      at: new Date(NOW).toISOString(),
      dueAt: new Date(NOW + 86_400_000).toISOString(),
    },
  ];
  const erase = (name: string) => ({
    eraseHousehold: async () => void calls.push(name),
  });
  return {
    log: { append: async (r) => void records.push(r), records: async () => records },
    identity: { accountIdByEmail: async () => null, eraseAccount: async () => true },
    spaces: {
      spacesOf: async () => [{ householdId: HOUSEHOLD, members: 1 }],
      eraseSpace: async () => {
        calls.push("space");
        return { keyDestroyed: true };
      },
    },
    accounts: erase("accounts"),
    transactions: erase("transactions"),
    transferMatching: erase("transfer-matching"),
    bulkActions: erase("bulk-actions"),
    categories: erase("categories"),
    categorization: erase("categorization"),
    merchants: erase("merchants"),
    goals: erase("goals"),
    reports: erase("reports"),
    budget: erase("budget"),
    recurring: erase("recurring"),
    debtPayoff: erase("debt-payoff"),
    savedViews: erase("saved-views"),
    importRecipes: erase("import-recipes"),
    importSessions: erase("import-sessions"),
    fileStorage: erase("file-storage"),
    liabilities: erase("liabilities"),
    ledger: erase("ledger"),
    audit: erase("audit"),
    platformAudit: {
      requestRecorded: async () => undefined,
      requestCompleted: async () => undefined,
      spaceStep: async (_h, step, reason = "erasure-request") => void calls.push(`step:${step}:${reason}`),
    },
    newId: () => "id",
    now: () => NOW,
  };
}

describe("NFR-12@poc FR 3 (#296 no. 11, #306 no. 4): the queue consumers are swept after the last step", () => {
  it("NFR-12@poc FR 3: after the space's key the consumers of the queues (categorization, goals, reports, recurring) are erased once more, the log last", async () => {
    const calls: string[] = [];
    await runErasure(fakeDeps(calls), "00000000-0000-4000-8000-0000000000cc");
    const after = calls.slice(calls.indexOf("space") + 1);
    expect(after).toEqual([
      "step:categorization.records:erasure-sweep",
      "categorization",
      "step:goals.records:erasure-sweep",
      "goals",
      "step:reports.records:erasure-sweep",
      "reports",
      "step:recurring.records:erasure-sweep",
      "recurring",
      "step:audit.log:erasure-sweep",
      "audit",
    ]);
  });
});

describe("C11 part 2b: the snapshots of summaries", () => {
  it("C11 part 2b erasure: the reports of a space are erased after the journal that feeds their queue and before the space's key", async () => {
    const calls: string[] = [];
    await runErasure(fakeDeps(calls), "00000000-0000-4000-8000-0000000000cc");
    const at = calls.indexOf("reports");
    expect(calls[at - 1]).toBe("step:reports.records:erasure-request");
    expect(at).toBeGreaterThan(calls.indexOf("ledger"));
    expect(at).toBeLessThan(calls.indexOf("space"));
  });
});

describe("SEC-802 (IMP-03 refund pairs): the transfer-matching step", () => {
  it("NFR-12@poc FR 3: the confirmed refund pairs are erased after the transactions and before the category tree", async () => {
    const calls: string[] = [];
    await runErasure(fakeDeps(calls), "00000000-0000-4000-8000-0000000000cc");
    const at = calls.indexOf("transfer-matching");
    expect(calls[at - 1]).toBe("step:transfer-matching.records:erasure-request");
    expect(at).toBeGreaterThan(calls.indexOf("transactions"));
    expect(at).toBeLessThan(calls.indexOf("categories"));
  });
});

describe("#505 item 2: the stored files of a space", () => {
  it("NFR-12@poc FR 3: the files are erased after the import batches that name them and before the space's key", async () => {
    const calls: string[] = [];
    await runErasure(fakeDeps(calls), "00000000-0000-4000-8000-0000000000cc");
    const at = calls.indexOf("file-storage");
    expect(calls[at - 1]).toBe("step:file-storage.files:erasure-request");
    expect(at).toBeGreaterThan(calls.indexOf("import-sessions"));
    expect(at).toBeLessThan(calls.indexOf("space"));
    expect(calls.filter((c) => c === "file-storage")).toHaveLength(1);
  });

  it("NFR-12@poc FR 3: a failure of the files step stops the run before the key and records no completion", async () => {
    const calls: string[] = [];
    const deps = fakeDeps(calls);
    const appended: string[] = [];
    const failing: ErasureDeps = {
      ...deps,
      log: { ...deps.log, append: async (r) => void appended.push(r.kind) },
      fileStorage: {
        eraseHousehold: async () => {
          calls.push("file-storage");
          throw new Error("object store unavailable");
        },
      },
    };
    await expect(runErasure(failing, "00000000-0000-4000-8000-0000000000cc")).rejects.toThrow(
      "object store unavailable",
    );
    expect(calls.at(-1)).toBe("file-storage");
    expect(calls).not.toContain("space");
    expect(appended).toEqual([]);
  });
});

describe("ACC-07@accounts AC4: every module's erasure runs before the space's key", () => {
  it("ACC-07@accounts AC4: budget, goals, recurring payments, debts and the other data go before the key", async () => {
    const calls: string[] = [];
    await runErasure(fakeDeps(calls), "00000000-0000-4000-8000-0000000000cc");
    const before = calls.slice(0, calls.indexOf("space")).filter((c) => !c.startsWith("step:"));
    expect(before.sort()).toEqual(
      [
        "accounts",
        "audit",
        "budget",
        "bulk-actions",
        "categories",
        "categorization",
        "debt-payoff",
        "file-storage",
        "goals",
        "import-recipes",
        "import-sessions",
        "ledger",
        "liabilities",
        "merchants",
        "recurring",
        "reports",
        "saved-views",
        "transactions",
        "transfer-matching",
      ].sort(),
    );
  });
});
