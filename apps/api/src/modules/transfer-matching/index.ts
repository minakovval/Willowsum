// Public interface of the transfer-matching module (ARC-01 FR 2). Other modules import only this file.
import type { Money } from "@willowsum/domain-kernel";
import type { PairCandidate, ScoredProposal } from "./domain/index.ts";
import { chooseProposals, lineKey, namesOwnAccount } from "./domain/index.ts";
import { pairsChanged } from "./events.ts";
import { defineModule } from "../../platform/modules/define.ts";
import { logEvent } from "../../platform/telemetry/signals.ts";
import {
  flagOneSidedTransfers,
  joinObviousPairs,
  listProposals,
  type ObviousDeps,
  type ObviousPairs,
  markCardPayments,
  markTableTransfers,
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
  refundTx,
  transferMatchingRoutes,
} from "./adapters/index.ts";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";

export { pairsChanged };

export const transferMatchingModule = defineModule({
  name: "transfer-matching",
  publishes: [pairsChanged],
  consumes: [],
  routes: transferMatchingRoutes,
});

export { createTransferMatchingServices, type TransferMatchingServices } from "./adapters/index.ts";
export { CROSS_CURRENCY_MAX_SHARE, FEE_MAX_SHARE, MATCH_WINDOW_DAYS } from "./domain/index.ts";
export { ONE_SIDED_AFTER_DAYS } from "./domain/index.ts";
export type { HoldDeps, OneSidedDeps, RefundDeps } from "./application/index.ts";
export { HOLD_WINDOW_DAYS, REFUND_WINDOW_DAYS } from "./domain/index.ts";

export type { ObviousPairs };

/**
 * IMP-03@PoC «Очевидна пара» (FR 25–29): the pair search's join by the system. `db` is the transfer-matching database;
 * `candidates` and `marking` are module transactions' `TransferCandidates` and `TransferMarking`; `enabled` — the flag
 * `transactions.obvious-pairs`.
 */
export function createObviousPairs(
  options: Omit<ObviousDeps, "inRefunds"> & { readonly db: ModuleDatabase },
): ObviousPairs {
  const { db, ...ports } = options;
  const inRefunds: ObviousDeps["inRefunds"] = (householdId, work) =>
    db.inHousehold(householdId, (q) => work(refundTx(q)));
  return {
    enabled: ports.enabled,
    join: (householdId, batchId) => joinObviousPairs({ ...ports, inRefunds }, householdId, batchId),
    async joinedCount(householdId, batchId) {
      const transfers = await ports.candidates.joinedCount(householdId, batchId);
      return transfers + (await inRefunds(householdId, (tx) => tx.joinedCount(householdId, batchId)));
    },
  };
}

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
 * as `GET /v1/transfer-proposals` finds it — for module cashflow («Перекази без пари»). `into` — only the pairs whose
 * inflow is on one of these accounts (BUD-08@PoC FR 7: a debit proposed as a pair to a «Кредит» account). Read only;
 * nothing is stored.
 */
