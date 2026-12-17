import { Money } from "@willowsum/domain-kernel";
import type { Entry, Ledger } from "../../ledger/index.ts";
import type { Liabilities, LiabilityTermsInput } from "../../liabilities/index.ts";
import type { AccountKind, LiveAdjustment } from "../domain/index.ts";
import { ADJUSTMENT, adjustmentOf } from "./adjustments.ts";

/**
 * The hand-off of an accounts change to the modules it calls (ARC-04 FR 2, FR 3; issue #210, #238 item 1). Each
 * module has its own database role, so no transaction spans them (ADR-0002); instead the accounts transaction writes
 * its rows and the hand-off job together (`AccountsTx.enqueueHandOff`), and the other modules' writes follow only once
 * it has committed:
 *
 * - right away, by the request that made the change, outside its accounts transaction (so a create holds no accounts
 *   connection while their pools are waited on — #210 item 3; a kind change holds one, with the account's row locked,
 *   only while the liability takes the kind);
 * - and by the worker from the accounts queue (job `accounts.hand-off`), so a failure right away, or a process that
 *   ended, is finished later. Until then the account exists without its ledger entries, liability or audit entry —
 *   never the other way round.
 *
 * Every step is idempotent, so running the hand-off twice writes everything once: the ledger account by its owner and
 * the id stored in the subaccount, «Початковий залишок» by its idempotency key, the liability per account, the audit
 * entry by its key. A rolled-back change enqueued nothing, so it leaves nothing in another module.
 *
 * Managing an account (`managed`: closing, «Відкрити знову», «Оновити залишок», deleting its adjustment, a statement's
 * recount; #252 item 3) carries the journal moves its accounts transaction planned under the account's row lock — the
 * amounts as decimal strings, each move with a key of the change — and the audit entries follow them. A later change
 * of the account's money first finishes these moves of every earlier one not done yet (`AccountsTx.pendingManaged`,
 * `applyMoves`), under the same lock, so it is never planned on a journal that lacks them. «Основне» and «Реквізити»
 * (`settings-changed`) carry only their audit entry, the sensitive values masked already.
 */
export type HandOff =
  | {
      /** «Новий рахунок» (FIN-01 FR 7, FR 2, FR 17): ledger accounts, opening balances, liability, audit entry. */
      readonly kind: "account-created";
      readonly accountId: string;
      readonly actorAccountId: string;
      readonly subaccounts: readonly HandOffSubaccount[];
      /** A loan's or a credit card's terms (checked before the account was written), or null. */
      readonly liability: LiabilityTermsInput | null;
      /** The audit entry's fields with their values; every sensitive value is already masked. */
      readonly audit: readonly AuditValue[];
    }
  | {
      /**
       * «Кредит» ↔ «Кредитна картка» (FIN-12 FR 5): the liability takes the account's kind as it is when the hand-off
       * runs, so a late hand-off of an earlier change never undoes a later one.
       */
      readonly kind: "credit-kind";
      readonly accountId: string;
      readonly actorAccountId: string;
    }
  | ManagedHandOff
  | MergedHandOff
  | WalletMovedHandOff
  | CurrencyHandOff
  | {
      /** «Основне» or «Реквізити» (FIN-12 FR 4, FR 6): the audit entry of the fields changed. */
      readonly kind: "settings-changed";
      readonly accountId: string;
      readonly actorAccountId: string;
      readonly changeId: string;
      /** Before and after; every sensitive value (the sealed flag, the note) is already masked. */
      readonly changes: readonly AuditChange[];
    };

/**
 * A currency added to an account or removed from it (IMP-02 FR 15; currencies.ts): an added one's ledger account and
 * «Початковий залишок», or the reversal of a removed one's opening balance; then the audit entry of the change.
 */
export interface CurrencyHandOff {
  readonly kind: "currency-changed";
  readonly accountId: string;
  readonly actorAccountId: string;
  readonly changeId: string;
  readonly added: HandOffSubaccount | null;
  readonly removed: { readonly subaccountId: string; readonly openingEntryId: string | null } | null;
  /** Before and after of the currency, its opening balance and date. */
  readonly changes: readonly AuditChange[];
}

