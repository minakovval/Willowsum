import { Money } from "@willowsum/domain-kernel";
import type { BatchHandOff } from "./batches.ts";

/**
 * The balance step of an applied batch (IMP-17@PoC FR 3, FR 4; review round 1 of #876, lead decision 2026-12-01): each
 * file that printed a closing balance leaves a row (`statement_steps`) and the job `import-sessions.statement-balance`
 * in the apply's own transaction, so a crash after the commit loses nothing and the step never depends on the apply's
 * response. The job hands the figures to the account (`AccountStatements.reconcile`): «postings-pending» fails the job
 * (the worker retries it with backoff), a permanent refusal (not found, closed, bad date, permanent adjustment, a
 * malformed amount) is recorded on the step and in the batch's audit trail, never dropped. The step is idempotent: a
 * finished step is not run again, and the account's recount is the same figures again (one adjustment).
 *
 * A statement that is not newer than one already counted for the account (FIN-12 FR 17: an older statement imported
 * after a newer one, the same statement again, the older of two in one batch) does not overrule it (`counted`): the
 * newer figures are recounted while the adjustment is still the one they left, so transactions the older file added are
 * taken into it; otherwise the adjustment stays as it is and the step is refused as «superseded».
 *
 * A batch's rollback queues the same job the other way round (`direction: "rollback"`): the adjustment is given back as
 * it was before the step — reversed when the batch created it, its previous amount and date when it changed or removed
 * it — unless the person changed it since; the audit trail says which.
 */

/** One applied file's closing balance (IMP-17 FR 3, FR 4); the amount is a decimal string in the currency's units. */
export interface StatementBalance {
  readonly batchFileId: string;
  readonly accountId: string;
  readonly end: string;
  readonly closing: string;
  readonly currency: string;
  readonly choice: "update" | "keep" | null;
}

export type StatementStepState = "pending" | "done" | "refused" | "cancelled" | "reverted" | "revert-skipped";

/** An adjustment as the step keeps it (amount a decimal string, date `YYYY-MM-DD`); null — none. */
export interface StepAdjustment {
  readonly amount: string;
  readonly date: string;
}

/** The step's row. */
export interface StatementStep extends StatementBalance {
  readonly batchId: string;
  readonly actorId: string;
  readonly state: StatementStepState;
  readonly refusal: string | null;
  readonly beforeRecorded: boolean;
  readonly before: StepAdjustment | null;
  readonly after: StepAdjustment | null;
}

/** A statement of the account and currency that already speaks for what a step's statement covers. */
export interface CountedStatement {
  readonly end: string;
  readonly closing: string;
  readonly choice: "update" | "keep" | null;
  /** False — its own job is still to run. */
  readonly done: boolean;
  readonly after: StepAdjustment | null;
}

/** The payload of `import-sessions.statement-balance`: ids only, never a value of the file. */
export interface StatementJob {
  readonly batchId: string;
  readonly batchFileId: string;
  readonly direction: "apply" | "rollback";
  /** The person whose action it is: who applied, who rolled back. */
  readonly actorAccountId: string;
}

/** The step's rows in this module's transaction (adapters/db/statements.ts). */
export interface StatementStepTx {
  /** The step's row, locked until the transaction ends; null — none. */
  lockStep(batchId: string, batchFileId: string): Promise<StatementStep | null>;
  /** The step's row without a lock. */
  step(batchId: string, batchFileId: string): Promise<StatementStep | null>;
  /**
   * The newest pending or done step of the step's account and currency that speaks over it: one that ends later, one of
   * the same batch and end (the greater file id), or a done one with the same end and closing balance; null — none.
   */
  counted(step: StatementStep): Promise<CountedStatement | null>;
  /** Records the adjustment before the step, once (a second call changes nothing). */
  recordBefore(batchId: string, batchFileId: string, before: StepAdjustment | null): Promise<void>;
  /** Ends the step in `state`, with the adjustment it left (a done step). */
  finishStep(
    batchId: string,
    batchFileId: string,
    outcome: {
      readonly state: StatementStepState;
      readonly refusal?: string;
      readonly after?: StepAdjustment | null;
    },
  ): Promise<void>;
  enqueueHandOff(handOff: BatchHandOff): Promise<void>;
}

