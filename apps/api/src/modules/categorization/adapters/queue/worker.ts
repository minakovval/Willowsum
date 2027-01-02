import type { z } from "zod";
import type { HouseholdQueryRunner, ModuleDatabase } from "../../../../platform/db/module-db.ts";
import {
  defineJobHandler,
  enqueueJob,
  postgresJobStore,
  requeueDeadJobs,
  type JobContext,
  type WorkerQueue,
} from "../../../../platform/queue/index.ts";
import {
  applyAudit,
  applyHandOff,
  applyMerge,
  applyImportCategories,
  applyRulesToNew,
  carryImportMerged,
  takeCarriedBack,
  derivationJob,
  flagsOnly,
  moveRulesToCategory,
  reliableCategory,
  runPart,
  RUN_PART_SIZE,
  type CategoryAudit,
  type CategoryFactsPort,
  type DerivationDeps,
  type ReviewReleasePort,
  type RuleDeps,
  type RulesAuditLog,
  type TransactionHoldPort,
} from "../../application/index.ts";
import { derivationsRun } from "../db/derivations.ts";
import { rulesTx, shareRules } from "../db/rules.ts";
import { runsTx } from "../db/runs.ts";
import { categorizationTx } from "../db/store.ts";
import {
  AUDIT_JOB,
  CATEGORY_MERGED_JOB,
  HAND_OFF_JOB,
  HISTORY_DERIVATION_JOB,
  IMPORT_MERGED_JOB,
  IMPORT_UNMERGED_JOB,
  RULE_RUN_PART_JOB,
  REVIEW_RELEASE_JOB,
  TRANSACTION_CREATED_JOB,
} from "./job.ts";

/** The jobs whose dead rows the daily recovery puts back; each one is idempotent. */
const JOBS = [
  HAND_OFF_JOB,
  CATEGORY_MERGED_JOB,
  TRANSACTION_CREATED_JOB,
  REVIEW_RELEASE_JOB,
  IMPORT_MERGED_JOB,
  IMPORT_UNMERGED_JOB,
  AUDIT_JOB,
  RULE_RUN_PART_JOB,
  HISTORY_DERIVATION_JOB,
];

/** As liabilities' (#270 item 2): the space's erasure, which deletes the queue rows, waits for this lock. */
async function holdsJob(q: HouseholdQueryRunner, householdId: string, id: string): Promise<boolean> {
  const { rowCount } = await q.query(`SELECT 1 FROM jobs WHERE household_id = $1 AND id = $2 FOR UPDATE`, [
    householdId,
    id,
  ]);
  return (rowCount ?? 0) > 0;
}

/**
 * NFR-04: whether the jobs of new transactions may share one transaction, with the same result as one by one. Not
 * - while a queued one carries a category the user's file names: «як раніше» of the other rows reads it, so the order in
 *   which they commit would show;
 * - while an enabled rule adds tags or flags a transfer: both are written by module transactions, which may then wait for
 *   a row whose holder waits for a category the batch has written — a wait no database sees.
 * The rules stay as read until the batch ends.
 */
async function newTransactionsBatchable(
  q: HouseholdQueryRunner,
  deps: RuleDeps,
  householdId: string,
): Promise<boolean> {
  await shareRules(q);
  const { rowCount } = await q.query(
    `SELECT 1 FROM jobs WHERE household_id = $1 AND name = $2 AND state IN ('queued', 'running')
       AND payload ? 'fileCategoryId' LIMIT 1`,
    [householdId, TRANSACTION_CREATED_JOB.name],
  );
  if ((rowCount ?? 0) > 0) return false;
  const tx = rulesTx(q);
  const rules = (await (tx.rulesForNew ?? tx.rules).call(tx, householdId)).filter((r) => r.enabled);
  if (deps.tags && rules.some((r) => r.tags.length > 0)) return false;
  if (deps.transfers)
    for (const categoryId of new Set(rules.map((r) => r.categoryId)))
      if (await flagsOnly(deps, householdId, { categoryId })) return false;
  return true;
}

/**
 * IMP-04@PoC FR 5 after a rollback (#674): the carry of «Злито з імпортом» onto the bank's row, written in its own
 * categorization transaction while module transactions holds that row (decision 9) — a row whose batch was rolled back
 * (missing for the hold) takes no category, no carry record and no hand-off (no audit entry). The carry commits before
 * the hold ends, so a rollback after it reads the carried category; a job that fails after the carry committed runs it
 * again as a stale event (`staleMergeEvent`), which writes nothing.
 *
 * #976: the categorization connection is taken **before** the hold. A short pool then makes the carry wait with no row
 * held, so a rollback of the row never waits behind a carry that waits for a connection; the hold, once taken, waits
 * for nothing of this module's pool. Its work signals when the carry is written, the categorization transaction
 * commits, and only then does the hold's work return.
 */