/**
 * IMP-02@main-flows FR 2, AC2 (wallet-moves.ts): a wallet moved to another account — «Винести в окремий рахунок»,
 * «Приєднати рахунок як гаманець» or the undo of the first. The wallet keeps its id and ledger account, so the journal
 * is untouched; the transactions on it follow to `toAccountId` (module transactions, `MergeTransactions.moveWallet`),
 * then one audit entry on each of the two accounts.
 */
export interface WalletMovedHandOff {
  readonly kind: "wallet-moved";
  /** The account the entry is keyed by: the one the wallet goes to. */
  readonly accountId: string;
  readonly fromAccountId: string;
  readonly subaccountId: string;
  readonly actorAccountId: string;
  readonly changeId: string;
  readonly op: "split" | "join" | "undo";
  /** Before and after, the same on both accounts' entries; no sensitive value. */
  readonly changes: readonly AuditChange[];
}

/** Who an audit entry of managing names: the user, or the system for a statement's recount (FIN-12 FR 15). */
export type ManageActor = { readonly kind: "user"; readonly id: string } | { readonly kind: "system" };

/**
 * Closing, «Відкрити знову», «Оновити залишок», deleting the adjustment or a statement's recount (FIN-12 FR 7–9, FR 14,
 * FR 15; FIN-04 FR 10, FR 11): the journal moves in their order, then the audit entries of each move and of the
 * account's status.
 */
export interface ManagedHandOff {
  readonly kind: "managed";
  readonly accountId: string;
  /** New for each change: the keys of its journal entries and audit entries. */
  readonly changeId: string;
  readonly actor: ManageActor;
  readonly channel: "web" | "import";
  readonly moves: readonly HandOffMove[];
  /** Closed or active again, with how a balance was settled; null when the status did not change. */
  readonly status: HandOffStatus | null;
}

/**
 * FIN-12@PoC FR 12, AC8, EC2 (merge.ts): «Об'єднати з іншим рахунком» — the merged account's transactions moved to the
 * kept one with deduplication (module transactions, `MergeTransactions`), then the opening balances and adjustments
 * (`moves`), then the audit entry of the merge.
 */
export interface MergedHandOff {
  readonly kind: "merged";
  /** The account kept. */
  readonly accountId: string;
  readonly mergedAccountId: string;
  readonly actorAccountId: string;
  readonly changeId: string;
  /** Per currency, the merged account's subaccount and the kept one's. */
  readonly subaccounts: readonly {
    readonly currency: string;
    readonly from: string;
    readonly to: string;
  }[];
  readonly moves: readonly HandOffMove[];
  readonly choice: "manual" | "import" | "kept" | "merged" | "sum" | null;
  /** The closings' transfers between the two accounts this module reverses (FIN-12 FR 7 transfers, `moves`). */
  readonly dissolved: number;
  /** Per currency, the kept account's opening balance before and after (decimal strings, the journal's side). */
  readonly openings: readonly {
    readonly currency: string;
    readonly before: string;
    readonly after: string;
  }[];
}

/**
 * The port of a module that keeps transactions on accounts' subaccounts (transactions; src/main.ts and src/wiring.ts):
 * moves every transaction of the merged account to the kept account's subaccount of its currency, one found on the
 * kept account with the same date, amount and description merged into it (hidden, its journal event reversed —
 * FIN-12 EC2), each through that module's own hand-off. Idempotent: a row already moved is left as it is.
 */
export interface MergeTransactions {
  readonly module: string;
  /**
   * IMP-02@main-flows FR 2: every transaction on the wallet (subaccount) goes to `toAccountId`; the ledger is untouched
   * (the wallet's ledger account is the same), so a transfer between this wallet and another becomes a transfer
   * between accounts without a journal move. Idempotent; how many rows moved.
   */
  moveWallet(
    householdId: string,
    input: { readonly subaccountId: string; readonly toAccountId: string; readonly actorAccountId: string },
  ): Promise<{ readonly moved: number }>;
  /** How many transfers have both sides on the two accounts (the merge's warning; read before it, so a guide only). */
  internalTransfers(householdId: string, accountIds: readonly [string, string]): Promise<number>;
  move(
    householdId: string,
    input: {
      readonly fromAccountId: string;
      readonly toAccountId: string;
      readonly subaccounts: MergedHandOff["subaccounts"];
      readonly actorAccountId: string;
    },
  ): Promise<{ readonly moved: number; readonly duplicates: number; readonly dissolved: number }>;
}

