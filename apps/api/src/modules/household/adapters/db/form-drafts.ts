import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import type { DraftAuthor, DraftsTx } from "../../application/index.ts";

interface Row {
  form_key: string;
  saved_at: Date;
  expires_at: Date;
}

const stampOf = (row: Row) => ({ formKey: row.form_key, savedAt: row.saved_at, expiresAt: row.expires_at });
const of = (a: DraftAuthor) => [a.householdId, a.accountId] as const;

/** `household.space_form_drafts` in a transaction bound to the author's space; the row policy binds the space too. */
export function draftsTx(q: ModuleQueryRunner): DraftsTx {
  return {
    async lockAuthor(author) {
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtext('household:form-drafts:' || $1), hashtext($2))`,
        of(author),
      );
    },
    async upsert(author, stamp, sealed) {
      await q.query(
        `INSERT INTO space_form_drafts (household_id, account_id, form_key, sealed_payload, saved_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (household_id, account_id, form_key)
         DO UPDATE SET sealed_payload = excluded.sealed_payload, saved_at = excluded.saved_at, expires_at = excluded.expires_at`,
        [...of(author), stamp.formKey, sealed, stamp.savedAt, stamp.expiresAt],
      );
    },
    async prune(author, formKey, keep, now) {
      await q.query(
        `DELETE FROM space_form_drafts WHERE household_id = $1 AND account_id = $2 AND expires_at <= $3`,
        [...of(author), now],
      );
      await q.query(
        `DELETE FROM space_form_drafts WHERE household_id = $1 AND account_id = $2 AND form_key IN (
           SELECT form_key FROM space_form_drafts WHERE household_id = $1 AND account_id = $2 AND form_key <> $3
           ORDER BY saved_at DESC, form_key OFFSET $4)`,
        [...of(author), formKey, keep],
      );
    },
    async find(author, formKey, now) {
      const { rows } = await q.query<Row & { sealed_payload: Buffer }>(
        `SELECT form_key, saved_at, expires_at, sealed_payload FROM space_form_drafts
         WHERE household_id = $1 AND account_id = $2 AND form_key = $3 AND expires_at > $4`,
        [...of(author), formKey, now],
      );
      return rows[0] ? { ...stampOf(rows[0]), sealed: rows[0].sealed_payload } : null;
    },
    async list(author, now) {
      const { rows } = await q.query<Row>(
        `SELECT form_key, saved_at, expires_at FROM space_form_drafts
         WHERE household_id = $1 AND account_id = $2 AND expires_at > $3 ORDER BY saved_at DESC, form_key`,
        [...of(author), now],
      );
      return rows.map(stampOf);
    },
    async remove(author, formKey, now) {
      const { rowCount } = await q.query(
        `DELETE FROM space_form_drafts WHERE household_id = $1 AND account_id = $2 AND form_key = $3 AND expires_at > $4`,
        [...of(author), formKey, now],
      );
      return rowCount === 1;
    },
  };
}

/** The daily task's step for one space: its expired drafts go (every author's). */
export async function deleteExpiredDrafts(
  q: ModuleQueryRunner,
  householdId: string,
  now: Date,
): Promise<number> {
  const { rowCount } = await q.query(
    `DELETE FROM space_form_drafts WHERE household_id = $1 AND expires_at <= $2`,
    [householdId, now],
  );
  return rowCount ?? 0;
}
