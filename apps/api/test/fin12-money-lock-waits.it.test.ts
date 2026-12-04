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
  LOCK_WAIT,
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
 * locked account must not take them all: a space's transactions hold at most its share of the pool (pool − 1 = 2) and
 * the rest queue in the process without a connection (`ModuleDatabase`, `WS_DB_SPACE_SHARE`). Another space's request
 * is answered within `OTHER_SPACE_MS` meanwhile, and the space's own requests all go through once the lock is free. Real API on the production pool size (3), real PostgreSQL, synthetic data, fixed clock.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-10-17T10:00:00Z");
/** The production size of a module's pool (`ModuleDatabases`, `poolSize ?? 3`). */
const POOL = 3;
/** Its default share per space (`spaceShareSize`: pool − 1). */
const SHARE = POOL - 1;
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

const shareOf = (householdId: string) => db.databases.for("transactions").spaceShare(householdId)!;

describe("FIN-12@PoC FR 8 (#494): one space's waits for a money lock do not hold the pools the other spaces use", () => {
  it("FIN-12@PoC FR 8 (#494): six requests of one space on its locked account — another space's request is answered within the stated limit, and all six pass once the lock is free", async () => {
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
      // The space holds its share of the transactions pool; the rest of its requests wait without a connection.
      const share = shareOf(one.householdId);
      const started = Date.now();
      const res = await purchase(other, b);
      const took = Date.now() - started;
      expect(res.statusCode, res.body).toBe(201);
      expect(took).toBeLessThan(OTHER_SPACE_MS);
      expect(share).toEqual({ size: SHARE, held: SHARE, waiting: 2 * POOL - SHARE });
    } finally {
      await lock.release();
    }
    // sec261-manage-hand-off stays as it is: no request of the space gives up because of the share.
    const answers = await pending;
    expect(answers.map((r) => r.statusCode)).toEqual(answers.map(() => 201));
    expect(await countOf(one)).toBe(2 * POOL);
    expect(shareOf(one.householdId)).toEqual({ size: SHARE, held: 0, waiting: 0 });
  });

  it("FIN-12@PoC FR 8 (#494): requests of one space on free locks — one on each of four accounts at once, all pass", async () => {
    const one = await newSpace();
    const ids = [];
    for (let i = 0; i <= POOL; i++) ids.push(await account(one));
    const answers = await Promise.all(ids.map((id) => purchase(one, id)));
    expect(answers.map((r) => r.statusCode)).toEqual(ids.map(() => 201));
    expect(await countOf(one)).toBe(ids.length);
    expect(shareOf(one.householdId).held).toBe(0);
  });

  it("FIN-12@PoC FR 8 (#494): requests of one space queued behind each other on one account's short holds — all pass, one after the other", async () => {
    const one = await newSpace();
    const a = await account(one);
    const answers = await Promise.all(Array.from({ length: 4 * POOL }, () => purchase(one, a)));
    expect(answers.map((r) => r.statusCode)).toEqual(answers.map(() => 201));
    expect(await countOf(one)).toBe(4 * POOL);
    expect(shareOf(one.householdId)).toEqual({ size: SHARE, held: 0, waiting: 0 });
  });

  it("FIN-12@PoC FR 8, П-5 (#494): another space's share is its own — it waits while this space's request waits too", async () => {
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
      expect(shareOf(one.householdId).held).toBe(1);
      expect(shareOf(other.householdId).held).toBe(1);
    } finally {
      await lockOther.release();
      await lockOne.release();
    }
    expect((await theirs).statusCode).toBe(201);
    expect((await mine).statusCode).toBe(201);
  });
});

