import type { MergeTransactions } from "./hand-off.ts";
import { Money } from "@willowsum/domain-kernel";
import type { FxReporting } from "../../fx-rates/index.ts";
import type { Ledger } from "../../ledger/index.ts";
import {
  availableCredit,
  checkTerms,
  termsMissing,
  type Liabilities,
  type Liability,
} from "../../liabilities/index.ts";
import { liveAdjustment, type AdjustmentView } from "./adjustments.ts";
import { AUDIT_MASK } from "../../audit/index.ts";
import type { AuditValue, HandOff, HandOffAudit, HandOffSubaccount, ManagedHandOff } from "./hand-off.ts";
import {
  accountState,
  checkNewAccount,
  depositAccrual,
  groupOf,
  institutionKey,
  ledgerTypeOf,
  maskedNumber,
  openingEventAmount,
  OWNER_SHARE,
  sameNumber,
  shownBalance,
  type AccountKind,
  type AccountNumber,
  type AccountState,
  type DepositAccrual,
  type FieldIssue,
  type NewAccount,
  type NewAccountInput,
  type OrderedAccount,
  type PositionChange,
} from "../domain/index.ts";

/**
 * Creating and reading money accounts (FIN-01@PoC FR 1–8, FR 12, FR 16, FR 17, FR 25). The caller's space comes from
 * the session (П-5): every port is bound to it. Creating an account, in the accounts transaction (under a lock of the
 * space's creations, so two requests cannot both pass the duplicate check):
 *
 * 1. the form is checked (`checkNewAccount`; a loan's and a card's terms by `liabilities`) and the duplicate rule
 *    applied (same institution, number or IBAN and currency) — nothing is written for an invalid form or a duplicate;
 * 2. the full number is sealed with the space's key (ARC-06 FR 2), only its last 4 characters stay in the clear;
 * 3. the account, a subaccount per currency with the id of its ledger account, and the Owner with 100 % from the
 *    opening date;
 * 4. the hand-off job (ARC-04 FR 2, hand-off.ts), in the same transaction: per currency the ledger account and one
 *    ledger event «Початковий залишок» on its date (none for a zero balance — nothing moves); a loan or a credit card:
 *    its liability with the terms (`liabilities`); the audit entry (П-10).
 *
 * The hand-off runs only after this transaction commits (the route right away, the worker if that fails): a failure
 * anywhere before the commit leaves nothing in another module, and nothing here waits on another module's pool
 * while it holds the accounts connection, except the space's key for a full number (household).
 */

/** The sealed field of an account's number in the space's key scheme (household `SpaceKeys`). */
export const NUMBER_FIELD = "accounts.number";

export interface StoredAccount {
  readonly id: string;
  readonly kind: AccountKind;
  readonly name: string;
  readonly institutionName: string | null;
  readonly institutionCountry: string | null;
  readonly institutionKey: string;
  readonly numberLast4: string | null;
  readonly numberSealed: string | null;
  readonly note: string | null;
  readonly annualRate: string | null;
  readonly depositOpenedOn: string | null;
  readonly depositMaturesOn: string | null;
  /** «Строк дії» of a credit card (FIN-12 FR 4): YYYY-MM; null for every other kind. */
  readonly cardExpiry: string | null;
  readonly openedOn: string;
  readonly status: "active" | "closed";
  /** The date of «Закритий» (FIN-01 FR 15, FR 22); closing comes with FIN-12 (wave 2 row 13). */
  readonly closedOn: string | null;
  readonly source: "manual" | "import";
  /** «Обране» (FIN-01 FR 20): shown at the top of its group; a display flag (FIN-12 FR 8), false for a new account. */
  readonly favourite: boolean;
  /** «Приховати» (FIN-12@accounts FR 4, FR 10): out of its group and «Гроші разом», set only by the user (FR 11). */
  readonly hidden: boolean;
  /** «Враховувати в net worth» (FIN-12@accounts FR 4, FR 10): true for a new account, hidden or not. */
  readonly inNetWorth: boolean;
  /** FIN-12 FR 12: the account this one was merged into (closed then); absent or null — not merged. */
  readonly mergedInto?: string | null;
}

export interface StoredSubaccount {
  readonly id: string;
  readonly accountId: string;
  readonly currency: string;
  readonly position: number;
  readonly ledgerAccountId: string;
  readonly balanceDate: string;
  /** IMP-17 FR 4: the closing balance of a statement applied without updating the balance, and its end date. */
  readonly statementBalance?: string | null;
  readonly statementBalanceOn?: string | null;
  /** IMP-08@main-flows FR 8: made by the import's apply, so its balance counts as given with no opening event; absent — false. */
  readonly balanceFromOperations?: boolean;
}

