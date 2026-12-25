import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONTEXT_ROLE } from "../src/platform/db/isolation.ts";
import { enableContextLogin, enableModuleLogin, migrate } from "../src/platform/db/migrate.ts";
import { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { moduleRoleName } from "../src/platform/modules/rules.ts";
import {
  DEFAULT_CONCURRENCY,
  MAX_ATTEMPTS,
  QUEUE_RETENTION_DAYS,
  QUEUE_TABLES_SQL,
  createWorker,
  enqueueJob,
  WAKE_CHANNEL,
  pgWakeups,
  postgresJobStore,
  publishEvent,
  purgeQueues,
  type Worker,
  type WorkerOptions,
} from "../src/platform/queue/index.ts";
import { modulePoolSize, moduleSpaceShare } from "../src/wiring.ts";
import { exportedText, testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { urlAs } from "./db.ts";
import {
  CONSUMER,
  PRODUCER,
  behaviour,
  drain,
  flaky,
  importFile,
  light,
  queueSetup,
  recordThing,
  thingCreated,
  type Behaviour,
} from "./queue-fixture.ts";
import { migrateRealModules, createRealModulesDatabase } from "./real-modules.ts";

/**
 * ARC-04@poc on a real PostgreSQL (with ARC-02 FR 2 and NFR-05 FR 6): the job queue and the outbox in the modules'
 * own schemas. Two fixture modules ship the platform's queue migration verbatim: `queue-producer` publishes «thing
 * created», `queue-consumer` records each event (and runs the test jobs) as rows of `effects`.
 */
const telemetry = testTelemetryForFile();
const apiDir = fileURLToPath(new URL("..", import.meta.url));
const fixtures = fileURLToPath(new URL("./fixtures/db-modules", import.meta.url));
const password = randomBytes(12).toString("hex");

let db: { url: string; drop: () => Promise<void> };
let owner: pg.Client;
let databases: ModuleDatabases;
let b: Behaviour;
const workers: Worker[] = [];
const spaceA = randomUUID();
const spaceB = randomUUID();

function worker(extra: Partial<WorkerOptions> = {}, setup = queueSetup(databases, b)): Worker {
  const w = createWorker({
    ...setup,
    households: async () => [spaceA, spaceB],
    retryDelayMs: () => 0,
    pollMs: 20,
    ...extra,
  });
  workers.push(w);
  return w;
}

/** Rows as the database owner (outside the household policy, for the test's view of every space). */
async function rows<R extends pg.QueryResultRow>(sql: string, values: unknown[] = []): Promise<R[]> {
  return (await owner.query<R>(sql, values)).rows;
}

async function createThing(space: string, fail = false): Promise<string> {
  return databases.for(PRODUCER).inHousehold(space, async (q) => {
    const { rows: r } = await q.query<{ id: string }>(
      "INSERT INTO things (household_id, name) VALUES ($1, 'synthetic thing') RETURNING id",
      [q.householdId],
    );
    await publishEvent(q, thingCreated, { thingId: r[0]!.id });
    if (fail) throw new Error("the change is rolled back");
    return r[0]!.id;
  });
}

beforeAll(async () => {
  db = await createRealModulesDatabase();
  owner = new pg.Client({ connectionString: db.url });
  await owner.connect();
  await migrateRealModules(owner, db.url);
  await migrate(owner, { modules: [PRODUCER, CONSUMER], modulesDir: fixtures });
  await enableModuleLogin(owner, PRODUCER, password);
  await enableModuleLogin(owner, CONSUMER, password);
  await enableContextLogin(owner, password);
  databases = new ModuleDatabases({
    connectionFor: (module) => ({ connectionString: urlAs(db.url, moduleRoleName(module), password) }),
    context: { connectionString: urlAs(db.url, CONTEXT_ROLE, password) },
    poolSize: 6,
  });
});

beforeEach(async () => {
  b = behaviour();
  await Promise.all(workers.splice(0).map((w) => w.stop()));
  for (const table of [
    "queue_producer.outbox_events",
    "queue_producer.things",
    "queue_consumer.jobs",
    "queue_consumer.effects",
  ])
    await owner.query(`DELETE FROM ${table}`);
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.stop()));
  await databases?.end();
  await owner?.end();
  await db?.drop();
});

