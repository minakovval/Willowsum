import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONTEXT_ROLE } from "../src/platform/db/isolation.ts";
import { enableContextLogin, enableModuleLogin, migrate } from "../src/platform/db/migrate.ts";
import { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { moduleRoleName } from "../src/platform/modules/rules.ts";
import {
  MAX_ATTEMPTS,
  createWorker,
  defineJobHandler,
  enqueueJob,
  postgresJobStore,
  requeueDeadJobs,
  type ClaimRequest,
  type Worker,
} from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { urlAs } from "./db.ts";
import {
  CONSUMER,
  PRODUCER,
  behaviour,
  drain,
  importFile,
  queueSetup,
  type Behaviour,
} from "./queue-fixture.ts";
import { createRealModulesDatabase, migrateRealModules } from "./real-modules.ts";

/**
 * ARC-04@accounts FR 5 on a real PostgreSQL: the heavy jobs (an import) of one space have their own limit — in one worker
 * and across worker instances on one module's queue — so one space's imports never take every heavy slot; a crashed
 * worker's import, a failed one and a dead one give the space's place back, and the daily recovery puts the dead one
 * back in the queue. The fixture module `queue-consumer` ships the platform's queue migration verbatim.
 */
const telemetry = testTelemetryForFile();
const fixtures = fileURLToPath(new URL("./fixtures/db-modules", import.meta.url));
const password = randomBytes(12).toString("hex");

let db: { url: string; drop: () => Promise<void> };
let owner: pg.Client;
let databases: ModuleDatabases;
let b: Behaviour;
const workers: Worker[] = [];
const spaceA = randomUUID();
const spaceB = randomUUID();

async function rows<R extends pg.QueryResultRow>(sql: string, values: unknown[] = []): Promise<R[]> {
  return (await owner.query<R>(sql, values)).rows;
}

async function imports(space: string, keys: readonly string[]): Promise<void> {
  await databases.for(CONSUMER).inHousehold(space, async (q) => {
    for (const key of keys) await enqueueJob(q, importFile, key, { note: "synthetic import" });
  });
}

/** The heavy jobs that run now (a live lease), by space — the database's view, whatever worker holds them. */
async function runningBySpace(): Promise<Record<string, number>> {
  const r = await rows<{ household_id: string; n: number }>(
    `SELECT household_id, count(*)::int AS n FROM queue_consumer.jobs
      WHERE heavy AND state = 'running' AND lease_until > now() GROUP BY household_id`,
  );
  return Object.fromEntries(r.map((x) => [x.household_id === spaceA ? "A" : "B", x.n]));
}

const claimRequest = (ownerId: string, leaseMs: number): ClaimRequest => ({
  owner: ownerId,
  names: [importFile.name],
  heavy: true,
  limit: 2,
  leaseMs: () => leaseMs,
  maxAttempts: MAX_ATTEMPTS,
  heavyPerSpace: 1,
});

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
  for (const table of ["queue_consumer.jobs", "queue_consumer.effects"])
    await owner.query(`DELETE FROM ${table}`);
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.stop()));
  await databases?.end();
  await owner?.end();
  await db?.drop();
});

