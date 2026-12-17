import { describe, expect, it } from "vitest";
import { RUN_UNDO_MS } from "../domain/index.ts";
import { acceptancePlan, type AcceptedRule } from "./acceptance.ts";
import { undoAcceptance, type AcceptanceRow, type AcceptancesTx } from "./acceptance-undo.ts";
import type { RuleDeps, RuleInputRow, RulesTx, StoredRule } from "./rules.ts";
import type { RunRow, RunsTx } from "./runs.ts";

/**
 * BUD-21@main-flows FR 11, FR 12 (G7 part 3): the plan of an acceptance over the transactions without a category only,
 * and the undo of an acceptance within 7 days, once. Every id, name and amount is synthetic; the clock is a number.
 */
const HOUSEHOLD = "20000000-0000-4000-8000-000000000001";
const ACTOR = "50000000-0000-4000-8000-000000000001";
const CATEGORY = "00000000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-12-01T10:00:00Z");
const ACCEPTANCE = "60000000-0000-4000-8000-000000000001";
const RUN = "70000000-0000-4000-8000-000000000001";

const rowOf = (n: number, counterparty: string): RuleInputRow => ({
  id: `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  accountId: "40000000-0000-4000-8000-000000000001",
  date: "2026-11-01",
  amount: "-50.00",
  currency: "UAH",
  counterparty,
  eligible: true,
});

function depsOf(rows: readonly RuleInputRow[]): Pick<RuleDeps, "merchants" | "inputs"> {
  return {
    inputs: {
      inputs: async () => new Map(),
      candidates: async (_h, limit) => ({ items: rows.slice(0, limit), more: rows.length > limit }),
    },
    merchants: {
      names: async () => new Map(),
      knownNames: async (_h, texts) => new Map(texts.map((t) => [t, t] as [string, string])),
    },
  };
}

const accepted = (id: string, merchant: string): AcceptedRule => ({
  id,
  ordinal: 1,
  conditions: [{ field: "merchant", operator: "equals", value: merchant }],
  accountIds: [],
  categoryId: CATEGORY,
  tags: [],
  matched: 5,
  rows: [1],
  transfer: false,
});

describe("BUD-21@main-flows FR 12: the acceptance applies only to transactions without a category", () => {
  it("BUD-21@main-flows FR 12: of 4 matching transactions, 3 have a category (file, hand, rule) — only the one without is in the plan and counted as without a category", async () => {
    const rows = [rowOf(1, "SILPO"), rowOf(2, "SILPO"), rowOf(3, "SILPO"), rowOf(4, "SILPO")];
    const had = new Set([rows[0]!.id, rows[1]!.id, rows[2]!.id]);
    const plan = await acceptancePlan(
      depsOf(rows),
      HOUSEHOLD,
      [accepted("80000000-0000-4000-8000-000000000001", "SILPO")],
      async () => had,
      100,
    );
    expect(plan.transactionIds).toEqual([rows[3]!.id]);
    expect(plan.withoutCategory).toBe(1);
    expect(plan.transfers).toBe(0);
  });

  it("BUD-21@main-flows FR 12: transactions without a category that no accepted rule matches are counted as without a category, not in the plan", async () => {
    const rows = [rowOf(1, "SILPO"), rowOf(2, "ATB")];
    const plan = await acceptancePlan(
      depsOf(rows),
      HOUSEHOLD,
      [accepted("80000000-0000-4000-8000-000000000001", "SILPO")],
      async () => new Set(),
      100,
    );
    expect(plan.transactionIds).toEqual([rows[0]!.id]);
    expect(plan.withoutCategory).toBe(2);
  });
});

/** An in-memory space: its rules in order, one acceptance, one run. */
function space(over: { acceptance?: Partial<AcceptanceRow>; run?: Partial<RunRow> | null } = {}) {
  let rules: StoredRule[] = ["a", "b", "c", "d"].map((letter, i) => ({
    id: `80000000-0000-4000-8000-00000000000${i + 1}`,
    position: i + 1,
    conditions: [{ field: "merchant", operator: "equals", value: letter }],
    accountIds: [],
    categoryId: CATEGORY,
    enabled: true,
    tags: [],
    version: 1,
  }));
  const log: string[] = [];
  let acceptance: AcceptanceRow = {
    id: ACCEPTANCE,
    derivationId: "90000000-0000-4000-8000-000000000001",
    actorAccountId: ACTOR,
    // The 2nd and the 4th rule are the acceptance's.
    ruleIds: [rules[1]!.id, rules[3]!.id],
    runId: RUN,
    createdAt: NOW - 1000,
    undoneAt: null,
    ...over.acceptance,
  };
  const run: RunRow | null =
    over.run === null
      ? null
      : {
          id: RUN,
          ruleId: rules[1]!.id,
          actorAccountId: ACTOR,
          undoActorAccountId: null,
          categoryId: CATEGORY,
          tags: [],
          status: "completed",
          truncated: false,
          count: 3,
          createdAt: NOW - 1000,
          endedAt: NOW - 500,
          ...over.run,
        };
  const acceptances: AcceptancesTx = {
    insert: async () => undefined,
    lock: async (_h, id) => (id === acceptance.id ? acceptance : null),
    markUndone: async (_h, _id, at) => {
      acceptance = { ...acceptance, undoneAt: at };
      log.push("markUndone");
    },
  };
  const rulesTx = {
    lockRules: async () => undefined,
    rules: async () => rules,
    deleteRule: async (_h: string, id: string) => {
      rules = rules.filter((r) => r.id !== id);
      log.push(`delete:${id.slice(-1)}`);
    },
    setOrder: async (_h: string, ids: readonly string[]) => {
      rules = ids.map((id, i) => ({ ...rules.find((r) => r.id === id)!, position: i + 1 }));
    },
    enqueueAudit: async () => undefined,
  } as unknown as RulesTx;
  const runsTx = {
    lockRun: async () => run,
    startUndo: async () => {
      log.push("startUndo");
      return true;
    },
    enqueuePart: async (_h: string, _id: string, status: string) => {
      log.push(`part:${status}`);
    },
  } as unknown as RunsTx;
  const undo = (now: number) =>
    undoAcceptance(acceptances, rulesTx, runsTx, {
      householdId: HOUSEHOLD,
      actorAccountId: ACTOR,
      acceptanceId: ACCEPTANCE,
      now,
    });
  return { undo, log, rules: () => rules, acceptance: () => acceptance };
}

describe("BUD-21@main-flows FR 11: «Відмінити» of an acceptance", () => {
  it("BUD-21@main-flows FR 11: the acceptance's rules go, the other rules keep their order, and the run's undo begins", async () => {
    const s = space();
    const result = await s.undo(NOW);
    expect(result).toMatchObject({ kind: "ok", runId: RUN, rulesRemoved: 2 });
    expect(s.rules().map((r) => [r.id.slice(-1), r.position])).toEqual([
      ["1", 1],
      ["3", 2],
    ]);
    expect(s.log).toEqual(["startUndo", "part:undoing", "delete:2", "delete:4", "markUndone"]);
  });

  it("BUD-21@main-flows FR 11: an acceptance without «Застосувати до наявних» has no run — only the rules go", async () => {
    const s = space({ acceptance: { runId: null }, run: null });
    expect(await s.undo(NOW)).toMatchObject({ kind: "ok", runId: null, rulesRemoved: 2 });
    expect(s.log).not.toContain("startUndo");
  });

  it("BUD-21@main-flows FR 11: a rule the person deleted already is not counted; the undo still ends", async () => {
    const s = space({ acceptance: { ruleIds: ["80000000-0000-4000-8000-000000000004", ACTOR] } });
    expect(await s.undo(NOW)).toMatchObject({ kind: "ok", rulesRemoved: 1 });
  });

  it("BUD-21@main-flows FR 12: «Відмінити» for 7 days — exactly 7 days after the acceptance still works, a millisecond more is «expired» and nothing is changed", async () => {
    const edge = space({ acceptance: { createdAt: NOW - RUN_UNDO_MS }, run: { endedAt: NOW - RUN_UNDO_MS } });
    expect((await edge.undo(NOW)).kind).toBe("ok");
    const late = space({ acceptance: { createdAt: NOW - RUN_UNDO_MS - 1 } });
    expect(await late.undo(NOW)).toEqual({ kind: "expired" });
    expect(late.rules()).toHaveLength(4);
    expect(late.log).toEqual([]);
  });

  it("BUD-21@main-flows FR 11: the second «Відмінити» is «undone» and changes nothing; an unknown acceptance is «not found»", async () => {
    const s = space();
    await s.undo(NOW);
    const before = [...s.log];
    expect(await s.undo(NOW + 1)).toEqual({ kind: "undone" });
    expect(s.log).toEqual(before);
    const other = space({ acceptance: { id: "60000000-0000-4000-8000-0000000000ff" } });
    expect(await other.undo(NOW)).toEqual({ kind: "not-found" });
  });

  it("BUD-21@main-flows FR 12: a run that has not ended (the background over 500) blocks the undo — rules stay, nothing is written", async () => {
    const s = space({ run: { status: "running", endedAt: null } });
    expect(await s.undo(NOW)).toEqual({ kind: "running" });
    expect(s.rules()).toHaveLength(4);
    expect(s.log).toEqual([]);
  });

  it("BUD-21@main-flows FR 11: the run was undone on its own earlier — the rules go, the run is not undone twice", async () => {
    const s = space({ run: { status: "undone" } });
    expect(await s.undo(NOW)).toMatchObject({ kind: "ok", rulesRemoved: 2 });
    expect(s.log).not.toContain("startUndo");
  });
});
