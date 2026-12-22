import pg from "pg";
import { HOLDER_PID_ENV, LOCK_DATABASE, LOCK_NAME } from "../../../tools/test-guards/cluster-lock.mjs";
import { LOCK_HOLDER_SQL } from "../scripts/lib/local-dev.ts";
import { startE2eApi, type E2eApi, type E2eOptions } from "./e2e-support.ts";

/**
 * `startE2eApi` for an integration test. The integration run holds the cluster lock already (the integration
 * config's globalSetup in CI, `pnpm db:test run` locally): name its session, or startE2eApi waits for a lock the run
 * releases only after the test. The environment variable is put back once the API is up or has failed.
 */
export async function startE2eApiInRun(webOrigin: string, options?: E2eOptions): Promise<E2eApi> {
  const admin = new pg.Client({ connectionString: process.env["DATABASE_URL"] });
  await admin.connect();
  const holder = await admin
    .query<{ pid: number }>(LOCK_HOLDER_SQL, [LOCK_NAME, LOCK_DATABASE])
    .finally(() => admin.end());
  const before = process.env[HOLDER_PID_ENV];
  process.env[HOLDER_PID_ENV] = String(holder.rows[0]?.pid ?? before ?? "");
  try {
    return await startE2eApi(webOrigin, options);
  } finally {
    if (before === undefined) delete process.env[HOLDER_PID_ENV];
    else process.env[HOLDER_PID_ENV] = before;
  }
}
