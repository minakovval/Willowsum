import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { bootstrapDatabase } from "../src/platform/db/migrate.ts";
import { assertWalArchiving, createRestorePoint } from "../src/platform/db/restore-point.ts";
import { createTestDatabase, urlAs } from "./db.ts";

/**
 * CICD-05@cloud FR 2 (release cloud C5d): the restore point of a release is made by the migration role — the
 * non-superuser database owner — after the one-time bootstrap granted it `pg_create_restore_point`, and only while
 * the WAL archive could restore it. The test cluster does not archive, which is the refusal case.
 */

const password = randomBytes(12).toString("hex");
const cleanup: (() => Promise<void>)[] = [];
const NAME = "willowsum-abcdef0-20261220T101500Z";

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function ownerDatabase(): Promise<{ superuser: pg.Client; owner: pg.Client }> {
  const db = await createTestDatabase();
  const superuser = new pg.Client({ connectionString: db.url });
  await superuser.connect();
  const role = `ws_it_release_${randomBytes(4).toString("hex")}`;
  await superuser.query(`CREATE ROLE ${role} LOGIN CREATEROLE PASSWORD '${password}'`);
  await superuser.query(`ALTER DATABASE ${db.name} OWNER TO ${role}`);
  const owner = new pg.Client({ connectionString: urlAs(db.url, role, password) });
  await owner.connect();
  cleanup.push(async () => {
    await owner.end();
    await superuser.end();
    await db.drop();
    const admin = new pg.Client({ connectionString: process.env["DATABASE_URL"] });
    await admin.connect();
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
  });
  return { superuser, owner };
}

describe("CICD-05@cloud FR2: a restore point before the migrations of a release", () => {
  it("CICD-05@cloud FR 2: after the bootstrap the migration role (no superuser) makes a named restore point and gets its WAL position", async () => {
    const { superuser, owner } = await ownerDatabase();
    await expect(createRestorePoint(owner, NAME)).rejects.toThrow(/permission denied/);
    await bootstrapDatabase(superuser);
    await bootstrapDatabase(superuser); // idempotent
    expect(await createRestorePoint(owner, NAME)).toMatch(/^[0-9A-F]+\/[0-9A-F]+$/);
    const su = await owner.query<{ su: boolean }>(
      "SELECT rolsuper AS su FROM pg_roles WHERE rolname = current_user",
    );
    expect(su.rows[0]?.su).toBe(false);
  });

  it("CICD-05@cloud FR 2: only a release name of the delivery script is accepted", async () => {
    const { superuser, owner } = await ownerDatabase();
    await bootstrapDatabase(superuser);
    for (const name of [
      "",
      "x",
      `${NAME}'`,
      "willowsum-ABCDEF0-20261220T101500Z",
      `${NAME}-${"a".repeat(40)}`,
    ])
      await expect(createRestorePoint(owner, name)).rejects.toThrow(/malformed restore point name/);
  });

  it("CICD-05@cloud FR 2: without WAL archiving the restore point is refused, so the release stops before its migrations", async () => {
    const { owner } = await ownerDatabase();
    const mode = await owner.query<{ mode: string }>("SELECT current_setting('archive_mode') AS mode");
    expect(mode.rows[0]?.mode).toBe("off"); // the test cluster does not archive
    await expect(assertWalArchiving(owner)).rejects.toThrow(/WAL archiving is off/);
  });

  it("CICD-05@cloud FR 2: a failing archive refuses too; an archive that has never archived a segment refuses; one that works is accepted", async () => {
    const at = (archived: string | null, failed: string | null, mode = "on") => {
      const row = { mode, archived: archived && new Date(archived), failed: failed && new Date(failed) };
      return { query: async () => ({ rows: [row] }) } as unknown as pg.ClientBase;
    };
    await expect(assertWalArchiving(at("2026-12-20T10:00:00Z", "2026-12-20T10:05:00Z"))).rejects.toThrow(
      /failed/,
    );
    await expect(assertWalArchiving(at(null, "2026-12-20T10:05:00Z"))).rejects.toThrow(/failed/);
    await expect(
      assertWalArchiving(at("2026-12-20T10:06:00Z", "2026-12-20T10:05:00Z")),
    ).resolves.toBeUndefined();
    await expect(assertWalArchiving(at(null, null))).rejects.toThrow(/no WAL segment has been archived/);
    await expect(assertWalArchiving(at(null, null, "always"))).rejects.toThrow(
      /no WAL segment has been archived/,
    );
  });
});
