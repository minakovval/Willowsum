import { describe, expect, it } from "vitest";
import { orderPlan } from "./order.ts";

/** FIN-12@accounts FR 3: «Власний порядок» of one group — the whole group in the new order, positions 1…n. */
describe("FIN-12@accounts FR 3: the custom order of a group", () => {
  const a = "0a000000-0000-4000-8000-000000000001";
  const b = "0b000000-0000-4000-8000-000000000002";
  const c = "0c000000-0000-4000-8000-000000000003";

  it("FIN-12@accounts FR 3: a group never ordered gets positions 1…n in the order given", () => {
    const group = [a, b, c].map((id) => ({ id, position: null }));
    expect(orderPlan(group, [c, a, b])).toEqual({
      kind: "plan",
      changes: [
        { id: c, before: null, after: 1 },
        { id: a, before: null, after: 2 },
        { id: b, before: null, after: 3 },
      ],
    });
  });

  it("FIN-12@accounts FR 3: only the positions that move change; the stored order again changes nothing", () => {
    const group = [
      { id: a, position: 1 },
      { id: b, position: 2 },
      { id: c, position: 3 },
    ];
    expect(orderPlan(group, [b, a, c])).toEqual({
      kind: "plan",
      changes: [
        { id: b, before: 2, after: 1 },
        { id: a, before: 1, after: 2 },
      ],
    });
    expect(orderPlan(group, [a, b, c])).toEqual({ kind: "plan", changes: [] });
  });

  it("FIN-12@accounts FR 3: ids in upper case are the same accounts", () => {
    const group = [a, b].map((id) => ({ id, position: null }));
    expect(orderPlan(group, [b.toUpperCase(), a])).toMatchObject({ kind: "plan" });
  });

  it("FIN-12@accounts FR 3: a repeated id or an id outside the group is refused; a group that has more is out of date", () => {
    const group = [a, b].map((id) => ({ id, position: null }));
    expect(orderPlan(group, [a, a, b])).toEqual({ kind: "invalid", issue: "duplicate" });
    expect(orderPlan(group, [a, b, c])).toEqual({ kind: "invalid", issue: "not_in_group" });
    expect(orderPlan(group, [b])).toEqual({ kind: "stale" });
    expect(orderPlan([], [])).toEqual({ kind: "plan", changes: [] });
  });
});
