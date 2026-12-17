import { describe, expect, it } from "vitest";
import { unavailableErasureLog } from "../../platform/adapters/erasure-log/index.ts";
import { pendingClearDataSpaces } from "./index.ts";

describe("ACC-07@accounts AC7: the worker's and the scheduler's lookup of pending clearings", () => {
  it("a fail-closed erasure log (a deployed process, ADR-0013) holds no request: no spaces, and the worker's pass does not fail", async () => {
    expect(await pendingClearDataSpaces(unavailableErasureLog({}))).toEqual([]);
  });
});
