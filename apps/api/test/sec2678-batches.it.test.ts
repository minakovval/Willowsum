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

/** Security review of PR #2678 (NFR-04, batches of the queue): what a batch may take, the row policy, erasure. */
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

const other = defineJob({ name: "queue-consumer.other", schema: z.object({ note: z.string() }) });

describe("PR #2678 security: what a batch may take", () => {
  it("ARC-04@poc: a batch takes no job of another name, not due, or held by another worker", async () => {
    await add(keys(5));
    const q = databases.for(CONSUMER);
    await q.inHousehold(space, (h) => enqueueJob(h, other, "o", { note: "n" }));
    const foreign = randomUUID();
    await owner.query(
      "UPDATE queue_consumer.jobs SET run_after = now() + interval '1 hour' WHERE dedupe_key = 'k3'",
    );
    await owner.query(
      "UPDATE queue_consumer.jobs SET state = 'running', lease_owner = $1, lease_until = now() + interval '1 hour' WHERE dedupe_key = 'k4'",
      [foreign],
    );
    const w = start(handler());
    await drain(w);
    expect(await effects()).toEqual(["k0", "k1", "k2"]);
    expect(batches).toEqual([3]);
    expect(await states()).toMatchObject({ k3: ["queued", 0], k4: ["running", 0], o: ["queued", 0] });
  });

  it("ARC-03@poc FR 2: inside a batch the row policy hides the other space's jobs and refuses to change them", async () => {
    await add(keys(3, "a"));
    await add(keys(3, "b"), otherSpace);
    const seen: string[][] = [];
    const changed: (number | null)[] = [];
    const h = handler(undefined, {
      runMany: async (_jobs, q) => {
        seen.push(
          (await q.query<{ k: string }>("SELECT dedupe_key AS k FROM jobs ORDER BY 1")).rows.map((r) => r.k),
        );
        changed.push(
          (await q.query("UPDATE jobs SET attempts = 5 WHERE household_id = $1", [otherSpace])).rowCount,
        );
      },
    });
    await drain(start(h));
    expect(seen).toEqual([keys(3, "a")]);
    expect(changed).toEqual([0]);
    expect(await states(otherSpace)).toEqual(all(keys(3, "b"), ["queued", 0]));
  });

  it("NFR-12@poc FR 3: erasure of the queue during a batch does not deadlock with it", async () => {
    // Free places before the queued rows, so the claimed job's new version lies before the others (as after a vacuum).
    await add(keys(6, "junk"));
    await add(keys(4));
    await owner.query("DELETE FROM queue_consumer.jobs WHERE dedupe_key LIKE 'junk%'");
    await owner.query("VACUUM queue_consumer.jobs");
    let erasure: Promise<unknown> | undefined;
    const w = start(
      handler(async (job) => {
        if (job.key !== "k0") return;
        erasure = databases
          .for(CONSUMER)
          .inHousehold(space, (q) => q.query("DELETE FROM jobs WHERE household_id = $1", [space]))
          .then(
            () => "erased",
            (e: { code?: string }) => e.code,
          );
        await new Promise((r) => setTimeout(r, 300));
      }),
    );
    await w.tick();
    await w.idle();
    expect(await erasure).toBe("erased");
    expect(await effects()).toEqual(keys(4));
  });
});
