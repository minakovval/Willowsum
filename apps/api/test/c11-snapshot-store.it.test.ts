import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  databaseSnapshotStore,
  markSnapshotsStale,
  reportsWorkerQueue,
} from "../src/modules/reports/adapters/index.ts";
import { runPass, type SnapshotStore } from "../src/modules/reports/application/index.ts";
import { SNAPSHOT_PASS_MS, dueBy, SNAPSHOT_DEADLINE_MS } from "../src/modules/reports/domain/index.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * C11 part 2 (ARC-10@accounts FR 2, the table of snapshot states): the conditional update of the table adapter and the
 * refresh job on a real PostgreSQL. Synthetic space ids, fixed clock. Named «C11 part 2», not by the requirement item:
 * the reading from a snapshot and the calculators are part 2b, so `--coverage` does not count ARC-10 covered yet.
 */
let db: RealModulesDatabase;
const T0 = new Date("2026-01-10T10:00:00Z");
const at = (ms: number): Date => new Date(T0.getTime() + ms);

beforeAll(async () => {
  db = await setupRealModules(6);
});
afterAll(async () => {
  await db.close();
});

const reports = () => db.databases.for("reports");
const jobs = async (householdId: string) =>
  reports().inHousehold(
    householdId,
    async (q) =>
      (
        await q.query<{ dedupe_key: string; run_after: Date }>(
          `SELECT dedupe_key, run_after FROM jobs ORDER BY dedupe_key`,
        )
      ).rows,
  );

describe("C11 part 2 snapshot states table", () => {
  it("C11 part 2 table: the module role reads its own table, another module's role does not and another space's rows are not seen", async () => {
    const a = randomUUID();
    const b = randomUUID();
    await reports().inHousehold(a, (q) => markSnapshotsStale(q, ["net-worth"], () => T0));
    await expect(
      db.databases.for("audit").transaction((q) => q.query("SELECT 1 FROM reports.snapshot_states")),
    ).rejects.toThrow();
    const seenByB = await reports().inHousehold(b, (q) => databaseSnapshotStore(q).stale(b));
    expect(seenByB).toEqual([]);
    await expect(
      reports().inHousehold(b, (q) => databaseSnapshotStore(q).load({ householdId: a, kind: "net-worth" })),
    ).rejects.toThrow("another space");
  });

  it("C11 part 2 conditional update: a save on a state that changed after it was loaded is refused and loses nothing", async () => {
    const h = randomUUID();
    const key = { householdId: h, kind: "history" } as const;
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["history"], () => T0));
    const loaded = await reports().inHousehold(h, (q) => databaseSnapshotStore(q).load(key));
    // Another transaction commits a change after the load.
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["history"], () => at(30_000)));
    const refused = await reports().inHousehold(h, (q) =>
      databaseSnapshotStore(q).save(
        { key, staleSince: null, changedAt: null, computedAt: at(60_000) },
        loaded,
      ),
    );
    expect(refused).toBe(false);
    const stored = await reports().inHousehold(h, (q) => databaseSnapshotStore(q).load(key));
    expect(stored).toMatchObject({ staleSince: T0, changedAt: at(30_000) });
  });

  it("C11 part 2 conditional update: simultaneous changes keep the first change time, the latest change time and the job of the first change", async () => {
    const h = randomUUID();
    const times = [40, 5, 25, 0, 55, 10, 30, 15].map((s) => at(s * 1000));
    await Promise.all(
      times.map((t) => reports().inHousehold(h, (q) => markSnapshotsStale(q, ["net-worth"], () => t))),
    );
    const state = await reports().inHousehold(h, (q) =>
      databaseSnapshotStore(q).load({ householdId: h, kind: "net-worth" }),
    );
    expect(state).toMatchObject({ staleSince: at(0), changedAt: at(55_000) });
    expect(dueBy(state!)).toEqual(at(SNAPSHOT_DEADLINE_MS));
    // Each transaction names the period by the first change it saw, so events racing out of order may leave a few
    // extra jobs; a pass over a current snapshot does nothing. The job of the first change is there, due one pass later.
    const queued = await jobs(h);
    expect(queued.length).toBeLessThanOrEqual(times.length);
    expect(queued.find((j) => j.dedupe_key === `refresh:${at(0).getTime()}`)).toMatchObject({
      run_after: at(SNAPSHOT_PASS_MS),
    });
  });

  it("C11 part 2 conditional update: a change committed between the pass's load and its save keeps the snapshot stale", async () => {
    const h = randomUUID();
    const key = { householdId: h, kind: "report" } as const;
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["report"], () => T0));
    let injected = false;
    const left = await reports().inHousehold(h, async (q) => {
      const real = databaseSnapshotStore(q);
      const racing: SnapshotStore = {
        ...real,
        // After the pass has loaded the state to save, another transaction commits a change (a second connection).
        load: async (k) => {
          const loaded = await real.load(k);
          if (!injected && loaded?.computedAt === null) {
            injected = true;
            await reports().inHousehold(h, (q2) =>
              markSnapshotsStale(q2, ["report"], () => at(SNAPSHOT_PASS_MS + 2000)),
            );
          }
          return loaded;
        },
      };
      await runPass(
        racing,
        h,
        async () => undefined,
        () => at(SNAPSHOT_PASS_MS),
      );
      return real.load(key);
    });
    expect(injected).toBe(true);
    // The later change is not covered by the recomputation that began at the pass: stale since the pass began.
    expect(left).toMatchObject({ staleSince: at(SNAPSHOT_PASS_MS), changedAt: at(SNAPSHOT_PASS_MS + 2000) });
  });

  it("C11 part 2 job: the refresh job recomputes the stale snapshots and queues the next pass only for what is left", async () => {
    const h = randomUUID();
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["net-worth", "history"], () => T0));
    const done: string[] = [];
    const queue = reportsWorkerQueue(
      reports(),
      async (k) => {
        if (k.kind === "history") throw new Error("boom");
        done.push(k.kind);
      },
      () => at(SNAPSHOT_PASS_MS),
    );
    const handler = queue.handlers[0]!;
    await reports().inHousehold(h, (q) =>
      handler.run(
        {
          id: randomUUID(),
          householdId: h,
          key: "k",
          payload: {},
          attempt: 1,
          signal: new AbortController().signal,
        },
        q,
      ),
    );
    expect(done).toEqual(["net-worth"]);
    const stale = await reports().inHousehold(h, (q) => databaseSnapshotStore(q).stale(h));
    expect(stale.map((s) => s.key.kind)).toEqual(["history"]);
    const queued = await jobs(h);
    expect(queued.map((j) => j.dedupe_key)).toContain(`pass:${at(SNAPSHOT_PASS_MS).getTime()}`);
  });
});
