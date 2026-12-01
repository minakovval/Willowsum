import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type {
  StatementBalance,
  StatementStep,
  StatementStepState,
  StatementStepTx,
  StepAdjustment,
} from "../../application/index.ts";
import { enqueueStatement } from "../queue/job.ts";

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
  before_amount: string | null;
  before_date: string | null;
  after_amount: string | null;
  after_date: string | null;
}

const COLUMNS = `batch_id, batch_file_id, account_id, currency, statement_end::text AS statement_end, closing, choice,
  actor_id, state, refusal, before_recorded, before_amount, before_date::text AS before_date, after_amount,
  after_date::text AS after_date`;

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
  before: adjustment(r.before_amount, r.before_date),
  after: adjustment(r.after_amount, r.after_date),
});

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
    lockStep: (batchId, batchFileId) => read(batchId, batchFileId, true),
    step: (batchId, batchFileId) => read(batchId, batchFileId, false),
    async recordBefore(batchId, batchFileId, before) {
      await q.query(
        `UPDATE statement_steps SET before_recorded = true, before_amount = $4, before_date = $5::date
          WHERE household_id = $1 AND batch_id = $2 AND batch_file_id = $3 AND NOT before_recorded AND state = 'pending'`,
        [h, batchId, batchFileId, before?.amount ?? null, before?.date ?? null],
      );
    },
    async finishStep(batchId, batchFileId, outcome) {
      await q.query(
        `UPDATE statement_steps
            SET state = $4, refusal = $5,
                after_amount = CASE WHEN $6::boolean THEN $7 ELSE after_amount END,
                after_date = CASE WHEN $6::boolean THEN $8::date ELSE after_date END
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
             (household_id, batch_id, batch_file_id, account_id, currency, statement_end, closing, choice, actor_id)
           VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9)
           ON CONFLICT (household_id, batch_id, batch_file_id) DO NOTHING`,
          [h, batchId, s.batchFileId, s.accountId, s.currency, s.end, s.closing, s.choice, actorId],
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
