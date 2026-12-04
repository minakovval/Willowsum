import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  lockAccounts,
  LOCK_WAITERS_PER_SPACE,
  LOCK_WAIT,
  LOCK_WAIT_BRIEF,
  moneyLockWaits,
} from "../src/modules/accounts/index.ts";
import { createDuplicateCheck } from "../src/modules/duplicate-matching/index.ts";
import {
  createTransactionPendingPostings,
  createTransactionsServices,
  createTransactionWalletUsage,
} from "../src/modules/transactions/index.ts";

/**
 * #494 (follow-up of #490, wave 4 row 15): a change that waits for an account's money lock holds a connection of its
 * module's pool — 3 connections, shared by every space — for up to `LOCK_WAIT` (5 s). One space's requests on one
 * locked account must not take them all: a free lock is taken at once, at most `LOCK_WAITERS_PER_SPACE` changes of a
 * space wait the full time, and the others of the space only `LOCK_WAIT_BRIEF`, then give up (500, nothing written).
 * Another space's request is answered within `OTHER_SPACE_MS` meanwhile. Real API on the production pool size (3), real PostgreSQL, synthetic data, fixed clock.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
/** The production size of a module's pool (`ModuleDatabases`, `poolSize ?? 3`). */
const POOL = 3;
/** The stated limit: another space's request while one space's requests wait for a lock (before #494: 5 s and more). */
const OTHER_SPACE_MS = 1_500;
const HEAD_START_MS = 400;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(space: Space, method: "POST" | "GET", url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    await worker.tick();
    await worker.idle();
  } finally {
    await worker.stop();
  }
}

async function account(space: Space): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: "Синтетичний поточний",
    balance: { amount: "1000.00", currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

const purchase = (space: Space, accountId: string) =>
  call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount: "-45.50", currency: "EUR" },
    date: "2026-10-15",
    counterparty: "Синтетичний магазин",
  });