export type HandOffMove =
  | {
      /**
       * A merge's closing transfer onto the kept account (FIN-12 FR 12, owner decision 2026-11-28, 2 а): corrected to
       * `from` → `to`, or reversed when both are the kept account's (a transfer between the two merged accounts).
       * `subaccountId` — the entry's source (the closed account's subaccount).
       */
      readonly op: "retransfer";
      readonly subaccountId: string;
      readonly entryId: string;
      readonly from: string;
      readonly to: string;
      readonly amount: string;
      readonly currency: string;
      readonly date: string;
    }
  | {
      /** A merge's «Початковий залишок» of a subaccount posted, corrected or reversed (FIN-12 FR 12). */
      readonly op: "opening";
      readonly subaccountId: string;
      readonly currency: string;
      readonly ledgerAccountId: string;
      readonly date: string;
      readonly plan:
        | { readonly kind: "post"; readonly amount: string }
        | { readonly kind: "correct"; readonly entryId: string; readonly amount: string }
        | { readonly kind: "reverse"; readonly entryId: string };
      /**
       * FIN-01@main-flows FR 2 (П-10): the opening balance a person set on an account from a file, audited with its value
       * and date before (null — none) and after; absent for a merge's, which the merge's own audit entry records.
       */
      readonly audit?:
        { readonly before: { readonly amount: string; readonly date: string } | null } | undefined;
    }
  | {
      /** «Перенести на інший рахунок» (FIN-12 FR 7): one currency's balance to the other account. */
      readonly op: "transfer";
      readonly subaccountId: string;
      readonly currency: string;
      readonly toAccountId: string;
      /** The ledger accounts the transfer goes from and to (a debt is paid from the other account). */
      readonly from: string;
      readonly to: string;
      /** The balance moved, from the holder's side (a debt negative); a decimal string. */
      readonly balance: string;
      readonly date: string;
    }
  | {
      /** The adjustment of «Оновити залишок» posted, corrected or reversed (FIN-12 FR 14, FIN-04 FR 11). */
      readonly op: "adjust";
      readonly subaccountId: string;
      readonly currency: string;
      readonly ledgerAccountId: string;
      readonly date: string;
      readonly plan:
        | { readonly kind: "post"; readonly amount: string }
        | { readonly kind: "correct"; readonly entryId: string; readonly amount: string }
        | { readonly kind: "reverse"; readonly entryId: string };
      /** The adjustment in effect before (amount a decimal string), for the audit entry. */
      readonly before: { readonly entryId: string; readonly amount: string; readonly date: string } | null;
    };

export interface HandOffStatus {
  readonly before: { readonly status: "active" | "closed"; readonly closedOn: string | null };
  readonly after: { readonly status: "active" | "closed"; readonly closedOn: string | null };
  readonly settlement:
    | (({ readonly kind: "transfer"; readonly toAccountId: string } | { readonly kind: "adjustment" }) & {
        /** Per currency, the balance settled (decimal strings). */
        readonly amounts: readonly { readonly currency: string; readonly balance: string }[];
      })
    | null;
}

export interface AuditChange {
  readonly field: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly sensitive: boolean;
}

export interface HandOffSubaccount {
  readonly subaccountId: string;
  /** The id the ledger account gets (stored in the subaccount first). */
  readonly ledgerAccountId: string;
  readonly ledgerType: "asset" | "liability";
  readonly currency: string;
  /** «Початковий залишок»: the ledger event's amount, a decimal string; null for a zero balance (no event). */
  readonly opening: string | null;
  readonly date: string;
}

export interface AuditValue {
  readonly field: string;
  readonly after: string | null;
  readonly sensitive: boolean;
}

/** What the hand-off needs of the accounts module itself. */
export interface AccountKinds {
  /**
   * Runs `work` with the account's kind (null if there is no such account) while the account's row is locked in an
   * accounts transaction, so no change of its kind commits in between.
   */
  /** The account the wallet (subaccount) is on now: a move's hand-off follows it, whatever moves came after. */
  walletAccount(householdId: string, subaccountId: string): Promise<string | null>;
  whileLocked<T>(
    householdId: string,
    accountId: string,
    work: (kind: AccountKind | null) => Promise<T>,
  ): Promise<T>;
}