export async function carryUnlessRolledBack(
  db: Pick<ModuleDatabase, "inHousehold">,
  transactions: Pick<TransactionHoldPort, "holding">,
  householdId: string,
  merge: Parameters<typeof carryImportMerged>[2],
): Promise<void> {
  let written!: () => void;
  const carried = new Promise<void>((resolve) => (written = resolve));
  let commit!: () => void;
  const committed = new Promise<void>((resolve) => (commit = resolve));
  let hold: Promise<void> | undefined;
  try {
    await db.inHousehold(householdId, async (q) => {
      hold = transactions.holding(householdId, [merge.transactionId], async (facts) => {
        if (facts.has(merge.transactionId)) await carryImportMerged(categorizationTx(q), householdId, merge);
        written();
        // The hold ends only after the categorization transaction has ended (committed, or rolled back on a failure).
        await committed;
      });
      // A hold that fails before the carry is written (or with it) fails this transaction: nothing is committed.
      await Promise.race([carried, hold]);
    });
  } finally {
    commit();
    if (hold) await Promise.allSettled([hold]);
  }
  // A failure of the hold after the carry committed fails the job; its rerun is a stale event and writes nothing.
  await hold;
}

/**
 * The worker's categorization queue (src/wiring.ts): the store in the categorization schema, the hand-off's handler
 * (the audit entry through the audit log's public interface, ADR-0015, holding the job's row lock), the merge's (the
 * transactions and the rules of the merged category, BUD-01 FR 8, BUD-14 FR 10), the rules of a new transaction
 * (BUD-14 FR 8), the category of a merge on import (IMP-04 FR 5) and the audit entries of the rules.
 */
