import { shortFileName } from "@willowsum/domain-kernel";
import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { AppliedUse, FormatUse, FormatUsesTx } from "../../application/index.ts";
import type { BatchState } from "../../domain/index.ts";

interface Row {
  batch_id: string;
  file_id: string;
  account_id: string;
  format_id: string;
  format_version: number;
  fields: string[];
  corrected: string[];
}

interface AppliedRow extends Row {
  state: BatchState;
  in_progress: boolean;
  applied_at: Date;
  created_by: string;
  file_name: string;
  counts: Record<string, number>;
}

const storedUse = (r: Row): FormatUse => ({
  batchId: r.batch_id,
  fileId: r.file_id,
  accountId: r.account_id,
  formatId: r.format_id,
  formatVersion: r.format_version,
  fields: r.fields,
  corrected: r.corrected,
});

const applied = (r: AppliedRow): AppliedUse => ({
  ...storedUse(r),
  state: r.state,
  applying: r.in_progress,
  appliedAt: r.applied_at,
  createdBy: r.created_by,
  fileName: shortFileName(r.file_name),
  counts: r.counts,
});

const COLUMNS = "u.batch_id, u.file_id, u.account_id, u.format_id, u.format_version, u.fields, u.corrected";

/** The table `batch_format_uses` (ENG-09@engine FR 7; 0029). */
export function formatUsesTx(q: HouseholdQueryRunner): FormatUsesTx {
  const h = q.householdId;
  return {
    // Two tables of one file may confirm one format: their names add up, the later version stays.
    async recordUse(u) {
      await q.query(
        `INSERT INTO batch_format_uses AS t
           (household_id, batch_id, file_id, account_id, format_id, format_version, fields, corrected)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (household_id, file_id, format_id) DO UPDATE SET
           format_version = greatest(t.format_version, excluded.format_version),
           fields = ARRAY(SELECT DISTINCT unnest(t.fields || excluded.fields) ORDER BY 1),
           corrected = ARRAY(SELECT DISTINCT unnest(t.corrected || excluded.corrected) ORDER BY 1)`,
        [h, u.batchId, u.fileId, u.accountId, u.formatId, u.formatVersion, u.fields, u.corrected],
      );
    },
    async usesOfBatch(batchId) {
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM batch_format_uses u WHERE u.household_id = $1 AND u.batch_id = $2`,
        [h, batchId],
      );
      return rows.map(storedUse);
    },
    async affectedUses({ formatId, fields, version }, limit, than) {
      const { rows } = await q.query<AppliedRow>(
        `SELECT ${COLUMNS}, b.state, a.in_progress, a.applied_at, b.created_by, f.file_name,
                coalesce(a.result->'counts', '{}'::jsonb) AS counts
           FROM batch_format_uses u
           JOIN batches b ON b.household_id = u.household_id AND b.id = u.batch_id
           JOIN batch_applications a ON a.household_id = u.household_id AND a.batch_id = u.batch_id
           JOIN batch_files f ON f.household_id = u.household_id AND f.id = u.file_id
          WHERE u.household_id = $1 AND u.format_id = $2
            AND u.format_version < $3 AND u.fields && $4::text[]
            AND b.state = 'applied' AND b.deleting_at IS NULL AND NOT a.in_progress
            AND ($5::uuid IS NULL OR (u.batch_id <> $5 AND a.applied_at <= $6::timestamptz))
          ORDER BY a.applied_at DESC, u.file_id
          LIMIT $7`,
        [h, formatId, version, fields, than?.batchId ?? null, than?.appliedAt ?? null, limit],
      );
      return rows.map(applied);
    },
  };
}
