import { describe, expect, it } from "vitest";
import type { BalanceOutcome } from "./opening-balances.ts";
import {
  balanceSnapshot,
  OpeningStepDeferred,
  runOpeningStep,
  type OpeningStep,
  type OpeningStepPorts,
} from "./opening-steps.ts";

/** IMP-08@main-flows FR 8 (issue #2687): the job's work on a balance the apply could not set. Synthetic data only. */
const JOB = { batchId: "batch", accountId: "account", currency: "EUR" };

function setup(
  options: {
    readonly state?: OpeningStep["state"];
    readonly outcome?: BalanceOutcome["kind"];
    readonly found?: boolean;
  } = {},
) {
  const log: unknown[] = [];
  const step: OpeningStep = {
    ...JOB,
    amount: "1000.25",
    actorId: "actor",
    saidAt: new Date("2026-11-20T10:00:00Z"),
    snapshot: { state: "then", day: "2026-11-20", operations: "-380.00" },
    state: options.state ?? "pending",
  };
  const tx: Parameters<typeof runOpeningStep>[1] = {
    openingStep: async () => step,
    openingStatesLeft: async () => ["left"],
    finishOpeningStep: async (_s, state, left) => void log.push(["finish", state, left ?? null]),
    enqueueHandOff: async (h) => void log.push(["audit", h.changes]),
    supersedeOpeningSteps: async () => undefined,
    recordOpeningSteps: async () => undefined,
    cancelOpeningSteps: async () => undefined,
  };
  const ports: OpeningStepPorts = {
    accounts: {
      balanceState: async () => ({ state: "now" }),
      openingBalanceOf: async () =>
        options.found === false ? { kind: "not-found" } : { kind: "read", amount: null },
      setOpeningBalance: async (_actor, _account, balance, { keep, ...said }) => {
        log.push(["set", balance, said]);
        const kind = options.outcome ?? "set";
        if (kind === "set") await keep("1380.25");
        return { kind };
      },
    },
    own: (work) =>
      work({
        recordOpeningsBefore: async (_b: string, w: readonly { before: string | null }[]) =>
          void log.push(["before", w[0]!.before]),
        replaceOpeningAfter: async (_b: string, w: { after: string | null }) =>
          void log.push(["after", w.after]),
      } as never),
    newId: () => "change",
    now: () => new Date("2026-11-21T10:00:00Z"),
  };
  return { log, run: () => runOpeningStep(ports, tx, JOB) };
}

describe("IMP-08@main-flows FR 8: the step that sets a balance the journal was not ready for", () => {
  it("IMP-08@main-flows FR 8, IMP-16@main-flows FR 3: keeps the figure before, sets the balance as of the apply's day, keeps the figure after and audits without the amount", async () => {
    const { log, run } = setup();
    await run();
    expect(log).toEqual([
      ["before", null],
      [
        "set",
        { amount: "1000.25", currency: "EUR" },
        { day: "2026-11-20", operations: "-380.00", expected: ["then", "left"] },
      ],
      ["after", "1380.25"],
      ["finish", "done", { afterState: "now" }],
      ["audit", [{ field: "openingBalance.state", before: "pending", after: "done" }]],
    ]);
  });

  it("IMP-08@main-flows FR 8: rows still queued for the journal — the job waits, the step stays pending", async () => {
    const { log, run } = setup({ outcome: "postings-pending" });
    await expect(run()).rejects.toThrow(OpeningStepDeferred);
    expect(log.map((l) => (l as unknown[])[0])).toEqual(["before", "set"]);
  });

  it("IMP-08@main-flows FR 8: a newer figure is not overwritten — the step is superseded", async () => {
    const { log, run } = setup({ outcome: "superseded" });
    await run();
    expect(log).toContainEqual(["finish", "superseded", null]);
    expect(log.map((l) => (l as unknown[])[0])).not.toContain("after");
  });

  it.each(["changed-since", "closed", "not-found", "not-from-file", "invalid"] as const)(
    "IMP-08@main-flows FR 8: a refusal (%s) is recorded with its reason, not lost",
    async (outcome) => {
      const { log, run } = setup({ outcome });
      await run();
      expect(log).toContainEqual(["finish", "refused", { refusal: outcome }]);
      expect(log.map((l) => (l as unknown[])[0])).toContain("audit");
    },
  );

  it("IMP-08@main-flows FR 8: an account that cannot be read is refused without a write", async () => {
    const { log, run } = setup({ found: false });
    await run();
    expect(log[0]).toEqual(["finish", "refused", { refusal: "not-found" }]);
    expect(log.map((l) => (l as unknown[])[0])).not.toContain("set");
  });

  it.each(["done", "refused", "superseded", "cancelled"] as const)(
    "IMP-08@main-flows FR 8, IMP-16@main-flows FR 3: a %s step writes nothing when its job runs again",
    async (state) => {
      const { log, run } = setup({ state });
      await run();
      expect(log).toEqual([]);
    },
  );
});

describe("IMP-08@main-flows FR 8, FIN-01@main-flows FR 2: what the apply keeps beside a figure it could not set", () => {
  const asOf = new Date("2026-11-20T10:00:00Z");
  const input = { ...JOB, asOf };

  it("IMP-08@main-flows FR 8: the apply's day and the operations of then", async () => {
    const asked: unknown[] = [];
    const snapshot = await balanceSnapshot(
      { balanceState: async () => ({ state: "then", day: "2026-11-20" }) },
      { walletTotal: async (_h, q) => (asked.push(q), "-380.00") },
      "space",
      input,
      new Date(asOf.getTime() + 5000),
    );
    expect(snapshot).toEqual({ state: "then", day: "2026-11-20", operations: "-380.00" });
    expect(asked).toEqual([{ ...JOB, day: "2026-11-20", ageMs: 5000 }]);
  });

  it("IMP-08@main-flows FR 8: an account that cannot be read gives none", async () => {
    const snapshot = await balanceSnapshot(
      { balanceState: async () => null },
      { walletTotal: async () => "0" },
      "space",
      input,
      asOf,
    );
    expect(snapshot).toBeNull();
  });
});
