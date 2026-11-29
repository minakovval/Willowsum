import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyHouseholdIsolation } from "../src/platform/db/isolation.ts";
import { migrate } from "../src/platform/db/migrate.ts";
import { schemaProblems, type SchemaExemptions } from "../src/platform/db/schema-rules.ts";
import { createTestDatabase } from "./db.ts";
import { createRealModulesDatabase, migrateRealModules, realModules } from "./real-modules.ts";

const fixtures = fileURLToPath(new URL("./fixtures/db-modules", import.meta.url));
const none: SchemaExemptions = { tables: {} };

let db: { url: string; drop: () => Promise<void> };
let owner: pg.Client;
/** A second database for the violations fixture: some of its problems are database-wide. */
let vdb: { url: string; drop: () => Promise<void> };
let vowner: pg.Client;

beforeAll(async () => {
  db = await createRealModulesDatabase(); // a copy of the run's template: the migrations are not what this suite tests
  owner = new pg.Client({ connectionString: db.url });
  await owner.connect();
  await migrateRealModules(owner, db.url);
  await migrate(owner, { modules: ["homes"], modulesDir: fixtures });
  vdb = await createTestDatabase();
  vowner = new pg.Client({ connectionString: vdb.url });
  await vowner.connect();
  await migrate(vowner, { modules: ["homes"], modulesDir: fixtures });
  // The household fixture lacks its region and key reference: the check after the migrations stops the run. It
  // goes to the second database: the first one has the real household module (ACC-01 part c).
  await expect(migrate(vowner, { modules: ["household"], modulesDir: fixtures })).rejects.toThrow(
    /household\.households: needs data_region/,
  );
  // The violations fixture breaks every rule, so the guard and the post-migration check would refuse it as a
  // migration. It is applied by hand as the superuser instead (the guard does not act for it), its objects
  // handed to the module's owner role, and its customer tables isolated as the runner would.
  await migrate(vowner, { modules: ["violations"], modulesDir: `${fixtures}/__none__` });
  await vowner.query("SET search_path = violations");
  await vowner.query(readFileSync(`${fixtures}/violations/adapters/db/migrations/0001_bad.sql`, "utf8"));
  await vowner.query("RESET search_path");
  await vowner.query(`
    DO $$ DECLARE o record;
    BEGIN
      FOR o IN SELECT c.relname, c.relkind FROM pg_class c
                WHERE c.relnamespace = 'violations'::regnamespace AND c.relkind IN ('r', 'v', 'm') LOOP
        EXECUTE format('ALTER %s violations.%I OWNER TO ws_own_violations',
          CASE o.relkind WHEN 'r' THEN 'TABLE' WHEN 'v' THEN 'VIEW' ELSE 'MATERIALIZED VIEW' END, o.relname);
      END LOOP;
      ALTER FUNCTION violations.elevated() OWNER TO ws_own_violations;
    END $$`);
  await applyHouseholdIsolation(vowner, "violations");
});

afterAll(async () => {
  await owner?.end();
  await db?.drop();
  await vowner?.end();
  await vdb?.drop();
});

