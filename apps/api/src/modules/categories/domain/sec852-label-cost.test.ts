import { describe, expect, it } from "vitest";
import { planLabels, SYSTEM_TREE, type PlanCategory, type PlanGroup } from "./index.ts";

/**
 * Security review #852 (BUD-21@PoC FR 7): the similar-label matcher runs in the request, on the API's one event loop —
 * its cost must not grow with a label's length (a cell may hold 32 768 characters, a file 20 000 rows). Synthetic labels.
 */
const groups: PlanGroup[] = SYSTEM_TREE.map((g) => ({
  id: `g:${g.key}`,
  name: g.name,
  kind: g.kind,
  historyKind: null,
}));
const categories: PlanCategory[] = SYSTEM_TREE.flatMap((g) =>
  g.categories.map((c) => ({
    id: `c:${c.key}`,
    groupId: `g:${g.key}`,
    name: c.name,
    kind: g.kind,
    state: "active" as const,
    systemKey: c.key,
    mergedInto: null,
  })),
);

describe("BUD-21@PoC FR 7: the cost of similar labels is bounded (security review #852)", () => {
  it("BUD-21@PoC FR 7: 2 000 labels of 500 letters (1 MB of a file) are planned within 3 seconds; a label of 32 768 letters within 100 ms", () => {
    const long = Array.from({ length: 2000 }, (_, i) => ({
      category: `${i}`.padEnd(500, "q"),
      subcategory: null,
      negative: 1,
      positive: 0,
    }));
    let started = performance.now();
    expect(planLabels({ counts: long, groups, categories, remembered: [], choices: [] }).ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(3000);
    const one = [{ category: "q".repeat(32_768), subcategory: null, negative: 1, positive: 0 }];
    started = performance.now();
    expect(planLabels({ counts: one, groups, categories, remembered: [], choices: [] }).ok).toBe(true);
    expect(performance.now() - started).toBeLessThan(100);
  }, 120_000);
});
