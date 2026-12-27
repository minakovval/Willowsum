import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "./db.ts";
import { copyDatabasePrivileges } from "./real-modules.ts";

/**
 * CICD-02: a suite's copy of the template gets the template's database privileges and settings replayed instead of
 * a second migration. The migration makes no settings, so their replay is shown on a scratch template here.
 */
const STATE_SQL = `
  SELECT d.datacl::text AS acl,
         ARRAY(SELECT format('%s %s', s.setrole::regrole, s.setconfig) FROM pg_db_role_setting s
                WHERE s.setdatabase = d.oid ORDER BY 1) AS settings
    FROM pg_database d WHERE d.datname = $1`;

const role = `ws_it_role_${randomBytes(6).toString("hex")}`;
let template: Awaited<ReturnType<typeof createTestDatabase>>;
let copy: typeof template;
let client: pg.Client;

beforeAll(async () => {
  template = await createTestDatabase({ prefix: "ws_it_tpl_" });
  client = new pg.Client({ connectionString: process.env["DATABASE_URL"] });
  await client.connect();
  const db = client.escapeIdentifier(template.name);
  await client.query(`CREATE ROLE ${role}`);
  await client.query(`REVOKE CONNECT, TEMPORARY ON DATABASE ${db} FROM PUBLIC`);
  await client.query(`GRANT CONNECT ON DATABASE ${db} TO ${role} WITH GRANT OPTION`);
  await client.query(`ALTER DATABASE ${db} SET search_path TO "$user", public`);
  await client.query(`ALTER DATABASE ${db} SET "ws.note" TO 'it''s here'`);
  await client.query(`ALTER ROLE ${role} IN DATABASE ${db} SET statement_timeout TO '5s'`);
  copy = await createTestDatabase({ template: template.name });
});

afterAll(async () => {
  await copy?.drop();
  await template?.drop();
  await client?.query(`DROP ROLE IF EXISTS ${role}`);
  await client?.end();
});

describe("CICD-02: copyDatabasePrivileges", () => {
  it("gives the copy the template's database privileges and settings", async () => {
    const state = async (name: string) => (await client.query(STATE_SQL, [name])).rows[0];
    await copyDatabasePrivileges(client, template.name, copy.name);
    expect(await state(copy.name)).toEqual(await state(template.name));
  });
});
