// Public interface of the transactions module (ARC-01 FR 2). Other modules import only this file.
import { createPairing, type TransactionPairing } from "./adapters/bulk/pairing.ts";
import { createOneSidedBulkActions } from "./adapters/bulk/one-sided.ts";
import type { Money } from "@willowsum/domain-kernel";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import { countUnfinishedJobs, type WorkerQueue } from "../../platform/queue/index.ts";
import type { AuditLog } from "../audit/index.ts";
import {
  lockAccounts,
  type MergeTransactions,
  type PendingPostings,
  type WalletUsage,
} from "../accounts/index.ts";
import type { CategoryUsage } from "../categories/index.ts";
import { ApiProblem } from "../../platform/http/problem.ts";
import {
  accountPaymentTotals,
  accountsPaidIn,
  paymentsToAccounts,
  budgetFirstDate,
  budgetLastDate,
  budgetRows,
  transfersDatedIn,
  categoriesInParts,
  transactionsWithPartIn,
  categorizableFacts,
  counterpartiesOf,
  counterpartyCounts,
  recurringBreaks,
  recurringHasTransactions,
  recurringHistory,
  recurringMatching,
  recurringWindowHistory,
  subaccountsInUse,
  subaccountsInLiveUse,
  walletsInLiveUse,
  eraseHouseholdTransactions,
  HAND_OFF_JOB,
  journaledRows,
  requeueDeadHandOffs,
  settleAccountHandOffs,
  unsettledAccountHandOffs,
  releaseAudited,
  transactionAudit,
  transactionsList,
  transactionsRoutes,
  transactionsWorkerQueue,
  transactionsTx,
  transferCandidates,
  transfersBetween,
  counterpartCandidates,
  duplicateCandidates,
  type StoredDoubt,
  createdUndispatched,
  importBatchTransactions,
  importNewest,
  importWritten,
  importWalletTotal,
  type ImportedListed,
  type ImportedNewestQuery,
  type ImportedWritten,
  reversalsPending,
  importCandidates,
  sheetAccounts,
  SHEET_ACCOUNTS_MAX,
  operationMatches,
  OPERATION_ACCOUNTS_MAX,
  OPERATION_ROWS_MAX,
  type AccountOperationsHeld,
  type AskedOperation,
  importRollbackTx,
  rolledBackAmong,
  rolledBackBatchIds,
  importWriteTx,
  transactionRows,
  ruleCandidates,
  ruleInputsOf,
  expensesAround,
  tableTransferIds,
  distinctCounterparties,
  idsOfCounterparties,
  confirmGroup,
  reopenConfirmed,
  type ConfirmedRow,
  isQueued,
  reviewQueueMembers,
  reviewQueueSlices,
  reviewQueueTexts,
  type CandidateSide,
  type ChosenSide,
  type CounterpartSide,
  type DuplicateSide,
  type ImportCandidate,
  type ImportCandidatesQuery,
  importOrigin,
  importOutsideSum,
  type ImportOrigin,
  type ImportBatchTransaction,
  type ImportBatchTransactionsQuery,
  type RuleInput,
  type NearbyExpense,
} from "./adapters/index.ts";
import {
  countedInWindow,
  countedLastDate,
  spendCandidates,
  type CountedTransaction,
  type SpendCandidate,
  type SpendCandidatesAfter,
} from "./adapters/db/goal-reads.ts";
import {
  operationsOnAccounts,
  transfersInPeriod,
  type AccountOperation,
  type MovementSide,
} from "./adapters/db/cashflow-reads.ts";
import {
  confirmedPairs,
  manualPairSides,
  oneSidedTransfers,
  pairingSingles,
  joinedTransferCount,
  obviousFacts,
  pairingTexts,
  tableTransferSides,
  type ConfirmedPair,
  type ManualSidesQuery,
  type OneSidedSide,
  type PairListSide,
  type SingleSide,
  type SinglesMarkers,
} from "./adapters/db/pair-reads.ts";
import { refundCandidates, refundSides, type RefundSideRow } from "./adapters/db/refund-reads.ts";
import { lockedReleaseReads, releaseJobExists, releaseReads } from "./adapters/db/release-reads.ts";
import { releaseFromQueue, type ReleaseDeps } from "./application/release.ts";
import { holdCandidates, holdSides, type HoldSideRow } from "./adapters/db/hold-reads.ts";
import { setHoldHidden } from "./application/holds.ts";
import type { StoredTransaction } from "./application/stored.ts";
import { transferDifference } from "./domain/index.ts";
import {
  transactionCreated,
  transactionImportMerged,
  transactionImportUnmerged,
  type TransactionImportMerged,
  transactionPairingChanged,
} from "./events.ts";
import {
  applyHandOff,
  SOURCE_MODULE,
  flagOneSided,
  lockBoth,
  markTransfer,
  moveAccountTransactions,
  ROLLBACK_RECOVERY_LISTED,
  previewRollback,
  rollbackImport,
  restoreImport,
  rolledBackImport,
  settleImport,
  writeImport,
  type ImportWriteDeps,
  type BatchHandOffDeps,
  type HandOffDeps,
  type ImportCounts,
  type TransactionHandOff,
  type SystemJoin,
  type ImportPlanContext,
  type ImportWriteInput,
  type ImportWriteResult,
  type ImportRollbackInput,
  type ImportRollbackResult,
  type RollbackCategory,
  type RollbackPreview,
  type TransferDeps,
  type ObviousFacts,
} from "./application/index.ts";
import { logEvent } from "../../platform/telemetry/signals.ts";

export const transactionsModule = defineModule({
  name: "transactions",
  publishes: [
    transactionCreated,
    transactionImportMerged,
    transactionImportUnmerged,
    transactionPairingChanged,
  ],
  consumes: [],
  routes: transactionsRoutes,
});

export {
  transactionCreated,
  transactionImportMerged,
  transactionImportUnmerged,
  transactionPairingChanged,
  type TransactionCreated,
  type TransactionImportMerged,
  type TransactionImportUnmerged,
} from "./events.ts";

export {
  createTransactionsServices,
  type CategoryTransactions,
  type TransactionsServices,
} from "./adapters/index.ts";
export { TRANSACTION_TYPES, typeOf } from "./domain/index.ts";

/** The transactions queue's job (ARC-04): the hand-off of a create, an edit or a delete to the journal and audit. */
export { HAND_OFF_JOB };

/**
 * The transactions module's events of the journal, for the ledger's daily check (ARC-11@accounts FR 23): the rows
 * that must have an entry in effect, and the hand-offs not done.
 */
export function createTransactionsSourceEvents(db: ModuleDatabase) {
  return {
    module: SOURCE_MODULE,
    expected: (householdId: string, before: Date, after: string | null, limit: number) =>
      db.inHousehold(householdId, (q) => journaledRows(q, before, after, limit)),
    stuckHandOffs: (householdId: string, before: Date) =>
      countUnfinishedJobs(db, householdId, HAND_OFF_JOB.name, before),
  };
}

/**
 * The worker's transactions queue (ARC-04 FR 2, FR 3; src/wiring.ts): the hand-off jobs in the transactions schema,
 * run with the same ports as the routes' — `db` the transactions database, the accounts directory, the journal and
 * the audit log.
 */
export function createTransactionsWorkerQueue(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    readonly ledger: BatchHandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record">;
  },
): WorkerQueue {
  return transactionsWorkerQueue(db, {
    accounts: ports.accounts,
    ledger: ports.ledger,
    audit: transactionAudit(ports.audit),
  });
}

/**
 * The scheduler's daily recovery of the hand-off (ARC-04 FR 2–4; src/wiring.ts): puts the hand-off jobs the worker gave
 * up on back in the transactions queue, so no transaction stays without its journal event and audit entry for good.
 * Returns how many jobs went back. Idempotent.
 */
export function createTransactionsHandOffRecovery(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
  /** DS-03@PoC AC10: the scheduler's clock, for the copies of deleted transactions past their window. */
  now: () => number = Date.now,
): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await households())
        requeued += await requeueDeadHandOffs(db, householdId, new Date(now()));
      return requeued;
    },
  };
}
export type { TransactionType } from "./domain/index.ts";

/** Erasure of a space's transactions (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface TransactionsErasure {
  /** Deletes every transaction of the space, the stored create responses and the queue rows (ARC-04). Idempotent. */
  eraseHousehold(
    householdId: string,
  ): Promise<{ readonly transactions: number; readonly idempotencyKeys: number; readonly jobs: number }>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createTransactionsErasure(db: ModuleDatabase): TransactionsErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdTransactions(db, householdId) };
}

/**
 * The candidate pairs of transfers between own accounts (FIN-03@PoC FR 5) for module transfer-matching, which decides
 * by its rule which are proposals: a debit and a credit on two accounts of the space (or on two wallets of one account
 * in two currencies — an exchange, IMP-03 FR 2) within `windowDays`, both posted,
 * shown, not split and in no transfer; in one currency the credit at most the debit and at least `sameCurrencyMinShare`
 * of it. Newest first, at most `limit`. Read only.
 */
