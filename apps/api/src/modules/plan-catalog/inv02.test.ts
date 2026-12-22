import { describe, expect, it } from "vitest";
import { FEATURES, createEntitlements } from "./index.ts";

describe("plan-catalog: the frequency of rates and prices", () => {
  it("INV-02@accounts FR 8: `fx.frequency` is a key of the plan and is available to every space without a limit", async () => {
    expect(Object.keys(FEATURES)).toContain("fx.frequency");
    await expect(createEntitlements("all-enabled").isEnabled("any-space", "fx.frequency")).resolves.toBe(
      true,
    );
  });
});