describe("ARC-03 criterion «таблиця з даними клієнтів без політики рядків — 0»: CI schema check", () => {
  it("the real modules pass the check (the same check runs in CI: pnpm check:schema)", async () => {
    const exemptions = JSON.parse(
      readFileSync(new URL("../schema-exemptions.json", import.meta.url), "utf8"),
    ) as SchemaExemptions;
    expect(await schemaProblems(owner, realModules, exemptions)).toEqual([]);
  });

  it("the migration runner enables and forces row security with the household policy on a new customer table", async () => {
    expect(await schemaProblems(owner, ["homes"], none)).toEqual([]);
    const { rows } = await owner.query(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'homes.records'::regclass",
    );
    expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  });

  it.each([
    [
      "row security disabled",
      "ALTER TABLE homes.records DISABLE ROW LEVEL SECURITY",
      /without row-level security/,
    ],
    [
      "row security not forced",
      "ALTER TABLE homes.records NO FORCE ROW LEVEL SECURITY",
      /without row-level security/,
    ],
    [
      "policy dropped",
      "DROP POLICY household_isolation ON homes.records",
      /without the household_isolation policy/,
    ],
    [
      "another permissive policy",
      "CREATE POLICY open ON homes.records USING (true)",
      /policy open: only the household_isolation policy is allowed/,
    ],
    [
      "policy changed",
      "ALTER POLICY household_isolation ON homes.records USING (true)",
      /without the household_isolation policy/,
    ],
  ])("a customer table whose isolation was weakened fails the check (%s)", async (_, sql, problem) => {
    await owner.query("BEGIN");
    try {
      await owner.query(sql);
      expect((await schemaProblems(owner, ["homes"], none)).join("\n")).toMatch(problem);
    } finally {
      await owner.query("ROLLBACK");
    }
    expect(await schemaProblems(owner, ["homes"], none)).toEqual([]);
  });

  it("a restrictive policy is refused too: its expression sees rows of every household", async () => {
    await owner.query("BEGIN");
    try {
      await owner.query(
        "CREATE POLICY only_recent ON homes.records AS RESTRICTIVE USING (at > now() - interval '1 year')",
      );
      expect(await schemaProblems(owner, ["homes"], none)).toEqual([
        "homes.records: policy only_recent: only the household_isolation policy is allowed",
      ]);
    } finally {
      await owner.query("ROLLBACK");
    }
  });

  it("reports every broken rule: household column, exemptions, amounts, time, region, policy bypasses", async () => {
    const problems = await schemaProblems(vowner, ["violations"], {
      tables: {
        "violations.exempted": "Reference data without customer data (test)",
        "violations.gone": "Old",
      },
    });
    expect(problems.sort()).toEqual(
      [
        "violations.plain: no household_id column; customer data needs it, other tables go to schema-exemptions.json with a reason",
        "violations.amounts.amount: numeric columns are NUMERIC(38,18), not numeric(12,2)",
        "violations.amounts.fee_amount: an amount needs its currency column fee_currency",
        "violations.amounts.price: real is not allowed; amounts are NUMERIC(38,18) with a currency code",
        "violations.amounts.total: double precision is not allowed; amounts are NUMERIC(38,18) with a currency code",
        "violations.amounts.cash: money is not allowed; amounts are NUMERIC(38,18) with a currency code",
        "violations.amounts.quantity: numeric columns are NUMERIC(38,18), not numeric",
        "violations.amounts.created: time is UTC; use timestamptz, not timestamp without time zone",
        "violations.amounts.opens: time without time zone is not allowed; use timestamptz (UTC)",
        "violations.amounts.data_region: data_region must be of type platform_types.data_region",
        "violations.leaky: a view must be WITH (security_invoker = true), or it bypasses row policies",
        "violations.snapshot: materialized views and foreign tables cannot carry row policies",
        "violations.elevated(): SECURITY DEFINER functions in module schemas would bypass row policies",
        "violations.elevated(): SECURITY DEFINER functions are allowed only in the platform",
        "violations.elevated(): only trigger functions without SECURITY DEFINER may live in a module schema",
        "schema-exemptions.json: violations.gone does not exist",
        "violations.linked: unique key linked_code_key does not include household_id (it would reveal rows of other households)",
        "violations.linked: foreign key linked_parent_fkey does not include household_id",
      ].sort(),
    );
  });

  it("an exemption needs a reason and cannot cover a customer-data table", async () => {
    const problems = await schemaProblems(vowner, ["violations", "homes"], {
      tables: { "violations.exempted": " ", "homes.records": "not customer data" },
    });
    expect(problems).toContain("schema-exemptions.json: violations.exempted needs a reason");
    expect(problems).toContain("homes.records: has household_id but is listed in schema-exemptions.json");
  });

  it("ARC-03 FR 3: the household table must carry its data region («eu») and its own key reference", async () => {
    // The second database also holds the violations fixture, whose database-wide problems are not this test's.
    const householdProblems = async (client: pg.Client) =>
      (await schemaProblems(client, ["household"], none)).filter((p) => p.startsWith("household.households"));
    expect(await householdProblems(vowner)).toEqual([
      "household.households: needs data_region platform_types.data_region NOT NULL (ARC-03 FR 3)",
      "household.households: needs encryption_key_ref text NOT NULL (ARC-03 FR 3)",
    ]);
    await vowner.query("BEGIN");
    try {
      await vowner.query(
        `ALTER TABLE household.households ADD COLUMN data_region platform_types.data_region NOT NULL DEFAULT 'eu',
                                          ADD COLUMN encryption_key_ref text NOT NULL DEFAULT 'k'`,
      );
      // The second database also holds the violations fixture, whose database-wide problems are not this test's.
      const householdProblems = async (client: pg.Client) =>
        (await schemaProblems(client, ["household"], none)).filter((p) =>
          p.startsWith("household.households"),
        );
      expect(await householdProblems(vowner)).toEqual([]);
      await expect(vowner.query("SELECT 'us'::platform_types.data_region")).rejects.toThrow(
        /data_region_known/,
      );
    } finally {
      await vowner.query("ROLLBACK");
    }
    // The real household module's table carries both.
    expect(await householdProblems(owner)).toEqual([]);
  });

  it("a migration whose household_id is not uuid NOT NULL fails and leaves nothing behind", async () => {
    await expect(migrate(owner, { modules: ["wrong-household"], modulesDir: fixtures })).rejects.toThrow(
      /wrong_household.items: household_id must be uuid NOT NULL/,
    );
    expect((await owner.query("SELECT to_regclass('wrong_household.items') AS t")).rows).toEqual([
      { t: null },
    ]);
  });

  it("isolation is applied idempotently", async () => {
    await applyHouseholdIsolation(owner, "homes");
    expect(await schemaProblems(owner, ["homes"], none)).toEqual([]);
  });
});