/** IMP-02@main-flows FR 2: a wallet moved between accounts, as «Скасувати» reads it (migration 0013). */
export interface StoredWalletMove {
  readonly id: string;
  readonly kind: "split" | "join";
  readonly subaccountId: string;
  readonly fromAccountId: string;
  readonly fromPosition: number;
  readonly toAccountId: string;
  readonly actorAccountId: string;
  /** Epoch milliseconds of the injected clock. */
  readonly createdAtMs: number;
  readonly undone: boolean;
}

export interface StoredOwner {
  readonly ownerAccountId: string;
  /** Percent, a decimal string. */
  readonly share: string;
  readonly validFrom: string;
  readonly validTo: string | null;
}

/** An existing account the duplicate rule compares with. */
export interface DuplicateCandidate {
  readonly id: string;
  readonly name: string;
  readonly institutionName: string | null;
  readonly numberLast4: string;
  readonly numberSealed: string | null;
  readonly currencies: readonly string[];
}

/** One transaction of the accounts schema, bound to the caller's space. */
export interface AccountsTx {
  /** Serialises the space's account creations until the transaction ends. */
  lockCreations(householdId: string): Promise<void>;
  /** Accounts of the same institution with these last 4 characters. */
  duplicateCandidates(
    householdId: string,
    institutionKey: string,
    last4: string,
  ): Promise<DuplicateCandidate[]>;
  insertAccount(householdId: string, account: StoredAccount): Promise<void>;
  insertSubaccount(householdId: string, subaccount: StoredSubaccount): Promise<void>;
  /** A currency removed from its account (IMP-02 FR 15): its subaccount row; the ledger keeps its account. */
  deleteSubaccount(householdId: string, subaccountId: string): Promise<void>;
  insertOwner(householdId: string, accountId: string, owner: StoredOwner): Promise<void>;
  /** IMP-02@main-flows FR 2: the wallet (subaccount) goes to another account at a free position; its ledger account stays. */
  moveSubaccount(
    householdId: string,
    subaccountId: string,
    accountId: string,
    position: number,
  ): Promise<void>;
  insertWalletMove(householdId: string, move: StoredWalletMove): Promise<void>;
  /** The account the wallet (subaccount) is on now; null — none. */
  walletAccount(householdId: string, subaccountId: string): Promise<string | null>;
  /** The move by id, its row locked until the transaction ends; null — none in this space. */
  lockWalletMove(householdId: string, moveId: string): Promise<StoredWalletMove | null>;
  markWalletMoveUndone(householdId: string, moveId: string): Promise<void>;
  /**
   * ARC-04 FR 2: the hand-off of this change to the other modules, enqueued in this transaction (the accounts queue,
   * job `accounts.hand-off`); `changeId` makes each kind change its own job.
   */
  /** IMP-17 FR 4: keeps (or, with null, clears) the statement balance a currency differs from. */
  setStatementBalance(
    householdId: string,
    subaccountId: string,
    statement: { readonly balance: string; readonly on: string } | null,
  ): Promise<void>;
  /** IMP-08@main-flows FR 8: the balance given equals the sum of the operations, so no opening event says it. */
  setBalanceFromOperations(householdId: string, subaccountId: string): Promise<void>;
  enqueueHandOff(householdId: string, handOff: HandOff, changeId: string): Promise<void>;
  /** FIN-12 FR 12: the merged account closed on `closedOn`, pointing at the account kept (its row locked). */
  markMerged(householdId: string, accountId: string, keptId: string, closedOn: string): Promise<void>;
  /**
   * The managing hand-offs not done yet of the account and of the transfers into it or out of it (ARC-04, #252
   * item 3), oldest first: their journal moves are finished before a later change of the account's money is planned.
   */
  pendingManaged(householdId: string, accountId: string): Promise<ManagedHandOff[]>;
  /**
   * FIN-12 FR 12: whether a merge hand-off not done yet has the account as the kept or the merged one — its
   * transactions and balance moves are not all in the journal, so a change of the account's money waits for it.
   */
  mergePending(householdId: string, accountId: string): Promise<boolean>;
  /**
   * The subaccounts whose ledger accounts and opening balances the account's hand-offs not done yet open (its create,
   * an added currency), per hand-off, oldest first: a removal of a currency finishes its wallet's first.
   */
  pendingOpenings(householdId: string, accountId: string): Promise<(readonly HandOffSubaccount[])[]>;
  account(householdId: string, accountId: string): Promise<StoredAccount | null>;
  subaccounts(householdId: string, accountId: string): Promise<StoredSubaccount[]>;
  owners(householdId: string, accountId: string): Promise<StoredOwner[]>;
  /** The account's row, locked until the transaction ends (FIN-12: one change of an account at a time). */
  lockAccount(householdId: string, accountId: string): Promise<StoredAccount | null>;
  /** «Основне» (FIN-12 FR 4–6): the name, the kind and the kind's own fields of the account. */
  updateSettings(
    householdId: string,
    account: Pick<
      StoredAccount,
      "id" | "name" | "kind" | "annualRate" | "depositOpenedOn" | "depositMaturesOn" | "cardExpiry"
    >,
  ): Promise<void>;
  /** «Реквізити» (FIN-12 FR 4): the institution, the number (last 4 and sealed), the note, the card's expiry, the rate. */
  updateDetails(
    householdId: string,
    account: Pick<
      StoredAccount,
      | "id"
      | "institutionName"
      | "institutionCountry"
      | "institutionKey"
      | "numberLast4"
      | "numberSealed"
      | "note"
      | "cardExpiry"
      | "annualRate"
    >,
  ): Promise<void>;
  /** The display flags of «Показ» (FIN-01 FR 20; FIN-12@accounts FR 4, FR 10): «Обране», «Приховати», net worth. */
  setDisplay(
    householdId: string,
    accountId: string,
    flags: Pick<StoredAccount, "favourite" | "hidden" | "inNetWorth">,
  ): Promise<void>;
  /** «Власний порядок» (FIN-12@accounts FR 3): serialises the space's reorders until the transaction ends. */
  lockOrder(householdId: string): Promise<void>;
  /** The accounts of these kinds (one group) that are not merged away, closed and hidden too, in the list's order. */
  groupOrder(householdId: string, kinds: readonly AccountKind[]): Promise<OrderedAccount[]>;
  /** The new positions of the accounts that move within their group. */
  setPositions(householdId: string, changes: readonly PositionChange[]): Promise<void>;
  /** IMP-16@main-flows FR 3: whether «Скасувати імпорт» took the account away (it is closed and off the lists). */
  importRemoved(householdId: string, accountId: string): Promise<boolean>;
  /** IMP-16@main-flows FR 3: marks the closed account as taken away by «Скасувати імпорт»; idempotent. */
  markImportRemoved(householdId: string, accountId: string): Promise<void>;
  /** «Закритий» with its date, or active again (FIN-12 FR 7–9). */
  setStatus(
    householdId: string,
    accountId: string,
    status: StoredAccount["status"],
    closedOn: string | null,
  ): Promise<void>;
}

