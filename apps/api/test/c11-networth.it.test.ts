import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxReporting } from "../src/modules/fx-rates/index.ts";
import { createAccountsServices } from "../src/modules/accounts/index.ts";
import { accountsTx } from "../src/modules/accounts/adapters/db/store.ts";
import {
  ACCOUNTS_CHANGED_JOB,
  ALL_KINDS,
  DAY_TURN_JOB,
  REFRESH_JOB,
  databaseSnapshotStore,
  markSnapshotsStale,
  reportsWorkerQueue,
} from "../src/modules/reports/adapters/index.ts";
import {
  computeHistory,
  computeNetWorth,
  runPass,
  snapshotCalculators,
} from "../src/modules/reports/application/index.ts";
import {
  createReportsRatesRefresh,
  createReportsRecovery,
  createSnapshotReader,
} from "../src/modules/reports/index.ts";
import {
  markReportsRatesChanged,
  reportsSnapshotSources,
  schedulerDailyTasks,
  workerQueues,
} from "../src/wiring.ts";

/**
 * C11 part 2c on PostgreSQL: net worth with assets and debts equal to the live summary, and what makes a snapshot stale
 * (an account change, new rates, the turn of the day). Every name and amount is synthetic; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-11-16";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const T0 = new Date(NOW);
const clock = { now: () => NOW };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

/** A stand-in for FIN-01 FR 26: 12.50 EUR of interest carried by each journal account named here. */
const carriedFor = new Set<string>();
const carried = () => new Map([...carriedFor].map((id) => [id, Money.of("12.50", "EUR")]));
const loanInterest = {
  carried: async () => carried(),
  carriedAt: async (_h: string, dates: readonly string[]) => dates.map(() => carried()),
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

async function call(space: Space, method: "GET" | "POST" | "PATCH", url: string, body?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json();
}

async function account(
  space: Space,
  kind: string,
  amount: string,
  currency = "EUR",
  balanceDate = "2026-01-10",
): Promise<string> {
  const body = await call(space, "POST", "/v1/accounts", {
    kind,
    name: `Синтетичний ${kind} ${amount} ${currency}`,
    balance: { amount, currency },
    balanceDate,
    ...(kind === "loan" ? { annualRate: "9.90", monthlyPayment: "310.00" } : {}),
  });
  await work(space);
  return body.id as string;
}

/** The worker's passes until the space has nothing due: hand-offs, events and event marks. */
async function work(space: Space): Promise<void> {
  const worker = createWorker({
    ...workerQueues(db.databases, undefined, undefined, undefined, undefined, undefined, loanInterest),
    households: async () => [space.householdId],
  });
  try {
    for (let i = 0; i < 3; i += 1) {
      await worker.tick();
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

const reports = () => db.databases.for("reports");
const sources = () => reportsSnapshotSources(db.databases, clock.now, loanInterest);

const states = async (h: string) =>
  (
    await db.owner.query(
      "SELECT kind, stale_since, value FROM reports.snapshot_states WHERE household_id = $1 ORDER BY kind",
      [h],
    )
  ).rows as { kind: string; stale_since: Date | null; value: unknown }[];

/** The worker marks at the real time: a test that runs on its own clock starts from no state. */
const forget = async (h: string) => {
  await db.owner.query("DELETE FROM reports.snapshot_states WHERE household_id = $1", [h]);
  await db.owner.query("DELETE FROM reports.jobs WHERE household_id = $1", [h]);
};

/** Computes and stores every snapshot of the space, so that a later mark is visible as a new `stale_since`. */
async function fresh(h: string, at: Date = T0): Promise<void> {
  await forget(h);
  await reports().inHousehold(h, async (q) => {
    await markSnapshotsStale(q, ALL_KINDS, () => at);
    await runPass(databaseSnapshotStore(q), h, snapshotCalculators(sources()), () => at);
  });
  expect((await states(h)).map((s) => s.stale_since)).toEqual([null, null]);
  // The refresh queued at the test's own time would be due at once on the worker's real clock.
  await db.owner.query("DELETE FROM reports.jobs WHERE household_id = $1", [h]);
}

const equalMoney = (actual: string | null, expected: { amount: string; currency: string } | null) => {
  expect(actual).not.toBeNull();
  expect(Money.of(actual!, expected!.currency).compare(Money.of(expected!.amount, expected!.currency))).toBe(
    0,
  );
};

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const services = createAccountsServices({
    walletUsage: [],
    pendingPostings: [],
    ledger: createLedger(db.databases.for("ledger")),
    liabilities: createLiabilities(db.databases.for("liabilities"), audit),
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    fx: createFxReporting({ db: db.databases.for("fx-rates"), now: clock.now }),
    loanInterest,
    audit,
    clock,
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: services,
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
  await db.owner.query(
    `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at)
     VALUES ('2026-10-30', 'USD', 2, 'ECB', now()), ($1, 'USD', 4, 'ECB', now())`,
    [TODAY],
  );
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("C11 part 2c: net worth of a snapshot and of the live summary", () => {
  it("C11 part 2c: currencies, a card, a loan with carried interest, excluded, hidden and closed accounts give the live figure", async () => {
    const space = await newSpace();
    await account(space, "current", "1000.00");
    await account(space, "current", "100.00", "USD");
    await account(space, "credit-card", "50.00");
    const loan = await account(space, "loan", "500.00");
    const excluded = await account(space, "current", "300.00");
    const hidden = await account(space, "current", "7.00");
    const closed = await account(space, "current", "0.00");
    await call(space, "PATCH", `/v1/accounts/${excluded}/display`, { includeInNetWorth: false });
    await call(space, "PATCH", `/v1/accounts/${hidden}/display`, { hidden: true });
    await call(space, "POST", `/v1/accounts/${closed}/close`, { closedOn: "2026-11-01" });
    await work(space);
    const { rows } = await db.owner.query(
      "SELECT ledger_account_id FROM accounts.subaccounts WHERE household_id = $1 AND account_id = $2",
      [space.householdId, loan],
    );
    carriedFor.add(rows[0].ledger_account_id as string);

    const live = await call(space, "GET", "/v1/accounts/summary");
    const value = await computeNetWorth(sources(), space.householdId);
    equalMoney(value.total, live.netWorth.total);
    // Assets: 1000 + 100 USD / 4 + 7; debts: card 50 + loan 500 + 12.50 carried.
    expect([value.assets.total, value.liabilities.total, value.total]).toEqual(["1032", "562.5", "469.5"]);
    expect(value).toMatchObject({ currency: "EUR", date: TODAY, usesRates: true, unavailableCount: 0 });
    carriedFor.clear();
  });

  it("C11 part 2c: the worker's pass stores the value with the loan's carried interest", async () => {
    const space = await newSpace();
    const loan = await account(space, "loan", "500.00");
    const { rows } = await db.owner.query(
      "SELECT ledger_account_id FROM accounts.subaccounts WHERE household_id = $1 AND account_id = $2",
      [space.householdId, loan],
    );
    carriedFor.add(rows[0].ledger_account_id as string);
    await forget(space.householdId);
    // Marked two minutes ago by the real clock, the worker's: its refresh is due.
    await reports().inHousehold(space.householdId, (q) =>
      markSnapshotsStale(q, ["net-worth"], () => new Date(Date.now() - 120_000)),
    );
    await work(space);
    expect((await states(space.householdId))[0]!.value).toMatchObject({ total: "-512.5" });
    carriedFor.clear();
  });

  it("C11 part 2c: a closed account is in the month-ends before its closing date and out from then on", async () => {
    const space = await newSpace();
    await account(space, "current", "10.00");
    const closed = await account(space, "current", "40.00", "EUR", "2026-07-01");
    await call(space, "POST", `/v1/accounts/${closed}/close`, {
      closedOn: "2026-09-30",
      settlement: { kind: "adjustment" },
    });
    await work(space);
    const value = await computeHistory(sources(), space.householdId);
    const at = (date: string) => value.points.find((p) => p.date === date)!.total;
    expect([at("2026-08-31"), at("2026-09-30"), at(TODAY)]).toEqual(["50", "10", "10"]);
  });
});

describe("C11 part 2c: what makes a snapshot stale", () => {
  it("C11 part 2c: switching «Враховувати в net worth» marks the snapshots through the accounts event; «Обране» does not", async () => {
    const space = await newSpace();
    const id = await account(space, "current", "20.00");
    await fresh(space.householdId);
    const published = async () =>
      (
        await db.owner.query(
          "SELECT count(*)::int AS n FROM accounts.outbox_events WHERE household_id = $1 AND event_name = 'accounts.net-worth-changed'",
          [space.householdId],
        )
      ).rows[0].n as number;
    const before = await published();

    await call(space, "PATCH", `/v1/accounts/${id}/display`, { favourite: true, includeInNetWorth: true });
    expect(await published()).toBe(before);

    await call(space, "PATCH", `/v1/accounts/${id}/display`, { includeInNetWorth: false });
    expect(await published()).toBe(before + 1);
    await work(space);
    for (const s of await states(space.householdId)) expect(s.stale_since).not.toBeNull();
  });

  it("C11 part 2c: every change of what counts in net worth publishes the accounts event, in its transaction", async () => {
    const space = await newSpace();
    const id = await account(space, "current", "20.00");
    const kept = await account(space, "current", "1.00", "USD");
    const h = space.householdId;
    const published = async () =>
      (
        await db.owner.query(
          "SELECT count(*)::int AS n FROM accounts.outbox_events WHERE household_id = $1 AND event_name = 'accounts.net-worth-changed'",
          [h],
        )
      ).rows[0].n as number;
    const inTx = <T>(work: (tx: ReturnType<typeof accountsTx>) => Promise<T>) =>
      db.databases.for("accounts").inHousehold(h, (q) => work(accountsTx(q)));
    const stored = (await inTx((tx) => tx.lockAccount(h, id)))!;
    const [sub] = await inTx((tx) => tx.subaccounts(h, id));
    const changes: [string, (tx: ReturnType<typeof accountsTx>) => Promise<unknown>][] = [
      ["settings", (tx) => tx.updateSettings(h, stored)],
      ["details", (tx) => tx.updateDetails(h, stored)],
      ["status", (tx) => tx.setStatus(h, id, "active", null)],
      ["move", (tx) => tx.moveSubaccount(h, sub!.id, kept, 5)],
      ["merge", (tx) => tx.markMerged(h, id, kept, TODAY)],
      ["import removal", (tx) => tx.markImportRemoved(h, id)],
      ["wallet removal", (tx) => tx.deleteSubaccount(h, sub!.id)],
    ];
    for (const [what, change] of changes) {
      const before = await published();
      await inTx(change);
      expect(await published(), what).toBe(before + 1);
    }
    // A change rolled back leaves no event behind.
    const before = await published();
    await expect(
      inTx(async (tx) => {
        await tx.setStatus(h, kept, "active", null);
        throw new Error("synthetic");
      }),
    ).rejects.toThrow("synthetic");
    expect(await published()).toBe(before);
  });

  it("C11 part 2c: new rates mark only the values that use a rate, and only in the spaces given", async () => {
    const [foreign, own, unlisted] = [await newSpace(), await newSpace(), await newSpace()];
    await account(foreign, "current", "8.00", "USD");
    await account(own, "current", "8.00");
    await account(unlisted, "current", "8.00", "USD");
    for (const s of [foreign, own, unlisted]) await fresh(s.householdId);
    const given = async () => [foreign.householdId, own.householdId];
    const later = () => new Date(NOW + 60_000);
    const refresh = createReportsRatesRefresh(reports(), given, later);

    // The catch-up: a value computed after the last update is not marked again.
    expect(await refresh.run(new Date(NOW - 1))).toBe(0);
    expect(await refresh.run(null)).toBe(1);
    const stale = async (s: Space) => (await states(s.householdId)).map((r) => r.stale_since !== null);
    expect(await stale(foreign)).toEqual([true, true]);
    expect(await stale(own)).toEqual([false, false]);
    expect(await stale(unlisted)).toEqual([false, false]);
  });

  it("C11 part 2c: a value stored before this part (no usesRates) is marked by the next rates update", async () => {
    const space = await newSpace();
    await account(space, "current", "8.00");
    const h = space.householdId;
    await fresh(h);
    // The shapes part 2b wrote: no assets, liabilities or usesRates.
    await db.owner.query(
      `UPDATE reports.snapshot_states SET value = value - 'usesRates' - 'assets' - 'liabilities'
        WHERE household_id = $1`,
      [h],
    );
    const refresh = createReportsRatesRefresh(
      reports(),
      async () => [h],
      () => new Date(NOW + 60_000),
    );
    expect(await refresh.run(new Date(NOW + 1))).toBe(1);
    for (const s of await states(h)) expect(s.stale_since).not.toBeNull();
  });

  it("C11 part 2c: rates that arrive while a value is stale change its mark, so a pass computing it at the old rate does not clear it", async () => {
    const space = await newSpace();
    await account(space, "current", "8.00");
    const h = space.householdId;
    await fresh(h);
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ALL_KINDS, () => T0));
    const refresh = createReportsRatesRefresh(
      reports(),
      async () => [h],
      () => new Date(NOW + 60_000),
    );
    expect(await refresh.run(null)).toBe(1);
    const { rows } = await db.owner.query(
      "SELECT changed_at FROM reports.snapshot_states WHERE household_id = $1",
      [h],
    );
    expect(rows.map((r) => r.changed_at)).toEqual([new Date(NOW + 60_000), new Date(NOW + 60_000)]);
  });

  it("C11 part 2c: the daily task catches up a rates update whose mark was lost", async () => {
    const space = await newSpace();
    await account(space, "current", "8.00", "USD");
    await fresh(space.householdId, new Date(NOW - 3_600_000));
    await db.owner.query(
      `INSERT INTO fx_rates.updates (feed, requested_date, currencies, completed_at) VALUES ('ECB', $1, 1, $2)`,
      [TODAY, T0],
    );
    const task = schedulerDailyTasks({
      databases: db.databases,
      audit: createAuditLog(db.databases.for("audit")),
      spaces: { spaceIds: async () => [space.householdId], membershipOf: spaces.membershipOf },
      now: clock.now,
    }).find((t) => t.name === "reports.rates-recovery")!;
    await task.run();
    for (const s of await states(space.householdId)) expect(s.stale_since).toEqual(T0);
  });

  it("C11 part 2c: a failed mark after a rates update does not throw at the rates refresh", async () => {
    let asked: Date | null | undefined;
    await expect(
      markReportsRatesChanged({
        run: async (cutoff) => {
          asked = cutoff;
          throw new Error("synthetic");
        },
      }),
    ).resolves.toBeUndefined();
    expect(asked).toBeNull();
  });

  it("C11 part 2c: the pass queues the turn of the day; the next day the value is not served and is marked", async () => {
    const space = await newSpace();
    await account(space, "current", "20.00");
    const h = space.householdId;
    const source = sources();
    const queue = reportsWorkerQueue(
      reports(),
      snapshotCalculators(source),
      () => T0,
      undefined,
      source.dayEnd,
    );
    await forget(h);
    const run = (name: string) =>
      reports().inHousehold(h, (q) =>
        queue.handlers.find((x) => x.job.name === name)!.run({ householdId: h } as never, q),
      );
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ALL_KINDS, () => T0));
    await run(REFRESH_JOB.name);
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ALL_KINDS, () => T0));
    await run(REFRESH_JOB.name);
    const jobs = await db.owner.query(
      "SELECT run_after FROM reports.jobs WHERE household_id = $1 AND name = $2 AND dedupe_key = $3",
      [h, DAY_TURN_JOB.name, `day:${TODAY}:${Date.parse("2026-11-17T00:00:00Z")}`],
    );
    // The space keeps the default time zone, UTC.
    expect(jobs.rows.map((r) => r.run_after)).toEqual([new Date("2026-11-17T00:00:00Z")]);

    const sameDay = createSnapshotReader(reports(), async () => TODAY);
    const nextDay = createSnapshotReader(reports(), async () => "2026-11-17");
    for (const kind of ALL_KINDS) {
      expect(await sameDay.read(h, kind)).toMatchObject({ available: true, stale: false });
      expect(await nextDay.read(h, kind)).toMatchObject({ available: false, stale: true, value: null });
    }
    await run(DAY_TURN_JOB.name);
    for (const s of await states(h)) expect(s.stale_since).toEqual(T0);
  });

  it("C11 part 2c: a date that ends again after the space's time zone moved west gets its own turn of the day", async () => {
    const space = await newSpace();
    const h = space.householdId;
    const inZone = (zone: string) =>
      db.owner.query("UPDATE household.households SET time_zone = $2 WHERE household_id = $1", [h, zone]);
    const pass = async (at: Date) => {
      const source = reportsSnapshotSources(db.databases, () => at.getTime());
      const queue = reportsWorkerQueue(
        reports(),
        snapshotCalculators(source),
        () => at,
        undefined,
        source.dayEnd,
      );
      await reports().inHousehold(h, async (q) => {
        await markSnapshotsStale(q, ALL_KINDS, () => at);
        await queue.handlers
          .find((x) => x.job.name === REFRESH_JOB.name)!
          .run({ householdId: h } as never, q);
      });
    };
    await inZone("Pacific/Kiritimati");
    await pass(T0);
    await inZone("UTC");
    await pass(new Date("2026-11-17T12:00:00Z"));
    const { rows } = await db.owner.query(
      "SELECT run_after FROM reports.jobs WHERE household_id = $1 AND name = $2 ORDER BY run_after",
      [h, DAY_TURN_JOB.name],
    );
    // 17 November ends at 10:00Z in Kiritimati (UTC+14) and at midnight in UTC.
    expect(rows.map((r) => r.run_after)).toEqual([
      new Date("2026-11-17T10:00:00Z"),
      new Date("2026-11-18T00:00:00Z"),
    ]);
  });

  it("C11 part 2c: a change marked while the pass computes leaves the snapshot stale", async () => {
    const h = randomUUID();
    await reports().inHousehold(h, (q) => markSnapshotsStale(q, ["net-worth"], () => T0));
    await reports().inHousehold(h, (q) =>
      runPass(
        databaseSnapshotStore(q),
        h,
        async () => {
          // Another transaction commits a change after the pass loaded the state.
          await reports().inHousehold(h, (other) =>
            markSnapshotsStale(other, ["net-worth"], () => new Date(NOW + 3000)),
          );
          return { total: "1" };
        },
        () => new Date(NOW + 2000),
      ),
    );
    const [state] = await states(h);
    expect(state!.stale_since).not.toBeNull();
  });

  it("C11 part 2c: the daily recovery brings back dead account marks and day turns", async () => {
    const h = randomUUID();
    for (const name of [ACCOUNTS_CHANGED_JOB.name, DAY_TURN_JOB.name])
      await db.owner.query(
        `INSERT INTO reports.jobs (household_id, name, dedupe_key, payload, state, attempts, finished_at)
         VALUES ($1, $2, 'k', '{}', 'dead', 8, now())`,
        [h, name],
      );
    expect(await createReportsRecovery(reports(), async () => [h]).run()).toBe(2);
  });
});