export interface TransferCandidates {
  candidatePairs(
    householdId: string,
    query: {
      readonly windowDays: number;
      readonly sameCurrencyMinShare: string;
      readonly limit: number;
      /** IMP-03@PoC FR 26: also the pairs a person rejected or unpaired, marked `refused`. */
      readonly includeRefused?: boolean;
      /** IMP-03@PoC FR 26, NFR-04@accounts: only the pairs with one of these transactions on a side. */
      readonly ids?: readonly string[];
    },
  ): Promise<
    { readonly outflow: CandidateSide; readonly inflow: CandidateSide; readonly refused?: boolean }[]
  >;
  /**
   * IMP-03@PoC FR 24 («Позначити як переказ»): the transaction `transactionId` of the space (null `chosen` — none) and
   * the free transactions of the opposite direction on another account (or another currency of its account) within
   * `windowDays` before or after it, in its currency a credit not above the debit and at most `amountShare` of the debit
   * below it whichever side is chosen (owner, 2026-11-28), in another any amount; posted,
   * shown, not split, in no transfer. By the days apart, then the difference of the amounts; at most `limit`. Read only.
   */
  counterpartsOf(
    householdId: string,
    transactionId: string,
    query: { readonly windowDays: number; readonly amountShare: string; readonly limit: number },
  ): Promise<{ readonly chosen: ChosenSide | null; readonly items: readonly CounterpartSide[] }>;
  /**
   * IMP-03@PoC FR 14, FR 15: the free transactions (posted, shown, not split, not merged, in no transfer, not zero) that
   * never had a one-sided state, newest first, at most `limit` (`after`: the next page by keyset) — with their texts (the bank's description too) for the
   * check of transfer-matching. `markers` (NFR-04@accounts): only the rows the user's table marked and those whose
   * texts have these fragments (`SinglesMarkers`).
   */
  singles(
    householdId: string,
    limit: number,
    after?: { readonly date: string; readonly id: string },
    markers?: SinglesMarkers,
  ): Promise<readonly SingleSide[]>;
  /**
   * IMP-03@main-flows FR 1, FR 2 (G6 part 3): the free transactions the import batch wrote from rows the user's table
   * marked as transfers — the sides module transfer-matching pairs right after the apply. Oldest first, at most `limit`.
   * Read only.
   */
  tableTransferSides(householdId: string, batchId: string, limit: number): Promise<readonly SingleSide[]>;
  /**
   * IMP-03@PoC FR 15 (BUD-01@PoC FR 7, #731): the texts of the transactions `ids` of the space (the counterparty; the
   * description as typed or imported with the bank's own one) — whether a card's credit reads as its repayment. An id
   * outside the space is absent. Read only.
   */
  pairingTexts(
    householdId: string,
    ids: readonly string[],
  ): Promise<
    readonly {
      readonly transactionId: string;
      readonly counterparty: string | null;
      readonly description: string | null;
    }[]
  >;
  /**
   * IMP-03@import FR 24, AC24: one half of «Поєднати вручну» — the free transactions of one direction (in no transfer, not
   * marked «Це переказ», posted, shown, not split, not merged, not zero) by the half's filters, without `exclude`;
   * newest first, at most `limit`. Read only.
   */
  manualSides(householdId: string, query: ManualSidesQuery): Promise<readonly PairListSide[]>;
  /** IMP-03@PoC FR 25–27: the facts the obvious-pair rule reads of the transactions `ids`. Read only. */
  obviousFacts(householdId: string, ids: readonly string[]): Promise<readonly ObviousFacts[]>;
  /** IMP-03@PoC FR 17: how many transfers the system joined in the search of the import batch. Read only. */
  joinedCount(householdId: string, batchId: string): Promise<number>;
  /** IMP-03@PoC FR 18, FR 22 «Односторонні»: the flagged and marked one-sided transfers still free; newest first. */
  oneSided(
    householdId: string,
    limit: number,
  ): Promise<{ readonly items: readonly OneSidedSide[]; readonly count: number }>;
  /** IMP-03@PoC FR 18, FR 20 «Підтверджені»: the space's transfers with their fee or difference; newest first. */
  confirmed(
    householdId: string,
    limit: number,
  ): Promise<{ readonly items: readonly ConfirmedPair[]; readonly count: number }>;
  /**
   * IMP-03@PoC FR 5, FR 10 (refund part): the pairs «покупка — повернення» — a free debit and a free credit of one account
   * and currency, the credit not above the debit, from its day to `windowDays` after it, with the same merchant (the
   * counterparty without case and extra spaces). Newest credit first, at most `limit`. Read only.
   */
  refundCandidates(
    householdId: string,
    query: { readonly windowDays: number; readonly limit: number; readonly ids?: readonly string[] },
  ): Promise<readonly { readonly outflow: RefundSideRow; readonly inflow: RefundSideRow }[]>;
  /** IMP-03@PoC FR 10: the transactions `ids` of the space as the refund rule reads them (an unknown id is absent). */
  refundSides(householdId: string, ids: readonly string[]): Promise<readonly RefundSideRow[]>;
  /** `TransferMarking.holding`, for a person's «Підтвердити» and «Не пара» of a refund pair: the same locks first. */
  holding: TransferMarking["holding"];
  /**
   * IMP-03@PoC FR 5, FR 11 (hold part): the pairs «холд — списання» — a free pending debit (the hold) and a free posted
   * debit of one account and currency with the same merchant, from the hold's day to `windowDays` after it, the charge
   * within `maxShare` (a decimal, e.g. "0.4") of the hold's amount. Newest charge first, at most `limit`. Read only.
   */
  holdCandidates(
    householdId: string,
    query: {
      readonly windowDays: number;
      readonly maxShare: string;
      readonly limit: number;
      readonly ids?: readonly string[];
    },
  ): Promise<readonly { readonly hold: HoldSideRow; readonly charge: HoldSideRow }[]>;
  /** IMP-03@PoC FR 11: the transactions `ids` of the space as the hold rule reads them (an unknown id is absent). */
  holdSides(householdId: string, ids: readonly string[]): Promise<readonly HoldSideRow[]>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createTransferCandidates(db: ModuleDatabase): TransferCandidates {
  return {
    obviousFacts: (householdId, ids) => db.inHousehold(householdId, (q) => obviousFacts(q, householdId, ids)),
    joinedCount: (householdId, batchId) =>
      db.inHousehold(householdId, (q) => joinedTransferCount(q, householdId, batchId)),
    candidatePairs: (householdId, query) =>
      db.inHousehold(householdId, (q) => transferCandidates(q, householdId, query)),
    counterpartsOf: (householdId, transactionId, query) =>
      db.inHousehold(householdId, (q) => counterpartCandidates(q, householdId, transactionId, query)),
    singles: (householdId, limit, after, markers) =>
      db.inHousehold(householdId, (q) => pairingSingles(q, householdId, limit, after, markers)),
    tableTransferSides: (householdId, batchId, limit) =>
      db.inHousehold(householdId, (q) => tableTransferSides(q, householdId, batchId, limit)),
    pairingTexts: (householdId, ids) => db.inHousehold(householdId, (q) => pairingTexts(q, householdId, ids)),
    manualSides: (householdId, query) =>
      db.inHousehold(householdId, (q) => manualPairSides(q, householdId, query)),
    oneSided: (householdId, limit) =>
      db.inHousehold(householdId, (q) => oneSidedTransfers(q, householdId, limit)),
    confirmed: (householdId, limit) =>
      db.inHousehold(householdId, (q) => confirmedPairs(q, householdId, limit)),
    refundCandidates: (householdId, query) =>
      db.inHousehold(householdId, (q) => refundCandidates(q, householdId, query)),
    refundSides: (householdId, ids) => db.inHousehold(householdId, (q) => refundSides(q, householdId, ids)),
    holding: holdingRows(db),
    holdCandidates: (householdId, query) =>
      db.inHousehold(householdId, (q) => holdCandidates(q, householdId, query)),
    holdSides: (householdId, ids) => db.inHousehold(householdId, (q) => holdSides(q, householdId, ids)),
  };
}
export type { RefundSideRow, HoldSideRow };

/**
 * IMP-03@PoC FR 11, AC7 (hold part): what a confirmed «холд → списання» pair does to the hold, for module
 * transfer-matching — `hide` hides the pending hold (as «Приховати транзакцію» does, with its audit entry; a bank-synced one
 * too: nothing is deleted, so «Роз'єднати» can show it again) and `show` shows it again. True — done or already so;
 * false — refused (the row is gone, posted, in a transfer, merged, or its account closed): nothing changed. The hand-off
 * runs right away (the worker runs it otherwise). `db` is the transactions module's own database.
 */
export interface HoldSettlement {
  hide(householdId: string, actorAccountId: string, holdId: string): Promise<boolean>;
  show(householdId: string, actorAccountId: string, holdId: string): Promise<boolean>;
}

export function createHoldSettlement(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    readonly ledger: HandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record">;
    /** A bulk action's: its one group entry holds the change, no hand-off writes its own (IMP-03 FR 33). */
    readonly grouped?: boolean;
  },
): HoldSettlement {
  const deps: Pick<HandOffDeps, "accounts" | "ledger" | "audit"> = {
    accounts: ports.accounts,
    ledger: ports.ledger,
    audit: transactionAudit(ports.audit),
  };
  const set = async (householdId: string, actorAccountId: string, holdId: string, hidden: boolean) => {
    const { outcome, result } = await db.inHousehold(householdId, (q) => {
      const tx = transactionsTx(q);
      const own = ports.grouped
        ? {
            ...tx,
            enqueueHandOff: ((household, handOff) =>
              tx.enqueueHandOff(household, { ...handOff, grouped: true })) satisfies typeof tx.enqueueHandOff,
          }
        : tx;
      return setHoldHidden(deps, own, { householdId, accountId: actorAccountId }, holdId, hidden);
    });
    if (outcome !== "ok" || result.kind !== "ok") return false;
    if (result.handOff) {
      try {
        await applyHandOff(
          deps,
          transactionRows((work) => db.inHousehold(householdId, work)),
          householdId,
          ports.grouped ? { ...result.handOff, grouped: true } : result.handOff,
        );
      } catch (error) {
        // The job is queued: the worker finishes it (class only, never a value).
        logEvent("transactions.hand_off_deferred", "warn", {
          "ws.module": "transactions",
          "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        });
      }
    }
    return true;
  };
  return {
    hide: (householdId, actorAccountId, holdId) => set(householdId, actorAccountId, holdId, true),
    show: (householdId, actorAccountId, holdId) => set(householdId, actorAccountId, holdId, false),
  };
}
export type {
  CandidateSide,
  ChosenSide,
  ConfirmedPair,
  CounterpartSide,
  ManualSidesQuery,
  OneSidedSide,
  PairListSide,
  SingleSide,
  SinglesMarkers,
};

export type { ObviousFacts, SystemJoin };

/**
 * BUD-01@PoC FR 7, AC4 (#722 D): «Позначити як переказ» of a pair for module transfer-matching's card payments — the
 * same mark as the route's (application markTransfer: both rows locked, the accounts' money locks, the journal's
 * transfer event, the audit entry of each side by `actorAccountId`, the person whose import or entry brought the pair),
 * its hand-offs run right away (the worker runs them otherwise). True — marked; false — refused (a side changed, in
 * another transfer or of another space, an account closed, no rate): nothing changed. `db` is the transactions
 * module's own database.
 */
export interface TransferMarking {
  mark(householdId: string, actorAccountId: string, outflowId: string, inflowId: string): Promise<boolean>;
  /**
   * IMP-03@PoC FR 28: the same mark by the system (audit actor — the system, the pair marked as joined by it). False —
   * refused, or `join.allows` no longer holds under the rows' locks: nothing changed.
   */
  join(householdId: string, outflowId: string, inflowId: string, join: SystemJoin): Promise<boolean>;
  /**
   * `work` while the two transactions' rows are locked: no transfer mark, «Це не переказ», split, hiding or edit of
   * either commits meanwhile (for a refund pair the system joins, whose tables are other modules'). `facts` — the rows as
   * read under those locks. `work` runs even when a row is not there: an absent one is absent from `facts`.
   */
  holding<T>(
    householdId: string,
    ids: readonly [string, string],
    work: (facts: readonly ObviousFacts[]) => Promise<T>,
  ): Promise<T>;
}

/** `TransferMarking.holding` over `db`. */
const holdingRows =
  (db: ModuleDatabase): TransferMarking["holding"] =>
  (householdId, [first, second], work) =>
    db.inHousehold(householdId, async (q) => {
      const tx = transactionsTx(q);
      await lockBoth(tx, householdId, first, second);
      return work(await tx.obviousFacts(householdId, [first, second]));
    });

export function createTransferMarking(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    readonly ledger: HandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record">;
    readonly newId: () => string;
    readonly rates: TransferDeps["rates"];
    /** IMP-03@PoC FR 12, FR 26: a side of a confirmed refund pair is refused, as by the route. */
    readonly inRefundPair: NonNullable<TransferDeps["inRefundPair"]>;
  },
): TransferMarking {
  const deps: TransferDeps = {
    accounts: ports.accounts,
    ledger: ports.ledger,
    audit: transactionAudit(ports.audit),
    newId: ports.newId,
    rates: ports.rates,
    inRefundPair: ports.inRefundPair,
    // Not read by the mark: no date is typed, no status set, nothing hidden.
    today: () => Promise.reject(new Error("the transfer mark reads no date")),
    statesEnabled: () => Promise.resolve(false),
    duplicates: null,
  };
  async function run(
    householdId: string,
    actorAccountId: string | null,
    outflowId: string,
    inflowId: string,
    system: SystemJoin | null,
  ): Promise<boolean> {
    const result = await markTransfer(
      deps,
      (work) => db.inHousehold(householdId, (q) => work(transactionsTx(q))),
      // A system join writes no person as its actor (markTransfer ignores the caller's account then).
      { householdId, accountId: actorAccountId ?? "" },
      outflowId,
      inflowId,
      null,
      system,
      true,
    );
    if (result.kind !== "ok") return false;
    try {
      for (const h of result.handOffs)
        await applyHandOff(
          deps,
          transactionRows((work) => db.inHousehold(householdId, work)),
          householdId,
          h,
        );
    } catch (error) {
      // The jobs are queued: the worker finishes them (class only, never a value).
      logEvent("transactions.hand_off_deferred", "warn", {
        "ws.module": "transactions",
        "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
      });
    }
    return true;
  }
  return {
    mark: (householdId, actorAccountId, outflowId, inflowId) =>
      run(householdId, actorAccountId, outflowId, inflowId, null),
    join: (householdId, outflowId, inflowId, join) => run(householdId, null, outflowId, inflowId, join),
    holding: holdingRows(db),
  };
}

/**
 * FIN-12@PoC FR 12, AC8, EC2 (module accounts' merge hand-off; src/main.ts, src/wiring.ts): the merged account's
 * transactions moved to the kept account with deduplication by date, amount and description (application
 * moveAccountTransactions), their hand-offs run right away (the worker runs them otherwise). Idempotent. `db` is the
 * transactions module's own database.
 */
export function createTransactionMergeTransactions(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    readonly ledger: HandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record">;
  },
): MergeTransactions {
  const deps: Pick<HandOffDeps, "accounts" | "ledger" | "audit"> = {
    accounts: ports.accounts,
    ledger: ports.ledger,
    audit: transactionAudit(ports.audit),
  };
  return {
    module: "transactions",
    internalTransfers: (householdId, accountIds) =>
      db.inHousehold(householdId, (q) => transfersBetween(q, householdId, accountIds)),
    async moveWallet(householdId, input) {
      // IMP-02@main-flows FR 2: only the rows' account changes — their subaccount, so their ledger account and every
      // journal event, stays. Under the money locks of both accounts, in the order of their ids (as every change of an
      // account's money), and every row (rolled back ones too) so the wallet's history is on one account.
      const moved = await db.inHousehold(householdId, async (q) => {
        const { rows: from } = await q.query<{ account_id: string }>(
          `SELECT DISTINCT account_id FROM transactions
            WHERE household_id = $1 AND subaccount_id = $2 AND account_id <> $3`,
          [householdId, input.subaccountId, input.toAccountId],
        );
        await lockAccounts(q, householdId, [input.toAccountId, ...from.map((r) => r.account_id)]);
        const done = await q.query(
          `UPDATE transactions SET account_id = $3, version = version + 1, updated_at = now()
            WHERE household_id = $1 AND subaccount_id = $2 AND account_id <> $3`,
          [householdId, input.subaccountId, input.toAccountId],
        );
        return done.rowCount ?? 0;
      });
      return { moved };
    },
    async move(householdId, input) {
      const result = await db.inHousehold(householdId, (q) =>
        moveAccountTransactions(transactionsTx(q), householdId, input),
      );
      try {
        for (const h of result.handOffs)
          await applyHandOff(
            deps,
            transactionRows((work) => db.inHousehold(householdId, work)),
            householdId,
            h,
          );
      } catch (error) {
        // The jobs are queued: the worker finishes them (class only, never a value).
        logEvent("transactions.hand_off_deferred", "warn", {
          "ws.module": "transactions",
          "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        });
      }
      return { moved: result.moved, duplicates: result.duplicates, dissolved: result.dissolved };
    },
  };
}

/**
 * IMP-03@PoC FR 14, FR 15 (row 242): the system's flag «односторонній переказ» for module transfer-matching — each of
 * `items` still free and never in a one-sided state gets it (application flagOneSided: the row's version, its hand-off
 * and audit entry by `actorAccountId`, the person whose import, entry or search ran it; null — the system's, as a
 * category rule of BUD-21@PoC FR 16 on a new transaction, row 236); the others are skipped. The hand-offs run right
 * away (the worker runs them otherwise). How many were flagged.
 */
export interface OneSidedFlagging {
  flag(
    householdId: string,
    actorAccountId: string | null,
    items: readonly {
      readonly transactionId: string;
      readonly evidence: readonly string[];
      readonly mark?: boolean | undefined;
    }[],
  ): Promise<number>;
}

/**
 * BUD-12 (owner, 2027-01-01): takes out of «До розбору» the imported expenses nobody needs to see — for module
 * categorization, once it has given them a reliable category (application/release.ts). `stillDecided` answers, under
 * the rows' locks, which of them still have that category. Returns the released ids. `db` is the transactions module's
 * own database; the audit entries go through the module's hand-off jobs.
 */
export interface ReviewRelease {
  release(
    householdId: string,
    ids: readonly string[],
    stillDecided: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
  ): Promise<readonly string[]>;
}

export function createReviewRelease(
  db: ModuleDatabase,
  ports: Pick<ReleaseDeps, "today" | "convert" | "regularPaid" | "possibleSides" | "proposedSides"> & {
    /** The days between the two sides of a «Можливий дубль» the search finds (module duplicate-matching). */
    readonly duplicateWindowDays: number;
  },
): ReviewRelease {
  const deps: ReleaseDeps = {
    ...ports,
    read: (householdId, run) => db.inHousehold(householdId, (q) => run(releaseReads(q))),
    inTx: (householdId, run) =>
      db.inHousehold(householdId, (q) =>
        run(transactionsTx(q), lockedReleaseReads(q, ports.duplicateWindowDays)),
      ),
  };
  return {
    async release(householdId, ids, stillDecided) {
      return (await releaseFromQueue(deps, householdId, ids, stillDecided)).released;
    },
  };
}

export function createOneSidedFlagging(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    readonly ledger: HandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record" | "entriesFor">;
    /**
     * BUD-12 (#3025): of `ids`, those whose category a person set by hand (module categorization) — such a row does not
     * go back into «До розбору».
     */
    readonly categorizedByHand: (householdId: string, ids: readonly string[]) => Promise<ReadonlySet<string>>;
  },
): OneSidedFlagging {
  const deps: HandOffDeps = {
    accounts: ports.accounts,
    ledger: ports.ledger,
    audit: transactionAudit(ports.audit),
  };
  return {
    async flag(householdId, actorAccountId, items) {
      if (items.length === 0) return 0;
      const { flagged, handOffs } = await flagOneSided(
        (work) =>
          db.inHousehold(householdId, (q) =>
            work(
              Object.assign(transactionsTx(q), {
                releasedBySystem: async (household: string, row: StoredTransaction) =>
                  ((await releaseJobExists(q, household, row.id, row.version)) ||
                    (await releaseAudited(ports.audit, household, row.id))) &&
                  !(await ports.categorizedByHand(household, [row.id])).has(row.id),
              }),
            ),
          ),
        { householdId, accountId: actorAccountId },
        items,
      );
      try {
        for (const h of handOffs)
          await applyHandOff(
            deps,
            transactionRows((work) => db.inHousehold(householdId, work)),
            householdId,
            h,
          );
      } catch (error) {
        // The jobs are queued: the worker finishes them (class only, never a value).
        logEvent("transactions.hand_off_deferred", "warn", {
          "ws.module": "transactions",
          "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        });
      }
      return flagged.length;
    },
  };
}

/**
 * The possible duplicates (FIN-03@PoC FR 12) for module duplicate-matching, which decides by its rule: two shown
 * transactions on one account with the same amount and currency within `windowDays`, neither a side of a transfer nor
 * merged, the pair not «Не дубль». `first` is the earlier. Newest first, at most `limit`. Read only.
 */
export interface DuplicateCandidates {
  candidatePairs(
    householdId: string,
    query: {
      readonly windowDays: number;
      readonly limit: number;
      readonly importBatchId?: string;
      readonly withOrigin?: boolean;
    },
  ): Promise<
    { readonly first: DuplicateSide; readonly second: DuplicateSide; readonly doubt?: StoredDoubt }[]
  >;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createDuplicateCandidates(db: ModuleDatabase): DuplicateCandidates {
  return {
    candidatePairs: (householdId, query) =>
      db.inHousehold(householdId, (q) => duplicateCandidates(q, householdId, query)),
  };
}
export type { DuplicateSide, StoredDoubt };
export type { DuplicateCheck, DuplicatePairSides, EnteredElsewhere } from "./application/index.ts";

/**
 * IMP-04@PoC FR 1–6 (wave 2 row 43): the transactions of one account in a date window for module duplicate-matching's
 * plan of an import batch — hidden ones too, never a merged duplicate; one page in the order of (date, id) after
 * `after`, at most `limit`, on the index by account and date. Read only.
 */
export interface ImportCandidates {
  page(householdId: string, query: ImportCandidatesQuery): Promise<readonly ImportCandidate[]>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createImportCandidates(db: ModuleDatabase): ImportCandidates {
  return {
    page: (householdId, query) => db.inHousehold(householdId, (q) => importCandidates(q, householdId, query)),
  };
}
export type { ImportCandidate, ImportCandidatesQuery };

/**
 * IMP-04@main-flows FR 3: for module import-sessions, the space's account that holds each of these table-row
 * fingerprints (at most `SHEET_ACCOUNTS_MAX` a call; a row rolled back with its batch is not counted). Read only.
 */
export interface SheetFingerprintAccounts {
  accountsOf(householdId: string, fingerprints: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createSheetFingerprintAccounts(db: ModuleDatabase): SheetFingerprintAccounts {
  return {
    accountsOf: (householdId, fingerprints) =>
      db.inHousehold(householdId, (q) => sheetAccounts(q, householdId, fingerprints)),
  };
}
export { SHEET_ACCOUNTS_MAX };

/**
 * IMP-08@main-flows FR 7: for module import-sessions, which of a file's operations each of the space's accounts already
 * holds (at most `OPERATION_ACCOUNTS_MAX` accounts and `OPERATION_ROWS_MAX` operations a call). Read only.
 */
export interface AccountOperations {
  matches(
    householdId: string,
    accountIds: readonly string[],
    asked: readonly AskedOperation[],
  ): Promise<readonly AccountOperationsHeld[]>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createAccountOperations(db: ModuleDatabase): AccountOperations {
  return {
    matches: (householdId, accountIds, asked) =>
      db.inHousehold(householdId, (q) => operationMatches(q, householdId, accountIds, asked)),
  };
}
export { OPERATION_ACCOUNTS_MAX, OPERATION_ROWS_MAX, type AccountOperationsHeld, type AskedOperation };

/**
 * IMP-08@PoC FR 11, AC7 (the step «Результат»): the transactions an applied import batch wrote that a category is asked
 * of — shown, not split, no side of a transfer — for module import-sessions, which asks module categorization which of
 * them have one. One page in the order of the batch's rows after `after`, at most `limit`, on the index by batch and
 * row. Read only; ids only.
 */
export interface ImportBatchTransactions {
  page(householdId: string, query: ImportBatchTransactionsQuery): Promise<readonly ImportBatchTransaction[]>;
  /**
   * IMP-16@PoC FR 3 (#674, #976): how many rolled-back transactions of the batch still wait for their journal reversal
   * (hand-off queued, running or dead until the daily recovery); 0 — the journal has caught up. A count only; another
   * space's batch counts 0.
   */
  reversalsPending(householdId: string, batchId: string): Promise<number>;
  /**
   * IMP-08@main-flows FR 14: which of `ids` still wait in the outbox for «Нова транзакція» to be handed to its consumers
   * (categorization makes its job only then). Ask before the consumer's jobs, so an event moving between is not missed.
   */
  createdUndispatched(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /** IMP-08@main-flows FR 14: a page of all the batch's transactions in the space now, newest first. Read only. */
  newest(householdId: string, query: ImportedNewestQuery): Promise<readonly ImportedListed[]>;
  /** All of them — ids, accounts, dates and kinds — for the total, the period and the counts. Read only. */
  written(householdId: string, batchId: string): Promise<readonly ImportedWritten[]>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createImportBatchTransactions(db: ModuleDatabase): ImportBatchTransactions {
  return {
    page: (householdId, query) =>
      db.inHousehold(householdId, (q) => importBatchTransactions(q, householdId, query)),
    reversalsPending: (householdId, batchId) =>
      db.inHousehold(householdId, (q) => reversalsPending(q, householdId, batchId)),
    createdUndispatched: (householdId, ids) =>
      db.inHousehold(householdId, (q) => createdUndispatched(q, householdId, ids)),
    newest: (householdId, query) => db.inHousehold(householdId, (q) => importNewest(q, householdId, query)),
    written: (householdId, batchId) =>
      db.inHousehold(householdId, (q) => importWritten(q, householdId, batchId)),
  };
}
export type { ImportBatchTransaction, ImportBatchTransactionsQuery, ImportOrigin };

/**
 * IMP-17@engine FR 6, for module import-sessions' balance step: the sum (a decimal string in `currency`) of what the
 * account holds now of a statement's «в обробці» operations, dated up to `end` (adapters/db/import-batch-reads.ts).
 * `db` is the transactions module's own database.
 */
export function createImportOutsideSum(db: ModuleDatabase) {
  return (householdId: string, query: Parameters<typeof importOutsideSum>[2]): Promise<string> =>
    db.inHousehold(householdId, (q) => importOutsideSum(q, householdId, query));
}

/** ENG-07@engine FR 6: the source, batch, file and row of an operation of the space; null — no such operation. */
export interface ImportOrigins {
  originOf(householdId: string, transactionId: string): Promise<ImportOrigin | null>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createImportOrigins(db: ModuleDatabase): ImportOrigins {
  return {
    originOf: (householdId, transactionId) =>
      db.inHousehold(householdId, (q) => importOrigin(q, householdId, transactionId)),
  };
}
export type { ImportedListed, ImportedNewestQuery, ImportedWritten };

export {
  IMPORT_WAITERS_MAX,
  ImportBusy,
  importedRate,
  importedText,
  importedBankCategory,
  importedMcc,
  importedValueDate,
  ImportWriteRefused,
  ImportWriteVoided,
  ImportNotWritten,
  ImportRollbackBusy,
  ROLLBACK_KEPT_LISTED,
  ROLLBACK_RECOVERY_LISTED,
  ROLLBACK_MODES,
  type ImportRollbackCounts,
  type ImportRollbackInput,
  type ImportRollbackResult,
  type RollbackCategory,
  type RollbackMode,
  type RollbackPreview,
  type ImportCounts,
  type ImportCreated,
  type ImportedRowInput,
  type ImportPlanContext,
  type ImportWriteInput,
  type ImportWriteIssue,
  type ImportWriteResult,
} from "./application/index.ts";

/**
 * IMP-01@PoC FR 11, IMP-04@PoC FR 7, AC9 (#637): the write of an import batch's rows for module import-sessions' apply
 * step — one transaction of this module for the whole batch under the import lock and the money lock of its accounts;
 * `plan` runs inside it (module duplicate-matching's `planImport` on `context.candidates`) and writes each file's rows
 * with `context.create` before the next file is planned. Each row is written once by its key (batch, file, row) and the
 * batch once (`first` false: written before, nothing now, its counts back). An unknown or closed account or a row the
 * account cannot take — `ImportWriteRefused`, nothing written; any error of `plan` rolls everything back too.
 */
export interface ImportedTransactions {
  write(
    householdId: string,
    input: ImportWriteInput,
    plan: (context: ImportPlanContext) => Promise<ImportCounts>,
  ): Promise<ImportWriteResult>;
  /**
   * #654: gives up the attempt unless the batch is written — under the accounts' import lock, so a write in progress
   * finishes first. The counts of the batch's write (the caller finishes its apply with them), or null: the attempt is
   * given up and no write of it can follow (`ImportWriteVoided`).
   */
  settle(
    householdId: string,
    input: Pick<ImportWriteInput, "batchId" | "attemptId" | "accountIds">,
  ): Promise<ImportCounts | null>;
  /**
   * IMP-04 FR 8, IMP-16 FR 1–5 (wave 2 row 44): «Відкотити» the batch in one transaction under the import lock and the
   * money lock of its accounts — each transaction of it rolled back (hidden, its journal event reversed, never
   * deleted), kept when the person changed it («Залишити змінені») or it is a side of a transfer; what was merged into a
   * rolled-back one comes back. Once per batch (`first` false: rolled back before, nothing now). A closed account —
   * `ImportWriteRefused`; a row held by another change — `ImportRollbackBusy`; nothing changed either way. Throws when
   * the port `categories` was not given.
   */
  rollback(householdId: string, input: ImportRollbackInput): Promise<ImportRollbackResult>;
  /** The batch's rollback as recorded; null — not rolled back. Read only. */
  rolledBack(householdId: string, batchId: string): Promise<Omit<ImportRollbackResult, "first"> | null>;
  /**
   * IMP-16@PoC FR 7, AC3: writes rows of a later batch skipped as duplicates of a rolled-back batch's transactions into
   * the batch (written before), in one transaction under the same locks as its apply; `plan` runs inside it like the
   * apply's (duplicate plan on `context.candidates`, rows written with `context.create`), so a row already brought in by
   * another batch is not written twice. `created`: how many were new; `written` false — the batch was rolled back
   * meanwhile, nothing done. `ImportNotWritten` when the batch has no write.
   */
  restore(
    householdId: string,
    input: Omit<ImportWriteInput, "attemptId" | "restore">,
    plan: (context: ImportPlanContext) => Promise<void>,
  ): Promise<{ readonly created: number; readonly written: boolean }>;
  /** IMP-16 FR 7: which of the transactions `ids` are rolled back (the originals of skipped rows). Read only. */
  rolledBackAmong(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * IMP-16 FR 6 with IMP-03 FR 10, FR 11: takes apart the refund and hold pairs the batch's rolled-back transactions are
   * in (the port `pairs`; none given — nothing to do), as `rollback` does after its own transaction. Idempotent, and
   * for a recorded rollback only: module import-sessions' daily recovery runs it for the rollbacks it finishes, so a
   * request that ended between the rollback and the pairs is healed. Throws when the pairs port does.
   */
  releasePairs(householdId: string, batchId: string, actorAccountId: string): Promise<void>;
  /**
   * IMP-16@PoC FR 4 (owner, 2026-11-26, decision 13): what the rollback dialog says before it is confirmed — how many
   * transactions the rollback takes, how many the person changed after the apply (kept with «Залишити змінені вручну»)
   * and how many are sides of a transfer; null — rolled back already. Read only, unlocked. Throws when the port
   * `categories` was not given.
   */
  rollbackPreview(householdId: string, batchId: string): Promise<RollbackPreview | null>;
  /**
   * IMP-16@main-flows FR 3 (G4): of `accountIds`, those that hold a transaction not rolled back other than `ignoring`
   * (the ones a rollback takes) — the accounts «вжито деінде». Read only.
   */
  accountsHolding(
    householdId: string,
    accountIds: readonly string[],
    ignoring: readonly string[],
  ): Promise<ReadonlySet<string>>;
  /**
   * IMP-16@main-flows FR 3 (owner, 2026-12-14, #1782): of `wallets` (account and currency), those that hold a transaction
   * not rolled back other than `ignoring`, as `accountId/CURRENCY` keys (account id lower-case). Read only.
   */
  walletsHolding(
    householdId: string,
    wallets: readonly { readonly accountId: string; readonly currency: string }[],
    ignoring: readonly string[],
  ): Promise<ReadonlySet<string>>;
  /**
   * IMP-08@main-flows FR 8 (issue #2687): the sum of the account's operations in the currency that move its balance,
   * dated up to `day` — those of the batch and those recorded more than `ageMs` ago, so not what was entered since the
   * batch was applied. A decimal string. Read only.
   */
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
  /**
   * The rollbacks recorded in `[since, before)` (at most `ROLLBACK_RECOVERY_LISTED`, earliest first), for module
   * import-sessions' recovery of a request that ended before it marked its batch. Read only.
   */
  rolledBackSince(
    householdId: string,
    since: Date,
    before: Date,
  ): Promise<readonly (Omit<ImportRollbackResult, "first"> & { readonly batchId: string })[]>;
}

/** The hand-offs run right away after the write; the worker runs the rest from the queue (ARC-04 FR 2). */
export const IMPORT_HAND_OFF_NOW = 100;

/** `db` is the transactions module's own database; the ports are the worker's (journal, accounts, audit). */
export function createImportedTransactions(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    /** IMP-02 FR 2, AC1: accounts' `WalletProvisioner`, for the wallets an applied batch's rows need. */
    readonly wallets?: ImportWriteDeps["wallets"];
    readonly ledger: HandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record">;
    readonly newId: () => string;
    readonly now: () => number;
    /**
     * IMP-04 FR 5 (#658): run right away after the write for each merge with a manual transaction (module
     * categorization carries its category); the event `transactions.import-merged` makes it happen later too.
     */
    readonly merged?: (householdId: string, merge: TransactionImportMerged) => Promise<void>;
    /**
     * IMP-16 FR 4 (wave 2 row 44): module categorization's categories of the transactions `ids` — a category set by
     * hand after the apply keeps a transaction with «Залишити змінені». Without it the rollback throws.
     */
    readonly categories?: (
      householdId: string,
      ids: readonly string[],
    ) => Promise<ReadonlyMap<string, RollbackCategory>>;
    /**
     * IMP-16 FR 6, IMP-03 FR 10, FR 11: module transfer-matching's `PairRelease.release` — the refund and hold pairs of
     * the rolled-back transactions are taken apart after the rollback (another database, no shared transaction). A
     * failure is logged (`transactions.pair_release_deferred`) and does not fail `rollback`; the daily recovery runs it
     * again (`releasePairs`).
     */
    readonly pairs?: {
      release(
        householdId: string,
        actorAccountId: string,
        batchId: string,
        rolledBackIds: readonly string[],
      ): Promise<unknown>;
    };
  },
): ImportedTransactions {
  const deps: HandOffDeps = {
    accounts: ports.accounts,
    ledger: ports.ledger,
    audit: transactionAudit(ports.audit),
  };
  const releasePairs = async (householdId: string, batchId: string, actorAccountId: string) => {
    if (!ports.pairs) return;
    const ids = await db.inHousehold(householdId, (q) => rolledBackBatchIds(q, householdId, batchId));
    await ports.pairs.release(householdId, actorAccountId, batchId, ids);
  };
  // The first hand-offs right away after the commit; the rest, and any that fails, by the worker (the jobs are queued).
  const handOffNow = async (householdId: string, handOffs: readonly TransactionHandOff[]) => {
    try {
      for (const h of handOffs.slice(0, IMPORT_HAND_OFF_NOW))
        await applyHandOff(
          deps,
          transactionRows((work) => db.inHousehold(householdId, work)),
          householdId,
          h,
        );
    } catch (error) {
      // The jobs are queued: the worker finishes them (class only, never a value).
      logEvent("transactions.hand_off_deferred", "warn", {
        "ws.module": "transactions",
        "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
      });
    }
  };
  return {
    async restore(householdId, input, plan) {
      const { handOffs, created, first } = await db.inHousehold(householdId, (q) =>
        restoreImport(
          {
            accounts: ports.accounts,
            ...(ports.wallets ? { wallets: ports.wallets } : {}),
            newId: ports.newId,
            now: () => new Date(ports.now()),
          },
          importWriteTx(q),
          householdId,
          input,
          plan,
        ),
      );
      await handOffNow(householdId, handOffs);
      return { created, written: first };
    },
    rolledBackAmong: async (householdId, ids) =>
      ids.length === 0
        ? new Set<string>()
        : new Set(
            (await db.inHousehold(householdId, (q) => rolledBackAmong(q, householdId, ids))).map((i) =>
              i.toLowerCase(),
            ),
          ),
    async write(householdId, input, plan) {
      const { handOffs, merges, ...result } = await db.inHousehold(householdId, (q) =>
        writeImport(
          {
            accounts: ports.accounts,
            ...(ports.wallets ? { wallets: ports.wallets } : {}),
            newId: ports.newId,
            now: () => new Date(ports.now()),
          },
          importWriteTx(q),
          householdId,
          input,
          plan,
        ),
      );
      await handOffNow(householdId, handOffs);
      // FR 5 (#658): the manual ones' categories right away; the event's job does it if this fails.
      for (const m of ports.merged ? merges : [])
        await ports.merged!(householdId, { ...m, actorAccountId: input.actorId }).catch((error: unknown) =>
          logEvent("transactions.import_merge_deferred", "warn", {
            "ws.module": "transactions",
            "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
          }),
        );
      return result;
    },
    walletTotal: (householdId, query) =>
      db.inHousehold(householdId, (q) => importWalletTotal(q, householdId, query)),
    settle: (householdId, input) =>
      db.inHousehold(householdId, (q) =>
        settleImport({ now: () => new Date(ports.now()) }, importWriteTx(q), householdId, input),
      ),
    async rollback(householdId, input) {
      const categories = ports.categories;
      if (!categories) throw new Error("the rollback needs module categorization's categories");
      const { handOffs, ...result } = await db.inHousehold(householdId, (q) =>
        rollbackImport(
          { accounts: ports.accounts, now: () => new Date(ports.now()), categories },
          importRollbackTx(q),
          householdId,
          input,
        ),
      );
      await handOffNow(householdId, handOffs);
      // IMP-16 FR 6: the pairs of what was rolled back — also for a repeated request (`first` false), which heals a
      // request that ended before this step. The actor is the first request's. A failure does not undo the rollback
      // (#811 review 1): it is logged — the rollback is done and the batch is finished — and the daily recovery
      // (`import-sessions.apply-recovery`, `releasePairs`) runs the release again, as it does for every recorded
      // rollback of the last `ROLLBACK_RECOVERY_DAYS` days.
      try {
        await releasePairs(householdId, input.batchId, result.rolledBackBy);
      } catch (error) {
        logEvent("transactions.pair_release_deferred", "warn", {
          "ws.module": "transactions",
          "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        });
      }
      return result;
    },
    releasePairs,
    rolledBack: (householdId, batchId) =>
      db.inHousehold(householdId, (q) => rolledBackImport(importRollbackTx(q), householdId, batchId)),
    rollbackPreview(householdId, batchId) {
      const categories = ports.categories;
      if (!categories) throw new Error("the rollback preview needs module categorization's categories");
      return db.inHousehold(householdId, (q) =>
        previewRollback({ categories }, importRollbackTx(q), householdId, batchId),
      );
    },
    accountsHolding: (householdId, accountIds, ignoring) =>
      accountIds.length === 0
        ? Promise.resolve(new Set<string>())
        : db.inHousehold(householdId, async (q) => {
            const { rows } = await q.query<{ account_id: string }>(
              `SELECT DISTINCT account_id FROM transactions
                WHERE household_id = $1 AND account_id = ANY($2::uuid[]) AND rolled_back_at IS NULL
                  AND NOT (id = ANY($3::uuid[]))`,
              [householdId, accountIds, ignoring],
            );
            return new Set(rows.map((r) => r.account_id.toLowerCase()));
          }),
    walletsHolding: (householdId, wallets, ignoring) =>
      db.inHousehold(householdId, (q) => walletsInLiveUse(q, householdId, wallets, ignoring)),
    rolledBackSince: (householdId, since, before) =>
      db.inHousehold(householdId, (q) =>
        importRollbackTx(q).rolledBackSince(householdId, since, before, ROLLBACK_RECOVERY_LISTED),
      ),
  };
}

/**
 * BUD-01@PoC FR 12: the categories the space's split parts use, for module categories («порожня» категорія). Read
 * only. `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`).
 */
export function createTransactionCategoryUsage(db: ModuleDatabase): CategoryUsage {
  return {
    module: "transactions",
    used: (householdId, ids) => db.inHousehold(householdId, (q) => categoriesInParts(q, householdId, ids)),
    // BUD-02@PoC FR 23: the split transactions with a part in the category, for «N транзакцій».
    transactions: (householdId, categoryId) =>
      db.inHousehold(householdId, (q) => transactionsWithPartIn(q, householdId, categoryId)),
  };
}

/**
 * The transactions module as module categorization reads it (BUD-01@PoC b; DAT-03@PoC FR 1, FR 2 — the target
 * «транзакції» of «Змінити категорію»; #272 item 1). Read only; every call is bound to one space.
 */
export interface TransactionLookup {
  /** The facts of each existing transaction of `ids` (hidden ones too); the others are absent. */
  facts(
    householdId: string,
    ids: readonly string[],
  ): Promise<
    ReadonlyMap<string, { readonly transfer: boolean; readonly split: boolean; readonly merged: boolean }>
  >;
  /**
   * Decision 9 of #674: `run` with the facts of `ids` (as `facts`) while those rows are held FOR SHARE in the
   * transactions module's own transaction, which ends when `run` settles. A change of category made inside `run` cannot
   * interleave with the rollback of the rows' import batch: the rollback waits for `run`, or `run` starts after the
   * rollback and sees the rolled-back rows as missing.
   */
  holding<T>(
    householdId: string,
    ids: readonly string[],
    run: (
      facts: ReadonlyMap<
        string,
        { readonly transfer: boolean; readonly split: boolean; readonly merged: boolean }
      >,
    ) => Promise<T>,
  ): Promise<T>;
  /**
   * «Вибрати всі M за фільтром» (DAT-03 FR 1): the transactions the list «Транзакції» shows for `filter` (its syntax and
   * whitelist; shown ones only unless the filter asks for hidden ones), without `excluded`, in the list's default order
   * — at most `limit` — and how many match. An unknown or malformed filter is `invalid`.
   */
  select(
    householdId: string,
    filter: readonly string[],
    excluded: readonly string[],
    limit: number,
  ): Promise<{ readonly ids: readonly string[]; readonly count: number } | { readonly invalid: true }>;
}

/**
 * The transactions module as module budget counts it (BUD-02@PoC FR 12): the shown transactions of the budget's
 * accounts in a period, pending ones too, without transfers between own accounts and merged duplicates; a split one
 * with its parts (a part «На кілька місяців» counts in its month). Read only; every call is bound to one space.
 */
export interface BudgetTransactions {
  inPeriod(
    householdId: string,
    accountIds: readonly string[],
    from: string,
    to: string,
  ): Promise<
    readonly {
      readonly id: string;
      readonly accountId: string;
      readonly amount: Money;
      readonly date: string;
      readonly parts:
        | readonly {
            readonly categoryId: string;
            readonly month: string | null;
            readonly amount: Money;
            /**
             * FIN-03@PoC FR 8, AC31: a transfer's gain against the official rate — income of the budget under its
             * category («Комісії банку», an expense category), never a refund of it. Absent — counted by the category.
             */
            readonly asIncome?: boolean;
          }[]
        | null;
      /**
       * BUD-06@PoC FR 8 «Одноразова витрата»: counted in the fact of its period, left out of the averages (BUD-06 FR 4,
       * BUD-02 «Створити за моїми витратами») — the reader decides. Always false while `transactions.one-off` is off
       * for the space (the mark then acts nowhere); absent — not marked.
       */
      readonly oneOff?: boolean;
      /** A row calculated from a transfer (its fee or difference), not an operation of its date; absent — one. */
      readonly derived?: boolean;
    }[]
  >;
  /**
   * BUD-06@PoC FR 4, FR 5: the date of the first transaction these accounts have that `inPeriod` would count — where
   * the space's history starts (an average counts whole months after it; «Минулий рік» needs data there); null — none.
   */
  firstDate(householdId: string, accountIds: readonly string[]): Promise<string | null>;
  /** BUD-02@PoC FR 2: the date of the last such transaction up to `until` (inclusive); null — none. */
  lastDate(householdId: string, accountIds: readonly string[], until: string): Promise<string | null>;
}

/**
 * BUD-06@PoC FR 8: whether «Одноразова витрата» (`transactions.one-off`) is on for the space — the API process wires the
 * flag runtime; left out (a test's server), the marks act.
 */
export interface OneOffSwitch {
  readonly oneOffEnabled?: (householdId: string) => Promise<boolean>;
}

/**
 * FIN-03@PoC FR 8 (owner, 2026-11-26, decision 11): the space's «Комісії банку» (module categories, system key
 * `bank-fees`) — the category the budget counts a transfer's fee and currency difference in; null — none. Left out (a
 * test's server): the budget counts no transfer's difference.
 */
export interface TransferDifferenceCategory {
  readonly feeCategory?: (householdId: string) => Promise<string | null>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createBudgetTransactions(
  db: ModuleDatabase,
  options: OneOffSwitch & TransferDifferenceCategory = {},
): BudgetTransactions {
  return {
    async inPeriod(householdId, accountIds, from, to) {
      const own = await db.inHousehold(householdId, (q) => budgetRows(q, householdId, accountIds, from, to));
      const rows = [...own, ...(await transferDifferences(db, options, householdId, accountIds, from, to))];
      if (!rows.some((r) => r.oneOff) || (await oneOffOn(options, householdId))) return rows;
      return rows.map((r) => ({ ...r, oneOff: false }));
    },
    firstDate: (householdId, accountIds) =>
      db.inHousehold(householdId, (q) => budgetFirstDate(q, householdId, accountIds)),
    lastDate: (householdId, accountIds, until) =>
      db.inHousehold(householdId, (q) => budgetLastDate(q, householdId, accountIds, until)),
  };
}

/**
 * FIN-03@PoC FR 8, AC31; IMP-03@PoC FR 9, FR 21 (owner, 2026-11-26, decision 11): each marked transfer of the dates
 * whose fee (one currency, on the debit's account) or currency difference (two currencies, on the credit's account) is
 * on one of `accountIds` — one row, a part in «Комісії банку», dated by the transfer (edge case 1): negative an expense,
 * positive an income of the budget. The sides themselves stay out (budgetRows). `id` is the transfer's.
 */
async function transferDifferences(
  db: ModuleDatabase,
  options: TransferDifferenceCategory,
  householdId: string,
  accountIds: readonly string[],
  from: string,
  to: string,
) {
  if (!options.feeCategory || accountIds.length === 0) return [];
  const transfers = await db.inHousehold(householdId, (q) => transfersDatedIn(q, householdId, from, to));
  const accounts = new Set(accountIds);
  const differences = transfers.flatMap((t) => {
    const d = transferDifference(t.outflow, t.inflow, t.rate);
    if (d === null) return [];
    const accountId = d.side === "outflow" ? t.outflow.accountId : t.inflow.accountId;
    return accounts.has(accountId)
      ? [{ id: t.id, accountId, amount: d.amount, date: t.date, chosen: t.feeCategoryId }]
      : [];
  });
  if (differences.length === 0) return [];
  const bankFees = await options.feeCategory(householdId);
  // IMP-03 FR 21: the category chosen with «Змінити категорію», else «Комісії банку».
  const counted = differences.flatMap(({ chosen, ...d }) => {
    const categoryId = chosen ?? bankFees;
    return categoryId === null ? [] : [{ ...d, categoryId }];
  });
  // A loss is spending in «Комісії банку»; a gain is income under the same category (FIN-03 AC31).
  return counted.map(({ categoryId, ...d }) => ({
    ...d,
    derived: true,
    parts: [
      {
        categoryId,
        month: null,
        amount: d.amount,
        ...(d.amount.isNegative() ? {} : { asIncome: true }),
      },
    ],
    oneOff: false,
  }));
}

async function oneOffOn(options: OneOffSwitch, householdId: string): Promise<boolean> {
  return options.oneOffEnabled ? options.oneOffEnabled(householdId) : true;
}

/**
 * The transactions module as module goals reads it (BUD-05@PoC FR 8, FR 10). Read only; every call is bound to one
 * space.
 */
export interface GoalTransactions {
  /**
   * FR 10 «Подушка безпеки»: the space's transactions from `from` to `to` as the budget period counts them — shown,
   * «Очікує» too, no merged duplicate, no side of a transfer, any account; signed, with split parts; `oneOff` — marked
   * «Одноразова витрата» (BUD-06@PoC FR 8; false while `transactions.one-off` is off).
   */
  countedInWindow(householdId: string, from: string, to: string): Promise<readonly CountedTransaction[]>;
  /** FR 10: the date of the last such transaction up to `until` (inclusive), by its own date; null — none. */
  countedLastDate(householdId: string, until: string): Promise<string | null>;
  /**
   * FR 8 «Витратити» (#559): a page of the outgoing «Проведена» shown transactions in `currency` (no merged duplicate,
   * no side of a transfer) on `accountId` (null — any account of the space), not in `excluded`, matching `search`;
   * newest first, and how many match in all (without `after`).
   */
  spendCandidates(
    householdId: string,
    query: {
      readonly accountId: string | null;
      readonly currency: string;
      readonly excluded: readonly string[];
      readonly search: string | null;
      /** The page starts after this row; null — the first page. */
      readonly after: SpendCandidatesAfter | null;
      readonly limit: number;
    },
  ): Promise<{ readonly items: readonly SpendCandidate[]; readonly count: number }>;
}

export type { CountedTransaction, SpendCandidate, SpendCandidatesAfter };

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createGoalTransactions(db: ModuleDatabase, options: OneOffSwitch = {}): GoalTransactions {
  return {
    async countedInWindow(householdId, from, to) {
      // BUD-06@PoC FR 8: «Одноразова витрата» leaves the sum of «Подушка безпеки» (BUD-05 FR 10), not its months.
      const oneOffs = await oneOffOn(options, householdId);
      return db.inHousehold(householdId, (q) => countedInWindow(q, householdId, from, to, oneOffs));
    },
    countedLastDate: (householdId, until) =>
      db.inHousehold(householdId, (q) => countedLastDate(q, householdId, until)),
    spendCandidates: (householdId, query) =>
      db.inHousehold(householdId, (q) => spendCandidates(q, householdId, query)),
  };
}

/**
 * The transactions module as module cashflow reads it (BUD-08@PoC FR 5–7): the money that moves between own accounts —
 * into goals, investments and loans. Read only; every call is bound to one space.
 */
export interface CashflowMovements {
  /** FR 5, FR 6: the marked transfers between own accounts whose shown outflow is dated from `from` to `to`. */
  transfers(
    householdId: string,
    from: string,
    to: string,
  ): Promise<readonly { readonly outflow: MovementSide; readonly inflow: MovementSide }[]>;
  /** FR 7: the shown transactions of `accountIds` (a loan's) in the dates, sides of a transfer too; oldest first. */
  operations(
    householdId: string,
    accountIds: readonly string[],
    from: string,
    to: string,
  ): Promise<readonly AccountOperation[]>;
}

export type { AccountOperation, MovementSide };

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createCashflowMovements(db: ModuleDatabase): CashflowMovements {
  return {
    transfers: (householdId, from, to) =>
      db.inHousehold(householdId, (q) => transfersInPeriod(q, householdId, from, to)),
    operations: (householdId, accountIds, from, to) =>
      db.inHousehold(householdId, (q) => operationsOnAccounts(q, householdId, accountIds, from, to)),
  };
}

/**
 * BUD-03@PoC FR 5 as module budget reads it: which of these accounts (a loan's) got a payment in the dates (YYYY-MM-DD,
 * both included) — a shown transaction with a positive amount, a side of a transfer too. Read only; bound to one space.
 */
export interface AccountPayments {
  paidIn(
    householdId: string,
    accountIds: readonly string[],
    from: string,
    to: string,
  ): Promise<ReadonlySet<string>>;
  /** The same payments summed exactly by account, one amount per currency (BUD-03@PoC FR 5). */
  totalsIn(
    householdId: string,
    accountIds: readonly string[],
    from: string,
    to: string,
  ): Promise<ReadonlyMap<string, readonly Money[]>>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createAccountPayments(db: ModuleDatabase): AccountPayments {
  return {
    paidIn: (householdId, accountIds, from, to) =>
      db.inHousehold(householdId, (q) => accountsPaidIn(q, householdId, accountIds, from, to)),
    totalsIn: (householdId, accountIds, from, to) =>
      db.inHousehold(householdId, (q) => accountPaymentTotals(q, householdId, accountIds, from, to)),
  };
}

/**
 * BUD-07@PoC FR 16 as module recurring reads it: the payments to these accounts (a loan's) in the dates (YYYY-MM-DD,
 * both included) — as `AccountPayments` counts them — oldest first. Read only; bound to one space.
 */
export interface AccountInflows {
  inflows(
    householdId: string,
    accountIds: readonly string[],
    from: string,
    to: string,
  ): Promise<
    readonly { readonly accountId: string; readonly transactionId: string; readonly date: string }[]
  >;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createAccountInflows(db: ModuleDatabase): AccountInflows {
  return {
    inflows: (householdId, accountIds, from, to) =>
      db.inHousehold(householdId, (q) => paymentsToAccounts(q, householdId, accountIds, from, to)),
  };
}

/**
 * The transactions module as module merchants reads it (BUD-14@PoC a; wave 2 row 22): the counterparty — the bank's
 * description — is the source of a transaction's merchant. Read only; every call is bound to one space.
 */
export interface TransactionTexts {
  /** The counterparty of each existing transaction of `ids` (hidden ones too; null — none); the others are absent. */
  counterparties(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string | null>>;
  /** Every distinct counterparty of the space's shown transactions and how many have it. */
  counterpartyCounts(
    householdId: string,
  ): Promise<readonly { readonly counterparty: string; readonly count: number }[]>;
  /**
   * BUD-12@PoC FR 14 (mode «Мерчанти» of «До розбору»): the queue — shown transactions in it, as its counter counts them
   * — counted and summed (exact NUMERIC, signed) by the merchant stored on the transaction and currency in SQL, the
   * oldest first, at most `limit`; `more` — others are beyond them. `sample` is a text the merchant key was taken from.
   */
  reviewQueueSlices(
    householdId: string,
    limit: number,
  ): Promise<{
    readonly slices: readonly {
      readonly merchantKey: string | null;
      readonly sample: string | null;
      readonly currency: string;
      readonly count: number;
      readonly total: string;
      readonly oldest: string;
    }[];
    readonly more: boolean;
  }>;
  /**
   * BUD-12@PoC FR 14, FR 16: the queued transactions (id, merchant key) whose stored merchant is one of `merchantKeys`
   * (with `none`, also those without one), by id after `after`, at most `limit`; `more` — others are beyond them.
   */
  reviewQueueMembers(
    householdId: string,
    query: {
      readonly merchantKeys: readonly string[];
      readonly none: boolean;
      readonly after: string | null;
      readonly limit: number;
    },
  ): Promise<{
    readonly items: readonly { readonly id: string; readonly merchantKey: string | null }[];
    readonly more: boolean;
  }>;
  /**
   * BUD-12@PoC FR 14 «Чому <мерчант>»: the distinct original descriptions of the queued transactions of some merchants
   * with how many have each, the most frequent first (at most 100; `more` — others).
   */
  reviewQueueTexts(
    householdId: string,
    query: { readonly merchantKeys: readonly string[]; readonly none: boolean },
  ): Promise<{
    readonly texts: readonly {
      readonly text: string;
      readonly source: "counterparty" | "bank_description" | "none";
      readonly count: number;
    }[];
    readonly more: boolean;
  }>;
}

/**
 * BUD-12@PoC FR 14 (part 2): «Запам'ятати: <мерчант> → <категорія>» of «До розбору» — module categorization's use of the
 * queue. `confirmGroup` confirms, in one transaction of this module with the rows locked, every queued shown transaction
 * (not a merged duplicate) whose stored merchant is one of `merchantKeys`, and runs `between` with them before it
 * commits: if `between` throws, nothing is confirmed. `reopen` puts back those still confirmed at the version the
 * confirmation left (`between` likewise); the others are `notRestored`. Every call is bound to one space.
 */
export interface ReviewConfirmations {
  confirmGroup(
    householdId: string,
    merchantKeys: readonly string[],
    between: (confirmed: readonly ConfirmedRow[]) => Promise<void>,
  ): Promise<readonly ConfirmedRow[]>;
  reopen(
    householdId: string,
    items: readonly ConfirmedRow[],
    between: (restored: readonly ConfirmedRow[]) => Promise<void>,
  ): Promise<{ readonly restored: readonly ConfirmedRow[]; readonly notRestored: readonly string[] }>;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createReviewConfirmations(db: ModuleDatabase): ReviewConfirmations {
  return {
    confirmGroup: (householdId, merchantKeys, between) =>
      db.inHousehold(householdId, async (q) => {
        const confirmed = await confirmGroup(q, householdId, merchantKeys);
        await between(confirmed);
        return confirmed;
      }),
    reopen: (householdId, items, between) =>
      db.inHousehold(householdId, async (q) => {
        const result = await reopenConfirmed(q, householdId, items);
        await between(result.restored);
        return result;
      }),
  };
}

/**
 * BUD-21@main-flows FR 13: module categorization asks whether a transaction waits in «До розбору» (read only). `db` is
 * the transactions module's own database.
 */
export function createReviewQueueState(db: ModuleDatabase): {
  isQueued(householdId: string, transactionId: string): Promise<boolean>;
} {
  return {
    isQueued: (householdId, transactionId) =>
      db.inHousehold(householdId, (q) => isQueued(q, householdId, transactionId)),
  };
}

export type { ConfirmedRow };

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createTransactionTexts(db: ModuleDatabase): TransactionTexts {
  return {
    counterparties: (householdId, ids) =>
      db.inHousehold(householdId, (q) => counterpartiesOf(q, householdId, ids)),
    counterpartyCounts: (householdId) =>
      db.inHousehold(householdId, (q) => counterpartyCounts(q, householdId)),
    reviewQueueSlices: (householdId, limit) =>
      db.inHousehold(householdId, (q) => reviewQueueSlices(q, householdId, limit)),
    reviewQueueMembers: (householdId, query) =>
      db.inHousehold(householdId, (q) => reviewQueueMembers(q, householdId, query)),
    reviewQueueTexts: (householdId, query) =>
      db.inHousehold(householdId, (q) => reviewQueueTexts(q, householdId, query)),
  };
}

/**
 * The transactions module as module recurring reads it (BUD-07@PoC FR 1; wave 2 row 25): the space's shown transactions
 * with a counterparty in a period — no side of a transfer, merged into none — newest first, at most `limit`. `amount` is
 * signed in `currency` (minus — an expense). Read only; every call is bound to one space.
 */
export interface TransactionHistory {
  charges(
    householdId: string,
    query: { readonly from: string; readonly to: string; readonly limit: number },
  ): Promise<
    readonly {
      readonly id: string;
      readonly accountId: string;
      readonly date: string;
      readonly amount: string;
      readonly currency: string;
      readonly counterparty: string;
    }[]
  >;
  /** BUD-07@PoC EC6: the breaks of each account's transactions up to `to`, latest first. */
  breaks(
    householdId: string,
    query: { readonly to: string; readonly gapDays: number; readonly limit: number },
  ): ReturnType<typeof recurringBreaks>;
  /** As `charges`, each account within its own days. */
  chargesInWindows(
    householdId: string,
    query: Parameters<typeof recurringWindowHistory>[2],
  ): ReturnType<typeof recurringWindowHistory>;
  /** Whether there is any transaction `charges` would read if it had a counterparty. */
  hasTransactions(
    householdId: string,
    query: { readonly from: string; readonly to: string },
  ): Promise<boolean>;
  /**
   * BUD-07@PoC FR 8 (wave 2 row 26): the same, with or without a counterparty — the charges of a regular payment are
   * matched by its category too.
   */
  matching(
    householdId: string,
    query: { readonly from: string; readonly to: string; readonly limit: number },
  ): Promise<
    readonly {
      readonly id: string;
      readonly accountId: string;
      readonly date: string;
      readonly amount: string;
      readonly currency: string;
      readonly counterparty: string | null;
    }[]
  >;
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createTransactionHistory(db: ModuleDatabase): TransactionHistory {
  return {
    charges: (householdId, query) =>
      db.inHousehold(householdId, (q) => recurringHistory(q, householdId, query)),
    matching: (householdId, query) =>
      db.inHousehold(householdId, (q) => recurringMatching(q, householdId, query)),
    breaks: (householdId, query) =>
      db.inHousehold(householdId, (q) => recurringBreaks(q, householdId, query)),
    chargesInWindows: (householdId, query) =>
      db.inHousehold(householdId, (q) => recurringWindowHistory(q, householdId, query)),
    hasTransactions: (householdId, query) =>
      db.inHousehold(householdId, (q) => recurringHasTransactions(q, householdId, query)),
  };
}

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
export function createTransactionLookup(db: ModuleDatabase): TransactionLookup {
  return {
    facts: (householdId, ids) => db.inHousehold(householdId, (q) => categorizableFacts(q, householdId, ids)),
    holding: (householdId, ids, run) =>
      db.inHousehold(householdId, async (q) => run(await categorizableFacts(q, householdId, ids, true))),
    async select(householdId, filter, excluded, limit) {
      const filters = filter.some((f) => f.startsWith("hidden."))
        ? [...filter]
        : [...filter, "hidden.eq:false"];
      try {
        return await db.inHousehold(householdId, (q) =>
          transactionsList.ids(q, { filter: filters, sort: "-date" }, { excluded, limit }),
        );
      } catch (error) {
        if (error instanceof ApiProblem && error.code === "VALIDATION_FAILED") return { invalid: true };
        throw error;
      }
    },
  };
}

/**
 * IMP-02@PoC FR 15: the subaccounts the space's transactions are on, for module accounts (a wallet with transactions
 * stays). Read only. `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`).
 */
export function createTransactionWalletUsage(db: ModuleDatabase): WalletUsage {
  return {
    module: "transactions",
    used: (householdId, ids) => db.inHousehold(householdId, (q) => subaccountsInUse(q, householdId, ids)),
    live: (householdId, ids) => db.inHousehold(householdId, (q) => subaccountsInLiveUse(q, householdId, ids)),
  };
}

/**
 * FIN-01@PoC EC4, FIN-12@PoC FR 7: the space's transactions whose hand-off to the journal has not finished, for module
 * accounts' closing — run now with the worker's ports (the accounts directory, the journal, the audit log), so the
 * closing reads the balance they leave; false when one cannot finish now (the closing is refused). `db` is the
 * transactions module's own database (`ModuleDatabases.for("transactions")`).
 */
export function createTransactionPendingPostings(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    readonly ledger: HandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record">;
  },
): PendingPostings {
  const deps: HandOffDeps = {
    accounts: ports.accounts,
    ledger: ports.ledger,
    audit: transactionAudit(ports.audit),
  };
  return {
    module: "transactions",
    settle: (householdId, accountId) => settleAccountHandOffs(db, deps, householdId, accountId),
    unsettled: (householdId, accountId, settled) =>
      unsettledAccountHandOffs(db, householdId, accountId, settled),
  };
}

/**
 * The transactions module as module categorization's category rules read it (BUD-14@PoC FR 5, FR 7, FR 8; wave 2 row
 * 23). Read only; every call is bound to one space.
 */
export interface TransactionRuleInputs {
  /** The inputs of each existing transaction of `ids` (hidden ones too); the others are absent. */
  inputs(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, RuleInput>>;
  /** The eligible transactions, newest first, at most `limit`; `more` — there are others beyond them. */
  candidates(
    householdId: string,
    limit: number,
  ): Promise<{ readonly items: readonly RuleInput[]; readonly more: boolean }>;
  /** BUD-01 FR 4, AC10: every distinct counterparty of the space. */
  counterparties(householdId: string): Promise<readonly string[]>;
  /** BUD-01 FR 4, AC10: the ids of the transactions of any of the counterparties. */
  idsOfCounterparties(householdId: string, counterparties: readonly string[]): Promise<readonly string[]>;
  /**
   * BUD-21@main-flows FR 5 (G7 part 5): the ids of the rows the user's table marked as transfers (shown, not split,
   * not merged away), after `after` in id order, at most `limit`.
   */
  tableTransfers(householdId: string, after: string | null, limit: number): Promise<readonly string[]>;
  /**
   * BUD-14@main-flows FR 11: for each of `rows`, by its id, the other imported expenses of its account within `days` of
   * its date, at most `limit` on each side of the row.
   */
  around(
    householdId: string,
    rows: readonly { readonly id: string; readonly accountId: string; readonly date: string }[],
    days: number,
    limit: number,
  ): Promise<ReadonlyMap<string, readonly NearbyExpense[]>>;
}
export type { RuleInput, NearbyExpense };

/** `db` is the transactions module's own database (`ModuleDatabases.for("transactions")`). */
/**
 * BUD-14@PoC FR 5, FR 7, FR 9 (wave 2 row 23 b2): a category rule's tags on a transaction and their «Відмінити», for
 * module categorization (`categorizationRulePorts`). `db` is the transactions module's own database; `accounts` the
 * accounts module's directory (a closed account's transactions are read only); behind `transactions.attributes`.
 */
export {
  createRuleTags as createTransactionRuleTags,
  type TransactionRuleTags,
} from "./adapters/rules/tags.ts";

export function createTransactionRuleInputs(db: ModuleDatabase): TransactionRuleInputs {
  return {
    inputs: (householdId, ids) => db.inHousehold(householdId, (q) => ruleInputsOf(q, householdId, ids)),
    candidates: (householdId, limit) =>
      db.inHousehold(householdId, (q) => ruleCandidates(q, householdId, limit)),
    counterparties: (householdId) =>
      db.inHousehold(householdId, (q) => distinctCounterparties(q, householdId)),
    idsOfCounterparties: (householdId, counterparties) =>
      db.inHousehold(householdId, (q) => idsOfCounterparties(q, householdId, counterparties)),
    tableTransfers: (householdId, after, limit) =>
      db.inHousehold(householdId, (q) => tableTransferIds(q, householdId, after, limit)),
    around: (householdId, rows, days, limit) =>
      db.inHousehold(householdId, (q) => expensesAround(q, householdId, rows, days, limit)),
  };
}

/**
 * DAT-03@PoC FR 2, BUD-13@PoC FR 2 (src/wiring.ts `bulkActionsServicesFor`): «Додати теги» — the target
 * `transaction-tags` and the action `transactions.add-tags` for module bulk-actions. `db` is the transactions module's
 * own database; `accounts` the accounts module's directory (a closed account's transactions are read only).
 */
export { createTagBulkActions as createTransactionTagBulkActions } from "./adapters/bulk/tags.ts";
/**
 * BUD-12@PoC FR 12, FR 14: «Підтвердити категорії» — the target `transaction-review` and the action
 * `transactions.confirm-category` for module bulk-actions (`db`: the transactions module's own database).
 */
export { createReviewBulkActions as createTransactionReviewBulkActions } from "./adapters/bulk/review.ts";
/**
 * IMP-03@PoC FR 33 (src/wiring.ts `bulkActionsServicesFor`): the bulk actions of «Пари → Односторонні». `db`: the
 * transactions module's own database.
 */
export function createTransactionOneSidedBulkActions(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    readonly ledger: HandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record">;
    /** The release flag of transfers for the space. */
    readonly enabled: (householdId: string) => Promise<boolean>;
  },
): ReturnType<typeof createOneSidedBulkActions> {
  return createOneSidedBulkActions({
    db,
    enabled: ports.enabled,
    handOff: { accounts: ports.accounts, ledger: ports.ledger, audit: transactionAudit(ports.audit) },
  });
}

export { counterpartyText, descriptionText, isCalendarDay } from "./domain/transactions.ts";
/**
 * IMP-03@PoC FR 32, FR 33 (src/wiring.ts `bulkActionsServicesFor`): what the bulk actions of «Пари → Пропозиції» do to
 * the transactions. `db`: the transactions module's own database.
 */
export function createTransactionPairing(
  db: ModuleDatabase,
  ports: {
    readonly accounts: HandOffDeps["accounts"];
    readonly ledger: HandOffDeps["ledger"];
    readonly audit: Pick<AuditLog, "record">;
    readonly newId: () => string;
    readonly rates: TransferDeps["rates"];
    readonly inRefundPair: NonNullable<TransferDeps["inRefundPair"]>;
  },
): TransactionPairing {
  return createPairing({
    db,
    transfers: {
      accounts: ports.accounts,
      ledger: ports.ledger,
      audit: transactionAudit(ports.audit),
      newId: ports.newId,
      rates: ports.rates,
      inRefundPair: ports.inRefundPair,
      // Not read by these: no date is typed, no status set, nothing hidden.
      today: () => Promise.reject(new Error("a pair reads no date")),
      statesEnabled: () => Promise.resolve(false),
      duplicates: null,
    },
  });
}
export type { PairingFacts, TransactionPairing, TransferPairState } from "./adapters/bulk/pairing.ts";
