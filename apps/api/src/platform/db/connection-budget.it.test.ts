import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, urlAs } from "../../../test/db.ts";
import { DatabaseBusyError, JOB_CONNECTIONS } from "./connection-budget.ts";
import { CONTEXT_ROLE } from "./isolation.ts";
import { enableContextLogin, enableModuleLogin, migrate } from "./migrate.ts";
import { ModuleDatabases } from "./module-db.ts";

const modulesDir = fileURLToPath(new URL("../../../test/fixtures/db-modules", import.meta.url));
const password = randomBytes(12).toString("hex");
const fixtureModules = ["alpha", "beta", "homes"];

let db: { url: string; drop: () => Promise<void> };
let owner: pg.Client;
let databases: ModuleDatabases | undefined;

function open(budget: number, connectionTimeoutMillis = 10_000): ModuleDatabases {
  databases = new ModuleDatabases({
    connectionFor: (module) => ({ connectionString: urlAs(db.url, `ws_mod_${module}`, password) }),
    context: { connectionString: urlAs(db.url, CONTEXT_ROLE, password) },
    poolSize: 3,
    connectionBudget: budget,
    connectionTimeoutMillis,
  });
  return databases;
}

/** Server-side connections of the module roles (the budget's own count could be wrong, the server's cannot). */
async function moduleConnections(): Promise<number> {
  const { rows } = await owner.query<{ n: string }>(
    "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND usename LIKE 'ws_mod_%'",
  );
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  db = await createTestDatabase();
  owner = new pg.Client({ connectionString: db.url });
  await owner.connect();
  await migrate(owner, { modules: fixtureModules, modulesDir });
  for (const module of fixtureModules) await enableModuleLogin(owner, module, password);
  await enableContextLogin(owner, password);
});

afterEach(async () => {
  await databases?.end();
  databases = undefined;
});

