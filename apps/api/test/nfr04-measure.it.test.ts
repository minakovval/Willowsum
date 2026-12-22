import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Report } from "../scripts/lib/perf-report.ts";
import { measure } from "../scripts/lib/perf-run.ts";
import { createTestDatabase, urlAs } from "./db.ts";

/**
 * The measurement over a small set: what the run does and what the report holds. No assertion on wall time — the
 * timing is the report's (docs/ops/api-performance.md), never a CI gate.
 */
describe("NFR-04@accounts: the API speed measurement", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let report: Report;
  const of = (name: string) => report.scenarios.find((s) => s.name === name)!;

  beforeAll(async () => {
    db = await createTestDatabase();
    const accounts = 12;
    const transactions = 300;
    report = await measure({
      databaseUrl: db.url,
      runs: 2,
      warmup: 1,
      label: "test",
      counts: {
        "accounts.accounts": accounts,
        "accounts.account_owners": accounts,
        "accounts.subaccounts": accounts,
        "ledger.accounts": accounts,
        "ledger.entries": transactions,
        "ledger.postings": transactions,
        "transactions.transactions": transactions,
      },
    });
  }, 300_000);
  afterAll(async () => db?.drop());

  it("NFR-04@accounts FR 4: every read and write scenario is answered over HTTP and judged by its threshold", () => {
    expect(report.scenarios.filter((s) => s.errors > 0)).toEqual([]);
    expect(report.scenarios.map((s) => s.kind)).toEqual(
      expect.arrayContaining(["read", "list-page", "write"]),
    );
    expect([
      of("accounts").thresholdMs,
      of("list-page-first").thresholdMs,
      of("transaction-create").thresholdMs,
    ]).toEqual([300, 500, 500]);
  });

  it("NFR-04@accounts FR 4: the report shows the server paging the transactions by 50 and a page's statement count does not grow with its rows", () => {
    for (const name of ["list-page-first", "list-page-middle", "list-page-deep"])
      expect(of(name).items).toBe(50);
    const one = of("list-filter-amount-search");
    expect(one.items).toBeLessThan(5);
    // Per-row reads would add at least one statement for each of the 50 rows.
    expect(Math.abs(of("list-page-first").queries.max - one.queries.max)).toBeLessThan(20);
  });

  it("NFR-04@accounts FR 5 EC1: the report states the environment, its differences from production and the data set, and no personal data or parameter values", () => {
    expect(Object.keys(report.environment)).toEqual(
      expect.arrayContaining(["CPU", "RAM", "PostgreSQL server_version"]),
    );
    expect(report.differencesFromProduction.join(" ")).toContain("Production (infra/)");
    expect(report.dataSet).toMatchObject({ транзакцій: 300, рахунків: 12, валюти: "EUR, UAH, USD" });
    const text = JSON.stringify(report);
    for (const secret of ["example.com", "Synthetic Load", "Синтетичний контрагент 1"])
      expect(text).not.toContain(secret);
    for (const statement of report.scenarios.flatMap((s) => s.slowest))
      expect(statement.sql).not.toContain("'");
  });

  it("NFR-04@accounts FR 5: the measurement refuses a PostgreSQL that an application is connected to", async () => {
    const other = await createTestDatabase();
    const admin = new pg.Client({ connectionString: db.url });
    await admin.connect();
    await admin.query("ALTER ROLE ws_mod_transactions PASSWORD 'synthetic-busy'");
    const app = new pg.Client({ connectionString: urlAs(db.url, "ws_mod_transactions", "synthetic-busy") });
    await app.connect();
    try {
      await expect(measure({ databaseUrl: other.url, runs: 1, warmup: 0, label: "test" })).rejects.toThrow(
        "needs a server of its own",
      );
    } finally {
      await app.end();
      await admin.end();
      await other.drop();
    }
  });

  it("NFR-04@accounts FR 5: the measurement refuses a PostgreSQL that holds an application's database, even with nobody connected", async () => {
    const application = await createTestDatabase({ prefix: "ws_app_" });
    const empty = await createTestDatabase();
    const admin = new pg.Client({ connectionString: application.url });
    await admin.connect();
    const secret = "SELECT rolpassword FROM pg_authid WHERE rolname = 'ws_mod_transactions'";
    try {
      await admin.query("CREATE TABLE public.synthetic_marker (id int)");
      await admin.query("ALTER TABLE public.synthetic_marker OWNER TO ws_mod_transactions");
      const before = (await admin.query(secret)).rows;
      await expect(
        measure({
          databaseUrl: empty.url,
          runs: 1,
          warmup: 0,
          label: "test",
          counts: { "accounts.accounts": 0 },
        }),
      ).rejects.toThrow("needs a server of its own");
      expect((await admin.query(secret)).rows).toEqual(before);
    } finally {
      await admin.end();
      await empty.drop();
      await application.drop();
    }
  }, 120_000);
});