/** The other modules' ports the hand-off calls (the routes' and the worker's, src/wiring.ts). */
export interface HandOffDeps {
  readonly ledger: Pick<Ledger, "openAccount" | "post" | "correct" | "reverse">;
  readonly liabilities: Pick<Liabilities, "register" | "changeKind">;
  /** `today(space)` (module household): read before a lock is taken, then handed to `liabilities.changeKind`. */
  readonly today: (householdId: string) => Promise<string>;
  readonly audit: HandOffAudit;
  /** FIN-12 FR 12: the modules that keep transactions on subaccounts; a merge's hand-off fails without them. */
  readonly mergeTransactions?: readonly MergeTransactions[];
}

/** The space's audit log as the hand-off writes it (`AccountAudit` in accounts.ts). */
export interface HandOffAudit {
  /** «Новий рахунок» (FIN-01 FR 17): written once per `key` (ARC-04 FR 3). */
  accountCreated(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    values: readonly AuditValue[],
    key: string,
  ): Promise<void>;
  /** Closed or reopened (FIN-12 FR 7–9): the status and date before and after, and how a balance was settled. */
  statusChanged(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    status: HandOffStatus,
    key: string,
  ): Promise<void>;
  /**
   * «Основне» or «Реквізити» changed (FIN-12 FR 4, FR 6): every changed field with its value before and after; a
   * `sensitive` one (the sealed number, the note) is masked by the log itself too (NFR-01 FR 6).
   */
  settingsChanged(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    changes: readonly AuditChange[],
    key: string,
  ): Promise<void>;
  /** FIN-12 FR 12: one account merged into another — the choice of opening balance, before and after, the counts. */
  merged(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    merge: {
      readonly mergedAccountId: string;
      readonly choice: MergedHandOff["choice"];
      readonly openings: MergedHandOff["openings"];
      readonly moved: number;
      readonly duplicates: number;
      /** Transfers between the two accounts that stopped being transfers (owner decision 2026-11-28, 2 а). */
      readonly dissolved: number;
    },
    key: string,
  ): Promise<void>;
  /** One currency's balance moved by «Перенести на інший рахунок» (FIN-12 FR 7), with its journal entry. */
  transferred(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    transfer: {
      readonly toAccountId: string;
      readonly currency: string;
      readonly amount: Money;
      readonly entryId: string;
    },
    key: string,
  ): Promise<void>;
  /**
   * The adjustment of «Оновити залишок» on a subaccount created, changed or deleted (FIN-12 FR 15, FIN-04 FR 11, AC7):
   * amount and date before and after; by the user, or by the system for a statement's recount.
   */
  adjustmentChanged(
    householdId: string,
    actor: ManageActor,
    channel: "web" | "import",
    subaccount: { readonly id: string; readonly accountId: string; readonly currency: string },
    before: LiveAdjustment | null,
    after: LiveAdjustment | null,
    key: string,
  ): Promise<void>;
}

/**
 * The job's key: one hand-off per account created; one per kind change and per managing or settings change
 * (`changeId` new for each).
 */
export function handOffKey(handOff: HandOff, changeId: string): string {
  switch (handOff.kind) {
    case "account-created":
      return `account-created:${handOff.accountId}`;
    case "credit-kind":
      return `credit-kind:${handOff.accountId}:${changeId}`;
    default:
      return `${handOff.kind}:${handOff.accountId}:${handOff.changeId}`;
  }
}

/** The journal keys of a managing change: one entry per subaccount and change. */
const adjustKey = (h: Pick<ManagedHandOff, "changeId">, subaccountId: string) =>
  `accounts.adjust:${h.changeId}:${subaccountId}`;
const transferKey = (h: Pick<ManagedHandOff, "changeId">, subaccountId: string) =>
  `accounts.close:${h.changeId}:${subaccountId}`;

/**
 * The journal moves of a managing hand-off, in order; each is idempotent by its key, so running them again — the
 * worker after the route, or a later change of the account before it plans — writes nothing twice. The entry each move
 * made (null for a reversal).
 */