export interface TransferProposalSides {
  pendingSides(householdId: string, into?: ReadonlySet<string>): Promise<ReadonlySet<string>>;
  /**
   * BUD-12@PoC FR 17, AC16: of `ids`, those that may be a side of a proposed transfer — every scored candidate pair of
   * theirs, however many newer pairs the space has (`pendingSides` looks at the newest `CANDIDATES_MAX`). The pairs are
   * read in parts of `ids`; an id that alone has more than `SIDES_PAGE_MAX` pairs counts as a side, and when the
   * answer would take more than `SIDES_READ_MAX` pair rows, all of `ids` do: nobody can tell, so the person is asked.
   */
  possibleSides(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * BUD-12@PoC FR 17: of `ids`, the sides of the proposals themselves — one-to-one, chosen once over the pairs of all
   * `ids` (what `possibleSides` reads); an id nobody can tell about counts as a side here too.
   */
  proposedSides(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
}

/** The most candidate pairs one read of the release's sides takes: pairs of two currencies are candidates at any amount. */
const SIDES_PAGE_MAX = 20_000;
/** The most ids one such read asks about. */
const SIDES_IDS_MAX = 500;
/** The most pair rows one answer reads, the parts read again included: its pairs are held at once (under 200 MB of heap). */
const SIDES_READ_MAX = 70_000;

/**
 * The scored candidate pairs with one of `ids` on a side, read in parts: a part whose read was not whole is read again
 * in halves. `untold` — the ids that alone have more pairs than one read takes; null — more than `SIDES_READ_MAX` rows.
 */
async function pairsOf(deps: ProposalDeps, householdId: string, ids: readonly string[]) {
  // A pair with both its sides asked about comes with each of their parts.
  const pairs = new Map<string, ScoredProposal>();
  const untold = new Set<string>();
  let size = SIDES_IDS_MAX;
  let rows = 0;
  for (let at = 0; at < ids.length;) {
    if (rows >= SIDES_READ_MAX) return null;
    const part = ids.slice(at, at + size);
    const { candidates, more, read } = await listProposals(deps, householdId, SIDES_PAGE_MAX, part);
    rows += read;
    if (more && part.length > 1) {
      size = Math.ceil(part.length / 2);
      continue;
    }
    if (more) untold.add(part[0]!);
    for (const p of candidates) pairs.set(`${p.outflow.transactionId} ${p.inflow.transactionId}`, p);
    at += part.length;
    if (read < SIDES_PAGE_MAX / 2) size = Math.min(SIDES_IDS_MAX, size * 2);
  }
  return { pairs: [...pairs.values()], untold };
}

/** `deps` as for `createTransferMatchingServices`: the transactions module's candidate pairs and fx-rates' rates. */
export function createTransferProposalSides(deps: ProposalDeps): TransferProposalSides {
  const sidesOf = async (
    householdId: string,
    ids: readonly string[],
    kept: (candidates: readonly ScoredProposal[]) => readonly ScoredProposal[],
  ): Promise<ReadonlySet<string>> => {
    const found = await pairsOf(deps, householdId, ids);
    if (found === null) return new Set(ids);
    const sides = new Set(
      kept(found.pairs).flatMap((p) => [p.outflow.transactionId, p.inflow.transactionId]),
    );
    return new Set(ids.filter((id) => sides.has(id) || found.untold.has(id)));
  };
  return {
    async pendingSides(householdId, into) {
      const { proposals } = await listProposals(deps, householdId);
      const asked = into ? proposals.filter((p) => into.has(p.inflow.accountId)) : proposals;
      return new Set(asked.flatMap((p) => [p.outflow.transactionId, p.inflow.transactionId]));
    },
    possibleSides: (householdId, ids) => sidesOf(householdId, ids, (candidates) => candidates),
    proposedSides: (householdId, ids) => sidesOf(householdId, ids, chooseProposals),
  };
}

/**
 * IMP-08@PoC FR 11, AC7 (the step «Результат»): how many of the proposals «Пари · N» (the same read as
 * `GET /v1/transfer-proposals`, as the space's transactions are now) have a side written by one import batch, for module
 * import-sessions; `more` — the read looked at its `CANDIDATES_MAX` pairs, so there may be more. Read only.
 */
export interface ImportBatchProposals {
  countFor(householdId: string, batchId: string): Promise<{ readonly count: number; readonly more: boolean }>;
  /** IMP-08@main-flows FR 13: the same proposals as `countFor` counts, their two sides. Read only. */
  listFor(
    householdId: string,
    batchId: string,
  ): Promise<{ readonly items: readonly PairCandidate[]; readonly more: boolean }>;
  /**
   * IMP-03@PoC FR 17: how many pairs the system joined after the batch's import; absent — not wired; undefined — the
   * space has «Очевидна пара» off (nothing is read).
   */
  joinedFor?(householdId: string, batchId: string): Promise<number | undefined>;
}

/** `deps` as for `createTransferMatchingServices`. */
export function createImportBatchProposals(
  deps: ProposalDeps & { readonly obvious?: ObviousPairs },
): ImportBatchProposals {
  const { obvious } = deps;
  const listFor: ImportBatchProposals["listFor"] = async (householdId, batchId) => {
    const { proposals, more } = await listProposals(deps, householdId);
    const items = proposals.filter(
      (p) => p.outflow.importBatchId === batchId || p.inflow.importBatchId === batchId,
    );
    return { items, more };
  };
  return {
    listFor,
    ...(obvious
      ? {
          joinedFor: async (householdId: string, batchId: string) =>
            (await obvious.enabled(householdId)) ? obvious.joinedCount(householdId, batchId) : undefined,
        }
      : {}),
    async countFor(householdId, batchId) {
      const { items, more } = await listFor(householdId, batchId);
      return { count: items.length, more };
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
  /**
   * IMP-03@PoC FR 15, AC15 (owner decision 2026-11-30, item 8 (б)): called by an import apply BEFORE the bank's text is
   * masked. Of the lines of the batch (card account, date, amount, ORIGINAL text) the keys of those whose text names
   * the FULL number of another account of the space — `markFor` then marks them. Nothing is stored, the
   * text is read in memory only; a failure is the caller's to swallow (the lines are then only flagged for review).
   */
  ownSourceKeys(
    householdId: string,
    batchId: string,
    lines: readonly {
      readonly rawText: string;
      readonly accountId: string;
      readonly date: string;
      readonly amount: Money;
    }[],
  ): Promise<readonly string[]>;
  /**
   * IMP-03@PoC FR 16, AC12: the pairing after an import batch's apply — `markFor`'s marks, then the one-sided transfers —
   * for the caller that records a failure (module import-sessions: on the batch, with an audit entry, and «Шукати пари
   * знову» for that batch). Unlike `markFor` it rejects when either step fails; the marks made before the failure stay
   * (each committed with its own audit entry), and a repeat is idempotent. How many pairs were marked.
   */
  pairAfterImport(
    householdId: string,
    actorAccountId: string,
    fresh: { readonly importBatchId: string; readonly ownSources?: readonly string[] },
  ): Promise<number>;
}
export type { CardPaymentDeps, FreshSides };

/** `deps`: as for `createTransferMatchingServices`, plus the space's credit cards, the transfers flag and the mark. */
export function createCardPaymentTransfers(deps: CardPaymentDeps): CardPaymentTransfers {
  const flagAfter = async (householdId: string, actorAccountId: string, fresh: FreshSides) => {
    if (!deps.oneSided || !(await deps.enabled(householdId))) return;
    const ownSources = "ownSources" in fresh && fresh.ownSources ? new Set(fresh.ownSources) : undefined;
    await flagOneSidedTransfers(deps, deps.oneSided, householdId, actorAccountId, ownSources);
  };
  // IMP-03@main-flows FR 1, FR 2: the pairs the user's table marked, both sides in the batch — a confirmed transfer at once.
  const tablePairs = async (householdId: string, actorAccountId: string, fresh: FreshSides) =>
    deps.tableSides && "importBatchId" in fresh
      ? markTableTransfers(
          { ...deps, tableSides: deps.tableSides },
          householdId,
          actorAccountId,
          fresh.importBatchId,
        )
      : 0;
  return {
    async ownSourceKeys(householdId, batchId, lines) {
      if (lines.length === 0 || !deps.oneSided?.ownNumbers || !(await deps.enabled(householdId))) return [];
      const cards = await deps.cards(householdId, [...new Set(lines.map((l) => l.accountId))]);
      const candidates = lines.filter((l) => cards.has(l.accountId) && !l.amount.isNegative());
      if (candidates.length === 0) return [];
      const numbers = await deps.oneSided.ownNumbers(householdId);
      const keyOf = (l: (typeof lines)[number]) => lineKey({ importBatchId: batchId, ...l });
      // Lines alike in card, date and amount cannot be told apart in the books: a key counts only when every one of
      // them named a full own number (otherwise the line stays flagged for review).
      const named = new Map<string, boolean>();
      for (const l of candidates)
        named.set(
          keyOf(l),
          (named.get(keyOf(l)) ?? true) && namesOwnAccount(l.rawText, l.accountId, numbers),
        );
      return [...named].filter(([, all]) => all).map(([key]) => key);
    },
    async markFor(householdId, actorAccountId, fresh) {
      const marked =
        (await tablePairs(householdId, actorAccountId, fresh)) +
        (await markCardPayments(deps, householdId, actorAccountId, fresh));
      // IMP-03@PoC FR 1, FR 14, FR 15 (row 242): then the one-sided transfers among the free transactions. A failure
      // never undoes the marks; «Шукати пари знову» flags them later (FR 16). Class only, never a value.
      try {
        await flagAfter(householdId, actorAccountId, fresh);
      } catch (error) {
        logEvent("transfer_matching.one_sided_deferred", "warn", {
          "ws.module": "transfer-matching",
          "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        });
      }
      return marked;
    },
    async pairAfterImport(householdId, actorAccountId, fresh) {
      const marked =
        (await tablePairs(householdId, actorAccountId, fresh)) +
        (await markCardPayments(deps, householdId, actorAccountId, fresh));
      // IMP-03@PoC FR 28: then the obvious pairs, the earlier proposals too, before anything is called one-sided.
      const joined = deps.obvious ? await deps.obvious.join(householdId, fresh.importBatchId) : 0;
      await flagAfter(householdId, actorAccountId, fresh);
      return marked + joined;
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
      releaseRolledBackPairs(
        { holds: options.holds, refunds: options.refunds },
        (work) => options.db.inHousehold(householdId, (q) => work(pairReleaseTx(q))),
        { householdId, accountId: actorAccountId },
        batchId,
        rolledBackIds,
      ),
  };
}

/**
 * IMP-03@PoC FR 32, FR 33 (src/wiring.ts `bulkActionsServicesFor`): the bulk actions of «Пари → Пропозиції». `db`: the
 * transfer-matching module's own database; `pairing`: module transactions' `createTransactionPairing`.
 */
export { createPairBulkActions } from "./adapters/bulk/pairs.ts";