describe("ARC-04@poc: the job queue and the outbox in PostgreSQL", () => {
  it("ARC-04@poc FR 1: the queue and the outbox are tables in each module's own schema, under the household policy", async () => {
    for (const module of [PRODUCER, CONSUMER]) {
      const sql = readFileSync(`${fixtures}/${module}/adapters/db/migrations/0001_queue.sql`, "utf8");
      expect(sql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    }
    // The first real module with the queue (ARC-11): the platform's migration verbatim, then its own additions.
    const ledgerSql = readFileSync(
      `${apiDir}/src/modules/ledger/adapters/db/migrations/0004_outbox.sql`,
      "utf8",
    );
    expect(ledgerSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The hand-off jobs of accounts (ARC-04 FR 2, ADR-0015).
    const accountsSql = readFileSync(
      `${apiDir}/src/modules/accounts/adapters/db/migrations/0005_queue.sql`,
      "utf8",
    );
    expect(accountsSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The hand-off jobs of transactions (ARC-04 FR 2, ADR-0015).
    const transactionsSql = readFileSync(
      `${apiDir}/src/modules/transactions/adapters/db/migrations/0003_queue.sql`,
      "utf8",
    );
    expect(transactionsSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off jobs of liabilities (ARC-04 FR 2, ADR-0015).
    const liabilitiesSql = readFileSync(
      `${apiDir}/src/modules/liabilities/adapters/db/migrations/0003_queue.sql`,
      "utf8",
    );
    expect(liabilitiesSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // categories publishes `categories.merged` (BUD-01 FR 8): the same migration verbatim.
    const categoriesSql = readFileSync(
      `${apiDir}/src/modules/categories/adapters/db/migrations/0003_outbox.sql`,
      "utf8",
    );
    expect(categoriesSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The parts of background bulk actions, undos and group audit entries (DAT-03 FR 6, FR 9, FR 11).
    const bulkActionsSql = readFileSync(
      `${apiDir}/src/modules/bulk-actions/adapters/db/migrations/0003_queue.sql`,
      "utf8",
    );
    expect(bulkActionsSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off of a transaction's category and «Категорію об'єднано» (BUD-01 b, ADR-0015).
    const categorizationSql = readFileSync(
      `${apiDir}/src/modules/categorization/adapters/db/migrations/0002_queue.sql`,
      "utf8",
    );
    expect(categorizationSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off of a merchant's rename, merge and «Роз'єднати» (BUD-14 a, ADR-0015).
    const merchantsSql = readFileSync(
      `${apiDir}/src/modules/merchants/adapters/db/migrations/0002_queue.sql`,
      "utf8",
    );
    expect(merchantsSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off jobs of goals (BUD-05, ARC-04 FR 2, ADR-0015).
    const goalsSql = readFileSync(
      `${apiDir}/src/modules/goals/adapters/db/migrations/0003_queue.sql`,
      "utf8",
    );
    expect(goalsSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off jobs of the budget (BUD-02 a, ARC-04 FR 2, ADR-0015).
    const budgetSql = readFileSync(
      `${apiDir}/src/modules/budget/adapters/db/migrations/0003_queue.sql`,
      "utf8",
    );
    expect(budgetSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off jobs of regular payments and the category merges (BUD-07 a2, ADR-0015).
    const recurringSql = readFileSync(
      `${apiDir}/src/modules/recurring/adapters/db/migrations/0003_queue.sql`,
      "utf8",
    );
    expect(recurringSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The «clear all data» jobs of the data-erasure module (NFR-12 / ACC-07@accounts, ARC-04 FR 2).
    const dataErasureSql = readFileSync(
      `${apiDir}/src/modules/data-erasure/adapters/db/migrations/0001_queue.sql`,
      "utf8",
    );
    expect(dataErasureSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off jobs of saved debt payoff plans (BUD-19 a, ARC-04 FR 2, ADR-0015).
    const debtPayoffSql = readFileSync(
      `${apiDir}/src/modules/debt-payoff/adapters/db/migrations/0002_queue.sql`,
      "utf8",
    );
    expect(debtPayoffSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off jobs of import batches (IMP-01 b, ARC-04 FR 2, ADR-0015).
    const importSessionsSql = readFileSync(
      `${apiDir}/src/modules/import-sessions/adapters/db/migrations/0002_queue.sql`,
      "utf8",
    );
    expect(importSessionsSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The audit hand-off jobs of parsing recipes (IMP-06 a, ARC-04 FR 2, ADR-0015).
    const importRecipesSql = readFileSync(
      `${apiDir}/src/modules/import-recipes/adapters/db/migrations/0002_queue.sql`,
      "utf8",
    );
    expect(importRecipesSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // The snapshot refresh jobs of reports (C11 part 2, ARC-04 FR 2, FR 3).
    const reportsSql = readFileSync(
      `${apiDir}/src/modules/reports/adapters/db/migrations/0002_queue.sql`,
      "utf8",
    );
    expect(reportsSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    // Confirmed and undone pairs of transfer-matching (#2212).
    const transferMatchingSql = readFileSync(
      `${apiDir}/src/modules/transfer-matching/adapters/db/migrations/0006_queue.sql`,
      "utf8",
    );
    expect(transferMatchingSql.startsWith(QUEUE_TABLES_SQL)).toBe(true);
    const tables = await rows<{ schema: string; table: string; rls: boolean; forced: boolean }>(
      `SELECT n.nspname AS schema, c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname IN ('jobs', 'outbox_events') AND c.relkind = 'r' ORDER BY 1, 2`,
    );
    expect(tables).toEqual(
      [
        "accounts",
        "budget",
        "bulk_actions",
        "categories",
        "categorization",
        "data_erasure",
        "debt_payoff",
        "goals",
        "import_recipes",
        "import_sessions",
        "ledger",
        "liabilities",
        "merchants",
        "queue_consumer",
        "queue_producer",
        "recurring",
        "reports",
        "transactions",
        "transfer_matching",
      ].flatMap((schema) =>
        ["jobs", "outbox_events"].map((table) => ({ schema, table, rls: true, forced: true })),
      ),
    );
    // Another space sees none of a space's jobs.
    await databases.for(CONSUMER).inHousehold(spaceA, (q) => enqueueJob(q, light, "k", { note: "a" }));
    const seen = await databases
      .for(CONSUMER)
      .inHousehold(spaceB, async (q) => (await q.query("SELECT 1 FROM jobs")).rowCount);
    expect(seen).toBe(0);
  });

  it("ARC-04@poc FR 2: an event commits with its change and reaches the consumer; a rolled-back change publishes nothing", async () => {
    const thing = await createThing(spaceA);
    await expect(createThing(spaceB, true)).rejects.toThrow("rolled back");
    expect(await rows("SELECT household_id FROM queue_producer.outbox_events")).toEqual([
      { household_id: spaceA },
    ]);
    await drain(worker());
    expect(await rows("SELECT household_id, note FROM queue_consumer.effects")).toEqual([
      { household_id: spaceA, note: thing },
    ]);
    expect(await rows("SELECT 1 FROM queue_producer.outbox_events WHERE dispatched_at IS NULL")).toEqual([]);
  });

  it("ARC-04@poc FR 2: a change in one of 300 spaces reaches its consumer at once through the wake-up, though the next sweep of all spaces is a minute away", async () => {
    const wakeups = pgWakeups({ connectionString: urlAs(db.url, CONTEXT_ROLE, password) });
    // The listener tells «any space» (null) once its LISTEN is in place: wait for it, or that late null turns the pass
    // after the first sweep into another sweep, which then serves the change without any wake-up.
    const woken: (string | null)[] = [];
    await new Promise<void>((listening) =>
      wakeups.subscribe((householdId) => {
        woken.push(householdId);
        if (householdId === null) listening();
      }),
    );
    const others = Array.from({ length: 300 }, () => randomUUID());
    const w = worker({
      households: async () => [...others, spaceA],
      wakeups,
      sweepMs: 60_000,
      pollMs: 60_000, // only a wake-up ends the idle wait in time
    });
    // The first pass is a sweep over all 301 spaces (it takes seconds: two modules, each step a transaction); a change
    // after it waits for no further sweep.
    await w.tick();
    w.start();
    try {
      const started = performance.now();
      const thing = await createThing(spaceA);
      await expect
        .poll(() => rows("SELECT note FROM queue_consumer.effects WHERE household_id = $1", [spaceA]), {
          timeout: 5_000,
          interval: 25,
        })
        .toEqual([{ note: thing }]);
      expect(performance.now() - started).toBeLessThan(2_000);
      // A NOTIFY in a rolled-back transaction is never delivered; only the committed change woke a space.
      await expect(createThing(others[0]!, true)).rejects.toThrow("rolled back");
      await createThing(others[1]!);
      await expect.poll(() => woken.at(-1), { timeout: 5_000, interval: 25 }).toBe(others[1]);
      expect(woken.filter((h) => h !== null)).not.toContain(others[0]);
      expect(woken).toContain(spaceA);
    } finally {
      await w.stop();
      await wakeups.close();
    }
  });

  it("ARC-04@poc FR 3, NFR-05@poc FR 6: the same job twice is one job; an event handed over twice is one job; a failed run leaves nothing and the retry gives the same result", async () => {
    const first = await databases
      .for(CONSUMER)
      .inHousehold(spaceA, (q) => enqueueJob(q, flaky, "same", { note: "x" }));
    const second = await databases
      .for(CONSUMER)
      .inHousehold(spaceA, (q) => enqueueJob(q, flaky, "same", { note: "x" }));
    expect([first, second]).toEqual([true, false]);
    // Each failed run writes its effect before failing: the rollback removes it.
    b.flakyFailures = 2;
    await drain(worker());
    expect(await rows("SELECT job_key, note FROM queue_consumer.effects")).toEqual([
      { job_key: "same", note: "x" },
    ]);
    expect(await rows("SELECT state, attempts FROM queue_consumer.jobs")).toEqual([
      { state: "done", attempts: 3 },
    ]);

    // The worker died between handing an event over and marking it dispatched: the next pass hands it over again.
    await owner.query("DELETE FROM queue_consumer.effects");
    await createThing(spaceB);
    await drain(worker());
    await owner.query("UPDATE queue_producer.outbox_events SET dispatched_at = NULL");
    await drain(worker());
    expect(
      await rows("SELECT count(*)::int AS n FROM queue_consumer.jobs WHERE name = $1", [recordThing.name]),
    ).toEqual([{ n: 1 }]);
    expect(await rows("SELECT count(*)::int AS n FROM queue_consumer.effects")).toEqual([{ n: 1 }]);
  });

  it("ARC-04@poc FR 4, criterion «Задачі в черзі невдалих»: 8 attempts with growing delays, then the dead-letter queue and an «error» event without the space's data", async () => {
    await databases.for(CONSUMER).inHousehold(spaceB, (q) => enqueueJob(q, flaky, "doomed", { note: "x" }));
    b.flakyFailures = 100;
    // With the real delays: the first failure puts the job back about 10 s ahead.
    const real = createWorker({ ...queueSetup(databases, b), households: async () => [spaceA, spaceB] });
    workers.push(real);
    await real.tick();
    await real.idle();
    const [row] = await rows<{ ahead: number }>(
      "SELECT extract(epoch FROM run_after - now())::float8 AS ahead FROM queue_consumer.jobs",
    );
    expect(row!.ahead).toBeGreaterThan(8);
    expect(row!.ahead).toBeLessThanOrEqual(10);
    await owner.query("UPDATE queue_consumer.jobs SET run_after = now()");
    await drain(worker());
    expect(await rows("SELECT state, attempts, last_error FROM queue_consumer.jobs")).toEqual([
      { state: "dead", attempts: MAX_ATTEMPTS, last_error: "FlakyError" },
    ]);
    expect(b.flakyFailures).toBe(100 - MAX_ATTEMPTS);
    const dead = telemetry.memory.logRecords().filter((r) => r.body === "job.dead_lettered");
    expect(dead).toHaveLength(1);
    expect(dead[0]!.severityText).toBe("ERROR");
    expect(dead[0]!.attributes).toEqual({
      "ws.module": CONSUMER,
      "ws.job.name": flaky.name,
      "error.type": "FlakyError",
      "ws.job.attempts": MAX_ATTEMPTS,
    });
    // The retried attempts are warnings; nothing exported names the space or the job.
    expect(
      telemetry.memory.logRecords().filter((r) => r.body === "job.failed" && r.severityText !== "WARN"),
    ).toEqual([]);
    const text = await exportedText(telemetry);
    expect(text).not.toContain(spaceB);
    expect(text).not.toContain("doomed");
  });

  it("ARC-04@poc FR 5: heavy jobs of all spaces share one limit; light jobs run beside them", async () => {
    let open!: () => void;
    b.hold = new Promise<void>((resolve) => (open = resolve));
    for (const space of [spaceA, spaceB])
      await databases.for(CONSUMER).inHousehold(space, async (q) => {
        for (const n of [1, 2]) await enqueueJob(q, importFile, `import-${n}`, { note: "i" });
        await enqueueJob(q, light, "light", { note: "l" });
      });
    const w = worker({ heavyLimit: 1, concurrency: 4 });
    await w.tick();
    await w.tick();
    expect(w.running).toEqual({ all: 3, heavy: 1 });
    open();
    await drain(w);
    expect(b.running.maxHeavy).toBe(1);
    expect(await rows("SELECT count(*)::int AS n FROM queue_consumer.jobs WHERE state = 'done'")).toEqual([
      { n: 6 },
    ]);
  });

  it("the kill switch of a module (CICD-06): its jobs are not taken while it is off", async () => {
    await databases.for(CONSUMER).inHousehold(spaceA, (q) => enqueueJob(q, light, "k", { note: "l" }));
    await drain(worker({ moduleAvailable: async (m) => m !== CONSUMER }));
    expect(await rows("SELECT state FROM queue_consumer.jobs")).toEqual([{ state: "queued" }]);
  });
});

describe("ARC-02@poc FR 2 and the forced stop: workers keep no state", () => {
  it("ARC-02@poc FR 2: two workers share the queue; the one stopped returns its job without using an attempt and the other finishes it", async () => {
    await createThing(spaceA);
    b.block = "until-abort";
    const first = worker();
    await first.tick();
    await first.tick();
    await new Promise((r) => setTimeout(r, 100));
    expect(first.running.all).toBe(1);
    await first.stop();
    expect(await rows("SELECT state, attempts FROM queue_consumer.jobs")).toEqual([
      { state: "queued", attempts: 0 },
    ]);
    expect(await rows("SELECT 1 FROM queue_consumer.effects")).toEqual([]);
    b.block = "no";
    await drain(worker());
    expect(await rows("SELECT state, attempts FROM queue_consumer.jobs")).toEqual([
      { state: "done", attempts: 1 },
    ]);
    expect(await rows("SELECT count(*)::int AS n FROM queue_consumer.effects")).toEqual([{ n: 1 }]);
  });

  it("ARC-04@poc criterion «Втрачені події при збої процесу»: a worker killed mid-run (SIGKILL) loses no event; another delivers each one once", async () => {
    const things = new Set<string>();
    for (let i = 0; i < 10; i++) things.add(await createThing(i % 2 ? spaceA : spaceB));
    const child = spawn(process.execPath, ["test/fixtures/queue-worker-child.ts"], {
      cwd: apiDir,
      env: {
        PATH: process.env["PATH"] ?? "",
        WS_Q_DATABASE_URL: db.url,
        WS_Q_PASSWORD: password,
        WS_Q_HOUSEHOLDS: `${spaceA},${spaceB}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const exited = new Promise((resolve) => child.on("exit", resolve));
    for (let t = Date.now(); !out.includes("RUNNING");) {
      if (Date.now() - t > 20_000) throw new Error(`the worker did not start: ${out}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    child.kill("SIGKILL");
    await exited;
    // Its leases end after 1.5 s; then the jobs it held are taken again.
    await new Promise((r) => setTimeout(r, 1_700));
    await drain(worker());
    expect(await rows("SELECT 1 FROM queue_producer.outbox_events WHERE dispatched_at IS NULL")).toEqual([]);
    const effects = await rows<{ note: string }>("SELECT note FROM queue_consumer.effects");
    expect(effects).toHaveLength(10);
    expect(new Set(effects.map((e) => e.note))).toEqual(things);
    expect(await rows("SELECT DISTINCT state FROM queue_consumer.jobs")).toEqual([{ state: "done" }]);
    expect(await rows("SELECT count(*)::int AS n FROM queue_consumer.jobs WHERE attempts = 2")).not.toEqual([
      { n: 0 },
    ]);
  });
});

describe("ARC-04 follow-ups of #174 with the first real user of the queue (ARC-11)", () => {
  it("the worker's pool size of main.ts: with DEFAULT_CONCURRENCY jobs of one module running, the next pass still dispatches and claims", async () => {
    const pooled = new ModuleDatabases({
      connectionFor: (module) => ({ connectionString: urlAs(db.url, moduleRoleName(module), password) }),
      context: { connectionString: urlAs(db.url, CONTEXT_ROLE, password) },
      poolSize: modulePoolSize("worker")!,
      // As main.ts (#494): the worker's dispatch runs for the same space as its jobs.
      spaceShare: moduleSpaceShare("worker")!,
    });
    let open!: () => void;
    b.hold = new Promise<void>((resolve) => (open = resolve));
    const w = worker(
      { concurrency: DEFAULT_CONCURRENCY, households: async () => [spaceA] },
      queueSetup(pooled, b),
    );
    try {
      await pooled.for(CONSUMER).inHousehold(spaceA, async (q) => {
        for (let n = 0; n < DEFAULT_CONCURRENCY; n++) await enqueueJob(q, light, `light-${n}`, { note: "l" });
      });
      await w.tick();
      // Every job is inside its handler, each on its own connection of the consumer's pool.
      for (const t = Date.now(); b.running.all < DEFAULT_CONCURRENCY && Date.now() - t < 3_000;)
        await new Promise((r) => setTimeout(r, 20));
      expect(b.running.all).toBe(DEFAULT_CONCURRENCY);
      // The next pass reads the consumer's outbox and hands a new event to its queue: it needs one more connection.
      await createThing(spaceA);
      const outcome = await Promise.race([
        w.tick().then(() => "passed"),
        new Promise((r) => setTimeout(() => r("stalled"), 3_000)),
      ]);
      expect(outcome).toBe("passed");
      open();
      await drain(w);
      expect(await rows("SELECT count(*)::int AS n FROM queue_consumer.effects")).toEqual([
        { n: DEFAULT_CONCURRENCY + 1 },
      ]);
    } finally {
      open();
      await w.stop();
      await pooled.end();
    }
  });

  it("retention: dispatched events and finished jobs older than their period are deleted; nothing still to do, nothing younger, no other space", async () => {
    const event = (space: string, dispatchedDaysAgo: number | null) =>
      owner.query(
        `INSERT INTO queue_producer.outbox_events (household_id, event_name, event_version, payload, created_at, dispatched_at)
         VALUES ($1, $2, 1, '{}', now() - interval '100 days', now() - make_interval(days => $3))`,
        [space, thingCreated.name, dispatchedDaysAgo],
      );
    const job = (space: string, key: string, state: string, finishedDaysAgo: number | null) =>
      owner.query(
        `INSERT INTO queue_consumer.jobs (household_id, name, dedupe_key, payload, state, created_at, finished_at)
         VALUES ($1, $2, $3, '{}', $4, now() - interval '100 days', now() - make_interval(days => $5))`,
        [space, light.name, key, state, finishedDaysAgo],
      );
    const { dispatchedEvents, doneJobs, deadJobs } = QUEUE_RETENTION_DAYS;
    for (const space of [spaceA, spaceB]) {
      await event(space, dispatchedEvents + 1);
      await event(space, dispatchedEvents - 1);
      await event(space, null);
      await job(space, "done-old", "done", doneJobs + 1);
      await job(space, "done-young", "done", doneJobs - 1);
      await job(space, "dead-old", "dead", deadJobs + 1);
      await job(space, "dead-young", "dead", deadJobs - 1);
      await job(space, "queued", "queued", null);
      await job(space, "running", "running", null);
    }
    const deleted = await purgeQueues({
      stores: [postgresJobStore(databases.for(PRODUCER)), postgresJobStore(databases.for(CONSUMER))],
      households: async () => [spaceA],
      now: () => Date.now(),
    });
    expect(deleted).toEqual({ events: 1, jobs: 2 });
    expect(
      await rows(
        `SELECT household_id = $1 AS a, dispatched_at IS NULL AS pending FROM queue_producer.outbox_events
          ORDER BY 1, 2`,
        [spaceA],
      ),
    ).toEqual([
      { a: false, pending: false },
      { a: false, pending: false },
      { a: false, pending: true },
      { a: true, pending: false },
      { a: true, pending: true },
    ]);
    expect(
      (
        await rows<{ dedupe_key: string }>(
          "SELECT dedupe_key FROM queue_consumer.jobs WHERE household_id = $1 ORDER BY 1",
          [spaceA],
        )
      ).map((r) => r.dedupe_key),
    ).toEqual(["dead-young", "done-young", "queued", "running"]);
    expect(
      await rows("SELECT count(*)::int AS n FROM queue_consumer.jobs WHERE household_id = $1", [spaceB]),
    ).toEqual([{ n: 6 }]);
    // A second run deletes nothing more.
    expect(
      await purgeQueues({
        stores: [postgresJobStore(databases.for(PRODUCER)), postgresJobStore(databases.for(CONSUMER))],
        households: async () => [spaceA],
        now: () => Date.now(),
      }),
    ).toEqual({ events: 0, jobs: 0 });
  });
});

describe("ARC-02@poc FR 2 on PostgreSQL: a failed step leaves no job claimed and no space mixed up", () => {
  it("ARC-02@poc FR 2: a claim that fails half-way in one space rolls back (the job stays queued, no lease), the other space runs in its own context, and the next pass takes the job", async () => {
    for (const space of [spaceA, spaceB])
      await databases.for(CONSUMER).inHousehold(space, (q) => enqueueJob(q, light, "x", { note: "l" }));
    const setup = queueSetup(databases, b);
    const consumer = setup.queues.find((q) => q.store.module === CONSUMER)!;
    const real = consumer.store;
    // The claim's UPDATE has already marked the job running when the per-job lease step throws.
    const broken = {
      ...real,
      claim: (h: string, r: Parameters<typeof real.claim>[1]) =>
        real.claim(
          h,
          h === spaceA
            ? {
                ...r,
                leaseMs: () => {
                  throw new Error("lease step failed");
                },
              }
            : r,
        ),
    };
    const w = worker(
      {},
      { ...setup, queues: setup.queues.map((q) => (q === consumer ? { ...q, store: broken } : q)) },
    );
    await w.tick();
    await w.idle();
    expect(
      await rows("SELECT household_id, state, lease_owner, attempts FROM queue_consumer.jobs ORDER BY state"),
    ).toEqual([
      { household_id: spaceB, state: "done", lease_owner: null, attempts: 1 },
      { household_id: spaceA, state: "queued", lease_owner: null, attempts: 0 },
    ]);
    // The job of spaceB wrote its effect in spaceB, not in the space whose step failed just before.
    expect(await rows("SELECT household_id FROM queue_consumer.effects")).toEqual([{ household_id: spaceB }]);

    await drain(worker());
    expect(await rows("SELECT household_id, state FROM queue_consumer.jobs ORDER BY household_id")).toEqual(
      [spaceA, spaceB].sort().map((household_id) => ({ household_id, state: "done" })),
    );
  });
});

describe("ARC-04@poc FR 2 on PostgreSQL: the wake-up carries the space id only and is a hint, never an order", () => {
  async function listen(): Promise<{ payloads: string[]; close: () => Promise<void> }> {
    const c = new pg.Client({ connectionString: urlAs(db.url, CONTEXT_ROLE, password) });
    await c.connect();
    const payloads: string[] = [];
    c.on("notification", (m) => {
      if (m.channel === WAKE_CHANNEL) payloads.push(m.payload ?? "");
    });
    await c.query(`LISTEN ${WAKE_CHANNEL}`);
    return { payloads, close: () => c.end() };
  }

  it("ARC-04@poc FR 2: an event or a new job notifies exactly the space id at commit; a rolled-back change and a duplicate job notify nothing", async () => {
    const l = await listen();
    try {
      await createThing(spaceA);
      await databases.for(CONSUMER).inHousehold(spaceB, (q) => enqueueJob(q, light, "w1", { note: "n" }));
      await expect.poll(() => l.payloads.length, { timeout: 2_000 }).toBe(2);
      expect(l.payloads).toEqual([spaceA, spaceB]);
      await expect(createThing(spaceB, true)).rejects.toThrow();
      await databases.for(CONSUMER).inHousehold(spaceB, (q) => enqueueJob(q, light, "w1", { note: "n" }));
      await new Promise((r) => setTimeout(r, 200));
      expect(l.payloads).toEqual([spaceA, spaceB]);
    } finally {
      await l.close();
    }
  });

  it("ARC-04@poc FR 2: a payload that is not a space id asks for a sweep; a lost listening connection asks for a sweep when it returns and wakes again", async () => {
    const wakeups = pgWakeups({ connectionString: urlAs(db.url, CONTEXT_ROLE, password) });
    const got: (string | null)[] = [];
    wakeups.subscribe((h) => got.push(h));
    try {
      await expect.poll(() => got, { timeout: 2_000 }).toEqual([null]); // the first connection
      await owner.query("SELECT pg_notify($1, $2)", [WAKE_CHANNEL, "not-a-space; DROP TABLE x"]);
      await owner.query("SELECT pg_notify($1, $2)", [WAKE_CHANNEL, spaceA.toUpperCase()]);
      await expect.poll(() => got.length, { timeout: 2_000 }).toBe(3);
      expect(got).toEqual([null, null, null]);
      await owner.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE usename = $1 AND query LIKE 'LISTEN %' AND pid <> pg_backend_pid()`,
        [CONTEXT_ROLE],
      );
      await expect.poll(() => got.length, { timeout: 5_000 }).toBe(4);
      expect(got[3]).toBeNull();
      await createThing(spaceB);
      await expect.poll(() => got.at(-1), { timeout: 2_000 }).toBe(spaceB);
    } finally {
      await wakeups.close();
    }
  });
});

describe("ARC-04 on PostgreSQL: the read-only question of the sweep, «is there work in this space?»", () => {
  const store = () => postgresJobStore(databases.for(CONSUMER));
  const ask = (householdId: string) => store().pendingWork!(householdId);
  const none = { events: false, jobs: false };
  const setJob = (sql: string) => owner.query(`UPDATE queue_consumer.jobs SET ${sql}`);

  it("ARC-04@accounts FR 5: jobs — due and queued or with an expired lease are work; future, leased, done and another space's are not", async () => {
    expect(await ask(spaceA)).toEqual(none);
    await databases.for(CONSUMER).inHousehold(spaceA, (q) => enqueueJob(q, light, "k", { note: "a" }));
    expect(await ask(spaceA)).toEqual({ events: false, jobs: true });
    expect(await ask(spaceB)).toEqual(none);
    await setJob(`run_after = now() + interval '1 hour'`);
    expect(await ask(spaceA)).toEqual(none);
    await setJob(`state = 'running', run_after = now(), lease_until = now() + interval '1 hour'`);
    expect(await ask(spaceA)).toEqual(none);
    await setJob(`lease_until = now() - interval '1 second'`);
    expect(await ask(spaceA)).toEqual({ events: false, jobs: true });
    await setJob(`state = 'done', finished_at = now()`);
    expect(await ask(spaceA)).toEqual(none);
    // The question changes nothing.
    expect(await rows("SELECT state, attempts FROM queue_consumer.jobs")).toEqual([
      { state: "done", attempts: 0 },
    ]);
  });

  it("ARC-04@poc FR 2: events — an event not handed over is work in its own space only", async () => {
    await createThing(spaceA);
    const producer = postgresJobStore(databases.for(PRODUCER));
    expect(await producer.pendingWork!(spaceA)).toEqual({ events: true, jobs: false });
    expect(await producer.pendingWork!(spaceB)).toEqual(none);
    const events = await producer.pendingEvents(spaceA, 10);
    await producer.markDispatched(
      spaceA,
      events.map((e) => e.id),
    );
    expect(await producer.pendingWork!(spaceA)).toEqual(none);
  });
});

describe("ARC-04 (security review #2513): the read-only sweep on PostgreSQL", () => {
  const silent = { subscribe: () => () => undefined };

  it("ARC-03 FR 2 / ARC-04@poc: pendingWork filters by the space in its own SQL, not only by the database policy", async () => {
    await createThing(spaceA);
    await databases.for(CONSUMER).inHousehold(spaceA, (q) => enqueueJob(q, light, "k", { note: "a" }));
    // The database owner is outside the household policy: only the filter in the query separates the spaces here.
    const asOwner = (module: string) =>
      postgresJobStore({
        module,
        inHousehold: async (householdId: string, work: (q: unknown) => Promise<unknown>) => {
          await owner.query(`SET search_path = ${module.replaceAll("-", "_")}`);
          try {
            return await work({
              householdId,
              query: (text: string, values?: unknown[]) => owner.query(text, values),
            });
          } finally {
            await owner.query("RESET search_path");
          }
        },
      } as never);
    expect(await asOwner(PRODUCER).pendingWork!(spaceA)).toEqual({ events: true, jobs: false });
    expect(await asOwner(CONSUMER).pendingWork!(spaceA)).toEqual({ events: false, jobs: true });
    expect(await asOwner(PRODUCER).pendingWork!(spaceB)).toEqual({ events: false, jobs: false });
    expect(await asOwner(CONSUMER).pendingWork!(spaceB)).toEqual({ events: false, jobs: false });
  });

  it("ARC-04@poc FR 2, FR 3: two workers fed only by their sweeps deliver every event of two spaces exactly once", async () => {
    const things = new Set<string>();
    for (let i = 0; i < 60; i++) things.add(await createThing(i % 3 ? spaceA : spaceB));
    const two = [1, 2].map(() => worker({ wakeups: silent, sweepMs: 5, pollMs: 5 }));
    for (const w of two) w.start();
    await expect
      .poll(
        async () =>
          (
            await rows<{ n: number }>(
              "SELECT count(*)::int AS n FROM queue_consumer.jobs WHERE state = 'done'",
            )
          )[0]!.n,
        { timeout: 20_000 },
      )
      .toBe(60);
    await Promise.all(two.map((w) => w.stop()));
    const effects = await rows<{ note: string }>("SELECT note FROM queue_consumer.effects");
    expect(effects).toHaveLength(60);
    expect(new Set(effects.map((e) => e.note))).toEqual(things);
    expect(await rows("SELECT DISTINCT state, attempts FROM queue_consumer.jobs")).toEqual([
      { state: "done", attempts: 1 },
    ]);
  });
});
