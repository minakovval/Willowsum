import { shortFileName } from "@willowsum/domain-kernel";
import type { HouseholdQueryRunner, ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type {
  Batch,
  BatchFile,
  BatchKind,
  HistoryFileParse,
  HistoryTx,
  Decided,
  FileParse,
  FileReview,
  ApplyBatchesTx,
  ParseBatchesTx,
  RollbackTx,
  PairingTx,
  ErrorFileTx,
  SpaceTx,
} from "../../application/index.ts";
import type { BatchState } from "../../domain/index.ts";
import {
  enqueueHandOff,
  enqueueHistoryParse,
  enqueueParse,
  PARSE_FILE_JOB,
  PARSE_HISTORY_JOB,
} from "../queue/job.ts";
import { addedWalletsTx } from "./added-wallets.ts";
import { createdAccountsTx } from "./created-accounts.ts";
import { createdCategoriesTx } from "./created-categories.ts";
import { openingBalancesTx } from "./opening-balances.ts";
import { openingStepsTx } from "./opening-steps.ts";
import type { OpeningStepTx } from "../../application/opening-steps.ts";
import type { OpeningBalancesTx } from "../../application/rollback-cleanup.ts";
import type { CreatedCategoriesTx } from "../../application/created-categories.ts";
import type { AddedWalletsTx } from "../../application/added-wallets.ts";
import type { CreatedAccountsTx } from "../../application/created-accounts.ts";
import { applicationsTx } from "./applications.ts";

interface BatchRow {
  household_id: string;
  id: string;
  kind: BatchKind;
  name: string | null;
  state: BatchState;
  created_by: string;
  version: number;
  created_at: Date;
  last_action_at: Date;
  applying: boolean;
  applied_at: Date | null;
}

interface FileRow {
  id: string;
  batch_id: string;
  position: number;
  file_name: string;
  file_id: string | null;
  format: string | null;
  size_bytes: string | null;
  rejection_code: string | null;
  content_sha256: string | null;
  created_at: Date;
}

const BATCH = `household_id, id, kind, name, state, created_by, version, created_at, last_action_at,
  EXISTS (SELECT 1 FROM batch_applications a
           WHERE a.household_id = batches.household_id AND a.batch_id = batches.id AND a.in_progress) AS applying,
  (SELECT a.applied_at FROM batch_applications a
    WHERE a.household_id = batches.household_id AND a.batch_id = batches.id AND NOT a.in_progress) AS applied_at`;
const FILE =
  "id, batch_id, position, file_name, file_id, format, size_bytes, rejection_code, content_sha256, created_at";

const batch = (r: BatchRow): Batch => ({
  householdId: r.household_id,
  id: r.id,
  kind: r.kind,
  name: r.name,
  state: r.state,
  createdBy: r.created_by,
  version: r.version,
  createdAt: r.created_at,
  lastActionAt: r.last_action_at,
  applying: r.applying,
  appliedAt: r.applied_at,
});

const file = (r: FileRow): BatchFile => ({
  id: r.id,
  batchId: r.batch_id,
  position: r.position,
  fileName: shortFileName(r.file_name),
  fileId: r.file_id,
  format: r.format,
  sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
  rejectionCode: r.rejection_code,
  contentSha256: r.content_sha256,
  createdAt: r.created_at,
});

interface ReviewRow {
  batch_file_id: string;
  batch_id: string;
  account_id: string | null;
  account_currency: string | null;
  suggested_account_id: string | null;
  checks: FileReview["checks"];
  history: FileReview["history"];
  previous_file_id: string | null;
  recorded_at: Date;
}

const REVIEW =
  "batch_file_id, batch_id, account_id, account_currency, suggested_account_id, checks, history, previous_file_id, recorded_at";

const review = (r: ReviewRow): FileReview => ({
  batchFileId: r.batch_file_id,
  batchId: r.batch_id,
  accountId: r.account_id,
  accountCurrency: r.account_currency,
  suggestedAccountId: r.suggested_account_id,
  checks: r.checks,
  history: r.history,
  previousFileId: r.previous_file_id,
  recordedAt: r.recorded_at,
});

interface ParseRow {
  batch_file_id: string;
  batch_id: string;
  parse_id: string;
  recipe_id: string | null;
  used_recipe_id: string | null;
  used_recipe_version: number | null;
  profile_set_version: string | null;
  recipe_format: FileParse["recipeFormat"];
  account_id: string | null;
  state: FileParse["state"];
  refusal_code: string | null;
  engine_version: string;
  rows_sealed: Buffer | null;
  row_count: number | null;
  requested_by: string;
  requested_at: Date;
  parsed_at: Date | null;
  as_statement: boolean;
  similar_recipe_id: string | null;
  similar_score: string | null;
  format_signature: NonNullable<FileParse["fileFormat"]> | null;
  corrects_batch_id: string | null;
}

const PARSE =
  "batch_file_id, batch_id, parse_id, recipe_id, used_recipe_id, recipe_format, account_id, state, refusal_code, engine_version, rows_sealed, row_count, requested_by, requested_at, parsed_at, as_statement, similar_recipe_id, similar_score, used_recipe_version, profile_set_version, format_signature, corrects_batch_id";
/** `PARSE` without `rows_sealed`: a list of a batch's parses selects the sealed rows on its own terms. */
const PARSE_LISTED = PARSE.replace(" rows_sealed,", "");

const fileParse = (r: ParseRow): FileParse => ({
  batchFileId: r.batch_file_id,
  batchId: r.batch_id,
  parseId: r.parse_id,
  recipeId: r.recipe_id,
  usedRecipeId: r.used_recipe_id,
  usedRecipeVersion: r.used_recipe_version,
  profileSetVersion: r.profile_set_version,
  recipeFormat: r.recipe_format,
  accountId: r.account_id,
  state: r.state,
  refusalCode: r.refusal_code,
  engineVersion: r.engine_version,
  rowsSealed: r.rows_sealed,
  rowCount: r.row_count,
  requestedBy: r.requested_by,
  requestedAt: r.requested_at,
  parsedAt: r.parsed_at,
  asStatement: r.as_statement,
  similar:
    r.similar_recipe_id !== null && r.similar_score !== null
      ? { recipeId: r.similar_recipe_id, similarity: Number(r.similar_score) }
      : null,
  fileFormat: r.format_signature,
  correctsBatchId: r.corrects_batch_id,
});

/**
 * Which batches a transaction sees (BUD-21 FR 3): the statements' routes and jobs only statements' batches — a history
 * file's batch is «not found» to them, so it is never parsed as a statement, applied or listed in the history of
 * imports; the history file's routes only history batches; the daily cleanup both.
 */
export type BatchScope = BatchKind | "any";

/**
 * A query runner of a route: the caller's id rides along so that module code can keep a draft to its author. Jobs and
 * module-to-module calls have none and see every batch of the space.
 */
export interface ViewerQueryRunner extends HouseholdQueryRunner {
  readonly viewerId?: string;
}

export function asViewer(q: HouseholdQueryRunner, viewerId: string): ViewerQueryRunner {
  return { householdId: q.householdId, query: (text, values) => q.query(text, values), viewerId };
}

/** Placeholder $4 is the viewer's id (null: no viewer). */
const SEES = `($4::uuid IS NULL OR kind <> 'statement' OR state IN ('applied', 'rolled-back') OR created_by = $4::uuid)`;

/** The batches of the transaction's space; every statement names the space too (row policies hold it anyway). */
export function batchesTx(q: ViewerQueryRunner, scope: BatchScope = "statement"): ParseBatchesTx {
  const h = q.householdId;
  // IMP-01@main-flows FR 9: a viewer (a route's caller) never sees another user's unapplied statement batch — the draft.
  const viewer = q.viewerId ?? null;
  // $k: the scope's kind, null — any.
  const k = scope === "any" ? null : scope;
  const one = async (sql: string, values: unknown[]) => {
    const { rows } = await q.query<BatchRow>(sql, values);
    return rows[0] ? batch(rows[0]) : null;
  };
  return {
    async insertBatch(b) {
      await q.query(
        `INSERT INTO batches (household_id, id, kind, name, state, created_by, version, created_at, last_action_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          h,
          b.id,
          b.kind ?? "statement",
          b.name,
          b.state,
          b.createdBy,
          b.version,
          b.createdAt,
          b.lastActionAt,
        ],
      );
    },
    // A batch marked for deletion (FR 12, FR 20) is «not found» to every step.
    lockBatch: (id) =>
      one(
        `SELECT ${BATCH} FROM batches WHERE household_id = $1 AND id = $2 AND deleting_at IS NULL
           AND ($3::text IS NULL OR kind = $3) AND ${SEES} FOR UPDATE`,
        [h, id, k, viewer],
      ),
    findBatch: (id) =>
      one(
        `SELECT ${BATCH} FROM batches WHERE household_id = $1 AND id = $2 AND deleting_at IS NULL
           AND ($3::text IS NULL OR kind = $3) AND ${SEES}`,
        [h, id, k, viewer],
      ),
    async listBatches(limit, after) {
      const { rows } = await q.query<BatchRow>(
        `SELECT ${BATCH} FROM batches WHERE household_id = $1 AND deleting_at IS NULL
           AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
           AND ($5::text IS NULL OR kind = $5) AND ${SEES.replaceAll("$4", "$6")}
         ORDER BY created_at DESC, id DESC LIMIT $4`,
        [h, after?.createdAt ?? null, after?.id ?? null, limit, k, viewer],
      );
      return rows.map(batch);
    },
    async files(batchId) {
      const { rows } = await q.query<FileRow>(
        `SELECT ${FILE} FROM batch_files WHERE household_id = $1 AND batch_id = $2 ORDER BY position`,
        [h, batchId],
      );
      return rows.map(file);
    },
    async insertFile(f) {
      await q.query(
        `INSERT INTO batch_files (household_id, ${FILE}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          h,
          f.id,
          f.batchId,
          f.position,
          f.fileName,
          f.fileId,
          f.format,
          f.sizeBytes,
          f.rejectionCode,
          f.contentSha256,
          f.createdAt,
        ],
      );
    },
    async removeFile(batchId, batchFileId) {
      // BUD-21 FR 2 (row 243): the file leaves its batch; its parse, checks and decisions go with it (ON DELETE CASCADE).
      await q.query(`DELETE FROM batch_files WHERE household_id = $1 AND batch_id = $2 AND id = $3`, [
        h,
        batchId,
        batchFileId,
      ]);
    },
    async updateBatch(id, state, at) {
      const updated = await one(
        `UPDATE batches SET state = $3, version = version + 1, last_action_at = $4
         WHERE household_id = $1 AND id = $2 AND deleting_at IS NULL RETURNING ${BATCH}`,
        [h, id, state, at],
      );
      if (!updated) throw new Error("The batch is gone");
      return updated;
    },
    async markDeleting(id, at) {
      await q.query(`UPDATE batches SET deleting_at = $3 WHERE household_id = $1 AND id = $2`, [h, id, at]);
    },
    async deletingOriginals(id) {
      const { rows } = await q.query<{ file_id: string }>(
        `SELECT f.file_id FROM batch_files f
           JOIN batches b ON b.household_id = f.household_id AND b.id = f.batch_id
         WHERE f.household_id = $1 AND f.batch_id = $2 AND b.deleting_at IS NOT NULL AND f.file_id IS NOT NULL
         ORDER BY f.position`,
        [h, id],
      );
      return rows.map((r) => r.file_id);
    },
    async dropBatch(id) {
      // Only a marked batch; its files go with it (ON DELETE CASCADE).
      await q.query(`DELETE FROM batches WHERE household_id = $1 AND id = $2 AND deleting_at IS NOT NULL`, [
        h,
        id,
      ]);
    },
    async staleBatches(before, limit) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT id FROM batches WHERE household_id = $1 AND deleting_at IS NULL
           AND state NOT IN ('applied', 'rolled-back') AND last_action_at < $2
           AND ($4::text IS NULL OR kind = $4)
         ORDER BY last_action_at, id LIMIT $3`,
        [h, before, limit, k],
      );
      return rows.map((r) => r.id);
    },
    async deletingBatches(limit) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT id FROM batches WHERE household_id = $1 AND deleting_at IS NOT NULL
           AND ($3::text IS NULL OR kind = $3) ORDER BY deleting_at, id LIMIT $2`,
        [h, limit, k],
      );
      return rows.map((r) => r.id);
    },
    async lockDrafts() {
      await q.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`import-draft:${h}`]);
    },
    // Every creator's draft (no viewer filter): one per space holds across the space's members.
    async draft() {
      return one(
        `SELECT ${BATCH} FROM batches WHERE household_id = $1 AND kind = 'statement' AND deleting_at IS NULL
           AND state IN ('uploaded', 'processing', 'parsed', 'needs-review', 'failed')
         ORDER BY created_at, id LIMIT 1`,
        [h],
      );
    },
    async hasContent(batchId, sha256) {
      const { rows } = await q.query(
        `SELECT 1 FROM batch_files WHERE household_id = $1 AND batch_id = $2 AND content_sha256 = ANY($3::text[])
         LIMIT 1`,
        [h, batchId, sha256],
      );
      return rows.length > 0;
    },
    enqueueHandOff: (handOff) => enqueueHandOff(q, handOff),
    async upsertReview(r) {
      await q.query(
        `INSERT INTO file_checks (household_id, ${REVIEW}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (household_id, batch_file_id) DO UPDATE SET account_id = EXCLUDED.account_id,
           account_currency = EXCLUDED.account_currency, suggested_account_id = EXCLUDED.suggested_account_id,
           checks = EXCLUDED.checks, history = EXCLUDED.history, previous_file_id = EXCLUDED.previous_file_id,
           recorded_at = EXCLUDED.recorded_at`,
        [
          h,
          r.batchFileId,
          r.batchId,
          r.accountId,
          r.accountCurrency,
          r.suggestedAccountId,
          JSON.stringify(r.checks),
          JSON.stringify(r.history),
          r.previousFileId,
          r.recordedAt,
        ],
      );
    },
    async reviews(batchId) {
      const { rows } = await q.query<ReviewRow>(
        `SELECT ${REVIEW.split(", ")
          .map((c) => `c.${c}`)
          .join(", ")} FROM file_checks c
           JOIN batch_files f ON f.household_id = c.household_id AND f.id = c.batch_file_id
         WHERE c.household_id = $1 AND c.batch_id = $2 ORDER BY f.position`,
        [h, batchId],
      );
      return rows.map(review);
    },
    async previousStatement(accountId, batchId) {
      // FR 3: applied batches only (their apply finished); the latest end of period, then the batch's latest action.
      const { rows } = await q.query<{ batch_file_id: string; bounds: FileReview["checks"]["bounds"] }>(
        `SELECT c.batch_file_id, c.checks -> 'bounds' AS bounds FROM file_checks c
           JOIN batches b ON b.household_id = c.household_id AND b.id = c.batch_id
         WHERE c.household_id = $1 AND c.account_id = $2 AND c.batch_id <> $3
           AND b.state = 'applied' AND b.deleting_at IS NULL
           -- An apply still «in progress» is not an applied statement yet.
           AND NOT EXISTS (SELECT 1 FROM batch_applications a
                            WHERE a.household_id = b.household_id AND a.batch_id = b.id AND a.in_progress)
           -- A skipped file («Пропустити») was not imported: no statement of the account to compare with.
           AND NOT EXISTS (SELECT 1 FROM decisions d
                            WHERE d.household_id = c.household_id AND d.batch_id = c.batch_id
                              AND d.slot = 'file-account:' || c.batch_file_id::text || ':own'
                              AND d.decision ->> 'action' = 'skip')
         ORDER BY c.checks -> 'bounds' ->> 'end' DESC NULLS LAST, b.last_action_at DESC, c.batch_file_id
         LIMIT 1`,
        [h, accountId, batchId],
      );
      return rows[0] ? { fileId: rows[0].batch_file_id, bounds: rows[0].bounds } : null;
    },
    async statementEnds(accountIds, batchId) {
      // The filters are `previousStatement`'s; an account the apply created is on `batch_created_accounts`, not on the
      // file's checks.
      const { rows } = await q.query<{
        account_id: string;
        end: string | null;
        closing: string | null;
        currency: string | null;
      }>(
        `SELECT DISTINCT ON (x.account_id) x.account_id, x.bounds ->> 'end' AS "end",
                -- ENG-07@engine FR 12: a closing balance a person typed is no evidence of an account.
                CASE WHEN x.bounds ->> 'closingEntered' IS NULL THEN x.bounds ->> 'closing' END AS closing,
                x.currency
           FROM (SELECT COALESCE(n.account_id, (o.decision ->> 'accountId')::uuid, c.account_id) AS account_id, c.checks -> 'bounds' AS bounds,
                        COALESCE(c.checks -> 'bounds' ->> 'currency', c.checks ->> 'currency') AS currency,
                        b.last_action_at, c.batch_file_id
                   FROM file_checks c
                   JOIN batches b ON b.household_id = c.household_id AND b.id = c.batch_id
                   LEFT JOIN decisions o ON o.household_id = c.household_id AND o.batch_id = c.batch_id
                        AND o.slot = 'file-account:' || c.batch_file_id::text || ':own'
                   LEFT JOIN batch_created_accounts n ON n.household_id = c.household_id
                        AND n.batch_id = c.batch_id AND n.account_key = 'own'
                        AND n.file_id = COALESCE((o.decision ->> 'intoFile')::uuid, c.batch_file_id)
                  WHERE c.household_id = $1 AND c.batch_id <> $3
                    AND b.state = 'applied' AND b.deleting_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM batch_applications a
                                     WHERE a.household_id = b.household_id AND a.batch_id = b.id AND a.in_progress)
                    AND o.decision ->> 'action' IS DISTINCT FROM 'skip') x
          WHERE x.account_id = ANY($2::uuid[])
          ORDER BY x.account_id, x.bounds ->> 'end' DESC NULLS LAST, x.last_action_at DESC, x.batch_file_id`,
        [h, accountIds, batchId],
      );
      return rows.map((r) => ({
        accountId: r.account_id,
        end: r.end,
        closing: r.closing,
        currency: r.currency,
      }));
    },
    async decisions(batchId, page) {
      const { rows } = await q.query<{
        slot: string;
        batch_file_id: string | null;
        decision: Decided["decision"];
        decided_by: string;
        decided_at: Date;
      }>(
        `SELECT slot, batch_file_id, decision, decided_by, decided_at FROM decisions
         WHERE household_id = $1 AND batch_id = $2 AND ($3::text IS NULL OR slot COLLATE "C" > $3)
           AND ($4::text[] IS NULL OR slot = ANY($4))
         ORDER BY slot COLLATE "C" LIMIT $5`,
        [h, batchId, page?.after ?? null, page?.slots ?? null, page?.limit ?? null],
      );
      return rows.map((r) => ({
        slot: r.slot,
        fileId: r.batch_file_id,
        decision: r.decision,
        decidedBy: r.decided_by,
        decidedAt: r.decided_at,
      }));
    },
    async upsertDecision(batchId, d) {
      await q.query(
        `INSERT INTO decisions (household_id, batch_id, slot, batch_file_id, decision, decided_by, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (household_id, batch_id, slot) DO UPDATE SET batch_file_id = EXCLUDED.batch_file_id,
           decision = EXCLUDED.decision, decided_by = EXCLUDED.decided_by, decided_at = EXCLUDED.decided_at`,
        [h, batchId, d.slot, d.fileId, JSON.stringify(d.decision), d.decidedBy, d.decidedAt],
      );
    },
    async failedParses(batchId) {
      const { rows } = await q.query<{ batch_file_id: string }>(
        `SELECT batch_file_id FROM file_parses WHERE household_id = $1 AND batch_id = $2 AND state = 'failed'`,
        [h, batchId],
      );
      return rows.map((r) => r.batch_file_id);
    },
    async upsertParse(p) {
      await q.query(
        `INSERT INTO file_parses (household_id, ${PARSE})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
         ON CONFLICT (household_id, batch_file_id) DO UPDATE SET parse_id = EXCLUDED.parse_id,
           recipe_id = EXCLUDED.recipe_id, used_recipe_id = EXCLUDED.used_recipe_id,
           recipe_format = EXCLUDED.recipe_format, account_id = EXCLUDED.account_id, state = EXCLUDED.state,
           refusal_code = EXCLUDED.refusal_code, engine_version = EXCLUDED.engine_version,
           rows_sealed = EXCLUDED.rows_sealed, row_count = EXCLUDED.row_count, requested_by = EXCLUDED.requested_by,
           requested_at = EXCLUDED.requested_at, parsed_at = EXCLUDED.parsed_at,
           as_statement = EXCLUDED.as_statement, similar_recipe_id = EXCLUDED.similar_recipe_id,
           similar_score = EXCLUDED.similar_score,
           used_recipe_version = EXCLUDED.used_recipe_version, profile_set_version = EXCLUDED.profile_set_version,
           format_signature = EXCLUDED.format_signature, corrects_batch_id = EXCLUDED.corrects_batch_id`,
        [
          h,
          p.batchFileId,
          p.batchId,
          p.parseId,
          p.recipeId,
          p.usedRecipeId,
          p.recipeFormat,
          p.accountId,
          p.state,
          p.refusalCode,
          p.engineVersion,
          p.rowsSealed,
          p.rowCount,
          p.requestedBy,
          p.requestedAt,
          p.parsedAt,
          p.asStatement ?? false,
          p.similar?.recipeId ?? null,
          p.similar?.similarity ?? null,
          p.usedRecipeVersion ?? null,
          p.profileSetVersion ?? null,
          p.fileFormat ? JSON.stringify(p.fileFormat) : null,
          p.correctsBatchId ?? null,
        ],
      );
    },
    async parses(batchId, rowsOf) {
      // The sealed rows only of the file asked for (or of all with "all"): the others stay in the database unread.
      const { rows } = await q.query<ParseRow>(
        `SELECT ${PARSE_LISTED}, CASE WHEN $3::boolean OR batch_file_id = $4::uuid THEN rows_sealed END AS rows_sealed
           FROM file_parses WHERE household_id = $1 AND batch_id = $2 ORDER BY batch_file_id`,
        [h, batchId, rowsOf === "all", rowsOf !== undefined && rowsOf !== "all" ? rowsOf : null],
      );
      return rows.map(fileParse);
    },
    async lockParse(batchFileId) {
      const { rows } = await q.query<ParseRow>(
        `SELECT ${PARSE} FROM file_parses WHERE household_id = $1 AND batch_file_id = $2 FOR UPDATE`,
        [h, batchFileId],
      );
      return rows[0] ? fileParse(rows[0]) : null;
    },
    enqueueParse: (job) => enqueueParse(q, job),
    async parsesInLastHour() {
      // One «Розібрати» of the space at a time from here to its commit: two batches at once would both read the
      // count before either queued its jobs and pass the ceiling together (security review of #639).
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('import-sessions.parse-rate:' || $1, 0))`,
        [h],
      );
      const { rows } = await q.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM jobs WHERE household_id = $1 AND name = ANY($2)
           AND created_at > now() - interval '1 hour'`,
        // BUD-21 FR 3: a history file's reads count against the same ceiling as a statement's.
        [h, [PARSE_FILE_JOB.name, PARSE_HISTORY_JOB.name]],
      );
      return rows[0]!.n;
    },
    async dropReview(batchId) {
      await q.query(`DELETE FROM decisions WHERE household_id = $1 AND batch_id = $2`, [h, batchId]);
      await q.query(`DELETE FROM file_checks WHERE household_id = $1 AND batch_id = $2`, [h, batchId]);
    },
    async engineAnswers(batchFileId) {
      const { rows } = await q.query<{ answers_sealed: Buffer }>(
        `SELECT answers_sealed FROM file_engine_answers WHERE household_id = $1 AND batch_file_id = $2`,
        [h, batchFileId],
      );
      return rows[0]?.answers_sealed ?? null;
    },
    // No viewer is checked here: the caller checks access to the batch first.
    async saveEngineAnswers(batchId, batchFileId, sealed, at) {
      await q.query(
        `INSERT INTO file_engine_answers (household_id, batch_id, batch_file_id, answers_sealed, updated_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (household_id, batch_file_id) DO UPDATE
           SET batch_id = $2, answers_sealed = $4, updated_at = $5`,
        [h, batchId, batchFileId, Buffer.from(sealed), at],
      );
    },
    async dropEngineAnswers(batchId) {
      const { rows } = await q.query(
        `DELETE FROM file_engine_answers WHERE household_id = $1 AND batch_id = $2 RETURNING batch_file_id`,
        [h, batchId],
      );
      return rows.length;
    },
    async dropFileReview(batchId, fileId) {
      await q.query(
        `DELETE FROM decisions WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3`,
        [h, batchId, fileId],
      );
      await q.query(
        `DELETE FROM file_checks WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3`,
        [h, batchId, fileId],
      );
    },
    async dropDecisions(batchId, fileId) {
      await q.query(
        `DELETE FROM decisions WHERE household_id = $1 AND batch_id = $2
           AND (batch_file_id = $3 OR batch_file_id IS NULL)`,
        [h, batchId, fileId],
      );
    },
  };
}

