import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eraseHouseholdReports } from "../src/modules/reports/adapters/index.ts";
import {
  ALL_KINDS,
  CATEGORIES_CHANGED_JOB,
  markSnapshotsStale,
} from "../src/modules/reports/adapters/queue/job.ts";
import { createWorker, enqueueJob } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** Security confirmation of PR #2678: a module's whole erasure (its records, then its queue) during a batch. Synthetic. */
testTelemetryForFile();
let db: RealModulesDatabase;

beforeAll(async () => {
  db = await setupRealModules(6);
});
afterAll(async () => {
  await db?.close();
});

describe("PR #2678 security: erasure of a module during a batch", () => {
  it.each([
    { size: 1, attempts: 0 },
    { size: 4, attempts: 0 },
    // A job tried before runs alone (`JobStore.complete`).
    { size: 1, attempts: 1 },
  ])(
    "NFR-12@poc FR 3: the reports erasure waits for $size job(s) tried $attempts times",
    async ({ size, attempts }) => {
      const { householdId } = await householdSpaces(db).ensureFirstSpace({
        accountId: randomUUID(),
        displayName: "Синтетичний Власник",
      });
      const reports = db.databases.for("reports");
      await reports.inHousehold(householdId, (q) => markSnapshotsStale(q, ALL_KINDS));
      await db.owner.query("DELETE FROM reports.jobs WHERE household_id = $1", [householdId]);
      for (let i = 0; i < size; i++)
        await reports.inHousehold(householdId, (q) => enqueueJob(q, CATEGORIES_CHANGED_JOB, `k${i}`, {}));
      await db.owner.query("UPDATE reports.jobs SET attempts = $2 WHERE household_id = $1", [
        householdId,
        attempts,
      ]);
      const queue = workerQueues(db.databases, { isEnabled: async () => true }).queues.find(
        (q) => q.store.module === "reports",
      )!;
      let erasure: Promise<unknown> | undefined;
      const begin = async () => {
        erasure ??= eraseHouseholdReports(reports, householdId).then(
          () => "erased",
          (e: { code?: string }) => e.code,
        );
        await new Promise((r) => setTimeout(r, 300));
      };
      const handler = queue.handlers.find((h) => h.job.name === CATEGORIES_CHANGED_JOB.name)!;
      const worker = createWorker({
        queues: [
          {
            store: queue.store,
            handlers: [
              {
                ...handler,
                run: async (...args: Parameters<typeof handler.run>) => {
                  if (attempts === 0) await begin();
                  await handler.run(...args);
                  // The records are written, the job is not yet marked done.
                  if (attempts > 0) await begin();
                },
                runMany: async (...args: Parameters<NonNullable<typeof handler.runMany>>) => {
                  await begin();
                  await handler.runMany!(...args);
                },
              },
            ],
          },
        ],
        households: async () => [householdId],
        concurrency: 1,
      });
      await worker.tick();
      await worker.idle();
      expect(await erasure).toBe("erased");
      await worker.stop();
    },
  );
});
