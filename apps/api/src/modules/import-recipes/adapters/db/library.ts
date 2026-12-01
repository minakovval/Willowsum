import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type { LibraryRowState, LibraryStore } from "../../application/index.ts";
import { RECIPE_SCHEMA_VERSION, type Recipe } from "../../domain/index.ts";

/** The library's table (IMP-10@PoC): platform data without a household, written only by the loader. */
export function libraryStore(db: ModuleDatabase): LibraryStore {
  return {
    transaction: (work) =>
      db.transaction((q) =>
        work({
          // One load at a time: the same lock key for every loader.
          lock: async () => {
            await q.query(`SELECT pg_advisory_xact_lock(hashtext('import-recipes.library'))`);
          },
          latest: async (key) => {
            const { rows } = await q.query<{
              id: string;
              version: number;
              state: LibraryRowState;
              content_hash: string;
            }>(
              `SELECT id, version, state, content_hash FROM library_templates WHERE key = $1
               ORDER BY version DESC LIMIT 1`,
              [key],
            );
            const r = rows[0];
            return r ? { id: r.id, version: r.version, state: r.state, contentHash: r.content_hash } : null;
          },
          insert: async ({ file, schemaVersion, contentHash }) => {
            const { rows } = await q.query<{ id: string }>(
              `INSERT INTO library_templates (key, version, state, withdrawn, name, institution, country, schema_version,
                 recipe, fingerprint, valid_from, valid_to, auto_apply, note, content_hash)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15) RETURNING id`,
              [
                file.key,
                file.version,
                file.status,
                file.withdrawn,
                file.name,
                file.institution,
                file.country,
                schemaVersion,
                JSON.stringify(file.recipe),
                file.fingerprint,
                file.validFrom,
                file.validTo,
                file.autoApply,
                file.note,
                contentHash,
              ],
            );
            return rows[0]!.id;
          },
          replacePublished: async (key) => {
            const { rows } = await q.query<{ id: string; version: number }>(
              `UPDATE library_templates SET state = 'replaced' WHERE key = $1 AND state = 'published'
               RETURNING id, version`,
              [key],
            );
            return rows[0] ?? null;
          },
        }),
      ),
  };
}

export interface LibraryRow {
  readonly id: string;
  readonly version: number;
  readonly recipe: Recipe;
  readonly fingerprint: string;
}

interface Row {
  id: string;
  version: number;
  recipe: Recipe;
  fingerprint: string;
}

/**
 * FR 7: the published, not withdrawn template of this format whose date range holds `today` — the highest version
 * (a stale schema is never matched, like a user's). Read by the parse step through the module's reader only.
 */
export async function libraryForFormat(
  db: ModuleDatabase,
  fingerprint: string,
  today: string,
): Promise<LibraryRow | null> {
  const { rows } = await db.transaction((q) =>
    q.query<Row>(
      `SELECT id, version, recipe, fingerprint FROM library_templates
        WHERE fingerprint = $1 AND state = 'published' AND NOT withdrawn AND schema_version >= $3
          AND valid_from <= $2::date AND (valid_to IS NULL OR valid_to >= $2::date)
        ORDER BY version DESC, key LIMIT 1`,
      [fingerprint, today, RECIPE_SCHEMA_VERSION],
    ),
  );
  return rows[0] ?? null;
}

/**
 * A library version a parse used (published, replaced or withdrawn — a batch keeps what it applied; never a draft):
 * the original's page of that parse reads its file rules.
 */
export async function libraryUsed(db: ModuleDatabase, id: string): Promise<LibraryRow | null> {
  const { rows } = await db.transaction((q) =>
    q.query<Row>(
      `SELECT id, version, recipe, fingerprint FROM library_templates WHERE id = $1 AND state <> 'draft'`,
      [id],
    ),
  );
  return rows[0] ?? null;
}