afterAll(async () => {
  await owner?.end();
  await db?.drop();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("ARC-01 FR 3: the module pools share one connection budget", () => {
  it("ARC-01 FR 3: the connections of all module pools never exceed the budget, however many requests run at once", async () => {
    const budget = 3;
    const dbs = open(budget);
    let peakServer = 0;
    let peakCounted = 0;
    const sampler = setInterval(() => {
      peakCounted = Math.max(peakCounted, dbs.connections.open);
      void moduleConnections().then((n) => {
        peakServer = Math.max(peakServer, n);
      });
    }, 5);
    // 3 modules x 3 connections each would be 9 without the budget.
    const work = fixtureModules.flatMap((module) =>
      Array.from({ length: 12 }, () =>
        dbs.for(module).transaction(async (q) => {
          await q.query("SELECT pg_sleep(0.03)");
          return (await q.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
        }),
      ),
    );
    const users = await Promise.all(work);
    clearInterval(sampler);
    expect(peakCounted).toBeLessThanOrEqual(budget);
    expect(peakServer).toBeLessThanOrEqual(budget);
    expect(peakServer).toBeGreaterThan(0);
    // Role isolation survives the sharing: every connection stays logged in as its own module's role.
    expect(new Set(users)).toEqual(new Set(fixtureModules.map((m) => `ws_mod_${m}`)));
  });

  it("ARC-01 FR 3: a request with no free connection waits for one and succeeds instead of failing", async () => {
    const dbs = open(1);
    let holderEnd = 0;
    const holder = dbs.for("alpha").transaction(async (q) => {
      await q.query("SELECT pg_sleep(0.4)");
      holderEnd = Date.now();
    });
    await sleep(100);
    // The only slot is busy with another module; this request must wait for it.
    const started = Date.now();
    const user = await dbs
      .for("beta")
      .transaction(async (q) => (await q.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u);
    await holder;
    expect(user).toBe("ws_mod_beta");
    expect(Date.now() - started).toBeGreaterThan(200);
    expect(Date.now()).toBeGreaterThanOrEqual(holderEnd);
    expect(dbs.connections.open).toBeLessThanOrEqual(1);
  });

  it("ARC-01 FR 3: an idle connection of one module is closed to make room for another module", async () => {
    const dbs = open(2);
    await dbs.for("alpha").transaction((q) => q.query("SELECT 1"));
    await dbs.for("beta").transaction((q) => q.query("SELECT 1"));
    // Both slots hold idle connections; homes needs one and must not wait for the 30 s idle timeout.
    const started = Date.now();
    await dbs.for("homes").transaction((q) => q.query("SELECT 1"));
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(dbs.connections.open).toBeLessThanOrEqual(2);
    expect(await moduleConnections()).toBeLessThanOrEqual(2);
  });

  it("C11 part 2 measurement: the eviction counter and the pool statistics show what ADR-0017 asks to measure", async () => {
    const dbs = open(2);
    await dbs.for("alpha").transaction((q) => q.query("SELECT 1"));
    await dbs.for("beta").transaction((q) => q.query("SELECT 1"));
    expect(dbs.connections.evictions).toBe(0);
    await dbs.for("homes").transaction((q) => q.query("SELECT 1"));
    expect(dbs.connections.evictions).toBe(1);
    const stats = dbs.poolStats();
    expect(stats.map((s) => s.module)).toEqual(["alpha", "beta", "homes"]);
    expect(stats.reduce((sum, s) => sum + s.open, 0)).toBeLessThanOrEqual(2);
    expect(stats.every((s) => s.waiting === 0 && s.idle <= s.open && s.open <= s.max)).toBe(true);
  });

  it("ARC-01 FR 3: a wait that outlasts the connection timeout fails with a timeout error and gives nothing back wrong", async () => {
    const dbs = open(1, 1_000);
    const holder = dbs.for("alpha").transaction((q) => q.query("SELECT pg_sleep(2)"));
    await sleep(100);
    await expect(dbs.for("beta").transaction((q) => q.query("SELECT 1"))).rejects.toBeInstanceOf(
      DatabaseBusyError,
    );
    await holder;
    // The slot of the timed-out request did not leak: the budget serves requests again.
    await dbs.for("beta").transaction((q) => q.query("SELECT 1"));
    expect(dbs.connections.open).toBeLessThanOrEqual(1);
    expect(dbs.connections.waiting).toBe(0);
  });

  it("ARC-01 FR 3: two transactions that each need a second connection stall for one timeout, then fail clean and the budget recovers", async () => {
    const dbs = open(2, 1_000);
    const started = Date.now();
    const nested = (outer: string, inner: string) =>
      dbs.for(outer).transaction(async (q) => {
        await q.query("SELECT pg_sleep(0.2)");
        await dbs.for(inner).transaction((r) => r.query("SELECT 1"));
      });
    const results = await Promise.allSettled([nested("alpha", "beta"), nested("beta", "alpha")]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    for (const r of results) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(DatabaseBusyError);
    expect(Date.now() - started).toBeLessThan(1_000 + 1_000);
    await dbs.for("homes").transaction((q) => q.query("SELECT 1"));
    expect(dbs.connections.open).toBeLessThanOrEqual(2);
    expect(dbs.connections.waiting).toBe(0);
  });

  it("#1281: JOB_CONNECTIONS is what a job holds at the deepest: jobs × (JOB_CONNECTIONS - 1) + 1 slots always let one finish, one fewer and the jobs wait for each other", async () => {
    const jobs = 3;
    // A job as the worker runs it: its module's transaction, another module's, and a third nested in it.
    const job = (dbs: ModuleDatabases) =>
      dbs.for("alpha").transaction(async () => {
        await sleep(200); // every job holds its first connection before any asks for the next
        await dbs.for("beta").transaction(async () => {
          await sleep(200);
          await dbs.for("homes").transaction((q) => q.query("SELECT 1"));
        });
      });
    expect(JOB_CONNECTIONS).toBe(3);
    const enough = open(jobs * (JOB_CONNECTIONS - 1) + 1, 1_000);
    const ok = await Promise.allSettled(Array.from({ length: jobs }, () => job(enough)));
    expect(ok.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    await enough.end();
    const short = open(jobs * (JOB_CONNECTIONS - 1), 1_000);
    const stuck = await Promise.allSettled(Array.from({ length: jobs }, () => job(short)));
    for (const r of stuck) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(DatabaseBusyError);
  });
});
