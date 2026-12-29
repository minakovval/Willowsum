/**
 * The API side of the browser end-to-end tests (NFR-07@PoC; apps/web/e2e). The real API process
 * (`node src/main.ts --role api`, ARC-02) on a throw-away database prepared the way the local environment documents
 * it (apps/api/README.md): `db:bootstrap`, then the migrations, then a login for every module role, then the deploy's load of the template library (IMP-10@PoC FR 3). Synthetic
 * providers only (`WS_PROVIDER_MODE=test`: synthetic CAPTCHA and mail, no network). Passwords are random per run
 * and never printed.
 *
 * The synthetic mail adapter keeps letters in the API process's memory, out of the browser's reach. A test that
 * needs the confirmation letter's link mints it the way the letter would carry it: it replaces the digest of the
 * account's live link with the digest of a token it made (`confirmationLinkFor`). Nothing in the API changes for
 * the tests.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { modulePasswordVariable } from "../src/platform/config/config.ts";
import {
  bootstrapDatabase,
  enableContextLogin,
  enableModuleLogin,
  enableProbeLogin,
} from "../src/platform/db/migrate.ts";
import { FLAGS, REFRESH_MS, type FlagDefinition, type FlagKey } from "../src/modules/feature-flags/index.ts";
import { HOLDER_PID_ENV } from "../../../tools/test-guards/cluster-lock.mjs";
import { JOB_CONNECTIONS } from "../src/platform/db/connection-budget.ts";
import { acquireClusterLock } from "./cluster-lock.ts";
import { createTestDatabase } from "./db.ts";
import { loadImportLibrary } from "../scripts/lib/load-library-step.ts";
import { apiDir, migrateRealModules, realModules } from "./real-modules.ts";

/** ARC-04 (#1191): `WS_WORKER_CONCURRENCY` of the e2e stack's worker only (production default 4). */
export const E2E_WORKER_CONCURRENCY = "8";
/**
 * #1281: the worker's connection budget for those 8 jobs (`JOB_CONNECTIONS` each + the dispatch connection). At the
 * default 16 the jobs of a fresh space waited for each other's slots: 10 s, then a retry after a back-off, and
 * ACC-POC-04 waited minutes for the category of two rows. The stack stays under PostgreSQL's 100 connections.
 */
export const E2E_DB_CONNECTION_BUDGET = String(Number(E2E_WORKER_CONCURRENCY) * JOB_CONNECTIONS + 1);

const flagKeys = (onByDefault: boolean): readonly string[] =>
  Object.entries<FlagDefinition>(FLAGS)
    .filter(([, flag]) => Boolean(flag.onByDefault) === onByDefault)
    .map(([key]) => key);
/** The flags the stack turns on: all but those on by default (`onByDefault`). */
export const E2E_FLAG_KEYS = flagKeys(false);
/**
 * Flags on by default that the stack stores at «test»: off for every space not marked, so the specs keep meeting the
 * old reading engine; `enableFlagForSpacesOf` switches one on for a scenario.
 */
export const E2E_TEST_STAGE_KEYS = flagKeys(true);

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

async function waitFor(url: string, timeoutMs: number, exited: () => string | null): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const failed = exited();
    if (failed !== null) throw new Error(`the API process stopped before it was ready:\n${failed}`);
    try {
      if ((await fetch(url)).status === 200) return;
    } catch {
      // not listening yet
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`${url} was not ready within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

export interface E2eApi {
  /** `http://127.0.0.1:<port>`: the web app's dev or preview server passes `/v1` here (`WS_API_ORIGIN`). */
  readonly origin: string;
  /** Superuser URL of the throw-away database, for test seeding only. */
  readonly databaseUrl: string;
  stop(): Promise<void>;
}

/**
 * A fresh database (on the server of `DATABASE_URL`, a superuser URL) and the API process on a free port, ready.
 * `webOrigin` is the web app's origin: the only one allowed to write (NFR-15 FR 5) and the base of letter links.
 * The module roles belong to the whole cluster and this run sets their passwords, so it holds the cluster lock
 * (one run per cluster, like the integration tests) until `stop()`; under `pnpm db:test run` the lock is already held.
 */
export async function startE2eApi(webOrigin: string, options: E2eOptions = {}): Promise<E2eApi> {
  const release = await acquireClusterLock({
    databaseUrl: process.env["DATABASE_URL"],
    holderPid: process.env[HOLDER_PID_ENV],
  });
  let released = false;
  const releaseLock = async () => {
    if (released) return;
    released = true;
    await release();
  };
  try {
    return await startLocked(webOrigin, releaseLock, options);
  } catch (error) {
    await releaseLock();
    throw error;
  }
}

export interface E2eOptions {
  /**
   * In place of «every flag at all»: the flags stay as a new database has them (all off) and this runs with the role
   * processes' environment before they start (CICD-05@cloud FR 4: the smoke account command and scripts/flags.ts).
   */
  readonly prepare?: (env: Record<string, string>) => Promise<void>;
}

