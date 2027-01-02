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
 * Which statement counts (FIN-12 FR 17), without the user's answer: a statement not newer than one already counted for
 * the account (`counted`: a later end; the same batch and end; the same statement again) does not overrule it. While the
 * adjustment in effect is one a statement left (`left`), the newest figures are recounted, so transactions the older file
 * added are taken into it. Once the person changed it, the same statement again (or the older of one batch) is refused as
 * «superseded», and an older statement of another batch counts with its own closing balance (AC17). A newer «keep» is
 * the person's answer: the older one is refused. A newer statement still to run is waited for: the account may refuse it.
 *
 * A batch's rollback queues the same job the other way round (`direction: "rollback"`): the adjustment is given back as
 * it was before the step — reversed when the batch created it, its previous amount and date when it changed or removed
 * it — unless the person changed it since; the audit trail says which. When a statement of another batch was counted on
 * top of it, that one takes over what was «before», and the newest statement left is recounted, after the rows skipped as
 * duplicates of the rolled-back batch are written back.
 *
 * A closing balance that leaves the file's «в обробці» rows out (`outside`) is never used as kept: at every use it is the
 * printed figure plus what the account holds now of those operations, dated up to the statement's end.
 */

/** One applied file's closing balance (IMP-17 FR 3, FR 4); the amount is a decimal string in the currency's units. */
export interface StatementBalance {
  readonly batchFileId: string;
  readonly accountId: string;
  readonly end: string;
  readonly closing: string;
  readonly currency: string;
  readonly choice: "update" | "keep" | null;
  /** The printed closing leaves the file's «в обробці» rows out; `closing` is then the figure as it was at plan time. */
  readonly outside?: OutsideRows;
}

export interface OutsideRows {
  /** The bank's printed closing balance. */
  readonly printed: string;
  /** The file's own «в обробці» rows of the statement's currency. */
  readonly rows: readonly number[];
  /** The transactions the account had already, for the rows planned as their duplicates. */
  readonly of: readonly string[];
}

/** Which operations module transactions sums for such a statement. */
export interface OutsideQuery {
  readonly accountId: string;
  readonly currency: string;
  readonly batchId: string;
  readonly batchFileId: string;
  readonly end: string;
  readonly rows: readonly number[];
  readonly of: readonly string[];
  /** The transactions the file's other rows duplicate: the printed balance holds them already. */
  readonly printedOf: readonly string[];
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
  readonly batchId: string;
  readonly batchFileId: string;
  readonly outside?: OutsideRows;
  readonly end: string;
  readonly closing: string;
  readonly choice: "update" | "keep" | null;
  /** False — its own job is still to run. */
  readonly done: boolean;
  /** Of the same batch, or the same end: it speaks for this step's whole statement. */
  readonly covers: boolean;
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
  /** Takes the account's balance steps for this transaction; false — another step of the account runs now. */
  lockAccountSteps(accountId: string): Promise<boolean>;
  /** The step's row, locked until the transaction ends; null — none. */
  lockStep(batchId: string, batchFileId: string): Promise<StatementStep | null>;
  /** The step's row without a lock. */
  step(batchId: string, batchFileId: string): Promise<StatementStep | null>;
  /**
   * The newest pending or done step of the step's account and currency that speaks over it: one that ends later, one of
   * the same batch and end (the greater file id), or a done one with the same end and closing balance; null — none.
   */
  counted(step: StatementStep): Promise<CountedStatement | null>;
  /** Whether a done step of the account and currency left this adjustment (and so not the person). */
  left(step: StatementStep, adjustment: StepAdjustment): Promise<boolean>;
  /**
   * A done step of another batch that started from what this one left takes over its «before»; then the newest done
   * statement of the other batches — null when no step started from this one (`inherit` when this one left none).
   */
  handBefore(
    step: StatementStep,
  ): Promise<Pick<StatementStep, "batchId" | "batchFileId" | "end" | "closing" | "outside"> | null>;
  /** After a step that removed the adjustment: the later steps that found none stand on the recount's outcome. */
  inherit(step: StatementStep, now: StepAdjustment | null): Promise<void>;
  /** The transactions of other batches the file's rows, but `rows`, were skipped as duplicates of. */
  printedOf(batchId: string, batchFileId: string, rows: readonly number[]): Promise<readonly string[]>;
  /** The rows later batches skipped as duplicates of the rolled-back batch are still to be written (restore.ts). */
  restoring(batchId: string): Promise<boolean>;
  /** Every done step's record of the adjustment `from` becomes `to` (a recount after a rollback). */
  relink(step: StatementStep, from: StepAdjustment, to: StepAdjustment | null): Promise<void>;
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
      /** The figure the step ran with, where it differs from the one kept. */
      readonly closing?: string;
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
  /** Module transactions' sum of `OutsideQuery`, a decimal string; a step with `outside` cannot run without it. */
  readonly outsideSum?: (householdId: string, query: OutsideQuery) => Promise<string>;
}

