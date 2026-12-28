import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { rulesTx } from "../src/modules/categorization/adapters/db/rules.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** Security review of PR #2678 (NFR-04): the rules under a batch, and audit entries of a batch rolled back. Synthetic. */
testTelemetryForFile();
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
const isEnabled = async () => true;

async function newSpace(): Promise<{ householdId: string }> {
  return spaces.ensureFirstSpace({ accountId: randomUUID(), displayName: "Синтетичний Власник" });
}

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
});
afterAll(async () => {
  await db?.close();
});

describe("PR #2678 security: rules and audit entries of a batch", () => {
  const queueOf = () =>
    workerQueues(db.databases, { isEnabled }).queues.find((q) => q.store.module === "categorization")!;

  it("BUD-14@poc: a change of the rules waits until the batch that read them ends", async () => {
    const space = await newSpace();
    const h = queueOf().handlers.find((x) => x.job.name === "categorization.transaction-created")!;
    const ctx = {
      id: randomUUID(),
      householdId: space.householdId,
      key: "k",
      payload: { transactionId: randomUUID() },
      attempt: 1,
      signal: new AbortController().signal,
    };
    const c = db.databases.for("categorization");
    let changed = false;
    let change: Promise<void> | undefined;
    await c.inHousehold(space.householdId, async (q) => {
      expect(await h.batchable!([ctx, ctx], q)).toBe(true);
      change = c.inHousehold(space.householdId, async (q2) => {
        await rulesTx(q2).lockRules(space.householdId);
        changed = true;
      });
      await new Promise((r) => setTimeout(r, 300));
      expect(changed).toBe(false);
    });
    await change;
    expect(changed).toBe(true);
  });

  it("П-10: a batch of audit jobs that rolls back after some entries were written leaves each entry exactly once", async () => {
    const space = await newSpace();
    const ids = Array.from({ length: 6 }, () => randomUUID());
    for (const [i, id] of ids.entries())
      await db.owner.query(
        `INSERT INTO categorization.jobs (household_id, name, dedupe_key, payload, run_after)
         VALUES ($1, 'categorization.audit', $2, $3::jsonb, now() - interval '1 minute' + $4 * interval '1 millisecond')`,
        [
          space.householdId,
          `categorization.synthetic:${id}`,
          JSON.stringify({
            key: `categorization.synthetic:${id}`,
            actorAccountId: null,
            entity: "categorization.transaction-category",
            entityId: id,
            action: "update",
            changes: [{ field: "source", before: null, after: "rule", sensitive: false }],
          }),
          i,
        ],
      );
    const queue = queueOf();
    let runs = 0;
    const handlers = queue.handlers.map((h) =>
      h.job.name !== "categorization.audit"
        ? h
        : {
            ...h,
            run: async (...a: Parameters<typeof h.run>) => {
              await h.run(...a);
              if (++runs === 3) throw new Error("synthetic");
            },
          },
    );
    const worker = createWorker({
      queues: [{ store: queue.store, handlers }],
      households: async () => [space.householdId],
      concurrency: 1,
    });
    for (let i = 0; i < 20; i++) {
      await worker.tick();
      await worker.idle();
    }
    await worker.stop();
    expect(runs).toBeGreaterThan(6);
    const { rows } = await db.owner.query(
      `SELECT entity_id::text AS id, count(*)::int AS n FROM audit.entries
        WHERE household_id = $1 AND entity_type = 'categorization.transaction-category' GROUP BY 1`,
      [space.householdId],
    );
    expect(rows.map((r) => [r.id, r.n]).sort()).toEqual(ids.map((id) => [id, 1]).sort());
  });
});
