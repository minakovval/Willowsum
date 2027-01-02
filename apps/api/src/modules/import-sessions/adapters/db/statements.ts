import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type {
  OutsideRows,
  StatementBalance,
  StatementStep,
  StatementStepState,
  StatementStepTx,
  StepAdjustment,
} from "../../application/index.ts";
import { enqueueStatement, RESTORE_JOB } from "../queue/job.ts";

interface Row {
  batch_id: string;
  batch_file_id: string;
  account_id: string;
  currency: string;
  statement_end: string;
  closing: string;
  choice: "update" | "keep" | null;
  actor_id: string;
  state: StatementStepState;
  refusal: string | null;
  before_recorded: boolean;
  before_delta: string | null;
  before_date: string | null;
  after_delta: string | null;
  after_date: string | null;
  outside: OutsideRows | null;
}

const COLUMNS = `batch_id, batch_file_id, account_id, currency, statement_end::text AS statement_end, closing, choice,
  actor_id, state, refusal, before_recorded, before_delta, before_date::text AS before_date, after_delta,
  after_date::text AS after_date, outside`;

const adjustment = (amount: string | null, date: string | null): StepAdjustment | null =>
  amount !== null && date !== null ? { amount, date } : null;

const step = (r: Row): StatementStep => ({
  batchId: r.batch_id,
  batchFileId: r.batch_file_id,
  accountId: r.account_id,
  currency: r.currency,
  end: r.statement_end,
  closing: r.closing,
  choice: r.choice,
  actorId: r.actor_id,
  state: r.state,
  refusal: r.refusal,
  beforeRecorded: r.before_recorded,
  before: adjustment(r.before_delta, r.before_date),
  after: adjustment(r.after_delta, r.after_date),
  ...(r.outside ? { outside: r.outside } : {}),
});

const APPLIED = (s: string) =>
  `(SELECT a.applied_at FROM batch_applications a WHERE a.household_id = ${s}.household_id AND a.batch_id = ${s}.batch_id)`;
/** Which statement of an account is the newest: the later end, of the same end the one applied later. */
const NEWEST = `statement_end DESC, ${APPLIED("s")} DESC NULLS LAST, batch_id DESC, batch_file_id DESC`;
const OTHERS = `household_id = $1 AND account_id = $2 AND currency = $3 AND state = 'done' AND batch_id <> $4`;
/** Done steps of batches applied since this one that found no adjustment and left none (it had removed it). */
const UNADJUSTED = `${OTHERS} AND choice IS DISTINCT FROM 'keep' AND before_delta IS NULL AND after_delta IS NULL
  AND ${APPLIED("s")} >= (SELECT applied_at FROM batch_applications WHERE household_id = $1 AND batch_id = $4)`;

