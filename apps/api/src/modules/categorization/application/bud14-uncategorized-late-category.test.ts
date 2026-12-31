import { describe, expect, it } from "vitest";
import type { RulesTx } from "./rules.ts";
import { runPart, type RunCounts, type RunDeps, type RunItem, type RunRow, type RunsTx } from "./runs.ts";
import type { CategorizationTx, NextCategory } from "./transaction-categories.ts";

/**
 * BUD-14@poc FR 18: a transaction without a row in `transaction_categories` has nothing to
 * lock, so another writer can insert its category between the run's check and its write. That category stays, whatever
 * its source. In-memory ports; every id is synthetic.
 */
const H = "20000000-0000-4000-8000-000000000067";
const THEIRS = "40000000-0000-4000-8000-000000000001";
const OURS = "40000000-0000-4000-8000-000000000002";
const T = "50000000-0000-4000-8000-000000000001";

describe("BUD-14@poc FR 18: a category inserted by another writer during the run", () => {
  it.each(["rule", "merchant", "bank", "dictionary"] as const)(
    "BUD-14@poc FR 18: source %s, inserted between the check and the write — stays, with no audit entry",
    async (source) => {
      let row: (NextCategory & { transactionId: string; version: number }) | null = null;
      const updates: unknown[] = [];
      const audits: { entity: string }[] = [];
      const tx = {
        lock: async () => row,
        // The other writer commits first: this insert finds its row.
        insert: async () => {
          row = { transactionId: T, categoryId: THEIRS, source, ruleId: null, version: 1 };
          return false;
        },
        update: async (_h: string, _id: string, next: unknown) => {
          updates.push(next);
        },
      } as unknown as CategorizationTx;
      const rules = {
        lockRules: async () => undefined,
        rules: async () => [],
        enqueueAudit: async (_h: string, a: { entity: string }) => {
          audits.push(a);
        },
      } as unknown as RulesTx;
      const run: RunRow = {
        id: "60000000-0000-4000-8000-000000000001",
        ruleId: null,
        actorAccountId: "70000000-0000-4000-8000-000000000001",
        undoActorAccountId: null,
        categoryId: null,
        tags: [],
        status: "running",
        truncated: false,
        count: 1,
        createdAt: 0,
        endedAt: null,
        uncategorized: true,
      };
      let item: RunItem = {
        ordinal: 1,
        transactionId: T,
        result: "pending",
        categoryChanged: false,
        before: null,
        afterVersion: null,
        tagsChanged: false,
        tagsBefore: null,
        tagsAfter: null,
        beforeTagRuleId: null,
        rule: { ruleId: null, source: "dictionary", categoryId: OURS, tagRuleId: null, tags: [] },
      };
      const runs = {
        lockRun: async () => run,
        pending: async () => (item.result === "pending" ? [item] : []),
        saveItem: async (_h: string, _id: string, saved: RunItem) => {
          item = saved;
        },
        counts: async () =>
          ({ processed: item.result === "pending" ? 0 : 1, changed: 0, manual: 0, file: 0 }) as RunCounts,
        finish: async () => undefined,
      } as unknown as RunsTx;
      const deps = {
        inputs: { inputs: async () => new Map([[T, { id: T, eligible: true }]]) },
        categories: { category: async () => ({ kind: "expense", state: "active" }) },
      } as unknown as RunDeps;

      const part = await runPart(tx, rules, runs, deps, {
        householdId: H,
        runId: run.id,
        limit: 100,
        now: 1,
        chain: false,
      });
      expect(part.done).toBe(true);
      expect(updates).toEqual([]);
      expect(row).toMatchObject({ categoryId: THEIRS, source, version: 1 });
      expect(item).toMatchObject({ categoryChanged: false, afterVersion: null });
      expect(item.result).not.toBe("changed");
      expect(audits.map((a) => a.entity)).toEqual(["categorization.rule-run"]);
    },
  );
});
