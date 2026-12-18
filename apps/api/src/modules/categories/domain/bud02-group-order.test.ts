import { describe, expect, it } from "vitest";
import { OUTSIDE_PLAN_KEY, reorderGroups, type OrderedGroup } from "./group-order.ts";

const g = (id: string, kind: OrderedGroup["kind"], position: number): OrderedGroup => ({
  id,
  kind,
  position,
});
const groups = [
  g("a", "expense", 0),
  g("b", "expense", 1),
  g("i", "income", 2),
  g("c", "expense", 100),
  g("s", "service", 10000),
];

describe("BUD-02@PoC FR 26: the order of the groups (domain)", () => {
  it("BUD-02@PoC AC27: the groups of a type take the places they held, in the new order; other types do not move", () => {
    const plan = reorderGroups(groups, ["c", "a", "b"]);
    expect("positions" in plan && Object.fromEntries(plan.positions)).toEqual({ c: 0, a: 1, b: 100 });
  });

  it("BUD-02@PoC AC28: «Поза планом» may only end the list; any group after it, or it alone or inside, is refused", () => {
    expect(reorderGroups(groups, ["a", "b", "c", OUTSIDE_PLAN_KEY])).toHaveProperty("positions");
    for (const list of [
      ["a", "b", OUTSIDE_PLAN_KEY, "c"],
      [OUTSIDE_PLAN_KEY],
      [OUTSIDE_PLAN_KEY, "a", "b", "c"],
    ])
      expect(reorderGroups(groups, list)).toEqual({ problem: "outside-plan" });
  });

  it("BUD-02@PoC FR 26: a partial, doubled, unknown or mixed list is invalid; the service group is fixed", () => {
    for (const list of [[], ["a", "b"], ["a", "a", "b", "c"], ["a", "b", "c", "x"], ["i", "a", "b", "c"]])
      expect(reorderGroups(groups, list)).toEqual({ problem: "invalid" });
    expect(reorderGroups(groups, ["s"])).toEqual({ problem: "service" });
  });

  it("BUD-02@PoC AC27: groups that share a place (created at once) still take the new order", () => {
    const tied = [g("a", "expense", 100), g("b", "expense", 100), g("c", "expense", 101)];
    const plan = reorderGroups(tied, ["b", "a", "c"]);
    expect("positions" in plan && Object.fromEntries(plan.positions)).toEqual({ b: 100, a: 101, c: 102 });
  });

  it("BUD-02@PoC FR 26: a list of the right length is still refused when it doubles a group or swaps one for a group of another type", () => {
    for (const list of [
      ["c", "c", "a"],
      ["c", "a", "i"],
    ])
      expect(reorderGroups(groups, list)).toEqual({ problem: "invalid" });
  });
});
