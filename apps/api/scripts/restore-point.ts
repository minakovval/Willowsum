/**
 * The restore point of a release (CICD-05@cloud FR 2): `node scripts/restore-point.ts <name>`, run by
 * /opt/willowsum/deploy in the release image before `node scripts/migrate.ts`, with DATABASE_URL of the migration role.
 * Refuses (exit 1) when WAL archiving is off or failing; prints the name and the WAL position on success.
 */
import pg from "pg";
import {
  assertWalArchiving,
  createRestorePoint,
  RESTORE_POINT_NAME,
} from "../src/platform/db/restore-point.ts";

const url = process.env["DATABASE_URL"];
const name = process.argv[2] ?? "";
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(2);
}
if (process.argv.length !== 3 || !RESTORE_POINT_NAME.test(name)) {
  console.error("usage: restore-point.ts willowsum-<tag>-<yyyymmddThhmmssZ>");
  process.exit(2);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await assertWalArchiving(client);
  console.log(`restore point ${name} at ${await createRestorePoint(client, name)}`);
} catch (error) {
  // Our own messages and PostgreSQL's; never the connection string.
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