/** What `accounts` offers for a statement's balance, by shape (`AccountStatements`). */
export interface StatementAccounts {
  reconcile(
    householdId: string,
    statement: {
      readonly accountId: string;
      readonly statementEnd: string;
      readonly closingBalance: Money;
      readonly choice?: "update" | "keep";
      readonly actorId?: string;
    },
  ): Promise<unknown>;
  adjustment(
    householdId: string,
    accountId: string,
    currency: string,
  ): Promise<
    | { readonly kind: "found"; readonly adjustment: StepAdjustment | null }
    | { readonly kind: "not-found" | "postings-pending" }
  >;
  rollback(
    householdId: string,
    input: {
      readonly accountId: string;
      readonly currency: string;
      readonly statementEnd: string;
      readonly closing: string;
      readonly before: StepAdjustment | null;
      readonly after: StepAdjustment | null;
      readonly actorId: string;
    },
  ): Promise<{ readonly kind: string }>;
}

export interface StatementPorts {
  readonly accounts: StatementAccounts;
  /** A transaction of this module that commits at once (not the job's): the record of «before» survives a retry. */
  readonly own: <T>(work: (tx: StatementStepTx) => Promise<T>) => Promise<T>;
  readonly newId: () => string;
}

/** The accounts refused a statement's balance step; `refusal` carries the class only, never a value (П-10). */
export class StatementStepRefused extends Error {
  readonly refusal: string;
  constructor(refusal: string) {
    super("statement balance step refused");
    this.name = "StatementStepRefused";
    this.refusal = refusal;
  }
}

const REFUSALS: ReadonlySet<string> = new Set([
  "postings-pending",
  "not-found",
  "closed",
  "bad-date",
  "permanent",
]);

/**
 * Each statement's closing balance goes to its account — «update» creates or changes the one adjustment, «keep» leaves
 * the difference on the card, no choice recounts a temporary adjustment. A refusal or a failure of one file is handed to
 * `failed` and never stops the others (a refusal is an answer, not an exception: the user's choice must not vanish
 * silently).
 */
export async function reconcileStatementBalances(
  accounts: Pick<StatementAccounts, "reconcile">,
  householdId: string,
  actorId: string,
  statements: readonly Omit<StatementBalance, "batchFileId">[],
  failed: (error: unknown) => void,
): Promise<void> {
  for (const s of statements)
    try {
      const result = await accounts.reconcile(householdId, {
        accountId: s.accountId,
        statementEnd: s.end,
        closingBalance: Money.of(s.closing, s.currency),
        ...(s.choice ? { choice: s.choice, actorId } : {}),
      });
      const kind = (result as { kind?: unknown } | null)?.kind;
      if (typeof kind === "string" && REFUSALS.has(kind)) failed(new StatementStepRefused(kind));
    } catch (error) {
      failed(error);
    }
}

const money = (a: StepAdjustment | null) => a?.amount ?? "none";

const same = (a: StepAdjustment | null, b: StepAdjustment | null, currency: string) =>
  a === null || b === null
    ? a === b
    : a.date === b.date && Money.of(a.amount, currency).equals(Money.of(b.amount, currency));

function audit(
  ports: Pick<StatementPorts, "newId">,
  step: StatementStep,
  actorId: string,
  field: string,
  before: string | null,
  after: string,
): BatchHandOff {
  return {
    entityId: step.batchId,
    actorAccountId: actorId,
    action: "update",
    changeId: ports.newId(),
    changes: [{ field, before, after }],
  };
}

