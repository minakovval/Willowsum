import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../src/platform/db/migrate.ts";
import { createTestDatabase } from "./db.ts";
import { realModulesDir } from "./real-modules.ts";

/**
 * ACC-08@PoC AC7, plan row 176: a space created before migration 0006 gets the time zone Europe/Kyiv (behaviour does
 * not change for existing spaces); a space inserted after 0006 without a zone gets UTC (the fallback of new spaces).
 * The real household migrations are applied in two steps — 0001–0005, a space inserted, then 0006 — on a throw-away
 * database. The spaces are synthetic.
 */
let db: { url: string; drop: () => Promise<void> };
let owner: pg.Client;
let dir: string;

beforeAll(async () => {
  db = await createTestDatabase();
  owner = new pg.Client({ connectionString: db.url });
  await owner.connect();
  dir = mkdtempSync(path.join(tmpdir(), "ws-mig0006-"));
});

afterAll(async () => {
  await owner?.end();
  await db?.drop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("ACC-08@PoC AC7: migration 0006 gives existing spaces Europe/Kyiv and new ones UTC", () => {
  it("ACC-08@PoC AC7: a space inserted after 0001–0005 has Europe/Kyiv once 0006 is applied; a space inserted later without a zone has UTC", async () => {
    const source = path.join(realModulesDir, "household/adapters/db/migrations");
    const target = path.join(dir, "household/adapters/db/migrations");
    mkdirSync(target, { recursive: true });
    const files = readdirSync(source)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect(files.at(5)).toMatch(/^0006_space_time_zone_persons/);
    for (const file of files.slice(0, 5)) cpSync(path.join(source, file), path.join(target, file));

    await migrate(owner, { modules: ["household"], modulesDir: dir });
    const before = await owner.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'household' AND table_name = 'households' AND column_name = 'time_zone'`,
    );
    expect(before.rowCount).toBe(0);

    const id = randomUUID();
    await owner.query(
      `INSERT INTO household.households (household_id, name, data_region, encryption_key_ref)
       VALUES ($1, 'Родина Міграційна', 'eu', 'synthetic-key')`,
      [id],
    );

    cpSync(path.join(source, files[5]!), path.join(target, files[5]!));
    const result = await migrate(owner, { modules: ["household"], modulesDir: dir });
    expect(result.applied).toEqual([expect.stringContaining("0006_space_time_zone_persons")]);

    const { rows } = await owner.query(
      `SELECT name, data_region, time_zone FROM household.households WHERE household_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ name: "Родина Міграційна", data_region: "eu", time_zone: "Europe/Kyiv" }]);

    const later = randomUUID();
    await owner.query(
      `INSERT INTO household.households (household_id, name, data_region, encryption_key_ref)
       VALUES ($1, 'Родина Нова', 'eu', 'synthetic-key')`,
      [later],
    );
    const fresh = await owner.query(`SELECT time_zone FROM household.households WHERE household_id = $1`, [
      later,
    ]);
    expect(fresh.rows).toEqual([{ time_zone: "UTC" }]);
  });
});