async function startLocked(
  webOrigin: string,
  releaseLock: () => Promise<void>,
  options: E2eOptions,
): Promise<E2eApi> {
  const db = await createTestDatabase();
  const password = randomBytes(24).toString("hex");
  const owner = new pg.Client({ connectionString: db.url });
  await owner.connect();
  try {
    await bootstrapDatabase(owner);
    await migrateRealModules(owner, db.url);
    for (const module of realModules) await enableModuleLogin(owner, module, password);
    await enableContextLogin(owner, password);
    await enableProbeLogin(owner, password);
    // ACC-01: sign-up and sign-in are behind the release flag `identity.sign-in` (stage «all»), off by default.
    // Every other flag too (stage «all»; a flag without a stored state is off), except those on by default, stored at
    // «test» (E2E_TEST_STAGE_KEYS): the browser tests of whole flows (FLW-38,
    // FLW-44) meet the functions as a space does once they are released. The API reads the flags again every 15 s, so
    // they are in the database before it starts.
    for (const key of options.prepare ? [] : E2E_FLAG_KEYS) {
      await owner.query(
        `INSERT INTO feature_flags.flags (key, stage, percent, fully_enabled_at) VALUES ($1, 'all', 100, now())
         ON CONFLICT (key) DO UPDATE SET stage = 'all', percent = 100, fully_enabled_at = now()`,
        [key],
      );
    }
    for (const key of options.prepare ? [] : E2E_TEST_STAGE_KEYS) {
      await owner.query(
        `INSERT INTO feature_flags.flags (key, stage, percent) VALUES ($1, 'test', 0)
         ON CONFLICT (key) DO UPDATE SET stage = 'test', percent = 0, fully_enabled_at = NULL`,
        [key],
      );
    }
  } catch (error) {
    await owner.end();
    await db.drop();
    throw error;
  }
  await owner.end();

  const port = await freePort();
  const filesDir = mkdtempSync(path.join(tmpdir(), "ws-e2e-files-"));
  // The erasure log folder: «clear all data» (ACC-07) is wired only with it.
  const erasureDir = mkdtempSync(path.join(tmpdir(), "ws-e2e-erasure-"));
  const u = new URL(db.url);
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "",
    WS_PORT: String(port),
    WS_DB_HOST: u.hostname,
    WS_DB_PORT: u.port || "5432",
    WS_DB_NAME: u.pathname.slice(1),
    WS_DB_SSL: "false",
    WS_DB_PROBE_PASSWORD: password,
    WS_DB_CONTEXT_PASSWORD: password,
    ...Object.fromEntries(realModules.map((m) => [modulePasswordVariable(m), password])),
    WS_PROVIDER_MODE: "test",
    WS_TELEMETRY: "test",
    WS_TELEMETRY_ENVIRONMENT: "ci",
    WS_ALLOWED_ORIGINS: webOrigin,
    WS_WEB_ORIGIN: webOrigin,
    // The browsers reach the API through `vite preview`'s `/v1` proxy: one hop, as a deployed API behind its proxy
    // (NFR-14 FR 8). Each test sends its own synthetic client address in `X-Forwarded-For` (web e2e/fixtures.ts),
    // so the per-address limits (NFR-14 FR 5: public 60/min) count each test's own requests at their product values
    // instead of every test of both browser projects sharing the proxy's one address (#357, #370: WebKit's last
    // sign-ups refused once Chromium and WebKit together passed 60 public requests in one minute).
    WS_TRUSTED_PROXY_HOPS: "1",
    // The stored originals live in a directory of this run: the worker role reads what the API role stored (the parse
    // of an import file, BUD-21 AC1 e2e).
    WS_FILES_DIR: filesDir,
    WS_ERASURE_LOG_DIR: erasureDir,
  };
  // IMP-10@PoC FR 3, AC10 (#1124, #1125): the deploy loads the template library after the migrations; this stack stands
  // for a deployed app, so it does the same before its processes start (an empty library matches no bank template).
  try {
    await loadImportLibrary(env);
    await options.prepare?.({ ...env, DATABASE_URL: db.url });
  } catch (error) {
    rmSync(filesDir, { recursive: true, force: true });
    rmSync(erasureDir, { recursive: true, force: true });
    await db.drop();
    throw error;
  }
  const child: ChildProcess = spawn(process.execPath, ["src/main.ts", "--role", "api"], {
    cwd: apiDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // ARC-04 (#1191): the shared e2e worker is saturated by earlier specs' leftovers; 8 jobs at once (production keeps 4).
  // The worker role: the job queues of the modules (a file's parse runs there, never in the API process).
  const worker: ChildProcess = spawn(process.execPath, ["src/main.ts", "--role", "worker"], {
    cwd: apiDir,
    env: {
      ...env,
      WS_PORT: String(await freePort()),
      WS_WORKER_CONCURRENCY: E2E_WORKER_CONCURRENCY,
      WS_DB_CONNECTION_BUDGET: E2E_DB_CONNECTION_BUDGET,
    },
    stdio: "ignore",
  });
  let output = "";
  let exit: number | null | undefined;
  child.stdout!.on("data", (d) => (output += d));
  child.stderr!.on("data", (d) => (output += d));
  const exited = new Promise<void>((resolve) =>
    child.on("exit", (code) => {
      exit = code;
      resolve();
    }),
  );
  const origin = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (exit === undefined) {
      child.kill("SIGTERM");
      await exited;
    }
    worker.kill("SIGTERM");
    rmSync(filesDir, { recursive: true, force: true });
    rmSync(erasureDir, { recursive: true, force: true });
    await db.drop();
    await releaseLock();
  };
  try {
    await waitFor(`${origin}/health/ready`, 30_000, () => (exit === undefined ? null : output));
  } catch (error) {
    await stop();
    throw error;
  }
  return { origin, databaseUrl: db.url, stop };
}

