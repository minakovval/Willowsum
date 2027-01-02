/**
 * IMP-08@main-flows FR 8, FIN-01@main-flows FR 2 (issue #2687): a balance the apply could not set — the journal had not
 * taken a large file's rows yet — is kept as a step and set by a job once it has. The figure was «today» when the person
 * said it, so it is set only while nothing else has happened to the account since: a figure the person or a newer batch
 * has said is never overwritten, and a journal that holds other operations than it did then is refused (a wrong sum
 * would be worse than none: the account keeps showing «Вказати залишок»).
 */
import type { BalanceOutcome, BalanceToSet } from "./opening-balances.ts";
import type { OpeningBalancesTx } from "./rollback-cleanup.ts";
import type { BatchHandOff } from "./batches.ts";

/** What the apply knows of the account when the person's figure could not be set. */
export interface BalanceSnapshot {
  /** Module accounts' mark of what was said about the balance so far. */
  readonly state: string;
  /** Anything was said about the balance: an opening one, «the operations are the balance», «Оновити залишок». */
  readonly said?: boolean;
  /** The space's «today». */
  readonly day: string;
  /** The sum of the account's operations in the currency as of the apply, a decimal string. */
  readonly operations: string;
}

export interface NewOpeningStep extends BalanceToSet {
  readonly batchId: string;
  readonly actorId: string;
  /** When the apply started. */
  readonly saidAt: Date;
  /** Null — the account could not be read: the step is recorded refused. */
  readonly snapshot: BalanceSnapshot | null;
}

export interface OpeningStep extends NewOpeningStep {
  readonly state: "pending" | "done" | "refused" | "superseded" | "cancelled";
}

export interface OpeningStepTx {
  /**
   * The batch's apply gives these figures: the pending steps of earlier applies for the same account and currency are
   * superseded.
   */
  supersedeOpeningSteps(
    batchId: string,
    saidAt: Date,
    wallets: readonly { readonly accountId: string; readonly currency: string }[],
  ): Promise<void>;
  /**
   * Each step once, with its job when it is pending. One that a later apply already spoke for is superseded, one
   * without a snapshot refused.
   */
  recordOpeningSteps(steps: readonly NewOpeningStep[]): Promise<void>;
  /** The step, locked to the end of the transaction. */
  openingStep(batchId: string, accountId: string, currency: string): Promise<OpeningStep | null>;
  /** The marks the finished steps of the account's currency left (a machine's word, not the person's). */
  openingStatesLeft(accountId: string, currency: string): Promise<readonly string[]>;
  finishOpeningStep(
    step: OpeningStep,
    state: "done" | "refused" | "superseded",
    left?: { readonly refusal?: string; readonly afterState?: string },
  ): Promise<void>;
  /** «Скасувати імпорт»: the batch's pending steps never run; waits for one that is running. */
  cancelOpeningSteps(batchId: string): Promise<void>;
}

/** Module accounts as the job asks it, bound to the job's space. */
export interface OpeningStepAccounts {
  balanceState(accountId: string, currency: string): Promise<{ readonly state: string } | null>;
  setOpeningBalance(
    actorId: string,
    accountId: string,
    balance: { readonly amount: string; readonly currency: string },
    said: {
      readonly day: string;
      readonly operations: string;
      readonly expected: readonly string[];
      readonly keep: (opening: string) => Promise<void>;
    },
  ): Promise<BalanceOutcome>;
  openingBalanceOf(
    accountId: string,
    currency: string,
  ): Promise<{ readonly kind: "read"; readonly amount: string | null } | { readonly kind: "not-found" }>;
}

/** The journal has not taken the account's rows yet: the job waits. */
export class OpeningStepDeferred extends Error {
  constructor() {
    super("the journal has not taken the account's operations yet");
    this.name = "OpeningStepDeferred";
  }
}

export interface OpeningStepPorts {
  readonly accounts: OpeningStepAccounts;
  /** A transaction of its own, committed at once: the figure before the step is kept before the account changes. */
  readonly own: <T>(work: (tx: OpeningBalancesTx) => Promise<T>) => Promise<T>;
  readonly newId: () => string;
  readonly now: () => Date;
}

/** The job's work, in the transaction that holds the step's row locked. */
export async function runOpeningStep(
  ports: OpeningStepPorts,
  tx: OpeningStepTx & { enqueueHandOff(h: BatchHandOff): Promise<void> },
  job: { readonly batchId: string; readonly accountId: string; readonly currency: string },
): Promise<void> {
  const step = await tx.openingStep(job.batchId, job.accountId, job.currency);
  if (!step || step.state !== "pending" || !step.snapshot) return;
  const { accountId, currency } = step;
  const finish = async (
    state: "done" | "refused" | "superseded",
    left?: { refusal?: string; afterState?: string },
  ) => {
    await tx.finishOpeningStep(step, state, left);
    await tx.enqueueHandOff({
      entityId: step.batchId,
      actorAccountId: step.actorId,
      action: "update",
      changeId: ports.newId(),
      changes: [{ field: "openingBalance.state", before: "pending", after: state }],
    });
  };
  const before = await ports.accounts.openingBalanceOf(accountId, currency);
  if (before.kind !== "read") return finish("refused", { refusal: "not-found" });
  await ports.own((own) =>
    own.recordOpeningsBefore(step.batchId, [{ accountId, currency, before: before.amount }], ports.now()),
  );
  const outcome = await ports.accounts.setOpeningBalance(
    step.actorId,
    accountId,
    { amount: step.amount, currency },
    {
      day: step.snapshot.day,
      operations: step.snapshot.operations,
      expected: [step.snapshot.state, ...(await tx.openingStatesLeft(accountId, currency))],
      // Before the account changes: whatever ends the job after that, the cancel knows the batch's figure.
      keep: (after) =>
        ports.own((own) =>
          own.replaceOpeningAfter(step.batchId, { accountId, currency, after }, ports.now()),
        ),
    },
  );
  if (outcome.kind === "postings-pending") throw new OpeningStepDeferred();
  if (outcome.kind === "superseded") return finish("superseded");
  if (outcome.kind !== "set") return finish("refused", { refusal: outcome.kind });
  const left = await ports.accounts.balanceState(accountId, currency);
  return finish("done", left ? { afterState: left.state } : undefined);
}

/** The snapshot as both the route and the recovery take it: module accounts first (it names the space's day). */
export async function balanceSnapshot(
  accounts: {
    balanceState(
      householdId: string,
      accountId: string,
      currency: string,
    ): Promise<{ readonly state: string; readonly said?: boolean; readonly day: string } | null>;
  },
  transactions: {
    walletTotal(
      householdId: string,
      query: {
        readonly accountId: string;
        readonly currency: string;
        readonly batchId: string;
        readonly day: string;
        readonly ageMs: number;
      },
    ): Promise<string>;
  },
  householdId: string,
  input: {
    readonly batchId: string;
    readonly accountId: string;
    readonly currency: string;
    readonly asOf: Date;
  },
  now: Date,
): Promise<BalanceSnapshot | null> {
  const { batchId, accountId, currency, asOf } = input;
  const said = await accounts.balanceState(householdId, accountId, currency);
  if (!said) return null;
  const operations = await transactions.walletTotal(householdId, {
    accountId,
    currency,
    batchId,
    day: said.day,
    // A length of time, not a moment: the rows' times are the database's clock, the apply's is the server's.
    ageMs: Math.max(0, now.getTime() - asOf.getTime()),
  });
  return {
    state: said.state,
    ...(said.said === undefined ? {} : { said: said.said }),
    day: said.day,
    operations,
  };
}
