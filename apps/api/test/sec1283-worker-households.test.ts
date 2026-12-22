import { describe, expect, it } from "vitest";
import { localErasureLog, unavailableErasureLog } from "../src/platform/adapters/erasure-log/index.ts";
import { workerHouseholds } from "../src/wiring.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Security review of PR #1283: the worker's list of spaces. In staging and production the erasure log is the live one,
 * which fails closed until it is built; that must stop «clear all data» only, never every queue of the worker (the
 * audit hand-offs among them).
 */
describe("sec #1283: the erasure log never stops the worker", () => {
  it("a failing log leaves the spaces of the household list; without a runner the log is not read", async () => {
    const ids = ["0f5a2c1e-0000-4000-8000-000000000001"];
    expect(await workerHouseholds(async () => ids, unavailableErasureLog({}))()).toEqual(ids);
    expect(await workerHouseholds(async () => ids)()).toEqual(ids);
  });

  it("a pending request's space is visited after its record is gone", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ws-sec1283-w-"));
    try {
      const log = localErasureLog({ dir });
      const space = "0f5a2c1e-0000-4000-8000-000000000002";
      const now = new Date().toISOString();
      await log.append({
        kind: "requested",
        requestId: "0f5a2c1e-0000-4000-8000-000000000003",
        accountId: "0f5a2c1e-0000-4000-8000-000000000004",
        householdIds: [space],
        at: now,
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
        scope: "space",
      });
      expect(await workerHouseholds(async () => [], log)()).toEqual([space]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("NFR-16@cloud FR 9: with a refresh time the log is read at most that often; live spaces are served at once", async () => {
    let reads = 0;
    let clock = 0;
    const log = { ...unavailableErasureLog(), records: async () => (++reads, []) };
    let ids = ["0f5a2c1e-0000-4000-8000-000000000005"];
    const households = workerHouseholds(async () => ids, log, { refreshMs: 1000, now: () => clock });
    await households();
    ids = [...ids, "0f5a2c1e-0000-4000-8000-000000000006"];
    clock = 999;
    expect(await households()).toEqual(ids);
    expect(reads).toBe(1);
    clock = 1000;
    await households();
    expect(reads).toBe(2);
  });
});