/** The space's key for sensitive fields (household `SpaceKeys`, ARC-06 FR 2). */
export interface NumberSeal {
  seal(householdId: string, field: string, plaintext: string): Promise<string>;
  open(householdId: string, field: string, sealed: string): Promise<string>;
}

/**
 * The space's audit log (П-10): who created, changed, closed or reopened which account, and its adjustments; the
 * number masked. Written only by the hand-off, after the accounts transaction committed (ARC-04, hand-off.ts).
 */
export type AccountAudit = HandOffAudit;

/**
 * IMP-02@PoC FR 15, AC14: «валюту з транзакціями прибрати не можна» is a question to every module that keeps
 * subaccount ids — `transactions` (its rows, «Очікує» included, and a posted one its hand-off has not brought to the
 * journal yet). Each answers which of `ids` its records of the space use. A module that starts to keep subaccount ids
 * adds its own to the API's wiring (src/main.ts) in the same PR.
 */
export interface WalletUsage {
  /** The answering module, for the reader of the wiring. */
  readonly module: string;
  used(householdId: string, subaccountIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * IMP-16@main-flows FR 3: the same, without the transactions rolled back (their journal entries are reversed). Absent —
   * the module cannot tell, and `used` counts.
   */
  live?(householdId: string, subaccountIds: readonly string[]): Promise<ReadonlySet<string>>;
}

/**
 * FIN-01@PoC EC4, FIN-12@PoC FR 7: a module that moves an account's money through its own queue (ARC-04) — saved in
 * that module, in the journal only once its hand-off has run — answers before the account closes: `settle` runs the
 * hand-offs of its records that may still move the account's money and says whether all of them finished, so the
 * closing reads the balance they leave and never closes past a posting still to come. Accounts never reads that
 * module's tables (ARC-02). A module that starts to post to accounts' subaccounts through its queue adds its own to
 * the API's wiring (src/main.ts) in the same PR.
 */
export interface PendingPostings {
  /** The answering module, for the reader of the wiring. */
  readonly module: string;
  /**
   * Runs them now, before the accounts transaction (its hand-offs read accounts' directory on this module's pool): the
   * ids of the hand-offs it finished, or null when one cannot finish now.
   */
  settle(householdId: string, accountId: string): Promise<readonly string[] | null>;
  /**
   * Row 198, #409 item 4: under the account's lock (`lockAccounts`, taken by that module's writes too), whether a
   * hand-off not among `settled` may still move the account's money — a change committed after `settle` read the
   * queue. A read of that module's queue only, on its own pool.
   */
  unsettled(householdId: string, accountId: string, settled: readonly string[]): Promise<boolean>;
}

/**
 * FIN-01@PoC FR 26, AC 19–21: a loan's payment is split into the month's interest and the debt's decrease, and the
 * journal lowers the debt by the whole payment, so the module that calculates the split (`cashflow`) answers what
 * interest the journal of each loan's wallet does not hold today. The loan's debt shown is the journal's plus that.
 * Accounts never reads that module's inputs (transactions, categories, pairs). Wired in src/main.ts.
 */
export interface LoanInterest {
  /** By journal account of a loan's wallet: the calculated interest not in the journal (positive — owed). */
  carried(householdId: string, today: string): Promise<ReadonlyMap<string, Money>>;
  /**
   * GRID-02@PoC FR 16: `carried` at each of `dates` (none after today), in their order, from one calculation — the
   * balance chart of a loan's card, whose point today equals the card's debt.
   */
  carriedAt(householdId: string, dates: readonly string[]): Promise<readonly ReadonlyMap<string, Money>[]>;
}

export interface AccountsDeps {
  readonly ledger: Pick<
    Ledger,
    | "openAccount"
    | "post"
    | "balanceAt"
    | "balancesAt"
    | "correct"
    | "reverse"
    | "liveEntries"
    | "latestOperationDate"
    | "earliestOperationDate"
    | "hasLiveEntries"
    | "liveEntriesOn"
    | "debitedBetween"
  >;
  readonly liabilities: Pick<
    Liabilities,
    "register" | "forAccount" | "changeKind" | "changeTerms" | "recordStatement" | "latestStatements"
  >;
  readonly seal: NumberSeal;
  readonly audit: AccountAudit;
  readonly newId: () => string;
  /** The clock in epoch milliseconds (the 7 days of a wallet move's undo, IMP-02@main-flows FR 2); never read elsewhere. */
  readonly now: () => number;
  /** Balances in the profile currency at the official NBU rate (fx-rates, VAL-04): «Гроші разом» and the list. */
  readonly fx: Pick<FxReporting, "total">;
  /** The profile currency (the space's reporting currency; EUR for every space in this release, ACC-06). */
  readonly reportingCurrency: string;
  /**
   * «Сьогодні» of the space (YYYY-MM-DD) for balances and a deposit's accrual — `today(space)`, module household
   * (ARC-03@PoC FR 7, П-27); from the clock, never read here.
   */
  readonly today: (householdId: string) => Promise<string>;
  /** The modules that keep subaccount ids (IMP-02 FR 15): a wallet one of them uses is not removed. */
  readonly walletUsage: readonly WalletUsage[];
  /** FIN-01 EC4: the modules whose queued hand-offs may still move an account's money (transactions'). */
  readonly pendingPostings: readonly PendingPostings[];
  /** FIN-12 FR 12: the modules that keep transactions on subaccounts (transactions'), for a merge's hand-off. */
  readonly mergeTransactions?: readonly MergeTransactions[];
  /** FIN-01 FR 26: the calculated interest a loan's journal lacks (cashflow's); none — the journal's debt alone. */
  readonly loanInterest?: LoanInterest;
}

export interface Caller {
  readonly householdId: string;
  /** The member's account (identity); in this release always the space's Owner. */
  readonly accountId: string;
}

/** «Такий рахунок уже є: <установа> ••<4 символи>» with «Відкрити наявний» (FIN-01 FR 25, AC15). */
export interface Duplicate {
  readonly accountId: string;
  /** The institution's name, or the account's name when it has none. */
  readonly institution: string;
  readonly maskedNumber: string;
}

/** What was written, for the answer when the hand-off has not finished yet (the ledger shows no balance then). */
export interface CreatedAccount {
  readonly account: StoredAccount;
  readonly subaccounts: readonly StoredSubaccount[];
  readonly owner: StoredOwner;
}

export type CreateResult =
  | {
      readonly kind: "created";
      readonly accountId: string;
      /** Run it once the transaction has committed (ARC-04 FR 2); the worker runs it too. */
      readonly handOff: HandOff;
      readonly created: CreatedAccount;
    }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  | { readonly kind: "duplicate"; readonly duplicate: Duplicate };

function checkForm(
  input: NewAccountInput,
  today: string,
): { account: NewAccount } | { issues: readonly FieldIssue[] } {
  const checked = checkNewAccount(input, today);
  if ("issues" in checked) return checked;
  if (checked.account.liability) {
    // ACC-06@accounts AC6: the terms' amounts are entered today (HRK only before 2023-01-01).
    const terms = checkTerms(checked.account.liability, today);
    if ("issues" in terms) return { issues: terms.issues.map((i) => ({ field: i.field, issue: i.issue })) };
  }
  return checked;
}

/**
 * The account that a new one would duplicate (FIN-01 FR 25): the same institution, the same number or IBAN (in full
 * when both are kept, else by the last 4 characters) and a currency in common. Without a number nothing is a
 * duplicate. Sealed numbers are opened only for accounts that already match by institution and last 4 characters.
 */
export async function findDuplicate(
  deps: Pick<AccountsDeps, "seal">,
  tx: Pick<AccountsTx, "duplicateCandidates">,
  householdId: string,
  probe: {
    readonly institutionKey: string;
    readonly number: AccountNumber | null;
    readonly currencies: readonly string[];
    /** The account being changed (FIN-12 FR 4): it is no duplicate of itself. */
    readonly exceptAccountId?: string;
  },
): Promise<Duplicate | null> {
  if (!probe.number) return null;
  for (const c of await tx.duplicateCandidates(householdId, probe.institutionKey, probe.number.last4)) {
    if (c.id === probe.exceptAccountId) continue;
    if (!c.currencies.some((currency) => probe.currencies.includes(currency))) continue;
    const full =
      probe.number.full !== null && c.numberSealed !== null
        ? await deps.seal.open(householdId, NUMBER_FIELD, c.numberSealed)
        : null;
    if (!sameNumber(probe.number, { last4: c.numberLast4, full })) continue;
    return {
      accountId: c.id,
      institution: c.institutionName ?? c.name,
      maskedNumber: maskedNumber(c.numberLast4),
    };
  }
  return null;
}

export async function createAccount(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  input: NewAccountInput & {
    /** FIN-01@main-flows FR 2: the account is made for the transactions of a file — source `import`. */
    readonly fromFile?: boolean | null | undefined;
    /** IMP-08@main-flows FR 8: set by `createFileAccount` alone; the route's body has no such field. */
    readonly balanceFromOperations?: true;
    /** The currencies whose balance the file has and the apply sets later: not given until then. */
    readonly balancesToCome?: readonly string[];
  },
  /** IMP-08@main-flows FR 8 (G3): the id the account is made under, so a retry of the same step finds it. */
  accountId?: string,
): Promise<CreateResult> {
  const checked = checkForm(input, await deps.today(caller.householdId));
  if ("issues" in checked) return { kind: "invalid", issues: checked.issues };
  const draft = checked.account;
  const { householdId } = caller;
  const key = institutionKey(draft.institution);

  await tx.lockCreations(householdId);
  const duplicate = await findDuplicate(deps, tx, householdId, {
    institutionKey: key,
    number: draft.number,
    currencies: draft.currencies.map((c) => c.balance.currency),
  });
  if (duplicate) return { kind: "duplicate", duplicate };

  const account: StoredAccount = {
    id: accountId ?? deps.newId(),
    kind: draft.kind,
    name: draft.name,
    institutionName: draft.institution?.name ?? null,
    institutionCountry: draft.institution?.country ?? null,
    institutionKey: key,
    numberLast4: draft.number?.last4 ?? null,
    numberSealed:
      draft.number?.full != null ? await deps.seal.seal(householdId, NUMBER_FIELD, draft.number.full) : null,
    note: draft.note,
    annualRate: draft.annualRate,
    depositOpenedOn: draft.depositOpenedOn,
    depositMaturesOn: draft.depositMaturesOn,
    cardExpiry: null,
    openedOn: draft.openedOn,
    status: "active",
    closedOn: null,
    source: input.fromFile ? "import" : "manual",
    favourite: false,
    hidden: false,
    inNetWorth: true,
  };
  await tx.insertAccount(householdId, account);

  const ledgerType = ledgerTypeOf(draft.kind);
  const subaccounts: StoredSubaccount[] = [];
  const handOffSubaccounts: HandOffSubaccount[] = [];
  for (const [position, opening] of draft.currencies.entries()) {
    const subaccount: StoredSubaccount = {
      id: deps.newId(),
      accountId: account.id,
      currency: opening.balance.currency,
      position,
      // The ledger account is opened by the hand-off under this id, after the commit (ARC-04).
      ledgerAccountId: deps.newId(),
      balanceDate: opening.date,
      balanceFromOperations:
        input.balanceFromOperations === true && !input.balancesToCome?.includes(opening.balance.currency),
    };
    await tx.insertSubaccount(householdId, subaccount);
    subaccounts.push(subaccount);
    handOffSubaccounts.push({
      subaccountId: subaccount.id,
      ledgerAccountId: subaccount.ledgerAccountId,
      ledgerType,
      currency: subaccount.currency,
      opening: opening.balance.isZero()
        ? null
        : openingEventAmount(draft.kind, opening.balance).toDecimalString(),
      date: opening.date,
    });
  }

  const owner: StoredOwner = {
    ownerAccountId: caller.accountId,
    share: OWNER_SHARE.toFixed(),
    validFrom: draft.openedOn,
    validTo: null,
  };
  await tx.insertOwner(householdId, account.id, owner);

  const handOff: HandOff = {
    kind: "account-created",
    accountId: account.id,
    actorAccountId: caller.accountId,
    subaccounts: handOffSubaccounts,
    liability: draft.liability ?? null,
    audit: accountCreatedValues(
      account,
      draft.currencies.map((c) => ({ currency: c.balance.currency, balance: c.balance, date: c.date })),
      owner,
      maskedNumber,
    ),
  };
  await tx.enqueueHandOff(householdId, handOff, account.id);
  return { kind: "created", accountId: account.id, handOff, created: { account, subaccounts, owner } };
}

/**
 * IMP-08@main-flows FR 8 (G3, module import-sessions' apply): the account the batch's «Створити рахунок» makes, under
 * the id the batch derived for it, idempotent: an account with that id is the one an earlier try made (`exists`; its
 * hand-off job is in the queue already), nothing more is written. Source `import`; the balance is the file's (set
 * after the apply) or the sum of the operations.
 */
export async function createFileAccount(
  deps: AccountsDeps,
  tx: AccountsTx,
  caller: Caller,
  input: NewAccountInput & { readonly id: string; readonly balancesToCome?: readonly string[] },
): Promise<CreateResult | { readonly kind: "exists"; readonly accountId: string }> {
  await tx.lockCreations(caller.householdId);
  if (await tx.account(caller.householdId, input.id)) return { kind: "exists", accountId: input.id };
  return createAccount(deps, tx, caller, { ...input, fromFile: true, balanceFromOperations: true }, input.id);
}

/** An account as the API answers it: the number only by its last 4 characters (FIN-01 AC7). */
export interface AccountView {
  readonly id: string;
  readonly kind: AccountKind;
  readonly group: "cash" | "credit";
  readonly name: string;
  readonly institution: { readonly name: string; readonly country: string } | null;
  readonly number: { readonly last4: string; readonly masked: string } | null;
  readonly note: string | null;
  readonly status: "active" | "closed";
  /** The date of «Закритий» (FIN-12 FR 7, FR 8); null while active. */
  readonly closedOn: string | null;
  readonly source: "manual" | "import";
  /** «Обране» (FIN-01 FR 20). */
  readonly favourite: boolean;
  /** «Приховати» (FIN-12@accounts FR 10). */
  readonly hidden: boolean;
  /** «Враховувати в net worth» (FIN-12@accounts FR 10). */
  readonly includeInNetWorth: boolean;
  /** «Активний», «Прихований» or «Закритий» (FIN-12@accounts FR 11): only the user's flags make it; closed wins. */
  readonly state: AccountState;
  readonly openedOn: string;
  readonly owners: readonly StoredOwner[];
  /** Per currency, the balance today from the ledger, shown from the holder's side (a debt is negative). */
  readonly currencies: readonly {
    readonly currency: string;
    readonly balance: Money;
    readonly balanceDate: string;
    /**
     * FIN-01@main-flows FR 2: false for an account created from a file whose balance is not given yet («Вказати
     * залишок»: no «Початковий залишок» event); true for every other account.
     */
    readonly balanceSet: boolean;
    /**
     * IMP-17@PoC FR 4 (server part; the card's UI is not built yet): a statement was applied without updating the balance and the balance on its end still differs
     * from it: the statement's closing balance (the field of «Оновити залишок»), its end and the difference
     * (statement minus account). Null — no such statement, or the balances agree now.
     */
    readonly statement: {
      readonly balance: Money;
      readonly on: string;
      readonly difference: Money;
    } | null;
  }[];
  /** The adjustments of «Оновити залишок» in effect, at most one per currency (FIN-12 FR 14, FR 15). */
  readonly adjustments: readonly (AdjustmentView & { readonly currency: string })[];
  readonly savings: { readonly annualRate: string | null } | null;
  readonly deposit: {
    readonly annualRate: string | null;
    readonly openedOn: string | null;
    readonly maturesOn: string | null;
    readonly accrual: DepositAccrual | null;
  } | null;
  readonly creditCard: {
    readonly annualRate: string | null;
    readonly creditLimit: Money | null;
    readonly gracePeriodDays: number | null;
    readonly debt: Money;
    readonly available: Money | null;
    /** «Строк дії» (FIN-12 FR 4): YYYY-MM, or null. */
    readonly cardExpiry: string | null;
  } | null;
  readonly loan: {
    readonly annualRate: string | null;
    readonly monthlyPayment: Money | null;
    /** «Ставка змінна» (BUD-19 FR 9; FIN-01 FR 3). */
    readonly rateVariable: boolean;
    readonly debt: Money;
    /** «Додайте ставку і платіж» (FIN-12 FR 5, AC12): the rate or the monthly payment is not entered yet. */
    readonly termsMissing: boolean;
  } | null;
}

/** The account with its balances today; null when the caller's space has no such account (another space's too). */
export async function accountView(
  deps: {
    readonly ledger: Pick<AccountsDeps["ledger"], "balanceAt" | "liveEntries">;
    readonly liabilities: Pick<AccountsDeps["liabilities"], "forAccount">;
    readonly today: AccountsDeps["today"];
    readonly loanInterest?: AccountsDeps["loanInterest"];
  },
  tx: Pick<AccountsTx, "account" | "subaccounts" | "owners">,
  householdId: string,
  accountId: string,
): Promise<AccountView | null> {
  const account = await tx.account(householdId, accountId);
  if (!account) return null;
  const today = await deps.today(householdId);
  const subaccounts = await tx.subaccounts(householdId, accountId);
  // An account its only wallet left (the one a split made and an undo closed, the one a join took) is not shown.
  if (subaccounts.length === 0) return null;
  const currencies = [];
  const adjustments = [];
  // FIN-01 FR 26: a loan's debt holds the interest calculated on its payments that the journal lacks.
  const carried =
    account.kind === "loan" && deps.loanInterest
      ? await deps.loanInterest.carried(householdId, today)
      : new Map<string, Money>();
  for (const s of subaccounts) {
    const journal = await deps.ledger.balanceAt(householdId, s.ledgerAccountId, today);
    const interest = carried.get(s.ledgerAccountId);
    const ledgerBalance = interest ? journal.plus(interest) : journal;
    let statement: AccountView["currencies"][number]["statement"] = null;
    if (s.statementBalance && s.statementBalanceOn) {
      const closing = Money.of(s.statementBalance, s.currency);
      const onEnd = shownBalance(
        account.kind,
        await deps.ledger.balanceAt(householdId, s.ledgerAccountId, s.statementBalanceOn),
      );
      const difference = closing.minus(onEnd);
      if (!difference.isZero()) statement = { balance: closing, on: s.statementBalanceOn, difference };
    }
    currencies.push({
      currency: s.currency,
      balance: shownBalance(account.kind, ledgerBalance),
      balanceDate: s.balanceDate,
      balanceSet:
        account.source === "manual" ||
        s.balanceFromOperations === true ||
        (await deps.ledger.liveEntries(householdId, { module: "accounts", id: s.id }, "opening-balance"))
          .length > 0,
      statement,
    });
    const adjustment = await liveAdjustment(deps, householdId, s);
    if (adjustment)
      adjustments.push({ ...adjustment, currency: s.currency, permanent: account.source === "manual" });
  }
  // Every account has its main currency (position 0); none would be a broken invariant, not an empty account.
  if (currencies.length === 0) throw new Error("account without a currency");
  const main = currencies[0]!.balance;
  const liability: Liability | null =
    groupOf(account.kind) === "credit" ? await deps.liabilities.forAccount(householdId, accountId) : null;
  const debt = main.negated();
  return {
    id: account.id,
    kind: account.kind,
    group: groupOf(account.kind),
    name: account.name,
    institution:
      account.institutionName !== null && account.institutionCountry !== null
        ? { name: account.institutionName, country: account.institutionCountry }
        : null,
    number:
      account.numberLast4 !== null
        ? { last4: account.numberLast4, masked: maskedNumber(account.numberLast4) }
        : null,
    note: account.note,
    status: account.status,
    closedOn: account.closedOn,
    source: account.source,
    favourite: account.favourite,
    hidden: account.hidden,
    includeInNetWorth: account.inNetWorth,
    state: accountState(account),
    openedOn: account.openedOn,
    owners: await tx.owners(householdId, accountId),
    currencies,
    adjustments,
    savings: account.kind === "savings" ? { annualRate: account.annualRate } : null,
    deposit:
      account.kind === "deposit"
        ? {
            annualRate: account.annualRate,
            openedOn: account.depositOpenedOn,
            maturesOn: account.depositMaturesOn,
            accrual: depositAccrual(
              main,
              {
                annualRate: account.annualRate,
                openedOn: account.depositOpenedOn,
                maturesOn: account.depositMaturesOn,
              },
              today,
            ),
          }
        : null,
    creditCard:
      account.kind === "credit-card"
        ? {
            annualRate: liability?.annualRate ?? null,
            creditLimit: liability?.creditLimit ?? null,
            gracePeriodDays: liability?.gracePeriodDays ?? null,
            debt,
            available: liability?.creditLimit ? availableCredit(liability.creditLimit, debt) : null,
            cardExpiry: account.cardExpiry,
          }
        : null,
    loan:
      account.kind === "loan"
        ? {
            annualRate: liability?.annualRate ?? null,
            monthlyPayment: liability?.monthlyPayment ?? null,
            rateVariable: liability?.rateVariable ?? false,
            debt,
            termsMissing: liability === null || termsMissing(liability),
          }
        : null,
  };
}

/**
 * The new account as it was written, for the create's answer when its hand-off has not finished (ARC-04): without the
 * ledger or liabilities, so it cannot fail — the balances are those of a ledger that has nothing yet (0), and the
 * terms come once the hand-off has registered them. The worker finishes the hand-off; a read then shows them.
 */
export async function createdAccountView(
  deps: Pick<AccountsDeps, "today">,
  householdId: string,
  created: CreatedAccount,
): Promise<AccountView> {
  const currencyOf = new Map(created.subaccounts.map((s) => [s.ledgerAccountId, s.currency]));
  const view = await accountView(
    {
      today: deps.today,
      ledger: {
        balanceAt: async (_householdId, ledgerAccountId) => Money.zero(currencyOf.get(ledgerAccountId)!),
        liveEntries: async () => [],
      },
      liabilities: { forAccount: async () => null },
    },
    {
      account: async () => created.account,
      subaccounts: async () => [...created.subaccounts],
      owners: async () => [created.owner],
    },
    householdId,
    created.account.id,
  );
  return view!;
}

/**
 * The account's entry in the space's log (FIN-01 FR 17, П-10): every field with its new value. The full number is
 * never in it (only whether one is sealed), the last 4 characters as «••1234» (FIN-01 AC7); the sealed flag and the
 * note are sensitive and masked here already, so the hand-off's payload carries neither.
 */
export function accountCreatedValues(
  account: StoredAccount,
  currencies: readonly { readonly currency: string; readonly balance: Money; readonly date: string }[],
  owner: StoredOwner,
  masked: (last4: string) => string,
): AuditValue[] {
  const value = (field: string, after: string | null, sensitive = false): AuditValue => ({
    field,
    after: sensitive && after !== null ? AUDIT_MASK : after,
    sensitive,
  });
  return [
    value("kind", account.kind),
    value("name", account.name),
    value("institutionName", account.institutionName),
    value("institutionCountry", account.institutionCountry),
    value("number", account.numberSealed === null ? null : "sealed", true),
    value("numberLast4", account.numberLast4 === null ? null : masked(account.numberLast4)),
    value("note", account.note, true),
    value("annualRate", account.annualRate),
    value("depositOpenedOn", account.depositOpenedOn),
    value("depositMaturesOn", account.depositMaturesOn),
    value("openedOn", account.openedOn),
    value("status", account.status),
    value("source", account.source),
    ...currencies.flatMap((c, i) => [
      value(`currencies.${i}.currency`, c.currency),
      value(`currencies.${i}.openingBalance`, c.balance.toDecimalString()),
      value(`currencies.${i}.balanceDate`, c.date),
    ]),
    value("owners.0.ownerAccountId", owner.ownerAccountId),
    value("owners.0.share", owner.share),
    value("owners.0.validFrom", owner.validFrom),
  ];
}
