import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import type { AttachmentsTx } from "../../application/attachments.ts";

/**
 * The transaction and the copies merged into it (IMP-04 FR 9: «Об'єднати» moves nothing, so the one that stays shows
 * the attachments of both, and «Роз'єднати» gives each its own back).
 */
const WITH_MERGED = `WITH RECURSIVE own(id) AS (
  SELECT $2::uuid
  UNION
  SELECT t.id FROM transactions t JOIN own ON t.merged_into = own.id WHERE t.household_id = $1
)`;

/** `transaction_attachments` inside one transaction of the module's role, bound to the space. */
export function attachmentsTx(q: ModuleQueryRunner): AttachmentsTx {
  return {
    async lockSpace(householdId) {
      await q.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('transactions.attachments:' || $1::text, 0))",
        [householdId],
      );
    },
    async list(householdId, id) {
      const { rows } = await q.query<{ file_id: string; attached_at: Date }>(
        `${WITH_MERGED}
         SELECT file_id, min(attached_at) AS attached_at FROM transaction_attachments
          WHERE household_id = $1 AND transaction_id IN (SELECT id FROM own)
          GROUP BY file_id ORDER BY 2, 1`,
        [householdId, id],
      );
      return rows.map((r) => ({ fileId: r.file_id, attachedAt: r.attached_at }));
    },
    async add(householdId, id, fileId, accountId) {
      await q.query(
        `INSERT INTO transaction_attachments (household_id, transaction_id, file_id, attached_by)
         VALUES ($1, $2, $3, $4)`,
        [householdId, id, fileId, accountId],
      );
    },
    async remove(householdId, id, fileId) {
      const { rowCount } = await q.query(
        `${WITH_MERGED}
         DELETE FROM transaction_attachments
          WHERE household_id = $1 AND file_id = $3 AND transaction_id IN (SELECT id FROM own)`,
        [householdId, id, fileId],
      );
      return (rowCount ?? 0) > 0;
    },
    async linked(householdId, fileId) {
      const { rows } = await q.query(
        "SELECT 1 FROM transaction_attachments WHERE household_id = $1 AND file_id = $2 LIMIT 1",
        [householdId, fileId],
      );
      return rows.length > 0;
    },
  };
}
