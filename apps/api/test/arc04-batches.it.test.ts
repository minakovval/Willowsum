import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { CONTEXT_ROLE } from "../src/platform/db/isolation.ts";
import { enableContextLogin, enableModuleLogin, migrate } from "../src/platform/db/migrate.ts";
import { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { moduleRoleName } from "../src/platform/modules/rules.ts";
import {
  JobDeferred,
  MAX_ATTEMPTS,
  createWorker,
  defineJob,
  defineJobHandler,
  enqueueJob,
  postgresJobStore,
  type JobHandler,
  type JobStore,
  type Worker,
} from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { urlAs } from "./db.ts";
import { CONSUMER, PRODUCER, drain } from "./queue-fixture.ts";
import { createRealModulesDatabase, migrateRealModules } from "./real-modules.ts";

/**
 * NFR-04@accounts, ARC-04@poc on a real PostgreSQL: light jobs of one kind run in batches. A batch is one transaction;
 * whatever goes wrong in it, attempts, backoff, dead letters and the lease behave as for jobs run one by one.
 */
const telemetry = testTelemetryForFile();
const fixtures = fileURLToPath(new URL("./fixtures/db-modules", import.meta.url));
const password = randomBytes(12).toString("hex");
const space = randomUUID();
const otherSpace = randomUUID();

const batched = defineJob({
  name: "queue-consumer.batched",
  schema: z.object({ note: z.string() }),
  batch: 4,
});

let db: { url: string; drop: () => Promise<void> };
let owner: pg.Client;
let databases: ModuleDatabases;
const workers: Worker[] = [];
/** How many jobs each committed or rolled-back batch held. */
let batches: number[] = [];

type Run = (job: { key: string; householdId: string; signal: AbortSignal }) => Promise<void> | void;

function handler(run: Run = () => undefined, extra: Partial<JobHandler> = {}): JobHandler {
  return {
    ...defineJobHandler({
      job: batched,
      run: async (job, q) => {
        await q.query("INSERT INTO effects (household_id, job_key, note) VALUES ($1, $2, $3)", [
          job.householdId,
          job.key,
          job.payload.note,
        ]);
        await run(job);
      },
    }),
    ...extra,
  };
}

function watched(store: JobStore): JobStore {
  return {
    ...store,
    completeMany: (job, who, limit, work) =>
      store.completeMany!(job, who, limit, (jobs, q) => {
        batches.push(jobs.length);
        return work(jobs, q);
      }),
  };
}

function start(h: JobHandler, spaces: readonly string[] = [space], concurrency = 1): Worker {
  const w = createWorker({
    queues: [{ store: watched(postgresJobStore(databases.for(CONSUMER))), handlers: [h] }],
    households: async () => spaces,
    concurrency,
    retryDelayMs: () => 0,
    deferDelayMs: 0,
  });
  workers.push(w);
  return w;
}

async function add(keys: readonly string[], householdId = space): Promise<void> {
  for (const key of keys)
    await databases.for(CONSUMER).inHousehold(householdId, (q) => enqueueJob(q, batched, key, { note: "n" }));
}

const keys = (n: number, prefix = "k") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

async function states(householdId = space): Promise<Record<string, [string, number]>> {
  const { rows } = await owner.query<{ dedupe_key: string; state: string; attempts: number }>(
    "SELECT dedupe_key, state, attempts FROM queue_consumer.jobs WHERE household_id = $1",
    [householdId],
  );
  return Object.fromEntries(rows.map((r) => [r.dedupe_key, [r.state, r.attempts]]));
}

async function effects(householdId = space): Promise<string[]> {
  const { rows } = await owner.query<{ job_key: string }>(
    "SELECT job_key FROM queue_consumer.effects WHERE household_id = $1 ORDER BY job_key",
    [householdId],
  );
  return rows.map((r) => r.job_key);
}

const all = (names: readonly string[], value: [string, number]) =>
  Object.fromEntries(names.map((n) => [n, value]));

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
    poolSize: 4,
  });
});

beforeEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.stop()));
  await owner.query("DELETE FROM queue_consumer.jobs");
  await owner.query("DELETE FROM queue_consumer.effects");
  batches = [];
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.stop()));
  await databases?.end();
  await owner?.end();
  await db?.drop();
  void telemetry;
});

describe("NFR-04@accounts: light jobs of one kind run in batches (ARC-04@poc queue)", () => {
  it("NFR-04@accounts: queued jobs of one kind are done in batches, each once, in their order", async () => {
    await add(keys(10));
    const order: string[] = [];
    await drain(start(handler((job) => void order.push(job.key))));
    expect(batches).toEqual([4, 4, 2]);
    expect(order).toEqual(keys(10));
    expect(await states()).toEqual(all(keys(10), ["done", 1]));
    expect(await effects()).toEqual(keys(10));
  });

  it("NFR-04@accounts: one poison job — the others are done, it alone goes through its 8 attempts to the dead letters", async () => {
    await add(keys(6));
    let poisoned = 0;
    await drain(
      start(
        handler((job) => {
          if (job.key === "k2") {
            poisoned += 1;
            throw new TypeError("synthetic");
          }
        }),
      ),
    );
    const rest = keys(6).filter((k) => k !== "k2");
    expect(await states()).toEqual({ ...all(rest, ["done", 1]), k2: ["dead", MAX_ATTEMPTS] });
    expect(await effects()).toEqual(rest);
    // The runs inside a rolled-back batch are not attempts.
    expect(poisoned).toBeGreaterThanOrEqual(MAX_ATTEMPTS);
    const { rows } = await owner.query("SELECT last_error FROM queue_consumer.jobs WHERE dedupe_key = 'k2'");
    expect(rows).toEqual([{ last_error: "TypeError" }]);
  });

  it("NFR-04@accounts: a job with no other to batch with runs once for each attempt", async () => {
    await add(["k0"]);
    let runs = 0;
    await drain(
      start(
        handler(() => {
          runs += 1;
          throw new TypeError("synthetic");
        }),
      ),
    );
    expect(runs).toBe(MAX_ATTEMPTS);
  });

  it("NFR-04@accounts: a deferral inside a batch costs no attempt and holds nothing else back", async () => {
    await add(keys(4));
    let deferrals = 2;
    await drain(
      start(
        handler((job) => {
          if (job.key === "k1" && deferrals > 0) {
            deferrals -= 1;
            throw new JobDeferred();
          }
        }),
      ),
    );
    expect(await states()).toEqual(all(keys(4), ["done", 1]));
    expect(await effects()).toEqual(keys(4));
  });

  it("NFR-04@accounts: a job with a payload its schema refuses fails alone", async () => {
    await add(keys(3));
    await owner.query("UPDATE queue_consumer.jobs SET payload = '{}' WHERE dedupe_key = 'k1'");
    await drain(start(handler()));
    expect(await states()).toEqual({ ...all(["k0", "k2"], ["done", 1]), k1: ["dead", MAX_ATTEMPTS] });
  });

  it("NFR-04@accounts: a stop during a batch gives the claimed job back and leaves the others untouched", async () => {
    await add(keys(4));
    let started: () => void = () => undefined;
    const inSecond = new Promise<void>((resolve) => (started = resolve));
    const w = start(
      handler((job) => {
        if (job.key !== "k1") return;
        started();
        return new Promise<void>((_, reject) =>
          job.signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true }),
        );
      }),
    );
    await w.tick();
    await inSecond;
    await w.stop();
    expect(await states()).toEqual(all(keys(4), ["queued", 0]));
    expect(await effects()).toEqual([]);
  });

  it("NFR-04@accounts: a lost lease of the claimed job — the batch does nothing", async () => {
    await add(keys(4));
    const store = postgresJobStore(databases.for(CONSUMER));
    const w = createWorker({
      queues: [
        {
          store: {
            ...store,
            completeMany: async (...args) => {
              await owner.query("UPDATE queue_consumer.jobs SET lease_owner = $1 WHERE dedupe_key = 'k0'", [
                randomUUID(),
              ]);
              return store.completeMany!(...args);
            },
          },
          handlers: [handler()],
        },
      ],
      households: async () => [space],
      concurrency: 1,
    });
    workers.push(w);
    await w.tick();
    await w.idle();
    expect(await effects()).toEqual([]);
    expect(await states()).toEqual({ k0: ["running", 1], ...all(["k1", "k2", "k3"], ["queued", 0]) });
  });

  it("NFR-04@accounts: two workers never run one job twice", async () => {
    await add(keys(40));
    const a = start(handler(), [space], 4);
    const b = start(handler(), [space], 4);
    await Promise.all([drain(a), drain(b)]);
    expect(await effects()).toEqual(keys(40).sort());
    expect(await states()).toEqual(all(keys(40), ["done", 1]));
  });

  it("NFR-04@accounts: a retried job runs alone and no batch takes it", async () => {
    await add(keys(4));
    await owner.query("UPDATE queue_consumer.jobs SET attempts = 1 WHERE dedupe_key = 'k2'");
    await drain(start(handler()));
    expect(batches).toEqual([3]);
    expect(await states()).toEqual({ ...all(["k0", "k1", "k3"], ["done", 1]), k2: ["done", 2] });
  });

  it("NFR-04@accounts: a batch holds only the jobs of its own space", async () => {
    await add(keys(3, "a"));
    await add(keys(3, "b"), otherSpace);
    const seen: [string, string][] = [];
    await drain(
      start(
        handler((job) => void seen.push([job.householdId, job.key])),
        [space, otherSpace],
      ),
    );
    expect(batches).toEqual([3, 3]);
    expect(seen.filter(([h]) => h === space).map(([, k]) => k)).toEqual(keys(3, "a"));
    expect(await effects()).toEqual(keys(3, "a"));
    expect(await effects(otherSpace)).toEqual(keys(3, "b"));
  });

  it("NFR-04@accounts: a refused batch leaves the other jobs queued and runs each alone", async () => {
    await add(keys(3));
    const asked: number[] = [];
    await drain(start(handler(undefined, { batchable: async (jobs) => (asked.push(jobs.length), false) })));
    expect(asked).toEqual([3, 2]);
    expect(await states()).toEqual(all(keys(3), ["done", 1]));
    expect(await effects()).toEqual(keys(3));
  });

  it("ARC-04@poc: a heavy job takes no batch, and a batch is at least 2", () => {
    const schema = z.object({});
    expect(() => defineJob({ name: "queue-consumer.x", schema, heavy: true, batch: 2 })).toThrow(/batch/);
    expect(() => defineJob({ name: "queue-consumer.x", schema, batch: 1 })).toThrow(/batch/);
  });

  it("NFR-04@accounts: many jobs are enqueued in one step — duplicates kept once, the order kept, none for an empty list", async () => {
    const store = postgresJobStore(databases.for(CONSUMER));
    const job = (key: string) => ({
      name: batched.name,
      key,
      payload: { note: key },
      heavy: false,
      traceparent: null,
    });
    await store.enqueueMany!(space, []);
    await store.enqueueMany!(space, [job("a")]);
    await store.enqueueMany!(space, [job("c"), job("a"), job("b"), job("c")]);
    const { rows } = await owner.query<{ dedupe_key: string; state: string }>(
      "SELECT dedupe_key, state FROM queue_consumer.jobs WHERE run_after <= now() ORDER BY run_after, created_at",
    );
    expect(rows.map((r) => r.dedupe_key)).toEqual(["a", "c", "b"]);
    await expect(store.enqueueMany!(space, [job("")])).rejects.toThrow(/key/);
  });
});
