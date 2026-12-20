import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { bootstrapDatabase } from "../src/platform/db/migrate.ts";
import { assertWalArchiving, createRestorePoint } from "../src/platform/db/restore-point.ts";
import { createTestDatabase, urlAs } from "./db.ts";

/**
 * Security review of PR #2073 (CICD-05@cloud FR 2): the bootstrap grants `pg_create_restore_point` to the database
 * owner (the migration role) and to nobody else, and a restore point is refused while no WAL segment has ever been
 * archived (archive_mode on without a working archive command restores nothing).
 */

const password = randomBytes(12).toString("hex");
const cleanup: (() => Promise<void>)[] = [];
const NAME = "willowsum-abcdef0-20261220T101500Z";

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

describe("CICD-05@cloud FR 2 (security): the restore point grant and the archive check", () => {
  it("CICD-05@cloud FR 2: after the bootstrap only the database owner may make a restore point — not PUBLIC, not another login role", async () => {
    const db = await createTestDatabase();
    const superuser = new pg.Client({ connectionString: db.url });
    await superuser.connect();
    const suffix = randomBytes(4).toString("hex");
    const owner = `ws_it_rp_owner_${suffix}`;
    const other = `ws_it_rp_other_${suffix}`;
    await superuser.query(`CREATE ROLE ${owner} LOGIN CREATEROLE PASSWORD '${password}'`);
    await superuser.query(`CREATE ROLE ${other} LOGIN PASSWORD '${password}'`);
    await superuser.query(`ALTER DATABASE ${db.name} OWNER TO ${owner}`);
    const app = new pg.Client({ connectionString: urlAs(db.url, other, password) });
    await app.connect();
    cleanup.push(async () => {
      await app.end();
      await superuser.query(
        `REVOKE EXECUTE ON FUNCTION pg_catalog.pg_create_restore_point(text) FROM ${owner}`,
      );
      await superuser.end();
      await db.drop();
      const admin = new pg.Client({ connectionString: process.env["DATABASE_URL"] });
      await admin.connect();
      await admin.query(`DROP ROLE ${other}`);
      await admin.query(`DROP ROLE ${owner}`);
      await admin.end();
    });
    await bootstrapDatabase(superuser);
    const { rows } = await superuser.query<{ grantee: string }>(
      `SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee
         FROM pg_proc p, aclexplode(p.proacl) a
        WHERE p.oid = 'pg_catalog.pg_create_restore_point(text)'::regprocedure AND a.privilege_type = 'EXECUTE'
          AND NOT pg_get_userbyid(a.grantee) IN (SELECT rolname FROM pg_roles WHERE rolsuper)`,
    );
    expect(rows.map((r) => r.grantee)).toEqual([owner]);
    await expect(createRestorePoint(app, NAME)).rejects.toThrow(/permission denied/);
  });

  it("CICD-05@cloud FR 2: archive_mode on but no segment ever archived — the restore point is refused", async () => {
    const client = {
      query: async () => ({ rows: [{ mode: "on", archived: null, failed: null }] }),
    } as unknown as pg.ClientBase;
    await expect(assertWalArchiving(client)).rejects.toThrow(/no WAL segment has been archived/);
  });
});