interface HistoryRow {
  batch_id: string;
  batch_file_id: string;
  parse_id: string;
  state: HistoryFileParse["state"];
  refusal_code: string | null;
  engine_version: string;
  options: HistoryFileParse["options"];
  parse_sealed: Buffer | null;
  row_count: number | null;
  missing: string[];
  answers_sealed: Buffer | null;
  requested_by: string;
  requested_at: Date;
  started_at: Date | null;
  parsed_at: Date | null;
  confirmed_by: string | null;
  confirmed_at: Date | null;
}

const HISTORY =
  "batch_id, batch_file_id, parse_id, state, refusal_code, engine_version, options, parse_sealed, row_count, missing, answers_sealed, requested_by, requested_at, parsed_at, confirmed_by, confirmed_at, started_at";

const historyParse = (r: HistoryRow): HistoryFileParse => ({
  batchId: r.batch_id,
  batchFileId: r.batch_file_id,
  parseId: r.parse_id,
  state: r.state,
  refusalCode: r.refusal_code,
  engineVersion: r.engine_version,
  options: r.options,
  parseSealed: r.parse_sealed,
  rowCount: r.row_count,
  missing: r.missing,
  answersSealed: r.answers_sealed,
  requestedBy: r.requested_by,
  requestedAt: r.requested_at,
  startedAt: r.started_at,
  parsedAt: r.parsed_at,
  confirmedBy: r.confirmed_by,
  confirmedAt: r.confirmed_at,
});