export function categorizationWorkerQueue(
  db: ModuleDatabase,
  audit: CategoryAudit,
  categories: CategoryFactsPort,
  rules: {
    readonly deps: RuleDeps;
    readonly audit: RulesAuditLog;
    /** The release flag of the rules (CICD-06): off — a new transaction takes nothing from a rule. */
    readonly enabled: (householdId: string) => Promise<boolean>;
    /** BUD-01 FR 4 (flag `categorization.import-categories`): off or absent — an imported row keeps its rules' result. */
    readonly importEnabled?: (householdId: string) => Promise<boolean>;
    /** BUD-14 FR 7: the time a run ends (the start of its 7 days of «Відмінити»). */
    readonly clock: { now(): number };
  },
  /** BUD-21 FR 10: the derivation's ports; without them a derivation job fails and stays for the recovery. */
  derivations?: DerivationDeps,
  /** #674: module transactions' hold — a carry after the bank's row was rolled back writes nothing (`carryUnlessRolledBack`). */
  transactions?: Pick<TransactionHoldPort, "holding">,
  /** BUD-12: module transactions' release from «До розбору»; without it every imported row waits there. */
  review?: ReviewReleasePort,
): WorkerQueue {
  /** One call for a whole batch: module transactions reads what the rows share once. */
  const release = async (
    jobs: readonly JobContext<z.infer<typeof REVIEW_RELEASE_JOB.schema>>[],
    q: HouseholdQueryRunner,
  ): Promise<void> => {
    if (!review) throw new Error("categorization: no review release port wired");
    const householdId = jobs[0]!.householdId;
    const decided = new Map(jobs.map((job) => [job.payload.transactionId, job.payload]));
    await review.release(householdId, [...decided.keys()], async (ids) => {
      const now = await categorizationTx(q).read(householdId, ids);
      return new Set(
        ids.filter((id) => {
          const was = decided.get(id);
          const is = now.get(id);
          return !!was && is?.categoryId === was.categoryId && is.version === was.version;
        }),
      );
    });
  };
  return {
    // The heavy history derivation works in transactions of its own and holds nothing in the job's: no row lock, so the
    // erasure does not wait for its minutes.
    store: postgresJobStore(db, { jobRowFirst: (job) => !job.heavy }),
    handlers: [
      defineJobHandler({
        job: HAND_OFF_JOB,
        run: async (job, q) => {
          if (await holdsJob(q, job.householdId, job.id))
            await applyHandOff(audit, job.householdId, job.payload);
        },
      }),
      defineJobHandler({
        job: CATEGORY_MERGED_JOB,
        run: async (job, q) => {
          await applyMerge(categorizationTx(q), categories, job.householdId, job.payload, {
            moveRules: (householdId, sourceId, targetId) =>
              moveRulesToCategory(rulesTx(q), householdId, sourceId, targetId),
          });
        },
      }),
      defineJobHandler({
        job: TRANSACTION_CREATED_JOB,
        batchable: (jobs, q) => newTransactionsBatchable(q, rules.deps, jobs[0]!.householdId),
        run: async (job, q) => {
          // The routes answer 404 with the flag off, so nobody could switch a rule off: no rule applies either.
          const outcome = (await rules.enabled(job.householdId))
            ? await applyRulesToNew(
                categorizationTx(q),
                rulesTx(q),
                rules.deps,
                job.householdId,
                job.payload.transactionId,
              )
            : "none";
          // Another writer inserted the row first (a change by hand): run again, which then sees it.
          if (outcome === "conflict") throw new Error("categorization.transaction-created: version conflict");
          // BUD-01 FR 4, AC1, AC9–AC11: after the rules — «як раніше», the bank's category, the dictionary.
          // G6 part 2: the category the user's file names is set whatever the flag says (the row is not in «До розбору»).
          const full = !!rules.importEnabled && (await rules.importEnabled(job.householdId));
          const fileCategoryId = job.payload.fileCategoryId;
          if (full || fileCategoryId !== undefined) {
            const imported = await applyImportCategories(
              categorizationTx(q),
              rulesTx(q),
              rules.deps,
              job.householdId,
              job.payload.transactionId,
              fileCategoryId === undefined ? undefined : { categoryId: fileCategoryId, only: !full },
            );
            if (imported === "conflict")
              throw new Error("categorization.transaction-created: version conflict");
          }
          // BUD-12: a reliable category lets the row of an import leave «До розбору» — asked in a job of its own.
          if (full && review) {
            const { transactionId } = job.payload;
            const decided = await reliableCategory(
              categorizationTx(q),
              rules.deps,
              job.householdId,
              transactionId,
            );
            if (decided)
              await enqueueJob(q, REVIEW_RELEASE_JOB, `${transactionId}:${decided.version}`, {
                transactionId,
                ...decided,
              });
          }
        },
      }),
      defineJobHandler({
        job: REVIEW_RELEASE_JOB,
        run: (job, q) => release([job], q),
        runMany: release,
      }),
      defineJobHandler({
        job: IMPORT_MERGED_JOB,
        run: async (job, q) => {
          if (transactions) await carryUnlessRolledBack(db, transactions, job.householdId, job.payload);
          else await carryImportMerged(categorizationTx(q), job.householdId, job.payload);
        },
      }),
      defineJobHandler({
        job: IMPORT_UNMERGED_JOB,
        run: async (job, q) => {
          await takeCarriedBack(categorizationTx(q), job.householdId, job.payload);
        },
      }),
      defineJobHandler({
        job: RULE_RUN_PART_JOB,
        run: async (job, q) => {
          // A run already begun goes on with the flag off: it was the user's choice and «Відмінити» needs its records.
          await runPart(categorizationTx(q), rulesTx(q), runsTx(q), rules.deps, {
            householdId: job.householdId,
            runId: job.payload.runId,
            limit: RUN_PART_SIZE,
            now: rules.clock.now(),
            chain: true,
          });
        },
      }),
      defineJobHandler({
        job: HISTORY_DERIVATION_JOB,
        // BUD-21 FR 10: the run in units of work of its own (the progress commits as it moves; the suggestions and
        // the end under the run's lock), so a run the request already finished is left as it is.
        run: async (job) => {
          if (!derivations) throw new Error("categorization: no history derivation ports wired");
          await derivationJob(derivations, derivationsRun(db), job.householdId, job.payload.derivationId);
        },
      }),
      defineJobHandler({
        job: AUDIT_JOB,
        run: async (job, q) => {
          if (await holdsJob(q, job.householdId, job.id))
            await applyAudit(rules.audit, job.householdId, job.payload);
        },
      }),
    ],
  };
}

/**
 * The scheduler's daily recovery (src/wiring.ts, `categorization.recovery`; ADR-0015, #249): the space's dead jobs go
 * back in the queue before the retention cleanup. All are idempotent (a keyed entry; a merge moves only what still has
 * the merged category; the rules of a new transaction change nothing a second time).
 */
export async function requeueDeadJobsOf(db: ModuleDatabase, householdId: string): Promise<number> {
  let requeued = 0;
  for (const job of JOBS) requeued += await requeueDeadJobs(db, householdId, job.name);
  return requeued;
}
