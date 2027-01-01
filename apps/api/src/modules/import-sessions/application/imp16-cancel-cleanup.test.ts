import { describe, expect, it } from "vitest";
import { recoverStuckApplications, setBatchBalances, type ApplyBatchesTx } from "./apply.ts";
import {
  CleanupPending,
  cleanupImport,
  previewCleanup,
  recordOpeningsBefore,
  type CleanupPorts,
  type OpeningBefore,
} from "./rollback-cleanup.ts";
import { recoverStuckRollbacks, rollbackBatch, type RollbackPorts, type StoredRollback } from "./rollback.ts";

/**
 * IMP-16@main-flows FR 2, FR 3, FR 6, AC3, AC4 (G4) and issue #1653 items 1 and 2: what «Скасувати імпорт» does besides the
 * transactions — the balances put back, the accounts and categories the import made removed when nothing else holds
 * them — against ports in memory. The clock is the test's. Synthetic data.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b0";
const ACTOR = "00000000-0000-4000-8000-0000000000c1";
const APPLIED = new Date("2026-11-20T10:00:00Z");
const NOW = APPLIED.getTime() + 60_000;
const COUNTS = { rolledBack: 3, kept: 1, transfers: 0, restored: 0, pairs: 1 };
const MADE = "00000000-0000-4000-8000-00000000a001";
const MADE_HELD = "00000000-0000-4000-8000-00000000a002";
const OWN = "00000000-0000-4000-8000-00000000a003";
const CAT_GONE = "00000000-0000-4000-8000-00000000c001";
const CAT_STAYS = "00000000-0000-4000-8000-00000000c002";
const GROUP = "00000000-0000-4000-8000-00000000d001";

interface Calls {
  readonly order: string[];
  readonly restored: { accountId: string; currency: string; amount: string | null }[];
  readonly removedAccounts: string[];
}

function cleanupPorts(
  calls: Calls,
  options: {
    held?: readonly string[];
    pending?: { restore?: boolean; remove?: boolean };
    failCategories?: boolean;
  } = {},
): CleanupPorts {
  return {
    accountsHolding: async (ids) => new Set(ids.filter((id) => options.held?.includes(id))),
    restoreOpening: async (i) => {
      calls.order.push("restore");
      if (options.pending?.restore) return { kind: "postings-pending" };
      calls.restored.push(i);
      return { kind: "set" };
    },
    removeWallet: async () => ({ kind: "already" }),
    removeAccount: async (id) => {
      calls.order.push("remove-account");
      if (options.pending?.remove) return { kind: "postings-pending" };
      if (calls.removedAccounts.includes(id)) return { kind: "already" };
      calls.removedAccounts.push(id);
      return { kind: "removed" };
    },
    removeCategories: async (items) => {
      calls.order.push("remove-categories");
      if (options.failCategories) throw new Error("categories down");
      return {
        categories: items.map((c) =>
          c.categoryId === CAT_STAYS
            ? { categoryId: c.categoryId, outcome: "kept" as const, reasons: ["rule" as const] }
            : { categoryId: c.categoryId, outcome: "removed" as const },
        ),
        groups: [{ groupId: GROUP, outcome: "kept" as const }],
      };
    },
  };
}

const newCalls = (): Calls => ({ order: [], restored: [], removedAccounts: [] });
const DATA = {
  accounts: [{ accountId: MADE }, { accountId: MADE_HELD }],
  categories: [
    { categoryId: CAT_GONE, groupId: GROUP, groupMade: true },
    { categoryId: CAT_STAYS, groupId: GROUP, groupMade: true },
  ],
  openings: [
    { accountId: MADE, currency: "UAH", before: null },
    { accountId: MADE_HELD, currency: "UAH", before: null },
    { accountId: OWN, currency: "UAH", before: "250.00" },
  ] as readonly OpeningBefore[],
};

describe("IMP-16@main-flows FR 3, AC3, AC4: the accounts, balances and categories of the import", () => {
  it("IMP-16@main-flows FR 3: the balance of an existing account goes back to what it was, an account made by the import goes with its balance, one that still holds money stays with its balance", async () => {
    const calls = newCalls();
    const counts = await cleanupImport(cleanupPorts(calls, { held: [MADE_HELD] }), DATA);
    expect(calls.restored).toEqual([
      { accountId: MADE, currency: "UAH", amount: null },
      { accountId: OWN, currency: "UAH", amount: "250.00" },
    ]);
    expect(calls.removedAccounts).toEqual([MADE]);
    expect(counts).toMatchObject({ accountsRemoved: 1, accountsKept: 1 });
  });

  it("IMP-16@main-flows AC4: a category a rule points at stays and the one nothing holds goes; the group stays with the category left in it", async () => {
    const counts = await cleanupImport(cleanupPorts(newCalls()), DATA);
    expect(counts).toMatchObject({ categoriesRemoved: 1, categoriesKept: 1, groupsKept: 1 });
    expect(counts).not.toHaveProperty("groupsRemoved");
  });

  it("IMP-16@main-flows FR 3: a repeated run reports the same counts (removed = gone, never «removed now»)", async () => {
    const calls = newCalls();
    const ports = cleanupPorts(calls);
    const first = await cleanupImport(ports, DATA);
    const again = await cleanupImport(ports, DATA);
    expect(again).toEqual(first);
    expect(calls.removedAccounts).toEqual([MADE, MADE_HELD]);
  });

  it("IMP-16@main-flows FR 3: the accounts module not having the batch's postings yet is a retry, not a half cancel — balances first, nothing removed", async () => {
    const calls = newCalls();
    await expect(cleanupImport(cleanupPorts(calls, { pending: { restore: true } }), DATA)).rejects.toThrow(
      CleanupPending,
    );
    expect(calls.removedAccounts).toEqual([]);
    expect(calls.order).not.toContain("remove-categories");
  });
});

describe("IMP-16@main-flows FR 6, AC3, AC4: the dialog's «Що зникне» and «Що лишиться»", () => {
  it("IMP-16@main-flows AC4: an account only the changed transactions hold stays with the reason «змінені вручну» in the mode that keeps them, and goes in the other", async () => {
    const CHANGED = "tx-changed";
    const plan = await previewCleanup(
      {
        // The account holds the changed transaction, which only the mode «Відкотити все» takes.
        walletsHolding: async () => new Set<string>(),
        accountsHolding: async (ids, ignoring) => new Set(ignoring.includes(CHANGED) ? [] : ids.slice(0, 1)),
        planCategories: async (items, ignoring) => ({
          categories: items.map((c) =>
            c.categoryId === CAT_GONE && !ignoring.has(CHANGED)
              ? { categoryId: c.categoryId, outcome: "kept" as const, reasons: ["transactions" as const] }
              : { categoryId: c.categoryId, outcome: "removed" as const },
          ),
          groups: [
            { groupId: GROUP, outcome: ignoring.has(CHANGED) ? ("removed" as const) : ("kept" as const) },
          ],
        }),
      },
      DATA,
      { keepChanged: [], all: [CHANGED] },
    );
    expect(plan.keepChanged.accounts.keep).toEqual([{ id: MADE, reasons: ["changed"] }]);
    expect(plan.keepChanged.accounts.remove).toEqual([MADE_HELD]);
    expect(plan.keepChanged.categories.keep).toEqual([{ id: CAT_GONE, reasons: ["changed"] }]);
    expect(plan.keepChanged.groups).toEqual({ remove: [], keep: [GROUP] });
    expect(plan.all.accounts).toEqual({ remove: [MADE, MADE_HELD], keep: [] });
    expect(plan.all.categories.keep).toEqual([]);
    expect(plan.all.groups.remove).toEqual([GROUP]);
  });

  it("IMP-16@main-flows FR 3: a transaction that is not the import's holds the account and the category in both modes («вжито деінде»)", async () => {
    const plan = await previewCleanup(
      {
        walletsHolding: async () => new Set<string>(),
        accountsHolding: async (ids) => new Set(ids.slice(0, 1)),
        planCategories: async (items) => ({
          categories: items.map((c) => ({
            categoryId: c.categoryId,
            outcome: "kept" as const,
            reasons: ["transactions" as const],
          })),
          groups: [{ groupId: GROUP, outcome: "kept" as const }],
        }),
      },
      DATA,
      { keepChanged: [], all: ["x"] },
    );
    for (const mode of [plan.keepChanged, plan.all]) {
      expect(mode.accounts.keep).toEqual([{ id: MADE, reasons: ["elsewhere"] }]);
      expect(mode.categories.keep.every((c) => c.reasons.join() === "elsewhere")).toBe(true);
    }
  });
});

/** Ports of a batch applied 1 minute ago, with the cleanup between the transactions' rollback and the batch's state. */
function world(options: {
  calls: Calls;
  cleanup?: CleanupPorts;
  expired?: boolean;
  failAfterCleanup?: boolean;
}) {
  let state = "applied";
  let stored: StoredRollback | null = null;
  const audit: { changes: { field: string; after: string | null }[] }[] = [];
  let rollbackCalls = 0;
  let lock: Promise<void> = Promise.resolve();
  const tx = {
    lockBatch: async () => ({ id: BATCH, state }),
    rollbackOf: async () => stored,
    application: async () => ({ appliedAt: APPLIED, inProgress: false }),
    reviews: async () => [],
    createdAccounts: async () =>
      DATA.accounts.map((a) => ({ ...a, fileId: "f", key: "own", createdAt: APPLIED })),
    createdCategories: async () => DATA.categories,
    cancelOpeningSteps: async () => undefined,
    openingsBefore: async () => DATA.openings,
    addedWallets: async () => [],
    skippedOf: async () => [],
    recordRollback: async (_b: string, r: StoredRollback) => {
      options.calls.order.push("record");
      stored = r;
    },
    updateBatch: async (_b: string, next: string) => void (state = next),
    enqueueHandOff: async (h: (typeof audit)[number]) => void audit.push(h),
    enqueueRestoreIfSkipped: async () => false,
    enqueueStatementRollbacks: async () => undefined,
  };
  const done = {
    mode: "keep-changed" as const,
    rolledBackBy: ACTOR,
    rolledBackAt: new Date(NOW),
    counts: COUNTS,
    kept: [] as string[],
  };
  const ports: RollbackPorts = {
    run: (work) => {
      // The batch row lock: one transaction at a time.
      const turn = lock.then(() => work(tx as never));
      lock = turn.then(
        () => undefined,
        () => undefined,
      );
      return turn;
    },
    rollback: async () => {
      options.calls.order.push("transactions");
      rollbackCalls += 1;
      return { first: rollbackCalls === 1, ...done };
    },
    rolledBack: async () => (options.expired ? done : null),
    ...(options.cleanup ? { cleanup: () => options.cleanup! } : {}),
  };
  const deps = {
    now: () => new Date(options.expired ? APPLIED.getTime() + 31 * 86_400_000 : NOW),
    newId: () => "c",
  };
  return {
    ports,
    deps,
    run: () => rollbackBatch(deps as never, ports, ACTOR, BATCH, "keep-changed"),
    state: () => state,
    stored: () => stored,
    audit,
    rollbackCalls: () => rollbackCalls,
  };
}