/** One run of the job. Throws to be retried (a pending posting, a failure); returns when the step is settled. */
export async function runStatementStep(
  ports: StatementPorts,
  tx: StatementStepTx,
  householdId: string,
  job: StatementJob,
): Promise<void> {
  if (job.direction === "rollback") return runRollback(ports, tx, householdId, job);
  const { batchId, batchFileId } = job;
  // «Before» is read and kept in a transaction of its own, before the account is touched: a retry after the recount
  // committed still knows what the adjustment was.
  const seen = await ports.own((own) => own.step(batchId, batchFileId));
  if (seen?.state === "pending" && !seen.beforeRecorded) {
    const found = await ports.accounts.adjustment(householdId, seen.accountId, seen.currency);
    if (found.kind === "postings-pending") throw new StatementStepRefused("postings-pending");
    // Not found: the step below records the refusal.
    if (found.kind === "found") {
      const before = found.adjustment;
      await ports.own((own) => own.recordBefore(batchId, batchFileId, before));
    }
  }
  const step = await tx.lockStep(batchId, batchFileId);
  if (!step || step.state !== "pending") return;
  const refuse = async (refusal: string) => {
    await tx.finishStep(batchId, batchFileId, { state: "refused", refusal });
    await tx.enqueueHandOff(audit(ports, step, step.actorId, "statement.refused", step.choice, refusal));
  };
  try {
    Money.of(step.closing, step.currency);
  } catch {
    return refuse("bad-amount");
  }
  // FIN-12 FR 17: without the user's answer, a statement not newer than a counted one never overrules it.
  let figures: StatementBalance = step;
  const counted = step.choice === null && step.beforeRecorded ? await tx.counted(step) : null;
  if (counted) {
    if (!counted.done || counted.choice === "keep" || !same(counted.after, step.before, step.currency))
      return refuse("superseded");
    figures = { ...step, end: counted.end, closing: counted.closing };
  }
  let failure: unknown = null;
  await reconcileStatementBalances(
    ports.accounts,
    householdId,
    step.actorId,
    [figures],
    (e) => (failure = e),
  );
  if (failure instanceof StatementStepRefused) {
    if (failure.refusal === "postings-pending") throw failure;
    return refuse(failure.refusal);
  }
  if (failure) throw failure;
  const after = await ports.accounts.adjustment(householdId, step.accountId, step.currency);
  if (after.kind !== "found") {
    if (after.kind === "postings-pending") throw new StatementStepRefused("postings-pending");
    return refuse("not-found");
  }
  await tx.finishStep(batchId, batchFileId, { state: "done", after: after.adjustment });
}

async function runRollback(
  ports: StatementPorts,
  tx: StatementStepTx,
  householdId: string,
  job: StatementJob,
): Promise<void> {
  const { batchId, batchFileId } = job;
  const step = await tx.lockStep(batchId, batchFileId);
  if (!step) return;
  // Not run yet: it never will (the apply job finds it cancelled).
  if (step.state === "pending") return tx.finishStep(batchId, batchFileId, { state: "cancelled" });
  if (step.state !== "done") return;
  const result = await ports.accounts.rollback(householdId, {
    accountId: step.accountId,
    currency: step.currency,
    statementEnd: step.end,
    closing: step.closing,
    before: step.before,
    after: step.after,
    actorId: job.actorAccountId,
  });
  if (result.kind === "postings-pending") throw new StatementStepRefused("postings-pending");
  if (result.kind === "restored" || result.kind === "none") {
    await tx.finishStep(batchId, batchFileId, { state: "reverted" });
    if (result.kind === "restored")
      await tx.enqueueHandOff(
        audit(ports, step, job.actorAccountId, "statement.adjustment", money(step.after), money(step.before)),
      );
    return;
  }
  // The person changed the adjustment since, or the account is gone or closed: it stays, and the trail says so.
  await tx.finishStep(batchId, batchFileId, { state: "revert-skipped", refusal: result.kind });
  await tx.enqueueHandOff(
    audit(ports, step, job.actorAccountId, "statement.rollback", money(step.after), result.kind),
  );
}
