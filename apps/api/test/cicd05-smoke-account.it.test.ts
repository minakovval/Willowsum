import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runSmoke } from "../src/platform/smoke.ts";
import { startE2eApiInRun } from "./e2e-in-run.ts";
import { ownerQuery, type E2eApi } from "./e2e-support.ts";
import { apiDir } from "./real-modules.ts";

/**
 * CICD-05@cloud FR 4 (#2197): on a new database the smoke test passes after `scripts/smoke-account.ts` made its
 * account and space and `scripts/flags.ts` turned on the three flags it needs, two of them for the test space only.
 */

const EMAIL = "smoke@example.invalid";
const PASSWORD = `synthetic-${randomBytes(12).toString("hex")}`;
const STRANGER = "stranger@example.invalid";

let api: E2eApi;
let env: Record<string, string>;
let databaseUrl = "";
let spaceId = "";
let first: Run;

interface Run {
  readonly code: number | null;
  readonly output: string;
}

function script(name: string, args: readonly string[], extra: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`scripts/${name}`, ...args], {
      cwd: apiDir,
      env: { ...env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });
}

const smokeAccount = (email = EMAIL, password = PASSWORD) =>
  script("smoke-account.ts", [], { WS_SMOKE_EMAIL: email, WS_SMOKE_PASSWORD: password });

/** Every row the command writes, as the database owner: what a repeated or refused run must leave alone. */
async function snapshot(): Promise<unknown> {
  const tables = [
    "identity.accounts",
    "household.households",
    "household.account_spaces",
    "accounts.accounts",
    "accounts.subaccounts",
    "ledger.accounts",
    "audit.entries",
    "audit.platform_entries",
    "feature_flags.flags",
  ];
  const rows: Record<string, unknown> = {};
  for (const table of tables)
    rows[table] = (await ownerQuery(databaseUrl, `SELECT t::text AS row FROM ${table} t ORDER BY 1`)).map(
      (r) => r["row"],
    );
  return rows;
}

beforeAll(async () => {
  api = await startE2eApiInRun("http://localhost:5173", {
    prepare: async ({ DATABASE_URL, ...roleEnv }) => {
      databaseUrl = DATABASE_URL!;
      env = roleEnv;
      first = await smokeAccount();
      spaceId = /test space ([0-9a-f-]{36})/.exec(first.output)?.[1] ?? "";
      const actor = randomUUID();
      for (const args of [
        ["rollout", "identity.sign-in", "all"],
        ["rollout", "accounts.manual", "test"],
        ["rollout", "transactions.manual", "test"],
        ["test-space", spaceId, "on"],
      ]) {
        const run = await script("flags.ts", [...args, "--actor", actor]);
        if (run.code !== 0) throw new Error(`flags.ts ${args.join(" ")}: ${run.output}\n${first.output}`);
      }
    },
  });
}, 120_000);

afterAll(async () => {
  await api?.stop();
});

describe("CICD-05@cloud FR 4: the smoke account on a new database", () => {
  it("CICD-05@cloud FR 4: after the command and the three flags the smoke test passes", async () => {
    expect(first.code, first.output).toBe(0);
    // The new account is in the platform log, once, without its address.
    const entries = await ownerQuery(
      databaseUrl,
      `SELECT e.action, e.changes::text AS changes FROM audit.platform_entries e
         JOIN identity.accounts a ON a.id = e.entity_id
        WHERE e.entity_type = 'identity.account' AND a.release_check`,
    );
    expect(entries.map((e) => e["action"])).toEqual(["create"]);
    expect(String(entries[0]?.["changes"])).not.toContain("example.invalid");
    const steps: string[] = [];
    await runSmoke({
      baseUrl: api.origin,
      email: EMAIL,
      password: PASSWORD,
      log: (line) => steps.push(line),
    });
    expect(steps).toEqual(["smoke: sign-in ok", "smoke: home ok", "smoke: record ok", "smoke: job ok"]);
  }, 60_000);

  it("CICD-05@cloud FR 4: a second run changes nothing, also with the address in another letter case", async () => {
    const before = await snapshot();
    for (const email of [EMAIL, ` ${EMAIL.toUpperCase()} `]) {
      const run = await smokeAccount(email);
      expect(run.code, run.output).toBe(0);
      expect(run.output).toContain(spaceId);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("CICD-05@cloud FR 4: a changed password is refused and the stored one stays", async () => {
    const before = await snapshot();
    const run = await smokeAccount(EMAIL, `${PASSWORD}-changed`);
    expect(run.code).toBe(1);
    expect(run.output).toContain("the smoke account has another password");
    expect(await snapshot()).toEqual(before);
  });

  it("CICD-05@cloud FR 4: an account at the address that the command did not make is refused, nothing written", async () => {
    await ownerQuery(
      databaseUrl,
      `INSERT INTO identity.accounts (email, email_normalized, display_name, password_hash, email_confirmed_at, created_at, updated_at)
       SELECT $1, $1, 'Стороння Людина', password_hash, now(), now(), now() FROM identity.accounts WHERE email_normalized = $2`,
      [STRANGER, EMAIL],
    );
    const before = await snapshot();
    // The same password as the smoke account: only the missing mark refuses it.
    const run = await smokeAccount(STRANGER);
    expect(run.code).toBe(1);
    expect(run.output).toContain("has an account this command did not make");
    expect(await snapshot()).toEqual(before);
  });

  it("CICD-05@cloud FR 4: neither the address nor the password appears in the output, also on a failure", async () => {
    const runs = [
      first,
      await smokeAccount(),
      await smokeAccount(EMAIL, `${PASSWORD}-changed`),
      await smokeAccount(STRANGER),
      await smokeAccount(EMAIL, "qzx7"),
      await script("smoke-account.ts", [], {
        WS_SMOKE_EMAIL: EMAIL,
        WS_SMOKE_PASSWORD: PASSWORD,
        WS_DB_NAME: "no_such_database",
      }),
    ];
    expect(runs.map((r) => r.code)).toEqual([0, 0, 1, 1, 1, 1]);
    expect(runs.at(-1)!.output).toContain("smoke account failed:");
    // The class and SQLSTATE only: PostgreSQL's own message names the database or the role.
    expect(runs.at(-1)!.output).not.toContain("no_such_database");
    for (const run of runs) {
      expect(run.output.toLowerCase()).not.toContain("example.invalid");
      expect(run.output).not.toContain(PASSWORD);
      expect(run.output).not.toContain("qzx7");
    }
  });
});