describe("IMP-16@main-flows FR 2, FR 3: the cancel is transactions, then the accounts and categories, then the batch's state", () => {
  it("IMP-16@main-flows FR 3: the steps run in that order and the counts of the cleanup are in the stored result and the audit entry (FR 3: audit-logged)", async () => {
    const calls = newCalls();
    const w = world({ calls, cleanup: cleanupPorts(calls, { held: [MADE_HELD] }) });
    const out = await w.run();
    expect(calls.order.indexOf("transactions")).toBeLessThan(calls.order.indexOf("restore"));
    expect(calls.order.indexOf("remove-categories")).toBeLessThan(calls.order.indexOf("record"));
    expect(out.result.rollback.counts).toMatchObject({
      ...COUNTS,
      accountsRemoved: 1,
      accountsKept: 1,
      categoriesRemoved: 1,
    });
    const fields = w.audit.flatMap((a) => a.changes.map((c) => c.field));
    expect(fields).toEqual(expect.arrayContaining(["rollback.accountsRemoved", "rollback.categoriesKept"]));
    expect(w.state()).toBe("rolled-back");
  });

  it("IMP-16@main-flows FR 2: all or nothing — the cleanup failing leaves the batch «застосовано» with nothing recorded, and the retry finishes it with the same counts", async () => {
    const calls = newCalls();
    const broken = world({ calls, cleanup: cleanupPorts(calls, { failCategories: true }) });
    await expect(broken.run()).rejects.toThrow("categories down");
    expect([broken.state(), broken.stored()]).toEqual(["applied", null]);
    const retry = world({ calls: newCalls(), cleanup: cleanupPorts(newCalls()) });
    const ok = await retry.run();
    expect(ok.result.first).toBe(true);
    expect(retry.state()).toBe("rolled-back");
  });

  it("IMP-16@main-flows FR 3: a cleanup that must wait for the journal is a conflict the person retries — the batch stays «застосовано» and the retry does not roll the transactions back twice", async () => {
    const calls = newCalls();
    const pending = world({ calls, cleanup: cleanupPorts(calls, { pending: { restore: true } }) });
    await expect(pending.run()).rejects.toMatchObject({ name: "CleanupPending", state: "applied" });
    expect(pending.state()).toBe("applied");
    // The retry (the accounts module is ready now) finds the transactions' rollback done: the port answers `first: false`.
    const ready = cleanupPorts(newCalls());
    const w = world({ calls: newCalls(), cleanup: ready });
    await w.run();
    expect(w.rollbackCalls()).toBe(1);
  });

  it("IMP-16@main-flows FR 1, FR 3: past the 30 days a rollback that crashed before its cleanup is finished with it", async () => {
    const calls = newCalls();
    const w = world({ calls, cleanup: cleanupPorts(calls), expired: true });
    await w.run();
    expect(calls.order).not.toContain("transactions");
    expect(calls.removedAccounts).toEqual([MADE, MADE_HELD]);
    expect(w.state()).toBe("rolled-back");
  });

  it("IMP-16@main-flows FR 3: a repeated cancel returns the stored result and runs no step again", async () => {
    const calls = newCalls();
    const w = world({ calls, cleanup: cleanupPorts(calls) });
    await w.run();
    const steps = calls.order.length;
    const again = await w.run();
    expect(again.result.first).toBe(false);
    expect(calls.order).toHaveLength(steps);
  });

  it("IMP-16@main-flows FR 3: two cancels at once finish with one result (the second sees the batch «відкочено»)", async () => {
    const calls = newCalls();
    const w = world({ calls, cleanup: cleanupPorts(calls) });
    const [a, b] = await Promise.all([w.run(), w.run()]);
    expect([a.result.first, b.result.first].filter(Boolean)).toHaveLength(1);
    expect(a.result.rollback.counts).toEqual(b.result.rollback.counts);
  });

  it("IMP-16@main-flows FR 3: the daily recovery runs the cleanup of a rollback that ended before it; one that fails is counted and tried again the next day", async () => {
    const calls = newCalls();
    const w = world({ calls });
    const stuck = [
      {
        batchId: BATCH,
        mode: "keep-changed" as const,
        rolledBackBy: ACTOR,
        rolledBackAt: new Date(NOW),
        counts: COUNTS,
        kept: [],
      },
    ];
    const run = w.ports.run;
    const failing = await recoverStuckRollbacks(
      w.deps as never,
      run,
      async () => stuck,
      undefined,
      () => cleanupPorts(calls, { failCategories: true }),
    );
    expect(failing.result).toEqual({ finished: 0, failed: 1 });
    expect(w.state()).toBe("applied");
    const next = await recoverStuckRollbacks(
      w.deps as never,
      run,
      async () => stuck,
      undefined,
      () => cleanupPorts(calls),
    );
    expect(next.result).toEqual({ finished: 1, failed: 0 });
    expect(w.stored()?.counts).toMatchObject({ accountsRemoved: 2, categoriesRemoved: 1 });
  });
});

