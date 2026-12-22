import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type * as Signals from "../src/platform/telemetry/signals.ts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountsTx } from "../src/modules/accounts/adapters/db/store.ts";
import { netWorthAccountsChanged } from "../src/modules/accounts/index.ts";
import { createDataErasure } from "../src/modules/data-erasure/index.ts";
import {
  ALL_KINDS,
  DAY_TURN_JOB,
  REFRESH_JOB,
  databaseSnapshotStore,
  markSnapshotsStale,
  reportsWorkerQueue,
} from "../src/modules/reports/adapters/index.ts";
import { runPass } from "../src/modules/reports/application/index.ts";
import { createReportsErasure, createReportsRatesRefresh } from "../src/modules/reports/index.ts";
import { localErasureLog } from "../src/platform/adapters/erasure-log/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { markReportsRatesChanged, workerQueues } from "../src/wiring.ts";
import { personWithSpace, withTestErasureDatabases } from "./erasure-helpers.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

const logged: unknown[][] = [];
vi.mock("../src/platform/telemetry/signals.ts", async (original) => {
  const real = await original<typeof Signals>();
  return {
    ...real,
    logEvent: (...args: Parameters<typeof real.logEvent>) => {
      logged.push(args);
      real.logEvent(...args);
    },
  };
});

/** Security review #2200: isolation, privacy and erasure of what part 2c adds. All data is synthetic. */
let db: RealModulesDatabase;
const reports = () => db.databases.for("reports");
const count = async (sql: string, ids: readonly string[]) =>
  Number((await db.owner.query(sql, [ids])).rows[0].n);
const reportRows = (h: string) =>
  count(
    `SELECT (SELECT count(*) FROM reports.snapshot_states WHERE household_id = ANY($1::uuid[]))
          + (SELECT count(*) FROM reports.jobs WHERE household_id = ANY($1::uuid[])) AS n`,
    [h],
  );

