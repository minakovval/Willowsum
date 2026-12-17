import { describe, expect, it } from "vitest";
import { checkGoal } from "./index.ts";

/** ACC-06@accounts AC6, owner decision 2026-12-04 («1а»): a goal is set «today», so HRK only before 2023-01-01. */
describe("ACC-06@accounts AC6 (owner decision 2026-12-04, «1а»): HRK goals", () => {
  it("ACC-06@accounts AC6: a HRK goal set on 2022-12-31 is accepted; set on 2023-01-01 and later its target is invalid", () => {
    const goal = {
      template: "travel" as const,
      name: "Синтетична ціль",
      target: { amount: "400.00", currency: "HRK" },
    };
    expect(checkGoal(goal, "2022-12-31").kind).toBe("ok");
    for (const today of ["2023-01-01", "2026-11-17"])
      expect(checkGoal(goal, today)).toEqual({
        kind: "invalid",
        issues: [{ field: "target.amount", issue: "invalid" }],
      });
  });
});
