import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  databaseSnapshotStore,
  eraseHouseholdReports,
  markSnapshotsStale,
} from "../src/modules/reports/adapters/index.ts";
import { runPass } from "../src/modules/reports/application/index.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * C11 part 2b: deterministic kills of the mutants of the conditional save and of the erasure (review 6431283184 of
 * part 2a). Each test fails with exactly one change of the code named in its title; none relies on timing.
 */
let db: RealModulesDatabase;
const T0 = new Date("2026-01-10T10:00:00Z");
const at = (ms: number): Date => new Date(T0.getTime() + ms);

beforeAll(async () => {
  db = await setupRealModules(4);
});
afterAll(async () => {
  await db.close();
});

const reports = () => db.databases.for("reports");
const load = (h: string, kind: "net-worth" | "history" | "report") =>
  reports().inHousehold(h, (q) => databaseSnapshotStore(q).load({ householdId: h, kind }));

describe("C11 part 2b conditional save and erasure", () => {
  it("C11 part 2b stale_since condition: a save is refused after an earlier event moved only the first change time", async () => {
    const h = randomUUID();
    const key = { householdId: h, kind: "history" } as const;
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["history"], () => at(30_000)));
    const loaded = await load(h, "history");
    // An event with an earlier time changes `stale_since` only: `changed_at` and `computed_at` stay as loaded.
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["history"], () => T0));
    const after = await load(h, "history");
    expect(after).toMatchObject({ staleSince: T0, changedAt: at(30_000) });
    const saved = await reports().inHousehold(h, (q) =>
      databaseSnapshotStore(q).save(
        { key, staleSince: null, changedAt: null, computedAt: at(60_000) },
        loaded,
      ),
    );
    expect(saved).toBe(false);
    expect(await load(h, "history")).toMatchObject({ staleSince: T0, computedAt: null });
  });

  it("C11 part 2b first insert: a save of a state that was missing is refused when another transaction created it meanwhile", async () => {
    const h = randomUUID();
    const key = { householdId: h, kind: "net-worth" } as const;
    expect(await load(h, "net-worth")).toBeUndefined();
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["net-worth"], () => T0));
    const saved = await reports().inHousehold(h, (q) =>
      databaseSnapshotStore(q).save(
        { key, staleSince: at(5_000), changedAt: at(5_000), computedAt: null },
        undefined,
      ),
    );
    expect(saved).toBe(false);
    expect(await load(h, "net-worth")).toMatchObject({ staleSince: T0, changedAt: T0 });
  });

  it("C11 part 2b erased during the recomputation: the pass does not bring the erased state back", async () => {
    const h = randomUUID();
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["history"], () => T0));
    await reports().inHousehold(h, (q) =>
      runPass(
        databaseSnapshotStore(q),
        h,
        async () => {
          // The space's erasure commits on its own connection while the calculator runs.
          await eraseHouseholdReports(reports(), h);
          return { total: "1.00" };
        },
        () => at(60_000),
      ),
    );
    expect(await load(h, "history")).toBeUndefined();
    const rows = await db.owner.query("SELECT 1 FROM reports.snapshot_states WHERE household_id = $1", [h]);
    expect(rows.rows).toEqual([]);
  });

  it("C11 part 2b erasure: every state, job and outbox row of the space goes and another space's rows stay", async () => {
    const a = randomUUID();
    const b = randomUUID();
    for (const h of [a, b]) {
      await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["net-worth", "history"], () => T0));
      await db.owner.query(
        `INSERT INTO reports.outbox_events (id, household_id, event_name, event_version, payload)
         VALUES ($1, $2, 'reports.synthetic-event', 1, '{}')`,
        [randomUUID(), h],
      );
    }
    const erased = await eraseHouseholdReports(reports(), a);
    expect(erased.states).toBe(2);
    expect(erased.jobs).toBeGreaterThanOrEqual(1);
    const count = async (table: string, h: string) =>
      Number(
        (await db.owner.query(`SELECT count(*)::int AS n FROM reports.${table} WHERE household_id = $1`, [h]))
          .rows[0].n,
      );
    for (const table of ["snapshot_states", "jobs", "outbox_events"]) {
      expect(await count(table, a), table).toBe(0);
      expect(await count(table, b), table).toBeGreaterThan(0);
    }
  });
});
