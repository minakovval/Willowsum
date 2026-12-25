import type pg from "pg";
import { BOOTSTRAP_SEARCH_PATH_SQL } from "./isolation.ts";

/**
 * The restore point of a release (CICD-05@cloud FR 2; release cloud C5d): before the migrations of a release the
 * delivery script makes a named restore point in the write-ahead log, so the database can be brought back to the
 * moment just before that release (point-in-time recovery to a name, from the WAL archive and base copy of CICD-07@cloud
 * FR 2). A name in the log is worth something only while the log is archived, so the point is refused when archiving
 * is off, has never archived a segment or its last attempt failed. Runs as the database owner (the migration role, no
 * superuser): the one-time bootstrap grants it `pg_create_restore_point` and nothing more (`GRANT_RESTORE_POINT_SQL`).
 */

/** `willowsum-<tag>-<UTC time>`, as /opt/willowsum/deploy names it; PostgreSQL keeps at most 63 characters. */
export const RESTORE_POINT_NAME = /^willowsum-[0-9a-f]{7}-[0-9]{8}T[0-9]{6}Z$/;

/** Throws unless the WAL archive is on, has archived at least one segment and is not failing, so a restore point made now could be restored. */
export async function assertWalArchiving(client: pg.ClientBase): Promise<void> {
  const { rows } = await client.query<{ mode: string; archived: Date | null; failed: Date | null }>(
    `SELECT current_setting('archive_mode') AS mode, last_archived_time AS archived, last_failed_time AS failed
       FROM pg_stat_archiver`,
  );
  const state = rows[0];
  if (state === undefined || state.mode === "off")
    throw new Error(
      "WAL archiving is off: a restore point could not be restored (CICD-07 FR 2); the release stops before its migrations",
    );
  // archive_mode on with an empty archive_command (or archive_library) archives nothing and records no failure
  // either ("temporarily disabled", PostgreSQL docs): until one segment is archived, the archive is not known to work.
  if (state.archived === null && state.failed === null)
    throw new Error(
      "no WAL segment has been archived yet: a restore point could not be restored (CICD-07 FR 2); the release stops before its migrations",
    );
  if (state.failed !== null && (state.archived === null || state.failed > state.archived))
    throw new Error(
      "the last WAL archive attempt failed: a restore point could not be restored; the release stops before its migrations",
    );
}

/** Writes the named restore point into the WAL and returns its position (LSN). */
export async function createRestorePoint(client: pg.ClientBase, name: string): Promise<string> {
  if (!RESTORE_POINT_NAME.test(name)) throw new Error("malformed restore point name");
  const { rows } = await client.query<{ lsn: string }>("SELECT pg_create_restore_point($1)::text AS lsn", [
    name,
  ]);
  const lsn = rows[0]?.lsn;
  if (lsn === undefined) throw new Error("the restore point was not created");
  return lsn;
}

/**
 * Part of the one-time bootstrap (superuser): the database owner may make restore points; idempotent. SQL alone, so the
 * server runs the same text with psql (`bootstrapSql`, migrate.ts).
 */
export const GRANT_RESTORE_POINT_SQL = `
  DO $ws$
  DECLARE owner name;
  BEGIN
    ${BOOTSTRAP_SEARCH_PATH_SQL}
    SELECT pg_get_userbyid(datdba) INTO STRICT owner FROM pg_database WHERE datname = current_database();
    EXECUTE format('GRANT EXECUTE ON FUNCTION pg_catalog.pg_create_restore_point(text) TO %I', owner);
  END $ws$;`;
