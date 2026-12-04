import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLedgerIntegrityCheck, type IntegrityFindings } from "../src/modules/ledger/index.ts";
import { READ_ONLY_OPTIONS, readOnlyModuleDatabase } from "../scripts/lib/ledger-integrity.ts";
import { personWithSpace } from "./erasure-helpers.ts";
import { apiDir, householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * FIN-04@PoC FR 9 on demand (wave-4 row 17, PoC exit condition 5): `scripts/ledger-integrity.ts` — what
 * `pnpm local:integrity` runs on the owner's `ws_dev` — as a process on a synthetic test database. It finds what the
 * daily check finds, prints counts only (no amounts, names, ids or URL), changes nothing, and exits 0 / 1 / 2.
 */
const exec = promisify(execFile);
let db: RealModulesDatabase;
let person: Awaited<ReturnType<typeof personWithSpace>>;

beforeAll(async () => {
  db = await setupRealModules(2);
  person = await personWithSpace(db, "integrity");
});
afterAll(async () => {
  await db?.close();
});

async function script(url = db.url): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await exec(
      process.execPath,
      [path.join(apiDir, "scripts/ledger-integrity.ts")],
      {
        cwd: apiDir,
        env: { PATH: process.env["PATH"], DATABASE_URL: url },
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

/** The numbers the script printed, by kind. */
function printed(stdout: string): IntegrityFindings & { "spaces-not-checked": number } {
  return Object.fromEntries(
    [...stdout.matchAll(/^([a-z-]+): (\d+)(?: entries| accounts)?$/gm)].map((m) => [m[1], Number(m[2])]),
  ) as IntegrityFindings & { "spaces-not-checked": number };
}

/** The daily run through the ledger module's own role over every space (the reference). */
const daily = () =>
  createLedgerIntegrityCheck(
    db.databases.for("ledger"),
    () => householdSpaces(db).spaceIds(),
    () => undefined,
  ).run();

/** A fingerprint of every row of every table of every module schema, and the server's commit counter for the db. */
async function snapshot(): Promise<string> {
  const { rows: tables } = await db.owner.query<{ s: string; t: string }>(
    `SELECT table_schema AS s, table_name AS t FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
      ORDER BY 1, 2`,
  );
  const parts: string[] = [];
  for (const { s, t } of tables) {
    const { rows } = await db.owner.query<{ n: number; h: string | null }>(
      `SELECT count(*)::int AS n, md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM ${pg.escapeIdentifier(s)}.${pg.escapeIdentifier(t)} x`,
    );
    parts.push(`${s}.${t}=${rows[0]!.n}:${rows[0]!.h ?? ""}`);
  }
  return parts.join("\n");
}

/** Writes rows past every key and trigger, as only a restore or a dropped constraint could (as sec123). */
async function damage(rows: (q: (sql: string, values: unknown[]) => Promise<unknown>) => Promise<void>) {
  await db.owner.query("BEGIN");
  try {
    await db.owner.query("SET LOCAL session_replication_role = replica");
    await rows((sql, values) => db.owner.query(sql, values));
    await db.owner.query("COMMIT");
  } catch (error) {
    await db.owner.query("ROLLBACK");
    throw error;
  }
}
const ENTRY = `INSERT INTO ledger.entries (household_id, id, source_module, source_id, event_type, operation_date,
    rules_version, idempotency_key, reverses_entry_id)
  VALUES ($1, $2::uuid, 'transactions', $2::uuid, 'transfer', '2026-06-15'::date, 1, $2::uuid::text, NULL)`;

/** What the output may never carry: the space, the person, the account names, amounts and the connection. */
function expectNoOwnerData(out: string) {
  const url = new URL(db.url);
  for (const secret of [
    person.householdId,
    person.email,
    "Олена Синтетична",
    "Синтетичний кредит",
    "42.17",
    "1250",
    url.password,
    url.username,
    url.pathname.slice(1),
  ].filter((s) => s !== ""))
    expect(out).not.toContain(secret);
  expect(out).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  expect(out).not.toMatch(/\d[.,]\d/);
}

describe("FIN-04@PoC FR 9: the integrity check on demand", () => {
  it("FIN-04@PoC FR 9: a clean journal — exit 0, every count 0, counts only (no amounts, names, ids or URL)", async () => {
    expect(await daily()).toEqual({
      "unbalanced-entry": 0,
      "empty-entry": 0,
      "reversal-mismatch": 0,
      "balance-cache": 0,
    });
    const { code, stdout, stderr } = await script();
    expect(code).toBe(0);
    expect(stdout.trim().split("\n")).toEqual([
      "Ledger integrity check: 1 space(s).",
      "unbalanced-entry: 0 entries",
      "empty-entry: 0 entries",
      "reversal-mismatch: 0 entries",
      "balance-cache: 0 accounts",
      "spaces-not-checked: 0",
      "No violations.",
    ]);
    expectNoOwnerData(stdout + stderr);
  });

  it("FIN-04@PoC FR 9: violations — exit 1 and the same counts as the daily check, still without owner data", async () => {
    const other = await personWithSpace(db, "integrity-2");
    await damage(async (q) => {
      // Two entries without postings (one per space) and one posting on another space's account.
      await q(ENTRY, [person.householdId, randomUUID()]);
      await q(ENTRY, [other.householdId, randomUUID()]);
      const e = randomUUID();
      await q(ENTRY, [person.householdId, e]);
      const eurAccount = async (householdId: string) =>
        (
          await db.owner.query<{ id: string }>(
            `SELECT id FROM ledger.accounts WHERE household_id = $1 AND currency = 'EUR' ORDER BY id LIMIT 1`,
            [householdId],
          )
        ).rows[0]!.id;
      await q(`INSERT INTO ledger.postings VALUES ($1, $2, 1, $3, $4, '5', 'EUR')`, [
        person.householdId,
        e,
        await eurAccount(other.householdId),
        await eurAccount(person.householdId),
      ]);
    });
    const expected = await daily();
    expect(expected["empty-entry"]).toBe(2);
    expect(expected["unbalanced-entry"]).toBe(1);
    const { code, stdout, stderr } = await script();
    expect(code).toBe(1);
    expect(printed(stdout)).toEqual({ ...expected, "spaces-not-checked": 0 });
    expect(stdout).toContain("Ledger integrity check: 2 space(s).");
    expectNoOwnerData(stdout + stderr);
    expect(stdout).not.toContain(other.householdId);
  });

  it("FIN-04@PoC FR 9: the run is read-only — every row of every table is the same after it, the alert claims too", async () => {
    const before = await snapshot();
    const { code } = await script();
    expect(code).toBe(1);
    expect(await snapshot()).toBe(before);
  });

  it("FIN-04@PoC FR 9: its session cannot write — PostgreSQL refuses a write in its transactions (25006)", async () => {
    const client = new pg.Client({ connectionString: db.url, options: READ_ONLY_OPTIONS });
    await client.connect();
    try {
      const ledger = readOnlyModuleDatabase(client, "ledger");
      await expect(
        ledger.inHousehold(person.householdId, (q) =>
          q.query(ENTRY.replace("ledger.entries", "entries"), [person.householdId, randomUUID()]),
        ),
      ).rejects.toMatchObject({ code: "25006" });
      // Even a statement outside its transactions: the session default is read-only.
      await expect(client.query(`CREATE TABLE ledger.should_not_exist (x int)`)).rejects.toMatchObject({
        code: "25006",
      });
    } finally {
      await client.end();
    }
  });

  it("FIN-04@PoC FR 9: a database that does not exist — exit 2, a fixed message, no URL or password", async () => {
    const url = new URL(db.url);
    url.pathname = "/ws_t_missing_00000000";
    const { code, stdout, stderr } = await script(url.toString());
    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/does not exist yet/);
    expect(stderr).not.toContain("ws_t_missing");
    if (url.password) expect(stderr).not.toContain(url.password);
  });

  it("FIN-04@PoC FR 9: a server not on this machine is refused with exit 2 before any connection", async () => {
    const url = new URL(db.url);
    url.hostname = "db.example.test";
    const { code, stderr } = await script(url.toString());
    expect(code).toBe(2);
    expect(stderr).toMatch(/must point at a PostgreSQL on this machine/);
    expect(stderr).not.toContain("db.example.test");
  });

  it("FIN-04@PoC FR 9: a URL the driver cannot use (a missing certificate file) — exit 2, a fixed message, no stack", async () => {
    const url = new URL(db.url);
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.set("sslrootcert", "/nonexistent/root.crt");
    const { code, stdout, stderr } = await script(url.toString());
    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr.trim()).toBe("ledger-integrity: The integrity check failed (Error).");
  });
});
