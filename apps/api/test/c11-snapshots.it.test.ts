import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { entryRecorded } from "../src/modules/ledger/index.ts";
import {
  ALL_KINDS,
  REFRESH_JOB,
  databaseSnapshotStore,
  markSnapshotsStale,
  reportsWorkerQueue,
} from "../src/modules/reports/adapters/index.ts";
import { runPass } from "../src/modules/reports/application/index.ts";
import { SNAPSHOT_PASS_MS } from "../src/modules/reports/domain/index.ts";
import { createReportsRecovery, createSnapshotReader } from "../src/modules/reports/index.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** ARC-10@accounts FR 2 on PostgreSQL: the value of a snapshot, the event that marks it stale, the recovery. */
let db: RealModulesDatabase;
const T0 = new Date("2026-01-10T10:00:00Z");

beforeAll(async () => {
  db = await setupRealModules(4);
});
afterAll(async () => {
  await db.close();
});

const reports = () => db.databases.for("reports");

describe("ARC-10@accounts FR 2: snapshots on PostgreSQL", () => {
  it("ARC-10@accounts FR 2: the reader returns the value stored by the pass, and a refused save leaves the old value", async () => {
    const h = randomUUID();
    const reader = createSnapshotReader(reports());
    expect(await reader.read(h, "net-worth")).toMatchObject({ available: false, value: null });
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["net-worth"], () => T0));
    await reports().inHousehold(h, (q) =>
      runPass(
        databaseSnapshotStore(q),
        h,
        async () => ({ total: "10.00" }),
        () => new Date(T0.getTime() + 60_000),
      ),
    );
    expect(await reader.read(h, "net-worth")).toMatchObject({
      available: true,
      stale: false,
      value: { total: "10.00" },
    });
    // A change committed between the load and the save: the save is refused, the stored value stays.
    const store = (q: Parameters<typeof databaseSnapshotStore>[0]) => databaseSnapshotStore(q);
    const loaded = await reports().inHousehold(h, (q) =>
      store(q).load({ householdId: h, kind: "net-worth" }),
    );
    await reports().inHousehold(h, (q) =>
      markSnapshotsStale(q, ["net-worth"], () => new Date(T0.getTime() + 90_000)),
    );
    const saved = await reports().inHousehold(h, (q) =>
      store(q).save(
        {
          key: { householdId: h, kind: "net-worth" },
          staleSince: null,
          changedAt: loaded?.changedAt ?? null,
          computedAt: new Date(T0.getTime() + 100_000),
        },
        loaded,
        { total: "99.00" },
      ),
    );
    expect(saved).toBe(false);
    expect(await reader.read(h, "net-worth")).toMatchObject({ stale: true, value: { total: "10.00" } });
  });

  it("ARC-10@accounts FR 2: the ledger event marks the three snapshots stale and queues the refresh one pass later", async () => {
    const h = randomUUID();
    const handler = reportsWorkerQueue(
      reports(),
      async () => ({}),
      () => T0,
    ).handlers.find((x) => x.job.name === "reports.entry-recorded");
    expect(handler).toBeDefined();
    expect(handler!.job.schema).toBe(entryRecorded.schema);
    await reports().inHousehold(h, (q) => handler!.run({ householdId: h } as never, q));
    const states = await db.owner.query(
      "SELECT kind, stale_since, changed_at FROM reports.snapshot_states WHERE household_id = $1 ORDER BY kind",
      [h],
    );
    expect(states.rows.map((r) => r.kind)).toEqual([...ALL_KINDS].sort());
    for (const r of states.rows) {
      expect(r.stale_since).toEqual(T0);
      expect(r.changed_at).toEqual(T0);
    }
    const jobs = await db.owner.query(
      "SELECT run_after FROM reports.jobs WHERE household_id = $1 AND name = $2",
      [h, REFRESH_JOB.name],
    );
    expect(jobs.rows.map((r) => r.run_after)).toEqual([new Date(T0.getTime() + SNAPSHOT_PASS_MS)]);
  });

  it("ARC-10@accounts FR 2: the daily recovery puts a dead refresh job back in the queue", async () => {
    const h = randomUUID();
    await db.owner.query(
      `INSERT INTO reports.jobs (household_id, name, dedupe_key, payload, state, attempts, finished_at)
       VALUES ($1, $2, 'k', '{}', 'dead', 8, now())`,
      [h, REFRESH_JOB.name],
    );
    const requeued = await createReportsRecovery(reports(), async () => [h]).run();
    expect(requeued).toBe(1);
    const row = await db.owner.query("SELECT state, attempts FROM reports.jobs WHERE household_id = $1", [h]);
    expect(row.rows).toEqual([{ state: "queued", attempts: 0 }]);
  });

  it("ARC-10@accounts FR 1: the work for one space does not grow with the number of spaces (10 000 spaces seeded)", async () => {
    const count = async (h: string): Promise<number> => {
      let n = 0;
      await reports().inHousehold(h, async (q) => {
        const counted = {
          householdId: q.householdId,
          query: (...a: Parameters<typeof q.query>) => {
            n += 1;
            return q.query(...a);
          },
        } as typeof q;
        await markSnapshotsStale(counted, ALL_KINDS, () => T0);
        await runPass(
          databaseSnapshotStore(counted),
          h,
          async () => ({}),
          () => new Date(T0.getTime() + 60_000),
        );
      });
      return n;
    };
    const before = await count(randomUUID());
    await db.owner.query(
      `INSERT INTO reports.snapshot_states (household_id, kind, stale_since, changed_at)
       SELECT gen_random_uuid(), k, now(), now() FROM generate_series(1, 10000) g, unnest(ARRAY['net-worth','history','report']) k`,
    );
    const other = randomUUID();
    await reports().inHousehold(other, (q) => markSnapshotsStale(q, ["report"], () => T0));
    const totalBefore = Number(
      (await db.owner.query("SELECT count(*)::int n FROM reports.snapshot_states")).rows[0].n,
    );
    const after = await count(randomUUID());
    expect(after).toBe(before);
    // Only the space's own three rows were added; no other space's row was read for update.
    const totalAfter = Number(
      (await db.owner.query("SELECT count(*)::int n FROM reports.snapshot_states")).rows[0].n,
    );
    expect(totalAfter - totalBefore).toBe(3);
    expect(totalBefore).toBeGreaterThanOrEqual(30_000);
  });
});