/** IMP-17 FR 3, FR 4: the balance steps of applied batches (migration 0019) and their jobs, in the caller's transaction. */
export function statementsTx(q: HouseholdQueryRunner): StatementStepTx & {
  recordStatements(batchId: string, actorId: string, statements: readonly StatementBalance[]): Promise<void>;
  enqueueStatementRollbacks(batchId: string, actorId: string): Promise<void>;
} {
  const h = q.householdId;
  const read = async (batchId: string, batchFileId: string, lock: boolean) => {
    const { rows } = await q.query<Row>(
      `SELECT ${COLUMNS} FROM statement_steps WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3${
        lock ? " FOR UPDATE" : ""
      }`,
      [h, batchId, batchFileId],
    );
    return rows[0] ? step(rows[0]) : null;
  };
  return {
    async lockAccountSteps(accountId) {
      const { rows } = await q.query<{ ok: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtextextended('import-sessions.statement-steps:' || $1 || ':' || $2, 0)) AS ok`,
        [h, accountId],
      );
      return rows[0]?.ok === true;
    },
    lockStep: (batchId, batchFileId) => read(batchId, batchFileId, true),
    step: (batchId, batchFileId) => read(batchId, batchFileId, false),
    async counted(of) {
      const { rows } = await q.query<{
        batch_id: string;
        batch_file_id: string;
        outside: OutsideRows | null;
        statement_end: string;
        closing: string;
        choice: "update" | "keep" | null;
        done: boolean;
        covers: boolean;
      }>(
        `SELECT batch_id, batch_file_id, outside, statement_end::text AS statement_end, closing, choice,
                state = 'done' AS done,
                (batch_id = $4 OR statement_end = $6::date) AS covers
           FROM statement_steps s
          WHERE household_id = $1 AND account_id = $2 AND currency = $3 AND state IN ('pending', 'done')
            AND (batch_id, batch_file_id) <> ($4::uuid, $5::uuid)
            AND (statement_end > $6::date
              OR (statement_end = $6::date AND batch_id = $4 AND batch_file_id > $5)
              OR (statement_end = $6::date AND state = 'done' AND COALESCE(outside->>'printed', closing)::numeric = $7::numeric))
          ORDER BY statement_end DESC, state = 'done' DESC, ${NEWEST}
          LIMIT 1`,
        // «The same statement again»: by the printed figures, which the account's operations do not move.
        [h, of.accountId, of.currency, of.batchId, of.batchFileId, of.end, of.outside?.printed ?? of.closing],
      );
      const r = rows[0];
      return r
        ? {
            batchId: r.batch_id,
            batchFileId: r.batch_file_id,
            ...(r.outside ? { outside: r.outside } : {}),
            end: r.statement_end,
            closing: r.closing,
            choice: r.choice,
            done: r.done,
            covers: r.covers,
          }
        : null;
    },
    async printedOf(batchId, batchFileId, outside) {
      const { rows } = await q.query<{ id: string }>(
        `SELECT DISTINCT of_transaction_id AS id FROM skipped_rows
          WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3 AND of_transaction_id IS NOT NULL
            AND restored_at IS NULL AND row_number <> ALL($4::int[])`,
        [h, batchId, batchFileId, outside],
      );
      return rows.map((r) => r.id);
    },
    async left(of, a) {
      // A statement's adjustment is dated a statement's end; one it did not touch is the person's.
      const { rowCount } = await q.query(
        `SELECT 1 FROM statement_steps
          WHERE household_id = $1 AND account_id = $2 AND currency = $3 AND state = 'done'
            AND choice IS DISTINCT FROM 'keep' AND after_delta::numeric = $4::numeric AND after_date = $5::date
          LIMIT 1`,
        [h, of.accountId, of.currency, a.amount, a.date],
      );
      return (rowCount ?? 0) > 0;
    },
    async handBefore(of) {
      const ids = [h, of.accountId, of.currency, of.batchId];
      if (of.after) {
        // A step that changed nothing stands first: the later ones keep starting from what it left.
        const { rowCount } = await q.query(
          `UPDATE statement_steps SET before_delta = $7, before_date = $8::date
            WHERE household_id = $1 AND (batch_id, batch_file_id) = (
              SELECT batch_id, batch_file_id FROM statement_steps
               WHERE ${OTHERS} AND before_delta::numeric = $5::numeric AND before_date = $6::date
               ORDER BY (after_delta::numeric = $5::numeric AND after_date = $6::date) IS TRUE DESC, batch_id, batch_file_id
               LIMIT 1)`,
          [...ids, of.after.amount, of.after.date, of.before?.amount ?? null, of.before?.date ?? null],
        );
        if (!rowCount) return null;
      } else {
        const found = await q.query(`SELECT 1 FROM statement_steps s WHERE ${UNADJUSTED} LIMIT 1`, ids);
        if (!found.rows.length) return null;
      }
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM statement_steps s
          WHERE ${OTHERS} AND choice IS DISTINCT FROM 'keep'
          ORDER BY ${NEWEST} LIMIT 1`,
        ids,
      );
      return rows[0] ? step(rows[0]) : null;
    },
    async inherit(of, now) {
      // The first of them takes over this step's «before», the others stand on what the recount left.
      await q.query(
        `WITH found AS (
           SELECT batch_id, batch_file_id, row_number() OVER (ORDER BY ${NEWEST}) AS n
             FROM statement_steps s WHERE ${UNADJUSTED})
         UPDATE statement_steps t
            SET before_delta = CASE WHEN f.n = 1 THEN $5 ELSE $7 END,
                before_date = CASE WHEN f.n = 1 THEN $6::date ELSE $8::date END,
                after_delta = $7, after_date = $8::date
           FROM found f
          WHERE t.household_id = $1 AND t.batch_id = f.batch_id AND t.batch_file_id = f.batch_file_id`,
        [
          h,
          of.accountId,
          of.currency,
          of.batchId,
          of.before?.amount ?? null,
          of.before?.date ?? null,
          now?.amount ?? null,
          now?.date ?? null,
        ],
      );
    },
    async restoring(batchId) {
      const { rows } = await q.query(
        `SELECT 1 FROM jobs WHERE household_id = $1 AND name = $2 AND dedupe_key = $3
            AND state IN ('queued', 'running')`,
        [h, RESTORE_JOB.name, `restore:${batchId}`],
      );
      return rows.length > 0;
    },
    async relink(of, from, to) {
      const values = [
        h,
        of.accountId,
        of.currency,
        from.amount,
        from.date,
        to?.amount ?? null,
        to?.date ?? null,
      ];
      await q.query(
        `UPDATE statement_steps SET before_delta = $6, before_date = $7::date
          WHERE household_id = $1 AND account_id = $2 AND currency = $3 AND state = 'done'
            AND before_delta::numeric = $4::numeric AND before_date = $5::date`,
        values,
      );
      await q.query(
        `UPDATE statement_steps SET after_delta = $6, after_date = $7::date
          WHERE household_id = $1 AND account_id = $2 AND currency = $3 AND state = 'done'
            AND after_delta::numeric = $4::numeric AND after_date = $5::date`,
        values,
      );
    },
    async recordBefore(batchId, batchFileId, before) {
      await q.query(
        `UPDATE statement_steps SET before_recorded = true, before_delta = $4, before_date = $5::date
          WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3 AND NOT before_recorded AND state = 'pending'`,
        [h, batchId, batchFileId, before?.amount ?? null, before?.date ?? null],
      );
    },
    async finishStep(batchId, batchFileId, outcome) {
      await q.query(
        `UPDATE statement_steps
            SET state = $4, refusal = $5,
                after_delta = CASE WHEN $6::boolean THEN $7 ELSE after_delta END,
                after_date = CASE WHEN $6::boolean THEN $8::date ELSE after_date END,
                closing = COALESCE($9, closing)
          WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3`,
        [
          h,
          batchId,
          batchFileId,
          outcome.state,
          outcome.refusal ?? null,
          outcome.after !== undefined,
          outcome.after?.amount ?? null,
          outcome.after?.date ?? null,
          outcome.closing ?? null,
        ],
      );
    },
    async enqueueHandOff() {
      throw new Error("statementsTx: the hand-off goes through batchesTx");
    },
    async recordStatements(batchId, actorId, statements) {
      for (const s of statements) {
        await q.query(
          `INSERT INTO statement_steps
             (household_id, batch_id, batch_file_id, account_id, currency, statement_end, closing, choice, actor_id,
              outside)
           VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10::jsonb)
           ON CONFLICT (household_id, batch_id, batch_file_id) DO NOTHING`,
          [
            h,
            batchId,
            s.batchFileId,
            s.accountId,
            s.currency,
            s.end,
            s.closing,
            s.choice,
            actorId,
            s.outside ? JSON.stringify(s.outside) : null,
          ],
        );
        await enqueueStatement(q, {
          batchId,
          batchFileId: s.batchFileId,
          direction: "apply",
          actorAccountId: actorId,
        });
      }
    },
    async enqueueStatementRollbacks(batchId, actorId) {
      const { rows } = await q.query<{ batch_file_id: string }>(
        `SELECT batch_file_id FROM statement_steps
          WHERE household_id = $1 AND batch_id = $2 AND state IN ('pending', 'done') ORDER BY batch_file_id`,
        [h, batchId],
      );
      for (const r of rows)
        await enqueueStatement(q, {
          batchId,
          batchFileId: r.batch_file_id,
          direction: "rollback",
          actorAccountId: actorId,
        });
    },
  };
}