export async function applyMoves(
  ledger: Pick<Ledger, "post" | "correct" | "reverse">,
  householdId: string,
  handOff: Pick<ManagedHandOff, "changeId" | "moves">,
): Promise<(Entry | null)[]> {
  const made: (Entry | null)[] = [];
  for (const move of handOff.moves) {
    const source = { module: "accounts", id: move.subaccountId };
    if (move.op === "retransfer") {
      if (move.from === move.to)
        await ledger.reverse(householdId, move.entryId, `accounts.merge-transfer-delete:${move.entryId}`);
      else
        await ledger.correct(householdId, move.entryId, {
          source,
          idempotencyKey: `accounts.merge-transfer:${move.entryId}`,
          operationDate: move.date,
          event: {
            type: "transfer",
            from: move.from,
            to: move.to,
            amount: Money.of(move.amount, move.currency),
          },
        });
      made.push(null);
      continue;
    }
    if (move.op === "opening") {
      const plan = move.plan;
      if (plan.kind === "reverse") {
        await ledger.reverse(householdId, plan.entryId, `accounts.merge-reverse:${plan.entryId}`);
        made.push(null);
        continue;
      }
      const opening = {
        source,
        idempotencyKey: `accounts.merge-opening:${handOff.changeId}:${move.subaccountId}`,
        operationDate: move.date,
        event: {
          type: "opening-balance",
          account: move.ledgerAccountId,
          amount: Money.of(plan.amount, move.currency),
        },
      } as const;
      made.push(
        plan.kind === "post"
          ? await ledger.post(householdId, opening)
          : (await ledger.correct(householdId, plan.entryId, opening)).entry,
      );
      continue;
    }
    if (move.op === "transfer") {
      const balance = Money.of(move.balance, move.currency);
      made.push(
        await ledger.post(householdId, {
          source,
          idempotencyKey: transferKey(handOff, move.subaccountId),
          operationDate: move.date,
          event: {
            type: "transfer",
            from: move.from,
            to: move.to,
            amount: balance.isNegative() ? balance.negated() : balance,
          },
        }),
      );
      continue;
    }
    const plan = move.plan;
    if (plan.kind === "reverse") {
      await ledger.reverse(householdId, plan.entryId, `accounts.adjust-delete:${plan.entryId}`);
      made.push(null);
      continue;
    }
    const replacement = {
      source,
      idempotencyKey: adjustKey(handOff, move.subaccountId),
      operationDate: move.date,
      event: {
        type: ADJUSTMENT,
        account: move.ledgerAccountId,
        amount: Money.of(plan.amount, move.currency),
      },
    } as const;
    made.push(
      plan.kind === "post"
        ? await ledger.post(householdId, replacement)
        : (await ledger.correct(householdId, plan.entryId, replacement)).entry,
    );
  }
  return made;
}

