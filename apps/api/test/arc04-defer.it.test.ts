import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONTEXT_ROLE } from "../src/platform/db/isolation.ts";
import { enableContextLogin, enableModuleLogin, migrate } from "../src/platform/db/migrate.ts";
import { ModuleDatabases } from "../src/platform/db/module-db.ts";
import { moduleRoleName } from "../src/platform/modules/rules.ts";
import {
  DEFER_DELAY_MS,
  JobDeferred,
  MAX_ATTEMPTS,
  RETRY_BASE_MS,
  createWorker,
  defineJobHandler,
  enqueueJob,
  postgresJobStore,
  type Worker,
} from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { urlAs } from "./db.ts";
import { CONSUMER, PRODUCER, light } from "./queue-fixture.ts";
import { createRealModulesDatabase, migrateRealModules } from "./real-modules.ts";

/**
 * ARC-04@poc FR 4 / #1158 on a real PostgreSQL: a job that waits for a precondition (JobDeferred) goes back with a fixed
 * delay and without using an attempt, so it survives more waits than the 8 attempts; past its time bound the deferral is
 * a failure with the backoff and the attempt; a real failure keeps the backoff.
 */
const telemetry = testTelemetryForFile();
const fixtures = fileURLToPath(new URL("./fixtures/db-modules", import.meta.url));
const password = randomBytes(12).toString("hex");
const space = randomUUID();

let db: { url: string; drop: () => Promise<void> };
let owner: pg.Client;
let databases: ModuleDatabases;
const workers: Worker[] = [];

interface JobRow {
  state: string;
  attempts: number;
  last_error: string | null;
  wait_ms: number;
}
async function job(): Promise<JobRow> {
  const { rows } = await owner.query<JobRow>(
    `SELECT state, attempts, last_error, (extract(epoch FROM run_after - now()) * 1000)::int AS wait_ms
       FROM queue_consumer.jobs WHERE household_id = $1`,
    [space],
  );
  return rows[0]!;
}

function start(run: () => Promise<void>, deferDelayMs?: number): Worker {
  const w = createWorker({
    queues: [
      {
        store: postgresJobStore(databases.for(CONSUMER)),
        handlers: [defineJobHandler({ job: light, run })],
      },
    ],
    households: async () => [space],
    ...(deferDelayMs !== undefined ? { deferDelayMs } : {}),
  });
  workers.push(w);
  return w;
}

async function enqueue(): Promise<void> {
  await databases.for(CONSUMER).inHousehold(space, (q) => enqueueJob(q, light, "k", { note: "synthetic" }));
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
    poolSize: 4,
  });
});

beforeEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.stop()));
  await owner.query("DELETE FROM queue_consumer.jobs");
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.stop()));
  await databases?.end();
  await owner?.end();
  await db?.drop();
  void telemetry;
});

describe("ARC-04@poc FR 4 / #1158: deferral on the PostgreSQL queue", () => {
  it("ARC-04@poc FR 4: a deferral waits the fixed delay and gives the attempt back", async () => {
    await enqueue();
    const w = start(async () => {
      throw new JobDeferred();
    });
    await w.tick();
    await w.idle();
    const row = await job();
    expect(row).toMatchObject({ state: "queued", attempts: 0 });
    expect(row.wait_ms).toBeGreaterThan(DEFER_DELAY_MS - 2_000);
    expect(row.wait_ms).toBeLessThanOrEqual(DEFER_DELAY_MS);
  });

  it("ARC-04@poc FR 4: a job deferred more than 8 times is never dead and completes once the precondition holds", async () => {
    await enqueue();
    let runs = 0;
    const w = start(async () => {
      runs += 1;
      if (runs <= MAX_ATTEMPTS + 4) throw new JobDeferred();
    }, 0);
    for (let i = 0; i < MAX_ATTEMPTS + 8; i++) {
      await w.tick();
      await w.idle();
    }
    expect(runs).toBe(MAX_ATTEMPTS + 5);
    expect(await job()).toMatchObject({ state: "done", attempts: 1 });
  });

  it("ARC-04@poc FR 4: past the time bound the deferral fails the job with the backoff and the attempt it used", async () => {
    await enqueue();
    await owner.query(
      `UPDATE queue_consumer.jobs SET created_at = now() - interval '31 minutes' WHERE household_id = $1`,
      [space],
    );
    const w = start(async () => {
      throw new JobDeferred();
    });
    await w.tick();
    await w.idle();
    const row = await job();
    expect(row).toMatchObject({ state: "queued", attempts: 1, last_error: "JobDeferred" });
    expect(row.wait_ms).toBeGreaterThan(RETRY_BASE_MS - 2_000);
    expect(row.wait_ms).toBeLessThanOrEqual(RETRY_BASE_MS);
  });

  it("ARC-04@poc FR 4: past the time bound, after the 8th attempt the job is dead as any failed job", async () => {
    await enqueue();
    await owner.query(
      `UPDATE queue_consumer.jobs SET created_at = now() - interval '31 minutes', attempts = $2
        WHERE household_id = $1`,
      [space, MAX_ATTEMPTS - 1],
    );
    const w = start(async () => {
      throw new JobDeferred();
    });
    await w.tick();
    await w.idle();
    expect(await job()).toMatchObject({ state: "dead", attempts: MAX_ATTEMPTS });
  });

  it("ARC-04@poc FR 4: a real failure still uses the backoff and the attempt", async () => {
    await enqueue();
    const w = start(async () => {
      throw new Error("boom");
    });
    await w.tick();
    await w.idle();
    const row = await job();
    expect(row).toMatchObject({ state: "queued", attempts: 1 });
    expect(row.wait_ms).toBeGreaterThan(RETRY_BASE_MS - 2_000);
  });
});