async function countOf(space: Space): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM transactions.transactions WHERE household_id = $1`,
    [space.householdId],
  );
  return rows[0]!.n;
}

/** A session of another module holding the money lock of `accountIds` until `release`. */
async function holder(space: Space, accountIds: readonly string[]) {
  const client = new pg.Client({ connectionString: db.url });
  await client.connect();
  await client.query("BEGIN");
  await lockAccounts(client, space.householdId, accountIds);
  return {
    release: async () => {
      await client.query("COMMIT");
      await client.end();
    },
  };
}

beforeAll(async () => {
  db = await setupRealModules(POOL);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [createTransactionWalletUsage(db.databases.for("transactions"))],
          pendingPostings: [
            createTransactionPendingPostings(db.databases.for("transactions"), { accounts, ledger, audit }),
          ],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-12@PoC FR 8 (#494): one space's waits for a money lock do not hold the pools the other spaces use", () => {
  it("FIN-12@PoC FR 8 (#494): six requests of one space on its locked account — another space's request is answered within the stated limit", async () => {
    const one = await newSpace();
    const other = await newSpace();
    const a = await account(one);
    const b = await account(other);
    const lock = await holder(one, [a]);
    let pending: Promise<Awaited<ReturnType<typeof purchase>>[]>;
    try {
      // More requests than the pool has connections, all on the locked account.
      pending = Promise.all(Array.from({ length: 2 * POOL }, () => purchase(one, a)));
      await sleep(HEAD_START_MS);
      const started = Date.now();
      const res = await purchase(other, b);
      const took = Date.now() - started;
      expect(res.statusCode, res.body).toBe(201);
      expect(took).toBeLessThan(OTHER_SPACE_MS);
      expect(moneyLockWaits(one.householdId)).toBe(LOCK_WAITERS_PER_SPACE);
    } finally {
      await lock.release();
    }
    const answers = await pending;
    // The long waiter gets the lock once it is free (and a brief one still waiting); the rest gave up, with nothing written.
    const created = answers.filter((r) => r.statusCode === 201).length;
    expect(created).toBeGreaterThanOrEqual(LOCK_WAITERS_PER_SPACE);
    expect(created).toBeLessThan(2 * POOL);
    expect(answers.filter((r) => r.statusCode === 500)).toHaveLength(2 * POOL - created);
    expect(await countOf(one)).toBe(created);
    expect(moneyLockWaits(one.householdId)).toBe(0);
    // The space's next request goes through at once: no place in the waits was kept.
    expect((await purchase(one, a)).statusCode).toBe(201);
  });

  it("FIN-12@PoC FR 8 (#494): requests of one space on free locks never count as waits — one on each of four accounts at once, all pass", async () => {
    const one = await newSpace();
    const ids = [];
    for (let i = 0; i <= POOL; i++) ids.push(await account(one));
    const answers = await Promise.all(ids.map((id) => purchase(one, id)));
    expect(answers.map((r) => r.statusCode)).toEqual(ids.map(() => 201));
    expect(await countOf(one)).toBe(ids.length);
    expect(moneyLockWaits(one.householdId)).toBe(0);
  });

  it("FIN-12@PoC FR 8 (#494): requests of one space queued behind each other on one account's short holds — all pass, one after the other", async () => {
    const one = await newSpace();
    const a = await account(one);
    const answers = await Promise.all(Array.from({ length: 4 * POOL }, () => purchase(one, a)));
    expect(answers.map((r) => r.statusCode)).toEqual(answers.map(() => 201));
    expect(await countOf(one)).toBe(4 * POOL);
    expect(moneyLockWaits(one.householdId)).toBe(0);
  });

  it("FIN-12@PoC FR 8, П-5 (#494): another space's wait is its own — it waits while this space's one waiter waits too", async () => {
    const one = await newSpace();
    const other = await newSpace();
    const a = await account(one);
    const b = await account(other);
    const lockOne = await holder(one, [a]);
    const lockOther = await holder(other, [b]);
    let done = false;
    const mine = purchase(one, a);
    const theirs = purchase(other, b).finally(() => {
      done = true;
    });
    try {
      await sleep(HEAD_START_MS);
      expect(done).toBe(false);
      expect(moneyLockWaits(one.householdId)).toBe(1);
      expect(moneyLockWaits(other.householdId)).toBe(1);
    } finally {
      await lockOther.release();
      await lockOne.release();
    }
    expect((await theirs).statusCode).toBe(201);
    expect((await mine).statusCode).toBe(201);
  });
});

describe("FIN-12@PoC FR 8 (#494): lockAccounts keeps a space's place in the waits only while it waits", () => {
  /** A query runner whose locks are all held by another session: `fail` — the wait itself fails. */
  function busy(fail?: Error) {
    const seen: { sql: string; params: unknown[] }[] = [];
    const q = {
      query: async (sql: string, params?: unknown[]) => {
        seen.push({ sql, params: params ?? [] });
        if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ taken: false }] };
        if (sql.includes("pg_advisory_xact_lock")) {
          if (fail) throw fail;
          return { rows: [] };
        }
        return { rows: [{ before: "0" }] };
      },
    } as unknown as Parameters<typeof lockAccounts>[0];
    return { q, seen };
  }

  it("FIN-12@PoC FR 8 (#494): a free lock is taken at once — no wait, lock_timeout untouched", async () => {
    const seen: string[] = [];
    const q = {
      query: async (sql: string) => {
        seen.push(sql);
        return { rows: [{ taken: true }] };
      },
    } as unknown as Parameters<typeof lockAccounts>[0];
    const space = randomUUID();
    await lockAccounts(q, space, [randomUUID(), randomUUID()]);
    expect(seen.every((sql) => sql.includes("pg_try_advisory_xact_lock"))).toBe(true);
    expect(moneyLockWaits(space)).toBe(0);
  });

  it("FIN-12@PoC FR 8 (#494): while the space's one long wait is taken, its next wait is brief — another space's is not", async () => {
    const space = randomUUID();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    const firstSeen: unknown[][] = [];
    const first = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes("set_config")) firstSeen.push(params ?? []);
        if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ taken: false }] };
        if (sql.includes("pg_advisory_xact_lock")) await blocked;
        return { rows: [{ before: "0" }] };
      },
    } as unknown as Parameters<typeof lockAccounts>[0];
    const waiting = lockAccounts(first, space, [randomUUID()]);
    await sleep(10);
    expect(moneyLockWaits(space)).toBe(1);
    expect(firstSeen[0]).toEqual([LOCK_WAIT]);
    const timeouts = (seen: { sql: string; params: unknown[] }[]) =>
      seen.filter((s) => s.sql.includes("set_config")).map((s) => s.params[0]);
    const second = busy();
    await lockAccounts(second.q, space, [randomUUID()]);
    // Brief, then the transaction's own setting back; the space's long place is still the first one's.
    expect(timeouts(second.seen)).toEqual([LOCK_WAIT_BRIEF, "0"]);
    expect(moneyLockWaits(space)).toBe(1);
    const elsewhere = busy();
    await lockAccounts(elsewhere.q, randomUUID(), [randomUUID()]);
    expect(timeouts(elsewhere.seen)).toEqual([LOCK_WAIT, "0"]);
    release();
    await waiting;
    expect(moneyLockWaits(space)).toBe(0);
  });

  it("FIN-12@PoC FR 8 (#494): a brief wait that gives up (55P03) keeps the long waiter's place", async () => {
    const space = randomUUID();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    const first = {
      query: async (sql: string) => {
        if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ taken: false }] };
        if (sql.includes("pg_advisory_xact_lock")) await blocked;
        return { rows: [{ before: "0" }] };
      },
    } as unknown as Parameters<typeof lockAccounts>[0];
    const waiting = lockAccounts(first, space, [randomUUID()]);
    await sleep(10);
    const timeout = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
    await expect(lockAccounts(busy(timeout).q, space, [randomUUID()])).rejects.toBe(timeout);
    expect(moneyLockWaits(space)).toBe(1);
    release();
    await waiting;
    expect(moneyLockWaits(space)).toBe(0);
  });

  it("FIN-12@PoC FR 8 (#494): a wait that gives up (55P03) or fails frees the space's place for the next one", async () => {
    const space = randomUUID();
    const timeout = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
    await expect(lockAccounts(busy(timeout).q, space, [randomUUID()])).rejects.toBe(timeout);
    expect(moneyLockWaits(space)).toBe(0);
    const broken = new Error("connection terminated");
    await expect(lockAccounts(busy(broken).q, space, [randomUUID(), randomUUID()])).rejects.toBe(broken);
    expect(moneyLockWaits(space)).toBe(0);
    // The next change of the space waits as before (one place, taken and given back).
    await lockAccounts(busy().q, space, [randomUUID()]);
    expect(moneyLockWaits(space)).toBe(0);
  });

  it("FIN-12@PoC FR 8 (#494): a failure while the wait is being set up frees the place too", async () => {
    const space = randomUUID();
    const broken = new Error("connection terminated");
    const q = {
      query: async (sql: string) => {
        if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ taken: false }] };
        if (sql.includes("set_config")) throw broken;
        return { rows: [{ before: "0" }] };
      },
    } as unknown as Parameters<typeof lockAccounts>[0];
    await expect(lockAccounts(q, space, [randomUUID()])).rejects.toBe(broken);
    expect(moneyLockWaits(space)).toBe(0);
  });
});
