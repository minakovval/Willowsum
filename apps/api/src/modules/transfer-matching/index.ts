// Public interface of the transfer-matching module (ARC-01 FR 2). Other modules import only this file.
import { defineModule } from "../../platform/modules/define.ts";
import { logEvent } from "../../platform/telemetry/signals.ts";
import {
  flagOneSidedTransfers,
  listProposals,
  markCardPayments,
  releaseRolledBackPairs,
  type HoldDeps,
  type RefundDeps,
  type CardPaymentDeps,
  type FreshSides,
  type ProposalDeps,
} from "./application/index.ts";
import {
  eraseHouseholdTransferMatching,
  holdTx,
  pairReleaseTx,
  transferMatchingRoutes,
} from "./adapters/index.ts";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";

export const transferMatchingModule = defineModule({
  name: "transfer-matching",
  publishes: [],
  consumes: [],
  routes: transferMatchingRoutes,
});

export { createTransferMatchingServices, type TransferMatchingServices } from "./adapters/index.ts";
export { CROSS_CURRENCY_MAX_SHARE, FEE_MAX_SHARE, MATCH_WINDOW_DAYS } from "./domain/index.ts";
export { ONE_SIDED_AFTER_DAYS } from "./domain/index.ts";
export type { HoldDeps, OneSidedDeps, RefundDeps } from "./application/index.ts";
export { HOLD_WINDOW_DAYS, REFUND_WINDOW_DAYS } from "./domain/index.ts";

/** Erasure of a space's confirmed refund pairs (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface TransferMatchingErasure {
  eraseHousehold(
    householdId: string,
  ): Promise<{ readonly refundPairs: number; readonly holdPairs: number; readonly pairDismissals: number }>;
}

/** `db` is the transfer-matching module's own database (`ModuleDatabases.for("transfer-matching")`). */
export function createTransferMatchingErasure(db: ModuleDatabase): TransferMatchingErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdTransferMatching(db, householdId) };
}

/**
 * BUD-08@PoC FR 8 (wave 2 row 37): the transactions that are a side of a proposed transfer not yet confirmed — «Пари · N»
 * as `GET /v1/transfer-proposals` finds it — for module cashflow («Перекази без пари»). Read only; nothing is stored.
 */
export interface TransferProposalSides {
  pendingSides(householdId: string): Promise<ReadonlySet<string>>;
}

/** `deps` as for `createTransferMatchingServices`: the transactions module's candidate pairs and fx-rates' rates. */
export function createTransferProposalSides(deps: ProposalDeps): TransferProposalSides {
  return {
    async pendingSides(householdId) {
      const { proposals } = await listProposals(deps, householdId);
      return new Set(proposals.flatMap((p) => [p.outflow.transactionId, p.inflow.transactionId]));
    },
  };
}

/**
 * IMP-08@PoC FR 11, AC7 (the step «Результат»): how many of the proposals «Пари · N» (the same read as
 * `GET /v1/transfer-proposals`, as the space's transactions are now) have a side written by one import batch, for module
 * import-sessions; `more` — the read looked at its `CANDIDATES_MAX` pairs, so there may be more. Read only.
 */
export interface ImportBatchProposals {
  countFor(householdId: string, batchId: string): Promise<{ readonly count: number; readonly more: boolean }>;
}

/** `deps` as for `createTransferMatchingServices`. */
export function createImportBatchProposals(deps: ProposalDeps): ImportBatchProposals {
  return {
    async countFor(householdId, batchId) {
      const { proposals, more } = await listProposals(deps, householdId);
      const count = proposals.filter(
        (p) => p.outflow.importBatchId === batchId || p.inflow.importBatchId === batchId,
      ).length;
      return { count, more };
    },
  };
}

/**
 * BUD-01@PoC FR 7, AC4 (#722 D): the exception to «лише пропозиція» — right after new transactions arrive, each
 * unambiguous pair «списання з власного рахунку простору — зарахування на кредитну картку простору» with a new side
 * becomes a transfer at once through the transactions module's mark (journal, audit). `fresh` names the new sides: the
 * ids of transactions entered by hand, or an import batch (its written rows). How many pairs were marked. Idempotent:
 * a marked pair is no proposal any more, and a repeated import writes no new side.
 */
export interface CardPaymentTransfers {
  markFor(householdId: string, actorAccountId: string, fresh: FreshSides): Promise<number>;
}
export type { CardPaymentDeps, FreshSides };

/** `deps`: as for `createTransferMatchingServices`, plus the space's credit cards, the transfers flag and the mark. */
export function createCardPaymentTransfers(deps: CardPaymentDeps): CardPaymentTransfers {
  return {
    async markFor(householdId, actorAccountId, fresh) {
      const marked = await markCardPayments(deps, householdId, actorAccountId, fresh);
      // IMP-03@PoC FR 1, FR 14, FR 15 (row 242): then the one-sided transfers among the free transactions. A failure
      // never undoes the marks; «Шукати пари знову» flags them later (FR 16). Class only, never a value.
      if (deps.oneSided && (await deps.enabled(householdId)))
        try {
          await flagOneSidedTransfers(deps, deps.oneSided, householdId, actorAccountId);
        } catch (error) {
          logEvent("transfer_matching.one_sided_deferred", "warn", {
            "ws.module": "transfer-matching",
            "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
          });
        }
      return marked;
    },
  };
}

/**
 * IMP-03@PoC FR 12: which transactions are a side of a confirmed «повернення» or «холд → списання» pair — for the transactions module's transfer
 * mark (`inRefundPair`) and for every consumer of the proposals (`ProposalDeps.paired`). Read only. `db` is the
 * transfer-matching database.
 */
export interface RefundPairLookup {
  pairedIds(householdId: string): Promise<ReadonlySet<string>>;
  inPair(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
}

export function createRefundPairLookup(db: ModuleDatabase): RefundPairLookup {
  const pairedIds = (householdId: string) =>
    db.inHousehold(householdId, (q) => holdTx(q).pairedIds(householdId));
  return {
    pairedIds,
    inPair: async (householdId, ids) => {
      const all = await pairedIds(householdId);
      return new Set(ids.filter((id) => all.has(id)));
    },
  };
}

/**
 * IMP-16@PoC FR 6 with IMP-03@PoC FR 10, FR 11: what module transactions calls after the rollback of an import batch —
 * the refund and hold pairs the batch's rolled-back transactions `rolledBackIds` are in are taken apart (the same
 * «Роз'єднати» as the routes': a hold the pair hid is shown again, a refund's earlier category goes back), each with an
 * audit entry by `actorAccountId`, the person who rolled the batch back. Idempotent. `deps`: as for
 * `createTransferMatchingServices` (`holds`, `refunds`); `db` is the transfer-matching database.
 */
export interface PairRelease {
  release(
    householdId: string,
    actorAccountId: string,
    batchId: string,
    rolledBackIds: readonly string[],
  ): Promise<{ readonly holdPairs: number; readonly refundPairs: number }>;
}

export function createPairRelease(options: {
  readonly db: ModuleDatabase;
  readonly holds: HoldDeps;
  readonly refunds: RefundDeps;
}): PairRelease {
  return {
    release: (householdId, actorAccountId, batchId, rolledBackIds) =>
      options.db.inHousehold(householdId, (q) =>
        releaseRolledBackPairs(
          { holds: options.holds, refunds: options.refunds },
          pairReleaseTx(q),
          { householdId, accountId: actorAccountId },
          batchId,
          rolledBackIds,
        ),
      ),
  };
}
