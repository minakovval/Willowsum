import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { erasureRoleName } from "../src/platform/modules/rules.ts";
import { personWithSpace, rowCount } from "./erasure-helpers.ts";
import { apiDir, realModules, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-12@poc FR 3: the owner's allowlisted script `scripts/erasure.ts` as a process, with the processes' own
 * configuration: request, run, status. Its output holds ids, times and states — never the address.
 */
const run = promisify(execFile);
let db: RealModulesDatabase;
let dir: string;

beforeAll(async () => {
  db = await setupRealModules(2);
  dir = mkdtempSync(path.join(tmpdir(), "ws-erasure-script-"));
});
afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await db?.close();
});

function env(): NodeJS.ProcessEnv {
  const url = new URL(db.url);
  const password = new URL(db.context.connectionString!).password;
  return {
    PATH: process.env["PATH"],
    DATABASE_URL: db.url,
    WS_DB_HOST: url.hostname,
    WS_DB_PORT: url.port || "5432",
    WS_DB_NAME: url.pathname.slice(1),
    WS_DB_SSL: "false",
    WS_DB_PROBE_PASSWORD: password,
    WS_DB_CONTEXT_PASSWORD: password,
    ...Object.fromEntries(
      realModules.map((m) => [`WS_DB_PASSWORD_${m.replaceAll("-", "_").toUpperCase()}`, password]),
    ),
    WS_ERASURE_LOG_DIR: dir,
  };
}

const script = (...args: string[]) =>
  run(process.execPath, [path.join(apiDir, "scripts/erasure.ts"), ...args], { cwd: apiDir, env: env() });

/** `request --email` with the address on stdin (never in argv). */
function requestByEmail(email: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [path.join(apiDir, "scripts/erasure.ts"), "request", "--email"],
      { cwd: apiDir, env: env() },
      (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr })),
    );
    child.stdin!.end(`${email}\n`);
  });
}

describe("NFR-12@poc FR 3: the owner's erasure script", () => {
  it("NFR-12@poc FR 3: request, run and status erase the person's account and space; the address is never printed", async () => {
    const person = await personWithSpace(db, "script");
    const requested = await requestByEmail(person.email);
    expect(requested.stdout).not.toContain(person.email);
    expect(requested.stderr).not.toContain(person.email);
    const { requestId, state, dueAt } = JSON.parse(requested.stdout) as Record<string, string>;
    expect(state).toBe("pending");
    expect(dueAt).toMatch(/^\d{4}-/);
    const done = await script("run", requestId!);
    expect(done.stderr).not.toContain(person.email);
    expect(JSON.parse(done.stdout)).toMatchObject({ requestId, state: "completed" });
    expect(await rowCount(db, person.householdId)).toBe(0);
    const status = JSON.parse((await script("status")).stdout) as { requestId: string; state: string }[];
    expect(status).toEqual([expect.objectContaining({ requestId, state: "completed" })]);
    // The erasure roles can no longer log in.
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1) AND rolcanlogin`,
      [realModules.map(erasureRoleName)],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("NFR-12@poc FR 3: a bad command or a missing log folder is refused before anything runs", async () => {
    await expect(script("drop")).rejects.toMatchObject({ code: 2 });
    await expect(
      run(process.execPath, [path.join(apiDir, "scripts/erasure.ts"), "status"], {
        cwd: apiDir,
        env: { ...env(), WS_ERASURE_LOG_DIR: "" },
      }),
    ).rejects.toMatchObject({ code: 1 });
  });

  it("NFR-16@cloud FR 9: reapply through the script is safe to repeat and prints a count only", async () => {
    const person = await personWithSpace(db, "again");
    const requested = await requestByEmail(person.email);
    const { requestId } = JSON.parse(requested.stdout) as { requestId: string };
    await script("run", requestId);
    const first = await script("reapply");
    const second = await script("reapply");
    // Exactly the count: no address, name or other value of the person.
    expect(JSON.parse(first.stdout)).toEqual({ reapplied: expect.any(Number) });
    expect(second.stdout).toBe(first.stdout);
    expect((JSON.parse(first.stdout) as { reapplied: number }).reapplied).toBeGreaterThan(0);
    expect(first.stderr + second.stderr).not.toContain(person.email);
    expect(await rowCount(db, person.householdId)).toBe(0);
  });

  /** `reapply` must end with exit code 1, print nothing as done and leave no erasure role able to log in. */
  async function refused(environment: NodeJS.ProcessEnv): Promise<string> {
    const failed = (await run(process.execPath, [path.join(apiDir, "scripts/erasure.ts"), "reapply"], {
      cwd: apiDir,
      env: environment,
    }).then(
      () => expect.fail("reapply reported success"),
      (error: unknown) => error,
    )) as { code: number; stdout: string; stderr: string };
    expect(failed.code).toBe(1);
    expect(failed.stdout).toBe("");
    expect(failed.stderr).toContain("reapply NOT completed");
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1) AND rolcanlogin`,
      [realModules.map(erasureRoleName)],
    );
    expect(rows[0]!.n).toBe(0);
    return failed.stderr;
  }

  it("NFR-16@cloud FR 9: a deployed run that cannot read the live log fails closed and says so", async () => {
    const stderr = await refused({
      ...env(),
      // Deployed, without WS_ERASURE_LOG_*: the fail-closed log; no provider is reached (synthetic settings).
      WS_ERASURE_LOG_DIR: undefined,
      WS_TELEMETRY_ENVIRONMENT: "production",
      WS_TELEMETRY: "off",
      WS_PROVIDER_MODE: "live",
      WS_WEB_ORIGIN: "https://example.test",
      WS_SIGNUP_ALLOWLIST: "a@example.test",
      WS_S3_ENDPOINT: "https://s3.example.test",
      WS_S3_REGION: "eu-test-1",
      WS_S3_BUCKET: "synthetic-files",
      WS_S3_ACCESS_KEY_ID: "synthetic-key",
      WS_S3_SECRET_ACCESS_KEY: "synthetic-synthetic-synthetic",
    });
    expect(stderr).toContain("erasure-log");
    expect(stderr).toContain("unavailable");
  });

  it("NFR-16@cloud FR 9: a log that cannot be read, or an unreachable database, fails without echoing data", async () => {
    const broken = mkdtempSync(path.join(tmpdir(), "ws-erasure-broken-"));
    try {
      writeFileSync(path.join(broken, "erasure-log.jsonl"), "canary@example.test\n");
      expect(await refused({ ...env(), WS_ERASURE_LOG_DIR: broken })).not.toContain("canary");
    } finally {
      rmSync(broken, { recursive: true, force: true });
    }
    const url = new URL(db.url);
    url.port = "1";
    expect(await refused({ ...env(), DATABASE_URL: url.toString() })).toContain("ECONNREFUSED");
  });
});