/** The figure of a statement as the account has it now. */
async function figureOf(
  ports: StatementPorts,
  tx: Pick<StatementStepTx, "printedOf">,
  householdId: string,
  statement: OutsideSource,
): Promise<string> {
  const { outside, accountId, currency, batchId, batchFileId, end } = statement;
  if (!outside) return statement.closing;
  if (!ports.outsideSum) throw new Error("statement step: no port for the «в обробці» rows");
  const { rows, of } = outside;
  const printedOf = await tx.printedOf(batchId, batchFileId, rows);
  const query = { accountId, currency, batchId, batchFileId, end, rows, of, printedOf };
  const sum = await ports.outsideSum(householdId, query);
  return Money.of(outside.printed, currency).plus(Money.of(sum, currency)).toDecimalString();
}

type OutsideSource = Pick<
  StatementStep,
  "accountId" | "currency" | "batchId" | "batchFileId" | "end" | "closing" | "outside"
>;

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

/** Whether the stored closing balance is an amount of the step's currency: only such a one is compared as `numeric`. */
function isAmount({ closing, currency }: StatementStep): boolean {
  try {
    Money.of(closing, currency);
    return true;
  } catch {
    return false;
  }
}

/** One run of the job. Throws to be retried (a pending posting, a failure); returns when the step is settled. */
export async function runStatementStep(
  ports: StatementPorts,
  tx: StatementStepTx,
  householdId: string,
  job: StatementJob,
): Promise<void> {
  // One step of an account at a time: what a step reads of the others (the newest, «before») stands until it ends.
  const of = await tx.step(job.batchId, job.batchFileId);
  if (of && !(await tx.lockAccountSteps(of.accountId))) throw new StatementStepRefused("postings-pending");
  if (job.direction === "rollback") return runRollback(ports, tx, householdId, job);
  const { batchId, batchFileId } = job;
  // «Before» is read and kept in a transaction of its own, before the account is touched: a retry after the recount
  // committed still knows what the adjustment was.
  const seen = await ports.own(async (own) => {
    const found = await own.step(batchId, batchFileId);
    // Before «before» is kept: what the newer statement leaves is what this one starts from.
    // A closing balance that is no amount is not compared here; it is refused below.
    if (
      found?.state === "pending" &&
      found.choice === null &&
      isAmount(found) &&
      (await own.counted(found))?.done === false
    )
      throw new StatementStepRefused("postings-pending");
    return found;
  });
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
  if (!isAmount(step)) return refuse("bad-amount");
  // FIN-12 FR 17: without the user's answer, a statement not newer than a counted one never overrules it.
  let figures: StatementBalance = step;
  let own = true;
  const counted = step.choice === null && step.beforeRecorded ? await tx.counted(step) : null;
  if (counted) {
    // The newer one is still to run: wait for its outcome (the account may refuse it, e.g. an end in the future).
    if (!counted.done) throw new StatementStepRefused("postings-pending");
    if (counted.choice === "keep") return refuse("superseded");
    // The adjustment in effect now, not the recorded «before»: a retry must not overrule a later figure of the person.
    const live = await adjustmentNow(ports, householdId, step);
    if (live && (await tx.left(step, live))) {
      const newer = { ...counted, accountId: step.accountId, currency: step.currency };
      figures = { ...step, end: counted.end, closing: await figureOf(ports, tx, householdId, newer) };
      own = false;
    } else if ((live || step.before) && counted.covers) return refuse("superseded");
  }
  if (own) figures = { ...step, closing: await figureOf(ports, tx, householdId, step) };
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
  // The figure used is kept: a rollback compares it with the one on the account's card («keep»).
  await tx.finishStep(batchId, batchFileId, {
    state: "done",
    after: after.adjustment,
    ...(own && step.outside ? { closing: figures.closing } : {}),
  });
}

