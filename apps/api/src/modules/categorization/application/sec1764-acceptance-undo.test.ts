import { describe, expect, it } from "vitest";
import { undoAcceptance, type AcceptanceRow, type AcceptancesTx } from "./acceptance-undo.ts";
import type { RulesTx, StoredRule } from "./rules.ts";
import type { RunRow, RunsTx } from "./runs.ts";

/**
 * sec1764 (security review of PR #1764): «Відмінити» of an acceptance that answers `running` must leave the space as it
 * was. `startUndo` refuses when another run of the space is running (the unique index of running runs); the route
 * then answers 409 RULE_RUN_RUNNING, but the transaction commits whatever was written before. Synthetic ids only.
 */
const HOUSEHOLD = "20000000-0000-4000-8000-000000000001";
const ACTOR = "50000000-0000-4000-8000-000000000001";
const CATEGORY = "00000000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-12-01T10:00:00Z");
const ACCEPTANCE = "60000000-0000-4000-8000-000000000001";
const RUN = "70000000-0000-4000-8000-000000000001";

function spaceWithBusyRuns() {
  let rules: StoredRule[] = ["a", "b"].map((letter, i) => ({
    id: `80000000-0000-4000-8000-00000000000${i + 1}`,
    position: i + 1,
    conditions: [{ field: "merchant", operator: "equals", value: letter }],
    accountIds: [],
    categoryId: CATEGORY,
    enabled: true,
    tags: [],
    version: 1,
  }));
  const writes: string[] = [];
  const acceptance: AcceptanceRow = {
    id: ACCEPTANCE,
    derivationId: "90000000-0000-4000-8000-000000000001",
    actorAccountId: ACTOR,
    ruleIds: rules.map((r) => r.id),
    runId: RUN,
    createdAt: NOW - 1000,
    undoneAt: null,
  };
  const run: RunRow = {
    id: RUN,
    ruleId: rules[0]!.id,
    actorAccountId: ACTOR,
    undoActorAccountId: null,
    categoryId: CATEGORY,
    tags: [],
    status: "completed",
    truncated: false,
    count: 3,
    createdAt: NOW - 1000,
    endedAt: NOW - 500,
  };
  const acceptances: AcceptancesTx = {
    insert: async () => undefined,
    lock: async (_h, id) => (id === acceptance.id ? acceptance : null),
    markUndone: async () => {
      writes.push("markUndone");
    },
  };
  const rulesTx = {
    lockRules: async () => undefined,
    rules: async () => rules,
    deleteRule: async (_h: string, id: string) => {
      rules = rules.filter((r) => r.id !== id);
      writes.push("deleteRule");
    },
    setOrder: async () => {
      writes.push("setOrder");
    },
    enqueueAudit: async () => {
      writes.push("enqueueAudit");
    },
  } as unknown as RulesTx;
  const runsTx = {
    lockRun: async () => run,
    // Another run of the space is running: the unique index refuses this undo.
    startUndo: async () => false,
    enqueuePart: async () => {
      writes.push("enqueuePart");
    },
  } as unknown as RunsTx;
  const undo = () =>
    undoAcceptance(acceptances, rulesTx, runsTx, {
      householdId: HOUSEHOLD,
      actorAccountId: ACTOR,
      acceptanceId: ACCEPTANCE,
      now: NOW,
    });
  return { undo, writes, rules: () => rules };
}

describe("sec1764: «Відмінити» of an acceptance refused as `running` changes nothing", () => {
  it("sec1764: another run of the space is running — the answer is `running` and no rule is deleted, no audit entry is written", async () => {
    const s = spaceWithBusyRuns();
    expect(await s.undo()).toEqual({ kind: "running" });
    expect(s.rules()).toHaveLength(2);
    expect(s.writes).toEqual([]);
  });
});