describe("ARC-04@accounts FR 5: a space's heavy jobs have their own limit on the shared queue", () => {
  it("ARC-04@accounts FR 5: two worker instances on one queue run one import of a space at a time; the other space's import runs beside it", async () => {
    let open!: () => void;
    b.hold = new Promise<void>((resolve) => (open = resolve));
    await imports(spaceA, ["a1", "a2", "a3"]);
    await imports(spaceB, ["b1"]);
    const [w1, w2] = [0, 1].map(() => {
      const w = createWorker({
        ...queueSetup(databases, b),
        households: async () => [spaceA, spaceB],
        retryDelayMs: () => 0,
      });
      workers.push(w);
      return w;
    });
    // Each instance alone would take two imports (its heavy limit is 2); together they hold one of each space.
    await Promise.all([w1!.tick(), w2!.tick()]);
    await Promise.all([w1!.tick(), w2!.tick()]);
    expect(await runningBySpace()).toEqual({ A: 1, B: 1 });
    expect(b.running.maxHeavy).toBe(2);
    open();
    await drain(w1!);
    await drain(w2!);
    expect(
      await rows("SELECT state, count(*)::int AS n FROM queue_consumer.jobs GROUP BY state ORDER BY state"),
    ).toEqual([{ state: "done", n: 4 }]);
    expect(await rows("SELECT count(*)::int AS n FROM queue_consumer.effects")).toEqual([{ n: 4 }]);
  });

  it("ARC-04@accounts FR 5: the space's count never sees another space — B's running import leaves A's place free", async () => {
    await imports(spaceA, ["a1"]);
    await imports(spaceB, ["b1", "b2"]);
    const store = postgresJobStore(databases.for(CONSUMER));
    const b1 = await store.claim(spaceB, claimRequest(randomUUID(), 60_000));
    expect(b1.claimed.map((j) => j.key)).toEqual(["b1"]);
    const a1 = await store.claim(spaceA, claimRequest(randomUUID(), 60_000));
    expect(a1.claimed.map((j) => j.key)).toEqual(["a1"]);
    expect((await store.claim(spaceB, claimRequest(randomUUID(), 60_000))).claimed).toEqual([]);
  });

  it("ARC-04@accounts FR 5, worker crash: an import whose worker died holds the space's place only until its lease ends; another instance then takes it over", async () => {
    await imports(spaceA, ["a1"]);
    const store = postgresJobStore(databases.for(CONSUMER));
    const crashed = await store.claim(spaceA, claimRequest(randomUUID(), 300));
    expect(crashed.claimed.map((j) => [j.key, j.attempt])).toEqual([["a1", 1]]);
    await imports(spaceA, ["a2"]); // queued after a1, so a1 is the older one when it is taken over
    // The crashed worker never completes or fails it. While the lease is live the space has no free place.
    const other = randomUUID();
    expect((await store.claim(spaceA, claimRequest(other, 60_000))).claimed).toEqual([]);
    await new Promise((r) => setTimeout(r, 400));
    const taken = await store.claim(spaceA, claimRequest(other, 60_000));
    // The expired import first (its second attempt), and only one: the space's limit holds for the takeover too.
    expect(taken.claimed.map((j) => [j.key, j.attempt])).toEqual([["a1", 2]]);
    await store.complete(taken.claimed[0]!, other, async () => undefined);
    const next = await store.claim(spaceA, claimRequest(other, 60_000));
    expect(next.claimed.map((j) => j.key)).toEqual(["a2"]);
  });

  it("ARC-04@accounts FR 5 with FR 4: a failing import is retried, dead after 8 attempts with an «error» event, frees the space's place, and the daily recovery puts it back", async () => {
    await imports(spaceA, ["doomed"]);
    let fail = true;
    class SyntheticImportError extends Error {}
    const handler = defineJobHandler({
      job: importFile,
      run: async (job, q) => {
        if (fail) throw new SyntheticImportError("synthetic");
        await q.query("INSERT INTO effects (household_id, job_key, note) VALUES ($1, $2, $3)", [
          job.householdId,
          job.key,
          "recovered",
        ]);
      },
    });
    const w = createWorker({
      queues: [{ store: postgresJobStore(databases.for(CONSUMER)), handlers: [handler] }],
      households: async () => [spaceA, spaceB],
      retryDelayMs: () => 0,
    });
    workers.push(w);
    await drain(w);
    expect(await rows("SELECT state, attempts, last_error FROM queue_consumer.jobs")).toEqual([
      { state: "dead", attempts: MAX_ATTEMPTS, last_error: "SyntheticImportError" },
    ]);
    const dead = telemetry.memory.logRecords().filter((r) => r.body === "job.dead_lettered");
    expect(dead.map((r) => [r.severityText, r.attributes["ws.job.name"]])).toEqual([
      ["ERROR", importFile.name],
    ]);
    expect(JSON.stringify(dead)).not.toContain(spaceA);
    expect(w.running).toEqual({ all: 0, heavy: 0 });
    // The dead import holds no place: a new import of the same space runs at once.
    fail = false;
    await imports(spaceA, ["next"]);
    await drain(w);
    expect(await rows("SELECT job_key FROM queue_consumer.effects")).toEqual([{ job_key: "next" }]);
    // The daily recovery (the module's `*.hand-off-recovery` calls requeueDeadJobs) — only the space it names.
    expect(await requeueDeadJobs(databases.for(CONSUMER), spaceB, importFile.name)).toBe(0);
    expect(await requeueDeadJobs(databases.for(CONSUMER), spaceA, importFile.name)).toBe(1);
    await drain(w);
    expect(await rows("SELECT state, attempts FROM queue_consumer.jobs WHERE dedupe_key = 'doomed'")).toEqual(
      [{ state: "done", attempts: 1 }],
    );
  });
});