/** BUD-21 FR 3–6: the history files' batches of the transaction's space and their reads. */
export function historyTx(q: HouseholdQueryRunner): HistoryTx {
  const h = q.householdId;
  return {
    ...batchesTx(q, "history"),
    async historyParse(batchId, lock = false) {
      const { rows } = await q.query<HistoryRow>(
        `SELECT ${HISTORY} FROM history_parses WHERE household_id = $1 AND batch_id = $2${lock ? " FOR UPDATE" : ""}`,
        [h, batchId],
      );
      return rows[0] ? historyParse(rows[0]) : null;
    },
    async upsertHistoryParse(p) {
      await q.query(
        `INSERT INTO history_parses (household_id, ${HISTORY})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
         ON CONFLICT (household_id, batch_id) DO UPDATE SET batch_file_id = EXCLUDED.batch_file_id,
           parse_id = EXCLUDED.parse_id, state = EXCLUDED.state, refusal_code = EXCLUDED.refusal_code,
           engine_version = EXCLUDED.engine_version, options = EXCLUDED.options,
           parse_sealed = EXCLUDED.parse_sealed, row_count = EXCLUDED.row_count, missing = EXCLUDED.missing,
           answers_sealed = EXCLUDED.answers_sealed, requested_by = EXCLUDED.requested_by,
           requested_at = EXCLUDED.requested_at, parsed_at = EXCLUDED.parsed_at,
           confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at,
           started_at = EXCLUDED.started_at`,
        [
          h,
          p.batchId,
          p.batchFileId,
          p.parseId,
          p.state,
          p.refusalCode,
          p.engineVersion,
          JSON.stringify(p.options),
          p.parseSealed,
          p.rowCount,
          [...p.missing],
          p.answersSealed,
          p.requestedBy,
          p.requestedAt,
          p.parsedAt,
          p.confirmedBy,
          p.confirmedAt,
          p.startedAt ?? null,
        ],
      );
    },
    async markHistoryReadStarted(batchId, parseId, at) {
      await q.query(
        `UPDATE history_parses SET started_at = $4
          WHERE household_id = $1 AND batch_id = $2 AND parse_id = $3 AND state = 'pending'`,
        [h, batchId, parseId, at],
      );
    },
    enqueueHistoryParse: (job) => enqueueHistoryParse(q, job),
    async lockContent(sha256) {
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('import-sessions.history-content:' || $1 || ':' || $2, 0))`,
        [h, sha256],
      );
    },
    async historyByContent(sha256) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT b.id FROM batch_files f
           JOIN batches b ON b.household_id = f.household_id AND b.id = f.batch_id
         WHERE f.household_id = $1 AND f.content_sha256 = $2 AND b.kind = 'history' AND b.deleting_at IS NULL
         ORDER BY b.created_at, b.id LIMIT 1`,
        [h, sha256],
      );
      return rows[0]?.id ?? null;
    },
    async historyBatches(ids) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT id FROM batches WHERE household_id = $1 AND id = ANY($2::uuid[]) AND kind = 'history'
            AND deleting_at IS NULL`,
        [h, ids],
      );
      return new Set(rows.map((r) => r.id));
    },
  };
}

/** The batch's transaction with the stored result of its apply (application/apply.ts). */
export function applyTx(
  q: ViewerQueryRunner,
): ApplyBatchesTx &
  CreatedAccountsTx &
  AddedWalletsTx &
  CreatedCategoriesTx &
  OpeningBalancesTx &
  OpeningStepTx &
  RollbackTx &
  PairingTx &
  ErrorFileTx {
  return {
    ...batchesTx(q),
    ...applicationsTx(q),
    ...createdAccountsTx(q),
    ...addedWalletsTx(q),
    ...createdCategoriesTx(q),
    ...openingBalancesTx(q),
    ...openingStepsTx(q),
    async databaseClockAhead(appNow) {
      const { rows } = await q.query<{ ahead: number }>(
        `SELECT (extract(epoch FROM clock_timestamp()) * 1000 - $1::float8)::float8 AS ahead`,
        [appNow.getTime()],
      );
      return Math.round(rows[0]!.ahead);
    },
    // IMP-14@PoC FR 3: the batch of a file a signed link names (the space's own rows only: row-level security).
    async batchOfFile(batchFileId) {
      const { rows } = await q.query<{ batch_id: string }>(
        `SELECT f.batch_id FROM batch_files f JOIN batches b ON b.household_id = f.household_id AND b.id = f.batch_id
          WHERE f.id = $1 AND b.deleting_at IS NULL
            AND b.id IN (SELECT id FROM batches WHERE ${SEES.replaceAll("$4", "$2")})`,
        [batchFileId, q.viewerId ?? null],
      );
      return rows[0]?.batch_id ?? null;
    },
  };
}

/** A transaction of the module's database bound to one space. */
export function spaceTx(
  db: Pick<ModuleDatabase, "inHousehold">,
  householdId: string,
  scope: BatchScope = "statement",
): SpaceTx {
  return (work) => db.inHousehold(householdId, (q) => work(batchesTx(q, scope)));
}