/** An account with no wallet, written by the owner: no event of its own. */
async function syntheticAccount(householdId: string): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO accounts.accounts (household_id, id, kind, name, institution_name, institution_country, institution_key,
       opened_on)
     VALUES ($1, $2, 'current', 'Синтетичний', 'Банк', 'UA', 'UA:банк', '2026-01-01')`,
    [householdId, id],
  );
  return id;
}

beforeAll(async () => {
  db = await setupRealModules(4);
});
afterAll(async () => {
  await db?.close();
});

describe("Security review #2200: the accounts event", () => {
  it("C11 part 2c (П-5): a write that matches no account of the space publishes no event, without row-level security too", async () => {
    const [mine, other] = [randomUUID(), randomUUID()];
    const id = await syntheticAccount(mine);
    // As store-scope.it.test.ts: the owner's connection has no row policy, only the store's own filters.
    await db.owner.query("SET search_path TO accounts");
    try {
      const tx = accountsTx(db.owner as never);
      await tx.setStatus(other, id, "closed", "2026-11-01");
      await tx.markMerged(other, id, randomUUID(), "2026-11-01");
      await tx.markImportRemoved(other, id);
      await tx.setDisplay(other, id, { favourite: false, hidden: false, inNetWorth: false });
      await tx.moveSubaccount(other, randomUUID(), id, 1);
      await tx.deleteSubaccount(other, randomUUID());
    } finally {
      await db.owner.query("RESET search_path");
    }
    expect(
      await count("SELECT count(*) AS n FROM accounts.outbox_events WHERE household_id = ANY($1::uuid[])", [
        mine,
        other,
      ]),
    ).toBe(0);
    expect(
      await count(
        "SELECT count(*) AS n FROM accounts.accounts WHERE household_id = ANY($1::uuid[]) AND status = 'active' AND in_net_worth",
        [mine],
      ),
    ).toBe(1);
  });

  it("C11 part 2c (П-5): the event holds the account's id only and marks the snapshots of its own space only", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const accountId = await syntheticAccount(a);
    await db.databases
      .for("accounts")
      .inHousehold(a, (q) => accountsTx(q).setStatus(a, accountId, "active", null));
    const { rows } = await db.owner.query(
      "SELECT payload FROM accounts.outbox_events WHERE household_id = $1",
      [a],
    );
    expect(rows).toEqual([{ payload: { accountId } }]);
    // A name or an amount added to the payload later is refused, not stored.
    expect(netWorthAccountsChanged.schema.safeParse({ accountId, name: "Синтетична" }).success).toBe(false);
    const worker = createWorker({ ...workerQueues(db.databases), households: async () => [a, b] });
    try {
      for (let i = 0; i < 3; i += 1) {
        await worker.tick();
        await worker.idle();
      }
    } finally {
      await worker.stop();
    }
    const states = await db.owner.query(
      "SELECT household_id, kind FROM reports.snapshot_states WHERE household_id = ANY($1::uuid[]) ORDER BY kind",
      [[a, b]],
    );
    expect(states.rows).toEqual([
      { household_id: a, kind: "history" },
      { household_id: a, kind: "net-worth" },
    ]);
  });
});

describe("Security review #2200: privacy of the logs", () => {
  it("C11 part 2c: a failed rates mark logs the error class only, never its text", async () => {
    logged.length = 0;
    const text = ["space", randomUUID(), "1250.00"].join(" ");
    await markReportsRatesChanged({
      run: async () => {
        throw new TypeError(text);
      },
    });
    expect(logged).toEqual([
      ["reports.rates_mark_failed", "warn", { "ws.module": "reports", "error.type": "TypeError" }],
    ]);
  });
});

describe("Security review #2200: erasure", () => {
  it("C11 part 2c (NFR-12@poc FR 3): a pass still computing while the space is erased brings back no state, value or day turn", async () => {
    const h = randomUUID();
    await reports().inHousehold(h, (q) =>
      markSnapshotsStale(q, ALL_KINDS, () => new Date(Date.now() - 120_000)),
    );
    const queue = reportsWorkerQueue(
      reports(),
      async () => {
        await createReportsErasure(reports()).eraseHousehold(h);
        return { date: "2026-11-16", total: "4417.00", usesRates: true };
      },
      undefined,
      undefined,
      async () => new Date(Date.now() + 3_600_000),
    );
    const owner = randomUUID();
    const { claimed } = await queue.store.claim(h, {
      owner,
      names: [REFRESH_JOB.name],
      heavy: false,
      limit: 1,
      leaseMs: () => 60_000,
      maxAttempts: 8,
    });
    const handler = queue.handlers.find((x) => x.job.name === REFRESH_JOB.name)!;
    await expect(
      queue.store.complete(claimed[0]!, owner, (q) => handler.run(claimed[0] as never, q)),
    ).rejects.toThrow("lease");
    expect(await reportRows(h)).toBe(0);
  });

  it("C11 part 2c (NFR-12@poc FR 3): the pass itself writes no state for an erased one, without the job's lease check", async () => {
    const h = randomUUID();
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ALL_KINDS));
    await reports().inHousehold(h, (q) =>
      runPass(
        databaseSnapshotStore(q),
        h,
        async () => {
          await createReportsErasure(reports()).eraseHousehold(h);
          return { date: "2026-11-16", total: "4417.00" };
        },
        () => new Date(),
      ),
    );
    expect(await reportRows(h)).toBe(0);
  });

  it("C11 part 2c (NFR-12@poc FR 3): the erasure run takes the value and the queued day turn; new rates bring nothing back", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ws-erasure-2200-"));
    try {
      const person = await personWithSpace(db, "net-worth");
      const h = person.householdId;
      await db.owner.query(
        `INSERT INTO reports.snapshot_states (household_id, kind, computed_at, value)
         VALUES ($1, 'net-worth', now(), '{"date":"2026-11-16","total":"4417.00","usesRates":true}')`,
        [h],
      );
      await db.owner.query(
        `INSERT INTO reports.jobs (household_id, name, dedupe_key, payload, run_after)
         VALUES ($1, $2, 'day:2026-11-16', '{}', now() + interval '1 hour')`,
        [h, DAY_TURN_JOB.name],
      );
      const t = Date.now();
      await withTestErasureDatabases(db, async (erasureDatabases) => {
        const e = createDataErasure({
          databases: db.databases,
          erasureDatabases,
          log: localErasureLog({ dir }),
          objects: memoryObjectStorage(),
          now: () => t,
        });
        await e.run((await e.request({ email: person.email })).requestId);
      });
      expect(await reportRows(h)).toBe(0);
      // The scheduler listed the spaces before the erasure.
      expect(await createReportsRatesRefresh(reports(), async () => [h]).run(null)).toBe(0);
      expect(await reportRows(h)).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