async function withOwner<T>(databaseUrl: string, fn: (owner: pg.Client) => Promise<T>): Promise<T> {
  const owner = new pg.Client({ connectionString: databaseUrl });
  await owner.connect();
  try {
    return await fn(owner);
  } finally {
    await owner.end();
  }
}

/**
 * The link of the account's confirmation letter (ACC-01 FR 4): a fresh token in place of the live link's digest, in
 * the letter's own format (`<web origin>/#/verify?token=…`). Fails when the account has no live link.
 */
export async function confirmationLinkFor(
  databaseUrl: string,
  email: string,
  webOrigin: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const digest = createHash("sha256").update(token, "utf8").digest();
  const { rowCount } = await withOwner(databaseUrl, (owner) =>
    owner.query(
      `UPDATE identity.email_confirmations c SET token_digest = $1
         FROM identity.accounts a
        WHERE a.id = c.account_id AND a.email_normalized = lower($2)
          AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > now()`,
      [digest, email],
    ),
  );
  if (rowCount !== 1) throw new Error(`expected one live confirmation link, found ${rowCount}`);
  return `${webOrigin}/#/verify?token=${encodeURIComponent(token)}`;
}

/**
 * Every test signs up from the same client address (the web server's proxy): the sign-up limit of 5 per hour and
 * address and the letter limit (one per 60 s, ACC-01 FR 15) would stop the run, not the behaviour under test. Clears
 * every counter of this test database.
 */
export async function clearSignUpLimits(databaseUrl: string): Promise<void> {
  await withOwner(databaseUrl, (owner) => owner.query(`DELETE FROM identity.throttle_events`));
}

/** The spaces the account belongs to, with its role there (ACC-01 FR 7: the first sign-in creates «Родина <Прізвище>»). */
export async function spacesOf(
  databaseUrl: string,
  email: string,
): Promise<{ readonly name: string; readonly role: string }[]> {
  const { rows } = await withOwner(databaseUrl, (owner) =>
    owner.query<{ name: string; role: string }>(
      `SELECT h.name, s.role
         FROM household.account_spaces s
         JOIN household.households h ON h.household_id = s.space_id
         JOIN identity.accounts a ON a.id = s.account_id
        WHERE a.email_normalized = lower($1)
        ORDER BY h.name`,
      [email],
    ),
  );
  return rows;
}

/**
 * A flag the stack leaves off (E2E_TEST_STAGE_KEYS), on for one scenario's spaces only: the rollout stage «test» and the
 * account's spaces marked as test spaces, so the other specs of the shared stack are not touched. Returns once the
 * API and the worker have had to reload the flags.
 */
export async function enableFlagForSpacesOf(
  databaseUrl: string,
  flag: FlagKey,
  email: string,
): Promise<void> {
  await withOwner(databaseUrl, async (owner) => {
    await owner.query(
      `INSERT INTO feature_flags.flags (key, stage, percent) VALUES ($1, 'test', 0) ON CONFLICT (key) DO NOTHING`,
      [flag],
    );
    const spaces = await owner.query<{ space_id: string }>(
      `SELECT s.space_id FROM household.account_spaces s
         JOIN identity.accounts a ON a.id = s.account_id
        WHERE a.email_normalized = lower($1)`,
      [email],
    );
    if (spaces.rows.length === 0) throw new Error("the account of this email has no space");
    await owner.query(
      `INSERT INTO feature_flags.test_households (household_id) SELECT unnest($1::uuid[])
       ON CONFLICT (household_id) WHERE unmarked_at IS NULL DO NOTHING`,
      [spaces.rows.map((r) => r.space_id)],
    );
  });
  await new Promise((resolve) => setTimeout(resolve, REFRESH_MS + 1_000));
}

/** One statement as the database owner: the seeding of a state the product reaches only with time (a budget that began months ago). */
export async function ownerQuery(
  databaseUrl: string,
  sql: string,
  values: readonly unknown[] = [],
): Promise<readonly Record<string, unknown>[]> {
  return withOwner(databaseUrl, async (owner) => (await owner.query(sql, [...values])).rows);
}