/** The managing hand-off: the moves under the account's row lock, then each audit entry by its key. */
async function applyManaged(
  deps: HandOffDeps,
  accounts: AccountKinds,
  householdId: string,
  handOff: ManagedHandOff,
): Promise<void> {
  // Under the row lock, as the change that planned them: the route's and the worker's runs never interleave.
  const made = await accounts.whileLocked(householdId, handOff.accountId, () =>
    applyMoves(deps.ledger, householdId, handOff),
  );
  const actorAccountId = handOff.actor.kind === "user" ? handOff.actor.id : null;
  for (const [i, move] of handOff.moves.entries()) {
    const entry = made[i] ?? null;
    if (move.op === "opening" && move.audit) {
      if (actorAccountId === null) throw new Error("a set opening balance is the user's");
      const field = (name: string) => `currencies.${move.currency}.${name}`;
      await deps.audit.settingsChanged(
        householdId,
        actorAccountId,
        handOff.accountId,
        [
          {
            field: field("openingBalance"),
            before: move.audit.before?.amount ?? null,
            after: move.plan.kind === "reverse" ? null : move.plan.amount,
            sensitive: false,
          },
          {
            field: field("openingBalanceDate"),
            before: move.audit.before?.date ?? null,
            after: move.plan.kind === "reverse" ? null : move.date,
            sensitive: false,
          },
        ],
        `accounts.opening-set:${handOff.changeId}:${move.subaccountId}`,
      );
      continue;
    }
    if (move.op === "opening" || move.op === "retransfer") continue;
    if (move.op === "transfer") {
      if (actorAccountId === null || entry === null)
        throw new Error("a transfer is the user's, with its entry");
      await deps.audit.transferred(
        householdId,
        actorAccountId,
        handOff.accountId,
        {
          toAccountId: move.toAccountId,
          currency: move.currency,
          amount: Money.of(move.balance, move.currency),
          entryId: entry.id,
        },
        `accounts.transferred:${handOff.changeId}:${move.subaccountId}`,
      );
      continue;
    }
    const subaccount = { id: move.subaccountId, accountId: handOff.accountId, currency: move.currency };
    const before = move.before && {
      entryId: move.before.entryId,
      amount: Money.of(move.before.amount, move.currency),
      date: move.before.date,
    };
    const after = entry && adjustmentOf(entry, { ...subaccount, ledgerAccountId: move.ledgerAccountId });
    await deps.audit.adjustmentChanged(
      householdId,
      handOff.actor,
      handOff.channel,
      subaccount,
      before,
      after,
      `accounts.adjustment:${handOff.changeId}:${move.subaccountId}`,
    );
  }
  if (handOff.status) {
    if (actorAccountId === null) throw new Error("a status change is the user's");
    await deps.audit.statusChanged(
      householdId,
      actorAccountId,
      handOff.accountId,
      handOff.status,
      `accounts.status:${handOff.changeId}`,
    );
  }
}

/**
 * A subaccount's ledger account (by its owner and the id stored in the subaccount) and its «Початковий залишок» (by its
 * key; none for a zero balance). Idempotent: a create's or an added currency's hand-off, or a removal finishing it first.
 */
export async function openSubaccount(
  ledger: Pick<Ledger, "openAccount" | "post">,
  householdId: string,
  s: HandOffSubaccount,
): Promise<void> {
  const source = { module: "accounts", id: s.subaccountId };
  await ledger.openAccount(householdId, source, {
    type: s.ledgerType,
    currency: s.currency,
    id: s.ledgerAccountId,
  });
  if (s.opening !== null)
    await ledger.post(householdId, {
      source,
      idempotencyKey: `accounts.opening:${s.subaccountId}`,
      operationDate: s.date,
      event: {
        type: "opening-balance",
        account: s.ledgerAccountId,
        amount: Money.of(s.opening, s.currency),
      },
    });
}

/** The subaccounts whose ledger accounts and opening balances a hand-off opens (a create's, an added currency's). */
export function openedSubaccounts(handOff: HandOff): readonly HandOffSubaccount[] {
  if (handOff.kind === "account-created") return handOff.subaccounts;
  if (handOff.kind === "currency-changed" && handOff.added) return [handOff.added];
  return [];
}

