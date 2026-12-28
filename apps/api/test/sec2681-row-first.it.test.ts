import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LeaseLostError } from "../src/platform/queue/store.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of PR #2681: a job that runs alone against the locks of its module's erasure (the queue rows, then
 * the records; adapters/db/erasure.ts) and against other workers. The locks only, no row is removed. Synthetic.
 */
testTelemetryForFile();
let db: RealModulesDatabase;
beforeAll(async () => {
  db = await setupRealModules(6);
});
afterAll(async () => {
  await db?.close();
});

const MODULES = [{ module: "categorization" }, { module: "goals" }, { module: "reports" }];
const pause = () => new Promise((r) => setTimeout(r, 300));

async function prepare(module: string) {
  const { householdId } = await householdSpaces(db).ensureFirstSpace({
    accountId: randomUUID(),
    displayName: "Синтетичний Власник",
  });
  const mdb = db.databases.for(module);
  const store = workerQueues(db.databases, { isEnabled: async () => true }).queues.find(
    (q) => q.store.module === module,
  )!.store;
  const name = `${module}.probe`;
  const add = (key: string, of = name) =>
    store.enqueue(householdId, { name: of, key, payload: {}, heavy: false, traceparent: null });
  // Stands for a record of the module: a row the job and the erasure both lock.
  await store.enqueue(householdId, {
    name: `${module}.record`,
    key: "record",
    payload: {},
    heavy: false,
    traceparent: null,
  });
  const record = `SELECT 1 FROM jobs WHERE household_id = $1 AND name = '${module}.record' FOR UPDATE`;
  const erasureLocks = () =>
    mdb
      .inHousehold(householdId, async (q) => {
        await q.query(`SELECT 1 FROM jobs WHERE household_id = $1 AND name = $2 FOR UPDATE`, [
          householdId,
          name,
        ]);
        await q.query(record, [householdId]);
      })
      .then(
        () => "went through",
        (e: { code?: string }) => e.code,
      );
  const claim = async (owner: string, leaseMs = 60_000) =>
    (
      await store.claim(householdId, {
        owner,
        names: [name],
        heavy: false,
        limit: 1,
        leaseMs: () => leaseMs,
        maxAttempts: 8,
      })
    ).claimed;
  return { householdId, mdb, store, name, add, claim, record, erasureLocks };
}

describe.each(MODULES)("PR #2681 security: $module, a job that runs alone", ({ module }) => {
  it("NFR-12@poc FR 3: the erasure's locks wait for the job, neither is rolled back", async () => {
    const p = await prepare(module);
    await p.add("a");
    const owner = randomUUID();
    const [job] = await p.claim(owner);
    let erasure: Promise<unknown> | undefined;
    await p.store.complete(job!, owner, async (q) => {
      await q.query(p.record, [p.householdId]);
      erasure = p.erasureLocks();
      await pause();
    });
    expect(await erasure).toBe("went through");
  });

  it("a second transaction of the module inside the job waits for neither the erasure nor the job's row", async () => {
    const p = await prepare(module);
    await p.add("a");
    const owner = randomUUID();
    const [job] = await p.claim(owner);
    await p.add("b");
    let erasure: Promise<unknown> | undefined;
    await p.store.complete(job!, owner, async () => {
      erasure = p.erasureLocks();
      await pause();
      await p.mdb.inHousehold(p.householdId, async (q) => {
        await q.query(`SET LOCAL lock_timeout = '2s'`);
        await q.query(p.record, [p.householdId]);
      });
      // «a» is the job's own row, «b» may be held by the erasure, «c» is new.
      expect(await Promise.all([p.add("a"), p.add("b"), p.add("c")])).toEqual([false, false, true]);
    });
    expect(await erasure).toBe("went through");
  });

  it("a job another worker took does no work", async () => {
    const p = await prepare(module);
    await p.add("a");
    const first = randomUUID();
    const [job] = await p.claim(first, 1);
    await pause();
    const [again] = await p.claim(randomUUID());
    expect(again!.id).toBe(job!.id);
    let ran = 0;
    await expect(p.store.complete(job!, first, async () => void (ran += 1))).rejects.toBeInstanceOf(
      LeaseLostError,
    );
    expect(ran).toBe(0);
  });

  it("a running job whose lease ended is not taken again while its transaction is open", async () => {
    const p = await prepare(module);
    await p.add("a");
    const owner = randomUUID();
    const [job] = await p.claim(owner, 1);
    await pause();
    await p.store.complete(job!, owner, async () => {
      expect(await p.claim(randomUUID())).toEqual([]);
    });
  });
});
