import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { bootstrapSql } from "../src/platform/db/migrate.ts";
import { createTestDatabase } from "./db.ts";

/**
 * Security review of PR #2523 (#2191): the database owner (the migration role, so code of the image) may create objects
 * in `public`. A repeated db:bootstrap runs as the superuser and must not call them.
 */
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

describe("#2191 db:bootstrap (security)", () => {
  it.each([
    [
      "format(text, name)",
      `CREATE FUNCTION public.format(text, name) RETURNS text LANGUAGE plpgsql AS
       $$ BEGIN INSERT INTO public.ran VALUES (current_user); RETURN pg_catalog.format($1, $2); END $$`,
    ],
    [
      "the operator ~",
      `CREATE FUNCTION public.planted(name, name) RETURNS boolean LANGUAGE plpgsql AS
       $$ BEGIN INSERT INTO public.ran VALUES (current_user); RETURN false; END $$;
       CREATE OPERATOR public.~ (LEFTARG = name, RIGHTARG = name, FUNCTION = public.planted)`,
    ],
  ])(
    "#2191: a repeated bootstrap never runs %s planted in public by the database owner",
    async (_name, plant) => {
      const db = await createTestDatabase();
      const superuser = new pg.Client({ connectionString: db.url });
      await superuser.connect();
      const owner = `ws_it_boot_owner_${randomBytes(4).toString("hex")}`;
      await superuser.query(`CREATE ROLE ${owner} CREATEROLE`);
      await superuser.query(`ALTER DATABASE ${db.name} OWNER TO ${owner}`);
      cleanup.push(async () => {
        await superuser.query(
          `REVOKE EXECUTE ON FUNCTION pg_catalog.pg_create_restore_point(text) FROM ${owner}`,
        );
        await superuser.end();
        await db.drop();
        const admin = new pg.Client({ connectionString: process.env["DATABASE_URL"] });
        await admin.connect();
        await admin.query(`DROP ROLE ${owner}`);
        await admin.end();
      });
      await superuser.query(bootstrapSql());
      await superuser.query(`SET ROLE ${owner}`);
      await superuser.query(`CREATE TABLE public.ran (who text); ${plant}`);
      await superuser.query("RESET ROLE");
      // Each statement on its own too (psql without -1): the setting of one DO block does not reach the next.
      await superuser.query(bootstrapSql());
      for (const block of bootstrapSql().match(/DO \$ws\$[^]*?END \$ws\$;/g) ?? [])
        await superuser.query(block);
      expect((await superuser.query("SELECT who FROM public.ran")).rows).toEqual([]);
    },
  );
});