/** Runs a hand-off; every step can run again (see above). Throws if a step fails, so the job is retried. */
export async function applyHandOff(
  deps: HandOffDeps,
  accounts: AccountKinds,
  householdId: string,
  handOff: HandOff,
): Promise<void> {
  if (handOff.kind === "managed") return applyManaged(deps, accounts, householdId, handOff);
  if (handOff.kind === "merged") return applyMerged(deps, accounts, householdId, handOff);
  if (handOff.kind === "wallet-moved") return applyWalletMoved(deps, accounts, householdId, handOff);
  if (handOff.kind === "currency-changed") {
    if (handOff.added) await openSubaccount(deps.ledger, householdId, handOff.added);
    if (handOff.removed?.openingEntryId)
      await deps.ledger.reverse(
        householdId,
        handOff.removed.openingEntryId,
        `accounts.currency-removed:${handOff.removed.subaccountId}`,
      );
    return deps.audit.settingsChanged(
      householdId,
      handOff.actorAccountId,
      handOff.accountId,
      handOff.changes,
      `accounts.settings:${handOff.changeId}`,
    );
  }
  if (handOff.kind === "settings-changed")
    return deps.audit.settingsChanged(
      householdId,
      handOff.actorAccountId,
      handOff.accountId,
      handOff.changes,
      `accounts.settings:${handOff.changeId}`,
    );
  if (handOff.kind === "credit-kind") {
    // «Сьогодні» of the space is read here, before the account's row is locked: the household's time zone is never read
    // inside this module's locked transaction (ARC-03 FR 7), and the one read dates the new terms.
    const today = await deps.today(householdId);
    // The account's row stays locked until the liability has its kind: two kind changes and their hand-offs cannot
    // interleave (the later change waits, and its own hand-off runs after this one).
    await accounts.whileLocked(householdId, handOff.accountId, async (kind) => {
      // Only a credit account has a liability; within the credit group its kind is a loan or a credit card.
      if (kind !== "loan" && kind !== "credit-card") return;
      const changed = await deps.liabilities.changeKind(householdId, {
        actorAccountId: handOff.actorAccountId,
        accountId: handOff.accountId,
        kind,
        today,
      });
      // The account's own create has not handed its liability over yet: retried after it.
      if (changed.kind === "not-found")
        throw new Error("the credit account's liability is not registered yet");
    });
    return;
  }
  for (const s of handOff.subaccounts) await openSubaccount(deps.ledger, householdId, s);
  if (handOff.liability) {
    const registered = await deps.liabilities.register(householdId, {
      actorAccountId: handOff.actorAccountId,
      accountId: handOff.accountId,
      terms: handOff.liability,
    });
    if (registered.kind !== "registered") throw new Error("liability terms refused after they were checked");
  }
  await deps.audit.accountCreated(
    householdId,
    handOff.actorAccountId,
    handOff.accountId,
    handOff.audit,
    `accounts.account-created:${handOff.accountId}`,
  );
}

/**
 * A merge's hand-off (FIN-12 FR 12, AC8, EC2): the transactions first (each module's move is idempotent), then the
 * opening balances and adjustments under the kept account's row lock, then the audit entry by its key.
 */
async function applyMerged(
  deps: HandOffDeps,
  accounts: AccountKinds,
  householdId: string,
  handOff: MergedHandOff,
): Promise<void> {
  const modules = deps.mergeTransactions;
  if (!modules) throw new Error("a merge needs the modules that keep transactions");
  let moved = 0;
  let duplicates = 0;
  let dissolved = handOff.dissolved;
  for (const module of modules) {
    const done = await module.move(householdId, {
      fromAccountId: handOff.mergedAccountId,
      toAccountId: handOff.accountId,
      subaccounts: handOff.subaccounts,
      actorAccountId: handOff.actorAccountId,
    });
    moved += done.moved;
    duplicates += done.duplicates;
    dissolved += done.dissolved;
  }
  await accounts.whileLocked(householdId, handOff.accountId, () =>
    applyMoves(deps.ledger, householdId, handOff),
  );
  await deps.audit.merged(
    householdId,
    handOff.actorAccountId,
    handOff.accountId,
    {
      mergedAccountId: handOff.mergedAccountId,
      choice: handOff.choice,
      openings: handOff.openings,
      moved,
      duplicates,
      dissolved,
    },
    `accounts.merged:${handOff.changeId}`,
  );
}

/** A wallet move's hand-off: the transactions first (idempotent), then the audit entry of each account by its key. */
async function applyWalletMoved(
  deps: HandOffDeps,
  accounts: AccountKinds,
  householdId: string,
  handOff: WalletMovedHandOff,
): Promise<void> {
  const modules = deps.mergeTransactions;
  if (!modules) throw new Error("a wallet move needs the modules that keep transactions");
  // Where the wallet is now, not where this move put it: a later move (an undo) may have run before this job does.
  const target = await accounts.walletAccount(householdId, handOff.subaccountId);
  if (!target) throw new Error("the moved wallet is not there");
  for (const module of modules)
    await module.moveWallet(householdId, {
      subaccountId: handOff.subaccountId,
      toAccountId: target,
      actorAccountId: handOff.actorAccountId,
    });
  for (const accountId of [handOff.fromAccountId, handOff.accountId])
    await deps.audit.settingsChanged(
      householdId,
      handOff.actorAccountId,
      accountId,
      handOff.changes,
      `accounts.wallet-moved:${handOff.changeId}:${accountId}`,
    );
}