/** The adjustment in effect; null — none, or no such account. */
async function adjustmentNow(ports: StatementPorts, householdId: string, step: StatementStep) {
  const found = await ports.accounts.adjustment(householdId, step.accountId, step.currency);
  if (found.kind === "postings-pending") throw new StatementStepRefused("postings-pending");
  return found.kind === "found" ? found.adjustment : null;
}

/**
 * The rollback of a step another batch's statement was counted on top of: the newest statement left is recounted, so the
 * adjustment no longer rests on the closing balance rolled back. False — nothing rests on it, or the person's figure.
 */
async function recountRest(
  ports: StatementPorts,
  tx: StatementStepTx,
  householdId: string,
  step: StatementStep,
  actorId: string,
): Promise<boolean> {
  if (step.choice === "keep" || (!step.before && !step.after)) return false;
  const newest = await tx.handBefore(step);
  if (!newest) return false;
  const live = await adjustmentNow(ports, householdId, step);
  // As the statements left it; after a step that removed it — still none, or given back by an earlier run of this job.
  const untouched = step.after
    ? live !== null && (await tx.left(step, live))
    : live === null || same(live, step.before, step.currency);
  if (!untouched) return false;
  // The rows this batch's rollback gives back to later batches come first: the recount needs them in the balance.
  if (await tx.restoring(step.batchId)) throw new StatementStepRefused("postings-pending");
  // A recount cannot create an adjustment: the one this step removed is given back first.
  if (!step.after && !live) {
    const given = await giveBack(ports, householdId, step, actorId);
    if (given.kind === "postings-pending") throw new StatementStepRefused("postings-pending");
    if (given.kind !== "restored") return false;
  }
  const { accountId, currency } = step;
  const closing = await figureOf(ports, tx, householdId, { ...newest, accountId, currency });
  let failure: unknown = null;
  await reconcileStatementBalances(
    ports.accounts,
    householdId,
    actorId,
    [{ accountId, currency, choice: null, end: newest.end, closing }],
    (e) => (failure = e),
  );
  if (failure instanceof StatementStepRefused && failure.refusal !== "postings-pending") {
    if (step.after) return false;
  } else if (failure) throw failure;
  const now = await adjustmentNow(ports, householdId, step);
  if (step.after) await tx.relink(step, live!, now);
  else await tx.inherit(step, now);
  await tx.finishStep(step.batchId, step.batchFileId, { state: "reverted" });
  if (!same(live, now, step.currency))
    await tx.enqueueHandOff(audit(ports, step, actorId, "statement.adjustment", money(live), money(now)));
  return true;
}

/** The account's side of a step's rollback: the adjustment as it was before the step, unless changed since. */
function giveBack(ports: StatementPorts, householdId: string, step: StatementStep, actorId: string) {
  return ports.accounts.rollback(householdId, {
    accountId: step.accountId,
    currency: step.currency,
    statementEnd: step.end,
    closing: step.closing,
    before: step.before,
    after: step.after,
    actorId,
  });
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
  if (await recountRest(ports, tx, householdId, step, job.actorAccountId)) return;
  const result = await giveBack(ports, householdId, step, job.actorAccountId);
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
