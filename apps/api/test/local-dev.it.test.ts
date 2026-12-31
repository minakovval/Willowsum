// #363 (follow-up of PR #351), acceptance: `pnpm local:dev` (scripts/local-dev.ts) on a real PostgreSQL starts
// beside a foreign server on 127.0.0.1:8082 (the Colima/Lima port forward of the owner's Mac), stops every child
// when its window closes (SIGHUP) or the script is killed, and stops the leftovers of an earlier run on the next
// start. It runs on its own throwaway database, directory and web port (localDevSettings), never on ws_dev.
import { BRAND_NAME } from "@willowsum/domain-kernel";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOLDER_PID_ENV, LOCK_DATABASE, LOCK_NAME } from "../../../tools/test-guards/cluster-lock.mjs";
import {
  LOCK_HOLDER_SQL,
  RAISE_ENGINE_SQL,
  PARENT_ENTRY,
  ephemeralPort,
  isPortFree,
  lockHolderMessage,
  parsePidsFile,
  releaseFlagKeys,
  requiredOperationalFlagKeys,
  type PidEntry,
} from "../scripts/lib/local-dev.ts";
import { FLAGS } from "../src/modules/feature-flags/index.ts";
import { readTemplateSources } from "../scripts/lib/import-library.ts";

const apiDir = fileURLToPath(new URL("..", import.meta.url));
const adminUrl = process.env["DATABASE_URL"]!;
const database = `ws_t_ld_${randomBytes(4).toString("hex")}`;
const stateDir = mkdtempSync(path.join(os.tmpdir(), "ws-local-dev-"));
const pidsFile = path.join(stateDir, "pids.json");

