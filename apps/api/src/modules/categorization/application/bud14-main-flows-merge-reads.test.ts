import { describe, expect, it } from "vitest";
import { affectedCounts, listMergeGroups, type MergeTx } from "./rule-merge.ts";
import type { RuleDeps, StoredRule } from "./rules.ts";

/**
 * BUD-14@main-flows FR 4 (#1633, follow-ups of #1621): the reads of «Можна об'єднати» are bounded and cheap — the
 * lookups of other modules once per category, and the scan of transactions capped by `scanMax`. In-memory ports; every
 * id and name is synthetic.
 */
const HOUSEHOLD = "20000000-0000-4000-8000-000000001633";
const CATEGORIES = ["40000000-0000-4000-8000-000000000001", "40000000-0000-4000-8000-000000000002"];

const rule = (i: number): StoredRule => ({
  id: `30000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  position: i,
  conditions: [{ field: "merchant", operator: "equals", value: `Мерчант ${i}` }],
  accountIds: [],
  categoryId: CATEGORIES[i % 2]!,
  enabled: true,
  tags: [],
  version: 1,
});

describe("BUD-14@main-flows FR 4: the reads of the merge groups (#1633)", () => {
  it("BUD-14@main-flows FR 4: 60 rules in 2 categories ask the categories of the other module twice, not once per rule", async () => {
    let asked = 0;
    const deps = {
      categories: {
        category: async () => (
          asked++,
          { kind: "expense", state: "active", mergedInto: null, systemKey: null }
        ),
      },
      accounts: { exists: async () => true },
    } as unknown as Pick<RuleDeps, "categories" | "accounts">;
    const rules = Array.from({ length: 60 }, (_, i) => rule(i + 1));
    const tx = {
      rules: async () => rules,
      appliedCounts: async () => new Map(),
      dismissals: async () => new Map(),
    } as unknown as MergeTx;
    const { groups } = await listMergeGroups(tx, deps, HOUSEHOLD);
    expect(groups).toHaveLength(2); // the 30 rules of each category are one group
    expect(asked).toBe(2);
  });

  it("BUD-14@main-flows FR 4: the scan of transactions asks for at most `scanMax` and says when the counts are of the newest only", async () => {
    const limits: number[] = [];
    const deps = {
      merchants: { names: async () => new Map(), knownNames: async () => new Map() },
      inputs: {
        candidates: async (_h: string, limit: number) => (limits.push(limit), { items: [], more: true }),
      },
    } as unknown as Pick<RuleDeps, "merchants" | "inputs">;
    const matcher = { conditions: rule(1).conditions, accountIds: [] };
    const result = await affectedCounts(deps, HOUSEHOLD, [matcher, matcher], 1000);
    expect(limits).toEqual([1000]);
    expect(result).toEqual({ counts: [0, 0], truncated: true });
    // No group: no scan at all.
    expect(await affectedCounts(deps, HOUSEHOLD, [], 1000)).toEqual({ counts: [], truncated: false });
    expect(limits).toEqual([1000]);
  });
});
