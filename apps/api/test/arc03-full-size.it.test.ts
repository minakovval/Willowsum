import { performance } from "node:perf_hooks";
import { FULL_PROFILE, generate, loadModuleGenerators } from "@willowsum/synthetic";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccountsSourceEvents } from "../src/modules/accounts/index.ts";
import { createLedgerIntegrityCheck } from "../src/modules/ledger/index.ts";
import { createTransactionsSourceEvents } from "../src/modules/transactions/index.ts";
import { realModulesDir, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ARC-03@accounts FR 6: the full-size set of one space, from the modules' own generators, loaded into PostgreSQL in
 * bulk (not through the API), and the daily check (ARC-11@accounts FR 23) over it. Synthetic data only.
 */
let db: RealModulesDatabase;
let household = "";
const BATCH = 5000;
const TABLES = [
  "accounts.accounts",
  "accounts.account_owners",
  "accounts.subaccounts",
  "ledger.accounts",
  "ledger.entries",
  "ledger.postings",
  "ledger.daily_balances",
  "ledger.balance_versions",
  "transactions.transactions",
  "transactions.transfers",
];

beforeAll(async () => {
  db = await setupRealModules(2);
  const started = performance.now();
  const tables = (await loadModuleGenerators(realModulesDir)).filter((t) => TABLES.includes(t.table));
  let table = "";
  let rows: object[] = [];
  const flush = async () => {
    if (rows.length === 0) return;
    const columns = Object.keys(rows[0]!)
      .map((c) => `"${c}"`)
      .join(", ");
    await db.owner.query(
      `INSERT INTO ${table} (${columns}) SELECT ${columns} FROM json_populate_recordset(null::${table}, $1)`,
      [JSON.stringify(rows)],
    );
    rows = [];
  };
  await db.owner.query("BEGIN");
  for (const next of generate({ seed: "willowsum", households: 1, tables, counts: FULL_PROFILE })) {
    if (next.table !== table || rows.length === BATCH) await flush();
    table = next.table;
    household = next.household.id;
    rows.push(next.row);
  }
  await flush();
  await db.owner.query("COMMIT");
  await db.owner.query("ANALYZE");
  console.info(`ARC-03 FR 6: full set generated and loaded in ${Math.round(performance.now() - started)} ms`);
}, 300_000);

afterAll(async () => {
  await db?.close();
});

const count = async (sql: string) =>
  (await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0]!.n;

const run = async () => {
  let failed = 0;
  const started = performance.now();
  const findings = await createLedgerIntegrityCheck(
    db.databases.for("ledger"),
    async () => [household],
    () => undefined,
    (n) => {
      failed = n;
    },
    { clock: { now: () => Date.now() + 7_200_000 }, report: () => undefined },
    [
      createAccountsSourceEvents(db.databases.for("accounts")),
      createTransactionsSourceEvents(db.databases.for("transactions")),
    ],
  ).run();
  return { findings, failed, ms: Math.round(performance.now() - started) };
};

describe("ARC-03@accounts FR 6: a space of 10 000 assets and 100 000 transactions", () => {
  it("ARC-03@accounts FR 6: the script's full profile loads with every count, consistent with the journal", async () => {
    expect(await count("accounts.accounts")).toBe(10_000);
    expect(await count("ledger.accounts WHERE type = 'asset'")).toBe(10_000);
    expect(await count("transactions.transactions")).toBe(100_000);
    expect(await count("ledger.entries")).toBe(100_000);
    const clean = await run();
    console.info(`ARC-11 FR 23: daily check of the full set in ${clean.ms} ms`);
    expect(clean.failed).toBe(0);
    expect(Object.entries(clean.findings).filter(([, n]) => n !== 0)).toEqual([]);
  }, 300_000);

  it("ARC-11@accounts FR 23: on the full set with 5 000 reversals the check still finishes and counts them", async () => {
    // Reverse every 20th entry as the module writes a reversal: the postings swapped.
    await db.owner.query("BEGIN");
    await db.owner.query(
      `CREATE TEMP TABLE picked ON COMMIT DROP AS
         SELECT id, gen_random_uuid() AS reversal, source_id FROM ledger.entries
          WHERE (('x' || substr(md5(id::text), 1, 8))::bit(32)::int % 20) = 0 LIMIT 5000`,
    );
    await db.owner.query(
      `INSERT INTO ledger.entries (household_id, id, source_module, source_id, event_type, operation_date,
         rules_version, idempotency_key, reverses_entry_id)
       SELECT e.household_id, p.reversal, e.source_module, e.source_id, 'reversal', e.operation_date,
              e.rules_version, 'reversal-' || e.id, e.id
         FROM ledger.entries e JOIN picked p ON p.id = e.id`,
    );
    await db.owner.query(
      `INSERT INTO ledger.postings (household_id, entry_id, seq, debit_account_id, credit_account_id, amount, currency)
       SELECT o.household_id, p.reversal, o.seq, o.credit_account_id, o.debit_account_id, o.amount, o.currency
         FROM ledger.postings o JOIN picked p ON p.id = o.entry_id`,
    );
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM picked p
         JOIN transactions.transactions t ON coalesce(t.transfer_id, t.id) = p.source_id
        WHERE t.status = 'posted' AND NOT t.hidden AND (t.transfer_id IS NULL OR t.amount < 0)`,
    );
    await db.owner.query("COMMIT");
    await db.owner.query("ANALYZE ledger.entries, ledger.postings");

    const reversed = await run();
    console.info(`ARC-11 FR 23: daily check with reversals in ${reversed.ms} ms`);
    expect(reversed.failed).toBe(0);
    expect(rows[0]!.n).toBeGreaterThan(1000);
    expect(reversed.findings["missing-entry"]).toBe(rows[0]!.n);
    expect(reversed.findings["reversal-mismatch"]).toBe(0);
    expect(reversed.findings["unbalanced-entry"]).toBe(0);
  }, 300_000);
});