/** As the superuser, in the server's own database or in `db` (the run's one). */
async function query<T extends pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
  db?: string,
): Promise<T[]> {
  const url = new URL(adminUrl);
  if (db) url.pathname = `/${db}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  try {
    return (await c.query<T>(sql, params)).rows;
  } finally {
    await c.end();
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function allGone(pids: readonly number[], ms: number): Promise<number[]> {
  for (let waited = 0; waited < ms; waited += 200) {
    if (!pids.some(alive)) return [];
    await new Promise((r) => setTimeout(r, 200));
  }
  return pids.filter(alive);
}

let webPort = 0;
let holderPid = "";
let foreign: Server | undefined;
const started: ChildProcess[] = [];

interface Run {
  readonly child: ChildProcess;
  readonly output: () => string;
}

/** Starts the script and resolves once it prints «Willowsum is running» (rejects with its output otherwise). */
async function startRun(): Promise<Run> {
  const child = spawn(process.execPath, ["scripts/local-dev.ts"], {
    cwd: apiDir,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      DATABASE_URL: adminUrl,
      WS_LOCAL_DEV_DATABASE: database,
      WS_LOCAL_DEV_STATE_DIR: stateDir,
      WS_LOCAL_DEV_WEB_PORT: String(webPort),
      // BUD-14: a test run downloads nothing.
      WS_PLACES_DOWNLOAD: "off",
      // NFR-01@poc FR 2: the run's own installation key file, never the person's one in ~/.config.
      WS_LOCAL_DEV_KMS_KEY_FILE: path.join(stateDir, "kms", "local-kms-key.json"),
      // This test file already holds the cluster lock (its integration run): the script must not wait for itself.
      [HOLDER_PID_ENV]: holderPid,
    },
  });
  started.push(child);
  let out = "";
  child.stdout!.on("data", (d: Buffer) => (out += d.toString()));
  child.stderr!.on("data", (d: Buffer) => (out += d.toString()));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`not running within 150 s:\n${out}`)), 150_000);
    child.stdout!.on("data", () => {
      if (out.includes(`${BRAND_NAME} is running`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`exited (${code}) before it was running:\n${out}`));
    });
  });
  return { child, output: () => out };
}

function children(): PidEntry[] {
  return parsePidsFile(readFileSync(pidsFile, "utf8")).filter((e) => e.name !== PARENT_ENTRY);
}

beforeAll(async () => {
  for (;;) {
    webPort = await ephemeralPort();
    if (webPort !== 8082 && (await isPortFree(webPort))) break;
  }
  // The lock session of this integration run (`pnpm db:test run`, or the globalSetup of the integration config).
  const holder = await query<{ pid: number; application_name: string }>(LOCK_HOLDER_SQL, [
    LOCK_NAME,
    LOCK_DATABASE,
  ]);
  holderPid = process.env[HOLDER_PID_ENV] ?? String(holder[0]?.pid ?? "");
  // A program listening only on 127.0.0.1:8082 (an ssh port forward on the owner's Mac). Busy already: just as good.
  const server = createServer();
  foreign = await new Promise<Server | undefined>((resolve) => {
    server.once("error", () => resolve(undefined));
    server.listen({ host: "127.0.0.1", port: 8082, exclusive: true }, () => resolve(server));
  });
}, 30_000);

afterAll(async () => {
  for (const c of started) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  await new Promise((r) => setTimeout(r, 1_000));
  if (existsSync(pidsFile))
    for (const e of children()) {
      try {
        process.kill(-e.pid, "SIGKILL");
      } catch {
        // gone
      }
    }
  if (foreign) await new Promise((r) => foreign!.close(r));
  await query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  rmSync(stateDir, { recursive: true, force: true });
}, 60_000);

describe("#363: pnpm local:dev on a machine where other programs hold ports", () => {
  it("the cluster lock holder is found and named (this integration run: tests)", async () => {
    const rows = await query<{ pid: number; application_name: string }>(LOCK_HOLDER_SQL, [
      LOCK_NAME,
      LOCK_DATABASE,
    ]);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.pid)).toBe(holderPid);
    expect(lockHolderMessage({ pid: rows[0]!.pid, applicationName: rows[0]!.application_name })).toMatch(
      /йдуть інтеграційні тести/,
    );
  });

  let first: Run;
  /** The confirmed account of the upload case: its first sign-in made a space. */
  let owner = "";
  async function prompt(run: Run, line: string, until: RegExp): Promise<string> {
    const before = run.output().length;
    run.child.stdin!.write(`${line}\n`);
    for (let waited = 0; waited < 60_000; waited += 100) {
      const said = run.output().slice(before);
      if (until.test(said)) return said;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`no answer to «${line}»:\n${run.output().slice(before)}`);
  }
  it("acceptance: a foreign server on 127.0.0.1:8082 and local:dev still starts; roles listen only on 127.0.0.1", async () => {
    expect(await isPortFree(8082)).toBe(false);
    first = await startRun();
    const roles = children().filter((e) => e.name !== "web");
    expect(roles.map((e) => e.name)).toEqual(["api", "worker", "scheduler"]);
    const response = await fetch(`http://localhost:${webPort}/v1/meta`);
    expect(response.status).toBe(200);
    // Each role's real port is in its log line «started»; none is 8082 and none answers on another address.
    for (const role of ["api", "worker", "scheduler"]) {
      const log = readFileSync(path.join(stateDir, `${role}.log`), "utf8");
      const port = Number(/"event":"started".*?"port":(\d+)/.exec(log)?.[1]);
      expect(port).toBeGreaterThan(0);
      expect(port).not.toBe(8082);
      expect((await fetch(`http://127.0.0.1:${port}/health/ready`)).status).toBe(200);
    }
  }, 180_000);

  it("bug of 2026-11-20: an uploaded file is parsed by the worker (one storage for every role) and GET /v1/space answers", async () => {
    const web = `http://localhost:${webPort}`;
    const cookies = new Map<string, string>();
    const send = async (method: string, url: string, body?: unknown, form?: FormData) => {
      const response = await fetch(`${web}${url}`, {
        method,
        headers: {
          origin: web,
          cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(form ? { body: form } : body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      for (const c of response.headers.getSetCookie()) {
        const [pair] = c.split(";");
        const at = pair!.indexOf("=");
        cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
      }
      return {
        status: response.status,
        json: (await response.json().catch(() => null)) as Record<string, unknown>,
      };
    };
    const email = `synthetic.${randomBytes(4).toString("hex")}@example.com`;
    const password = `Synthetic-${randomBytes(8).toString("hex")}!`;
    const signUp = await send("POST", "/v1/registrations", {
      name: "Синтетичний Тест",
      email,
      password,
      captchaToken: "synthetic-captcha-pass",
    });
    expect(signUp.status).toBe(200);
    // The prompt prints the confirmation link of the email typed there.
    const before = first.output().length;
    first.child.stdin!.write(`${email}\n`);
    let token: string | undefined;
    for (let waited = 0; !token && waited < 10_000; waited += 100) {
      token = /#\/verify\?token=([\w%-]+)/.exec(first.output().slice(before))?.[1];
      if (!token) await new Promise((r) => setTimeout(r, 100));
    }
    expect(token).toBeDefined();
    expect(
      (await send("POST", "/v1/email-confirmations", { token: decodeURIComponent(token!) })).status,
    ).toBe(200);
    expect((await send("POST", "/v1/sessions", { email, password })).status).toBe(200);
    // household.space-settings requires the operational household.core: on, so «Новий бюджет» reads the space.
    let space = await send("GET", "/v1/space");
    // The API reloads the flag state at most every 15 s.
    for (let waited = 0; space.status !== 200 && waited < 20_000; waited += 500) {
      await new Promise((r) => setTimeout(r, 500));
      space = await send("GET", "/v1/space");
    }
    expect(space.status).toBe(200);
    owner = email;
    // IMP-01: the API stores the original, the worker parses it — never FILE_MISSING.
    const batch = await send("POST", "/v1/import/batches", {});
    expect(batch.status).toBe(201);
    const id = batch.json["id"] as string;
    const form = new FormData();
    const csv =
      "date,amount,description\n2026-11-01,-12.50,Synthetic Shop\n2026-11-02,-3.20,Synthetic Cafe\n";
    form.append("file", new Blob([csv], { type: "text/csv" }), "synthetic.csv");
    expect((await send("POST", `/v1/import/batches/${id}/files`, undefined, form)).status).toBe(201);
    expect((await send("POST", `/v1/import/batches/${id}/parse`, {})).status).toBe(200);
    let progress = await send("GET", `/v1/import/batches/${id}/parse`);
    for (let waited = 0; waited < 30_000; waited += 500) {
      if ((progress.json["progress"] as { pending: number }).pending === 0) break;
      await new Promise((r) => setTimeout(r, 500));
      progress = await send("GET", `/v1/import/batches/${id}/parse`);
    }
    const files = progress.json["files"] as { state: string; refusal: { code: string } | null }[];
    expect(files.map((f) => [f.state, f.refusal?.code ?? null])).toEqual([["parsed", null]]);
  }, 120_000);

  it("IMP-10@poc AC10 (#1124, #1125): local:dev loads the template library as the deploy does — every template file is in it, the Raiffeisen and Revolut ones published", async () => {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    const c = new pg.Client({ connectionString: url.toString() });
    await c.connect();
    try {
      const { rows } = await c.query<{ key: string; state: string }>(
        "SELECT key, state FROM import_recipes.library_templates ORDER BY key",
      );
      const keys = readTemplateSources().map((t) => (JSON.parse(t.text) as { key: string }).key);
      expect(rows.map((r) => r.key)).toEqual([...keys].sort());
      for (const key of ["raiffeisen-ua.account.csv", "revolut.account.csv"])
        expect(rows.find((r) => r.key === key)?.state, key).toBe("published");
    } finally {
      await c.end();
    }
    // The loader's summary line is in the script's output (keys and counts only, never a file's content).
    expect(first.output()).toMatch(/library: \d+ created, 0 replaced, 0 unchanged/);
  });

  let second: Run;
  it("a second start stops the leftovers of the first (same pid, start time and command line) and runs", async () => {
    const old = parsePidsFile(readFileSync(pidsFile, "utf8")).map((e) => e.pid);
    const before = (await query<{ now: Date }>("SELECT now()"))[0]!.now;
    // ENG-08@engine FR 16: the first start stored no state for the engine flag (on by default); leave what the
    // earlier `engine on` command left.
    const stored = "SELECT stage FROM feature_flags.flags WHERE key = 'import.reading-engine'";
    expect(await query(stored, [], database)).toEqual([]);
    await query(
      "INSERT INTO feature_flags.flags (key, stage, percent) VALUES ('import.reading-engine', 'test', 0)",
      [],
      database,
    );
    second = await startRun();
    // The flag upsert on a second start moves changed_at (#363); every release flag is stored, including `data.bulk_actions`.
    expect(second.output()).not.toMatch(/Flag \S+ is not turned on/);
    // IMP-10@poc AC7: the library loaded again on the next start creates no version.
    expect(second.output()).toMatch(/library: 0 created, 0 replaced, [1-9]\d* unchanged/);
    const dbUrl = new URL(adminUrl);
    dbUrl.pathname = `/${database}`;
    const flagDb = new pg.Client({ connectionString: dbUrl.toString() });
    await flagDb.connect();
    const flags = (
      await flagDb.query<{ key: string; changed_at: Date }>("SELECT key, changed_at FROM feature_flags.flags")
    ).rows;
    await flagDb.end();
    expect(flags.length).toBeGreaterThan(0);
    // ENG-08@engine FR 16: the state the earlier `engine on` command left («test») is raised to «all» at this start.
    expect(
      await query("SELECT stage FROM feature_flags.flags WHERE key = 'import.reading-engine'", [], database),
    ).toEqual([{ stage: "all" }]);
    const release = new Set(releaseFlagKeys(FLAGS));
    for (const f of flags.filter((f) => release.has(f.key)))
      expect(f.changed_at.getTime(), f.key).toBeGreaterThanOrEqual(before.getTime());
    // The operational flags the release flags require are on and keep the state of the first start.
    for (const key of requiredOperationalFlagKeys(FLAGS)) expect(flags.map((f) => f.key)).toContain(key);
    expect(second.output()).toMatch(/Зупиняю те, що лишилося від попереднього `pnpm local:dev`/);
    expect(await allGone(old, 5_000)).toEqual([]);
    expect(first.child.exitCode ?? first.child.signalCode).not.toBeNull();
  }, 180_000);

  it("ENG-08@engine FR 16: `engine on` and `engine off` at the prompt switch every space through FlagAdmin", async () => {
    expect(await prompt(second, "engine", /engine off\./)).toContain(`(${owner}): новий рушій увімкнений`);
    expect(await prompt(second, `engine off ${owner}`, /Нічого не змінено/)).toContain("без email");
    expect(await prompt(second, "engine off", /15 секунд/)).toContain("знову старий рушій");
    expect(await prompt(second, "engine on", /15 секунд/)).toContain("новий рушій увімкнений");
    // Left off for the next start: a stored «off» survives it.
    expect(await prompt(second, "engine off", /15 секунд/)).toContain("знову старий рушій");
  }, 180_000);

  it("ENG-08@engine FR 16: the start-up raise takes «share» to «all» too and keeps «off»", async () => {
    const stored = async () =>
      (
        await query<{ stage: string; percent: number }>(
          "SELECT stage, percent FROM feature_flags.flags WHERE key = 'import.reading-engine'",
          [],
          database,
        )
      )[0];
    const set = (stage: string, percent: number) =>
      query(
        "UPDATE feature_flags.flags SET stage = $1, percent = $2, fully_enabled_at = NULL WHERE key = 'import.reading-engine'",
        [stage, percent],
        database,
      );
    await set("share", 30);
    await query(RAISE_ENGINE_SQL, [], database);
    expect(await stored()).toEqual({ stage: "all", percent: 100 });
    await set("off", 0);
    await query(RAISE_ENGINE_SQL, [], database);
    expect(await stored()).toEqual({ stage: "off", percent: 0 });
  });

  it("acceptance: after SIGHUP to the script (its window closed) no child remains", async () => {
    const pids = children().map((e) => e.pid);
    expect(pids).toHaveLength(4);
    const exited = new Promise((resolve) => second.child.once("exit", resolve));
    second.child.kill("SIGHUP");
    await exited;
    expect(await allGone(pids, 5_000)).toEqual([]);
    expect(existsSync(pidsFile)).toBe(false);
  }, 60_000);

  it("the script killed outright (SIGKILL, no handler runs): every child stops by itself", async () => {
    const run = await startRun();
    // ENG-08@engine FR 16: the switch made before the restart is still in force.
    expect(await prompt(run, "engine", /engine off\./)).toContain(`(${owner}): новий рушій вимкнений`);
    const pids = children().map((e) => e.pid);
    run.child.kill("SIGKILL");
    expect(await allGone(pids, 30_000)).toEqual([]);
  }, 240_000);
});

describe("NFR-01@poc FR 2: pnpm local:dev --rotate-data-keys — the data-key rotation with the app stopped", () => {
  it("NFR-01@poc FR 2: prepares the database, prints the rotation's counts and exits without starting any process", async () => {
    const child = spawn(process.execPath, ["scripts/local-dev.ts", "--rotate-data-keys", "--dry-run"], {
      cwd: apiDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env["PATH"] ?? "",
        HOME: process.env["HOME"] ?? "",
        DATABASE_URL: adminUrl,
        WS_LOCAL_DEV_DATABASE: database,
        WS_LOCAL_DEV_STATE_DIR: stateDir,
        WS_LOCAL_DEV_WEB_PORT: String(webPort),
        WS_LOCAL_DEV_KMS_KEY_FILE: path.join(stateDir, "kms", "local-kms-key.json"),
        [HOLDER_PID_ENV]: holderPid,
      },
    });
    started.push(child);
    let out = "";
    child.stdout!.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr!.on("data", (d: Buffer) => (out += d.toString()));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    expect(code, out).toBe(0);
    expect(out).toMatch(/Dry run: \d+ space\(s\) to get a new data key/);
    expect(out).not.toContain(`${BRAND_NAME} is running`);
    // No role process of this run is left: the pids file is gone or holds none of ours.
    if (existsSync(pidsFile)) expect(children()).toEqual([]);
  }, 180_000);
});