describe("IMP-16@main-flows FR 3, issue #1653 item 2: the balance the batch overwrites is kept first", () => {
  const balances = [{ accountId: OWN, currency: "UAH", amount: "900" }];

  it("IMP-16@main-flows FR 3: the figure now is recorded before it is set, and a retried apply keeps the first record", async () => {
    const order: string[] = [];
    const saved: OpeningBefore[][] = [];
    const out = await recordOpeningsBefore(
      async () => {
        order.push("read");
        return { kind: "read", amount: "250.00" };
      },
      async (rows) => {
        order.push("save");
        saved.push([...rows]);
      },
      balances,
    );
    expect(order).toEqual(["read", "save"]);
    expect(saved).toEqual([[{ accountId: OWN, currency: "UAH", before: "250.00" }]]);
    expect(out).toEqual({ ready: balances, skipped: 0 });
  });

  it("IMP-16@main-flows FR 3: a figure whose earlier value cannot be kept is not set — counted as pending, never set without the way back", async () => {
    const set: string[] = [];
    const counts = await setBatchBalances(
      { now: () => APPLIED },
      {
        run: (work) =>
          work({
            recordOpeningsBefore: async () => {
              throw new Error("db");
            },
          } as never),
        setOpeningBalance: async (b) => {
          set.push(b.accountId);
          return { kind: "set" };
        },
        openingBalanceOf: async () => ({ kind: "read", amount: null }),
      },
      BATCH,
      balances,
    );
    expect(set).toEqual([]);
    expect(counts).toMatchObject({ "balances-pending": 1 });
  });

  it("IMP-16@main-flows FR 3: with the record kept the figure is set and counted", async () => {
    const set: string[] = [];
    const counts = await setBatchBalances(
      { now: () => APPLIED },
      {
        run: (work) => work({ recordOpeningsBefore: async () => undefined } as never),
        setOpeningBalance: async (b) => {
          set.push(b.accountId);
          return { kind: "set" };
        },
        openingBalanceOf: async () => ({ kind: "read", amount: null }),
      },
      BATCH,
      balances,
    );
    expect(set).toEqual([OWN]);
    expect(counts).toEqual({ "balances-set": 1 });
  });
});

