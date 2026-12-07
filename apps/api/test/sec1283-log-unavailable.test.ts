import { describe, expect, it, vi } from "vitest";
import type * as Signals from "../src/platform/telemetry/signals.ts";
import { unavailableErasureLog } from "../src/platform/adapters/erasure-log/index.ts";
import { createClearDataRecovery } from "../src/modules/data-erasure/index.ts";
import type { ModuleDatabase } from "../src/platform/db/module-db.ts";
import { workerHouseholds } from "../src/wiring.ts";

const events = vi.hoisted(() => [] as string[]);
vi.mock("../src/platform/telemetry/signals.ts", async (importOriginal) => {
  const real = await importOriginal<typeof Signals>();
  return {
    ...real,
    logEvent: (...args: Parameters<typeof Signals.logEvent>) => {
      events.push(args[0]);
      real.logEvent(...args);
    },
  };
});

/**
 * Security confirmation of PR #1283 (B2): an erasure log that cannot be read never stops the worker or the daily
 * recovery, and it is never swallowed silently — a pending «clear all data» that is not visited must leave a signal.
 */
describe("sec #1283: an unreadable erasure log is skipped, and said so", () => {
  it("the worker keeps its spaces and logs data_erasure.log_unavailable", async () => {
    events.length = 0;
    const ids = ["0f5a2c1e-0000-4000-8000-000000000011"];
    expect(await workerHouseholds(async () => ids, unavailableErasureLog({}))()).toEqual(ids);
    expect(events).toContain("data_erasure.log_unavailable");
  });

  it("the daily recovery requeues nothing and logs data_erasure.log_unavailable", async () => {
    events.length = 0;
    const db = {} as ModuleDatabase; // not reached: no space comes from an unreadable log
    expect(await createClearDataRecovery(db, unavailableErasureLog({})).run()).toBe(0);
    expect(events).toContain("data_erasure.log_unavailable");
  });
});