describe("FIN-12@PoC FR 8 (#494): a space's place in the share of a module pool", () => {
  const transactions = () => db.databases.for("transactions");

  it("FIN-12@PoC FR 8 (#494): a transaction of the space nested in one that holds a place reuses it — no wait for itself", async () => {
    const space = (await newSpace()).householdId;
    // Every place of the space taken by an outer transaction, each with a nested one of the same space and module.
    const outer = () =>
      transactions().inHousehold(space, async (q) => {
        await q.query("SELECT 1");
        // Nest only once every place of the space is taken (a second place would have to wait).
        while (transactions().spaceShare(space)!.held < SHARE) await sleep(5);
        return transactions().inHousehold(space, async (inner) => {
          // No second place: nothing of the space waits (without the reuse both nested ones would, for good).
          expect(transactions().spaceShare(space)!.waiting).toBe(0);
          return (await inner.query<{ one: number }>("SELECT 1 AS one")).rows[0]!.one;
        });
      });
    const started = Date.now();
    await expect(Promise.all(Array.from({ length: SHARE }, outer))).resolves.toEqual(Array(SHARE).fill(1));
    expect(Date.now() - started).toBeLessThan(OTHER_SPACE_MS);
    expect(transactions().spaceShare(space)).toEqual({ size: SHARE, held: 0, waiting: 0 });
  });

  it("FIN-12@PoC FR 8 (#494): a failing transaction gives its place back; a transaction with no space takes none", async () => {
    const space = (await newSpace()).householdId;
    const broken = new Error("synthetic failure");
    await expect(
      transactions().inHousehold(space, async () => {
        expect(transactions().spaceShare(space)!.held).toBe(1);
        throw broken;
      }),
    ).rejects.toBe(broken);
    await expect(
      transactions().inHousehold(space, (q) => q.query("SELECT nope_no_such_column")),
    ).rejects.toThrow();
    expect(transactions().spaceShare(space)!.held).toBe(0);
    await transactions().transaction(async () => {
      expect(transactions().spaceShare(space)!.held).toBe(0);
    });
  });

  it("FIN-12@PoC FR 8 (#494): a nested transaction after the outer one ended takes its own place", async () => {
    const space = (await newSpace()).householdId;
    let later!: () => Promise<number>;
    await transactions().inHousehold(space, async () => {
      later = () => transactions().inHousehold(space, async () => transactions().spaceShare(space)!.held);
    });
    expect(await later()).toBe(1);
    expect(transactions().spaceShare(space)!.held).toBe(0);
  });
});

describe("FIN-12@PoC FR 8 (#494): lockAccounts takes a free lock at once and waits only for a held one", () => {
  function runner(taken: (id: string) => boolean, fail?: Error) {
    const seen: { sql: string; params: unknown[] }[] = [];
    const q = {
      query: async (sql: string, params?: unknown[]) => {
        seen.push({ sql, params: params ?? [] });
        if (sql.includes("pg_try_advisory_xact_lock"))
          return { rows: [{ taken: taken(String(params?.[1])) }] };
        if (sql.includes("pg_advisory_xact_lock")) {
          if (fail) throw fail;
          return { rows: [] };
        }
        return { rows: [{ before: "0" }] };
      },
    } as unknown as Parameters<typeof lockAccounts>[0];
    const timeouts = () => seen.filter((s) => s.sql.includes("set_config")).map((s) => s.params[0]);
    const waits = () =>
      seen.filter((s) => s.sql.includes("SELECT pg_advisory_xact_lock")).map((s) => s.params[1]);
    return { q, seen, timeouts, waits };
  }

  it("FIN-12@PoC FR 8 (#494): free locks are taken at once — no wait, lock_timeout untouched", async () => {
    const r = runner(() => true);
    await lockAccounts(r.q, randomUUID(), [randomUUID(), randomUUID()]);
    expect(r.seen.every((s) => s.sql.includes("pg_try_advisory_xact_lock"))).toBe(true);
  });

  it("FIN-12@PoC FR 8 (#494): a held lock is waited for up to LOCK_WAIT, in id order, and the setting is restored once", async () => {
    const [x, y, z] = [randomUUID(), randomUUID(), randomUUID()].sort();
    const r = runner((id) => id === x);
    await lockAccounts(r.q, randomUUID(), [z!, y!, x!.toUpperCase()]);
    expect(r.waits()).toEqual([y, z]);
    expect(r.timeouts()).toEqual([LOCK_WAIT, "0"]);
  });

  it("FIN-12@PoC FR 8 (#494): a wait that gives up (55P03) is rethrown as it is", async () => {
    const timeout = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
    const r = runner(() => false, timeout);
    await expect(lockAccounts(r.q, randomUUID(), [randomUUID()])).rejects.toBe(timeout);
    expect(r.timeouts()).toEqual([LOCK_WAIT]);
  });

  it("FIN-12@PoC FR 8: no account — no query", async () => {
    const r = runner(() => true);
    await lockAccounts(r.q, randomUUID(), []);
    expect(r.seen).toEqual([]);
  });
});