describe("IMP-04@main-flows FR 8 (issue #1653, first finding): the recovery of an apply that crashed after its rows were written sets the batch's balances", () => {
  const stuck = {
    batchId: BATCH,
    result: { counts: {} },
    appliedBy: ACTOR,
    appliedAt: APPLIED,
    inProgress: true,
    fromState: "parsed" as const,
    attemptId: "attempt-1",
  };
  const review = {
    batchId: BATCH,
    batchFileId: "f1",
    accountId: null,
    checks: { accounts: { source: "columns", accounts: [{ key: "a0" }] } },
  };
  const decided = [
    {
      slot: "file-account:f1:a0",
      decision: {
        kind: "file-account",
        action: "existing",
        accountId: OWN,
        balances: [{ currency: "UAH", amount: "900" }],
      },
    },
  ];

  function recovery(options: { setFails?: boolean; settleFirstTime?: boolean } = {}) {
    const finished: { counts: Record<string, number> }[] = [];
    const set: string[] = [];
    let application = { ...stuck };
    const tx = {
      stuckApplications: async () => (application.inProgress ? [application] : []),
      reviews: async () => [review],
      decisions: async () => decided,
      lockBatch: async () => ({ id: BATCH, state: "parsed" }),
      application: async () => application,
      finishApplication: async (_b: string, _a: string, result: { counts: Record<string, number> }) => {
        finished.push(result);
        application = { ...application, inProgress: false };
      },
      parses: async () => [],
      enqueueHandOff: async () => undefined,
      recordStatements: async () => undefined,
    } as unknown as ApplyBatchesTx;
    const ports = {
      run: <T>(work: (t: ApplyBatchesTx) => Promise<T>) => work(tx),
      settle: async () => ({ imported: 2 }) as never,
      balances: () => ({
        setOpeningBalance: async (b: { accountId: string }) => {
          if (options.setFails) throw new Error("accounts down");
          set.push(b.accountId);
          return { kind: "set" as const };
        },
      }),
    };
    return { ports, finished, set };
  }

  it("IMP-04@main-flows FR 8: the balance is set and counted in the apply's result", async () => {
    const r = recovery();
    const out = await recoverStuckApplications({ newId: () => "id", now: () => new Date(NOW) }, r.ports);
    expect(out.result).toEqual({ settled: 1, failed: 0 });
    expect(r.set).toEqual([OWN]);
    expect(r.finished[0]?.counts).toMatchObject({ imported: 2, "balances-set": 1 });
  });

  it("IMP-04@main-flows FR 8: a balance the accounts module cannot take now is counted as pending and the apply is still finished (the person can type it)", async () => {
    const r = recovery({ setFails: true });
    const out = await recoverStuckApplications({ newId: () => "id", now: () => new Date(NOW) }, r.ports);
    expect(out.result).toEqual({ settled: 1, failed: 0 });
    expect(r.finished[0]?.counts).toMatchObject({ imported: 2, "balances-pending": 1 });
  });

  it("IMP-04@main-flows FR 8: the recovery run again after the apply is finished changes nothing (idempotent)", async () => {
    const r = recovery();
    const deps = { newId: () => "id", now: () => new Date(NOW) };
    await recoverStuckApplications(deps, r.ports);
    const again = await recoverStuckApplications(deps, r.ports);
    expect(again.result).toEqual({ settled: 0, failed: 0 });
    expect(r.set).toEqual([OWN]);
  });
});
