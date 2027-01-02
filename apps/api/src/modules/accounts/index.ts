// Public interface of the accounts module (ARC-01 FR 2). Other modules import only this file.
import { type AccountKind } from "./domain/index.ts";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { netWorthHoldings, NUMBER_FIELD, type Holdings } from "./application/index.ts";
import type { Ledger } from "../ledger/index.ts";
import { netWorthAccountsChanged } from "./events.ts";
import { defineModule } from "../../platform/modules/define.ts";
import { countUnfinishedJobs, type WorkerQueue } from "../../platform/queue/index.ts";
import type { AuditLog } from "../audit/index.ts";
import { defaultZoneTodays, type SpaceTodays } from "../household/index.ts";
import { systemClock } from "../../platform/adapters/index.ts";
import { withTodayOnce } from "../../platform/space-today.ts";
import {
  accountAudit,
  accountNames,
  accountKinds,
  bankRegistry,
  accountsListTx,
  accountsRoutes,
  accountsTx,
  accountsWorkerQueue,
  eraseHouseholdAccounts,
  HAND_OFF_JOB,
  requeueDeadHandOffs,
  type AccountsServices,
} from "./adapters/index.ts";
import { logEvent } from "../../platform/telemetry/signals.ts";
import {
  applyHandOff,
  createFileAccount,
  ensureWallets,
  reconcileStatement,
  rollbackStatement,
  setOpeningBalance,
  balanceStateOf,
  type SaidEarlier,
  openingBalanceOf,
  balanceBeforeDay,
  restoreOpeningBalance,
  removeImportedAccount,
  removeImportedWallet,
  walletsKeptByAccounts,
  statementAdjustment,
  statementState,
  type StatementState,
  settlePending,
  type HandOffDeps,
  type LoanInterest,
  type MergeTransactions,
  type StatementInput,
  type StatementAdjustment,
  type StatementResult,
  type StatementRollbackInput,
  type StatementRollbackResult,
} from "./application/index.ts";

/** FIN-12@PoC FR 12: the port a module that keeps transactions on subaccounts gives a merge (module transactions). */
export type { MergeTransactions };
/** FIN-01@PoC FR 26: the port that answers a loan's calculated interest the journal lacks (module cashflow). */
export type { LoanInterest };

export const accountsModule = defineModule({
  name: "accounts",
  publishes: [netWorthAccountsChanged],
  consumes: [],
  routes: accountsRoutes,
});

export { createAccountsServices, type AccountsServices } from "./adapters/index.ts";

/** The accounts queue's job (ARC-04): the hand-off of a create or a kind change to ledger, liabilities and audit. */
export { HAND_OFF_JOB };

/**
 * The accounts module's events of the journal, for the ledger's daily check (ARC-11@accounts FR 23). Its opening
 * balances and adjustments are recorded only in the hand-off job, so an unfinished one is what shows them missing.
 */
export function createAccountsSourceEvents(db: ModuleDatabase) {
  return {
    module: "accounts",
    stuckHandOffs: (householdId: string, before: Date) =>
      countUnfinishedJobs(db, householdId, HAND_OFF_JOB.name, before),
  };
}

/**
 * The worker's accounts queue (ARC-04 FR 2, FR 3; src/wiring.ts): the hand-off jobs in the accounts schema, run with
 * the same ports as the routes' — `db` the accounts database, the journal, the liabilities and the audit log.
 */
export function createAccountsWorkerQueue(
  db: ModuleDatabase,
  ports: {
    readonly ledger: HandOffDeps["ledger"];
    readonly liabilities: HandOffDeps["liabilities"];
    /**
     * `today(space)` of module household: the date a credit kind change's terms apply from. Without it (module tests;
     * src/wiring.ts always wires `createSpaceTodays`) — household's `defaultZoneTodays`.
     */
    readonly spaceToday?: SpaceTodays;
    readonly audit: Pick<AuditLog, "record">;
    /** FIN-12 FR 12: the modules that keep transactions on subaccounts, for a merge's hand-off. */
    readonly mergeTransactions?: readonly MergeTransactions[];
  },
): WorkerQueue {
  return accountsWorkerQueue(db, {
    ledger: ports.ledger,
    liabilities: ports.liabilities,
    today: (householdId) =>
      (ports.spaceToday ?? defaultZoneTodays(() => systemClock.now())).today(householdId),
    audit: accountAudit(ports.audit),
    ...(ports.mergeTransactions ? { mergeTransactions: ports.mergeTransactions } : {}),
  });
}

/**
 * The scheduler's daily recovery of the hand-off (ARC-04 FR 2–4; src/wiring.ts): puts the hand-off jobs the worker gave
 * up on back in the accounts queue, so no account stays without its ledger entries, liability and audit entry for good.
 * Returns how many jobs went back. Idempotent.
 */
export function createAccountsHandOffRecovery(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await households()) requeued += await requeueDeadHandOffs(db, householdId);
      return requeued;
    },
  };
}
export { NUMBER_FIELD } from "./application/index.ts";
/** The «Оновити залишок» adjustment in effect of a subaccount, read from the journal (FIN-12 FR 15; BUD-08 FR 7). */
export { liveAdjustment } from "./application/adjustments.ts";
export type {
  AccountView,
  NumberSeal,
  PendingPostings,
  StatementAdjustment,
  StatementResult,
  StatementRollbackInput,
  StatementRollbackResult,
  WalletUsage,
} from "./application/index.ts";
export type { Holdings } from "./application/index.ts";
export { netWorthAccountsChanged } from "./events.ts";
export { ACCOUNT_KINDS, depositAccrual, groupOf, maskedNumber, parseAccountNumber } from "./domain/index.ts";
export type { AccountGroup, AccountKind, DepositAccrual } from "./domain/index.ts";

/** Erasure of a space's accounts (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface AccountsErasure {
  /**
   * Deletes every account of the space with its subaccounts, owners, stored create responses and queue rows (hand-off
   * jobs, ARC-04). Idempotent.
   */
  eraseHousehold(
    householdId: string,
  ): Promise<{ readonly accounts: number; readonly idempotencyKeys: number; readonly jobs: number }>;
}

/** The hand-off follows the commit; a failure is logged and finished later by the recurring pass (ARC-04). */
async function handOffAfterCommit(
  deps: Parameters<typeof applyHandOff>[0],
  db: ModuleDatabase,
  householdId: string,
  handOff: Parameters<typeof applyHandOff>[3],
): Promise<void> {
  await applyHandOff(
    deps,
    accountKinds((work) => db.inHousehold(householdId, work)),
    householdId,
    handOff,
  ).catch((error: unknown) =>
    logEvent("accounts.hand_off_deferred", "warn", {
      "ws.module": "accounts",
      "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
    }),
  );
}

/** `db` is the accounts module's own database (`ModuleDatabases.for("accounts")`). */
export function createAccountsErasure(db: ModuleDatabase): AccountsErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdAccounts(db, householdId) };
}

/**
 * The recount of a temporary adjustment by an imported statement with a closing balance (FIN-12@PoC FR 15), for the
 * import of statements: `reconcile` in the accounts transaction with the account locked. A manual account's adjustment
 * is permanent and never recounted; without an adjustment nothing is created (FIN-04 FR 11).
 */
export interface AccountStatements {
  reconcile(householdId: string, statement: StatementInput): Promise<StatementResult>;
  /**
   * IMP-17@PoC FR 3: the adjustment in effect on a currency of the account once its postings are settled (what a batch's
   * step starts from); `postings-pending` — try again later.
   */
  adjustment(
    householdId: string,
    accountId: string,
    currency: string,
  ): Promise<
    | { readonly kind: "found"; readonly adjustment: StatementAdjustment | null }
    | { readonly kind: "not-found" | "postings-pending" }
  >;
  /** IMP-17@PoC FR 3: the rollback of a batch's statement step — the adjustment as it was before the batch. */
  rollback(householdId: string, input: StatementRollbackInput): Promise<StatementRollbackResult>;
}

/**
 * ENG-07@engine FR 12 (module import-sessions, the new engine): where the operations of a file start in the account —
 * its balance at the end of the day before `day`, or null when the journal cannot say for sure (`balanceBeforeDay`),
 * also while another module's saved money of the account cannot be put in the journal (`PendingPostings`).
 */
export interface StartBalances {
  balanceBefore(
    householdId: string,
    accountId: string,
    currency: string,
    day: string,
  ): Promise<string | null>;
}

/** `db` is the accounts module's own database; `pendingPostings` as in `AccountsServices`. */
export function createStartBalances(
  db: ModuleDatabase,
  ledger: Ledger,
  pendingPostings: AccountsServices["deps"]["pendingPostings"],
): StartBalances {
  return {
    balanceBefore: async (householdId, accountId, currency, day) => {
      // Before the accounts transaction: the other module's hand-off reads accounts on this pool (`settlePending`).
      const settled = await settlePending({ pendingPostings }, householdId, accountId);
      if (settled.kind !== "settled") return null;
      return db.inHousehold(householdId, (q) =>
        balanceBeforeDay(
          { ledger, pendingPostings },
          accountsTx(q),
          householdId,
          accountId,
          currency,
          day,
          settled,
        ),
      );
    },
  };
}

/** `db` is the accounts module's own database; `services` the same as the routes'. */
export function createAccountStatements(db: ModuleDatabase, services: AccountsServices): AccountStatements {
  // The adjustment and its audit entry, after the commit (ARC-04 FR 2); the worker finishes them if this fails.
  const afterCommit = async (
    deps: AccountsServices["deps"],
    householdId: string,
    handOff: Parameters<typeof applyHandOff>[3] | null,
  ) => {
    if (handOff)
      await applyHandOff(
        deps,
        accountKinds((work) => db.inHousehold(householdId, work)),
        householdId,
        handOff,
      ).catch((error: unknown) =>
        logEvent("accounts.hand_off_deferred", "warn", {
          "ws.module": "accounts",
          "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        }),
      );
  };
  return {
    async reconcile(householdId, statement) {
      // Read once, before any lock or transaction (ARC-03 FR 7: #1099, #1100).
      const deps = await withTodayOnce(services.deps, householdId);
      // Row 198 (#409 item 4): the other modules' postings of the account first (outside this module's transaction),
      // then the recount under the account's lock, which refuses one saved since (`postings-pending`).
      const settled = await settlePending(deps, householdId, statement.accountId);
      if (settled.kind !== "settled") return { kind: "postings-pending" };
      const { result, handOff } = await db.inHousehold(householdId, (q) =>
        reconcileStatement(deps, accountsTx(q), householdId, statement, settled),
      );
      await afterCommit(deps, householdId, handOff);
      return result;
    },
    async adjustment(householdId, accountId, currency) {
      const deps = await withTodayOnce(services.deps, householdId);
      const settled = await settlePending(deps, householdId, accountId);
      if (settled.kind !== "settled") return { kind: "postings-pending" };
      return db.inHousehold(householdId, (q) =>
        statementAdjustment(deps, accountsTx(q), householdId, accountId, currency),
      );
    },
    async rollback(householdId, input) {
      const deps = await withTodayOnce(services.deps, householdId);
      const settled = await settlePending(deps, householdId, input.accountId);
      if (settled.kind !== "settled") return { kind: "postings-pending" };
      const { result, handOff } = await db.inHousehold(householdId, (q) =>
        rollbackStatement(deps, accountsTx(q), householdId, input, settled),
      );
      await afterCommit(deps, householdId, handOff);
      return result;
    },
  };
}

/**
 * IMP-08@main-flows FR 8 (G3, the apply of an import batch): «Створити рахунок» — the account made from a file's data
 * when the batch is applied, never before. A current account in the file's currency, source `import`, with no opening
 * balance (the balance for today is given later, FIN-01@main-flows FR 2). Idempotent by `id`: the batch derives it, so a
 * retried apply finds the account its earlier try made (`exists`). One space per call; the hand-off follows the commit.
 */
export interface FileAccountCreation {
  create(
    householdId: string,
    actorAccountId: string,
    input: {
      readonly id: string;
      readonly name: string;
      /** The bank as the file names it; null — none. */
      readonly bank: string | null;
      readonly currency: string;
      /** The number or its last 4 characters from the file; null — none. */
      readonly number: string | null;
      /**
       * IMP-08@main-flows FR 8, IMP-02@main-flows FR 1 (G3 part 2): the other currencies the file's rows of this account
       * hold — the account is multi-currency (one wallet each, no opening balance), never one account per currency.
       * Absent or empty — a single-currency account.
       */
      readonly otherCurrencies?: readonly string[];
      /**
       * IMP-08@main-flows FR 8: the currencies whose balance the file has and the apply sets after the rows. Until it is
       * set the sum of the operations is not shown as the balance: the account shows «Вказати залишок».
       */
      readonly balancesToCome?: readonly string[];
    },
  ): Promise<
    | { readonly kind: "created" | "exists"; readonly accountId: string }
    /** A form the module refuses (name, currency or number) — nothing written. */
    | { readonly kind: "invalid" }
    /** The space has this account already (same bank, number and currency): the one to take instead. */
    | { readonly kind: "duplicate"; readonly accountId: string }
  >;
  /**
   * IMP-08@main-flows FR 8, FIN-01@main-flows FR 2 (G3 part 2): the balance for today of an account made from a file
   * («Початковий залишок» dated its first transaction, `залишок − сума транзакцій`), once the batch's rows are written.
   * Idempotent: the same figure again corrects the one event, never adds a second. `amount` is a decimal string in the
   * currency's units. `postings-pending` — the journal has not taken the rows yet, try again; the others are final:
   * `not-found` (also another space's), `closed`, `not-from-file` (a manual account keeps its own rule), `invalid`.
   */
  setOpeningBalance(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    balance: { readonly amount: string; readonly currency: string },
    /**
     * IMP-08@main-flows FR 8 (issue #2687): the figure was said earlier. `superseded` — something newer has been said
     * about the balance since; `changed-since` — the account holds other operations than it did then. Both write nothing.
     */
    said?: SaidEarlier,
  ): Promise<{
    readonly kind:
      | "set"
      | "postings-pending"
      | "not-found"
      | "closed"
      | "not-from-file"
      | "invalid"
      | "superseded"
      | "changed-since";
  }>;
  /**
   * What has been said about the currency's balance (a mark: ids and a flag), whether anything has (`said`) and the
   * space's «today»; null — no such account or currency in the space. Read only.
   */
  balanceState?(
    householdId: string,
    accountId: string,
    currency: string,
  ): Promise<{ readonly state: string; readonly said?: boolean; readonly day: string } | null>;
}

/** The country of a bank a file names: the file does not say, and the space's accounts are Ukrainian (ACC-06). */
const FILE_BANK_COUNTRY = "UA";

/** `db` is the accounts module's own database; `services` the same as the routes'. */
export function createFileAccountCreation(
  db: ModuleDatabase,
  services: AccountsServices,
): FileAccountCreation {
  return {
    async balanceState(householdId, accountId, currency) {
      const deps = await withTodayOnce(services.deps, householdId);
      return db.inHousehold(householdId, (q) =>
        balanceStateOf(deps, accountsTx(q), householdId, accountId, currency),
      );
    },
    async setOpeningBalance(householdId, actorAccountId, accountId, balance, said) {
      const deps = await withTodayOnce(services.deps, householdId);
      // The other modules' postings of the account first (outside this module's transaction), then the change under the
      // account's lock, which refuses one saved since (`postings-pending`) — as the route does.
      const settled = await settlePending(deps, householdId, accountId);
      if (settled.kind !== "settled") return { kind: "postings-pending" };
      const result = await db.inHousehold(householdId, (q) =>
        setOpeningBalance(
          deps,
          accountsTx(q),
          { householdId, accountId: actorAccountId },
          accountId,
          balance,
          settled,
          said,
        ),
      );
      if (result.kind === "superseded" || result.kind === "changed-since") return { kind: result.kind };
      if (result.kind === "set") {
        if (result.handOff)
          await applyHandOff(
            deps,
            accountKinds((work) => db.inHousehold(householdId, work)),
            householdId,
            result.handOff,
          ).catch((error: unknown) =>
            logEvent("accounts.hand_off_deferred", "warn", {
              "ws.module": "accounts",
              "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
            }),
          );
        return { kind: "set" };
      }
      if (result.kind === "invalid")
        return result.issues.some((i) => i.issue === "not_from_file")
          ? { kind: "not-from-file" }
          : { kind: "invalid" };
      if (result.kind === "not-found" || result.kind === "closed" || result.kind === "postings-pending")
        return { kind: result.kind };
      return { kind: "invalid" };
    },
    async create(householdId, actorAccountId, input) {
      const deps = await withTodayOnce(services.deps, householdId);
      const today = await deps.today(householdId);
      const result = await db.inHousehold(householdId, (q) =>
        createFileAccount(
          deps,
          accountsTx(q),
          { householdId, accountId: actorAccountId },
          {
            id: input.id,
            kind: "current",
            name: input.name,
            institution: input.bank === null ? null : { name: input.bank, country: FILE_BANK_COUNTRY },
            balance: { amount: "0", currency: input.currency },
            balanceDate: today,
            number: input.number,
            balancesToCome: input.balancesToCome ?? [],
            ...(input.otherCurrencies && input.otherCurrencies.length > 0
              ? {
                  extraCurrencies: input.otherCurrencies.map((currency) => ({
                    amount: "0",
                    currency,
                    date: today,
                  })),
                }
              : {}),
          },
        ),
      );
      if (result.kind === "invalid") return { kind: "invalid" };
      if (result.kind === "duplicate") return { kind: "duplicate", accountId: result.duplicate.accountId };
      if (result.kind === "exists") return { kind: "exists", accountId: result.accountId };
      await applyHandOff(
        deps,
        accountKinds((work) => db.inHousehold(householdId, work)),
        householdId,
        result.handOff,
      ).catch((error: unknown) =>
        logEvent("accounts.hand_off_deferred", "warn", {
          "ws.module": "accounts",
          "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        }),
      );
      return { kind: "created", accountId: result.accountId };
    },
  };
}

/**
 * FIN-01@PoC EC4, FIN-12@PoC FR 7, FR 8, FR 14 (wave 2 row 198): the one lock of an account's money, for every module
 * that changes it, taken in that module's own transaction (adapters/db/account-lock.ts: the order that keeps it free of
 * deadlocks). Module transactions takes it before it reads an account's state through `AccountDirectory` and holds it
 * until its change has committed, so a closing, «Оновити залишок» or a wallet's removal runs before or after the change,
 * never across it.
 */
export { lockAccounts, LOCK_WAIT } from "./adapters/index.ts";

/**
 * The built-in directory of banks (FIN-01@PoC FR 4) as other modules read it: each bank's name — the one an account
 * keeps — and the NBU's legal name. IMP-08 FR 2 (row 230): import-sessions looks a statement's own bank up in it.
 */
export function bankDirectory(): readonly { readonly name: string; readonly legalName?: string }[] {
  return bankRegistry().banks.map((b) => ({
    name: b.name,
    ...(b.legalName !== undefined ? { legalName: b.legalName } : {}),
  }));
}

/**
 * An account as another module posts money to it (FIN-03@PoC FR 2, edge case 2; module transactions): its state and
 * each currency (subaccount) with its journal account. Read only; another space's account is null, like an unknown one.
 */
export interface PostingAccount {
  readonly accountId: string;
  /** Its kind: a cash account («Готівкові») or a credit one (FIN-01 FR 14) — e.g. a goal's account is a cash one. */
  readonly kind: AccountKind;
  readonly status: "active" | "closed";
  readonly subaccounts: readonly {
    readonly subaccountId: string;
    readonly currency: string;
    readonly ledgerAccountId: string;
  }[];
}

export interface AccountDirectory {
  postingAccount(householdId: string, accountId: string): Promise<PostingAccount | null>;
}

/** `db` is the accounts module's own database (`ModuleDatabases.for("accounts")`). */
export function createAccountDirectory(db: ModuleDatabase): AccountDirectory {
  return {
    postingAccount: (householdId, accountId) =>
      db.inHousehold(householdId, async (q) => {
        const tx = accountsTx(q);
        const account = await tx.account(householdId, accountId);
        if (!account) return null;
        const subaccounts = await tx.subaccounts(householdId, accountId);
        return {
          accountId: account.id,
          kind: account.kind,
          status: account.status,
          subaccounts: subaccounts.map((s) => ({
            subaccountId: s.id,
            currency: s.currency,
            ledgerAccountId: s.ledgerAccountId,
          })),
        };
      }),
  };
}

/**
 * IMP-02@PoC FR 2, AC1 (module transactions, the apply of an import batch): the wallets a batch's rows need on a
 * multi-currency account. One transaction of this module; the journal accounts and the audit entry follow by the
 * hand-off job (ARC-04). Idempotent: a currency the account has already adds nothing.
 */
export interface WalletProvisioner {
  /**
   * Gives the account a wallet for each of the currencies it has none for and answers the account as it is now; null —
   * unknown, closed, or not an account that takes more currencies (nothing is changed).
   */
  ensureWallets(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    currencies: readonly string[],
    /** IMP-02@main-flows FR 3 (G14 part 2): the currencies a single-currency account may take — the person's decision. */
    added?: readonly string[],
  ): Promise<PostingAccount | null>;
}

/** `db` is the accounts module's own database (`ModuleDatabases.for("accounts")`). */
export function createWalletProvisioner(
  db: ModuleDatabase,
  ports: { newId: () => string },
): WalletProvisioner {
  const directory = createAccountDirectory(db);
  return {
    async ensureWallets(householdId, actorAccountId, accountId, currencies, added = []) {
      const done = await db.inHousehold(householdId, (q) =>
        ensureWallets(
          ports,
          accountsTx(q),
          { householdId, accountId: actorAccountId },
          accountId,
          currencies,
          added,
        ),
      );
      return done === null ? null : directory.postingAccount(householdId, accountId);
    },
  };
}

/**
 * FIN-03@PoC FR 13 (module transactions' list, the pair account of a transfer): the names of the space's accounts by id;
 * an id the space does not have (another space's, unknown) is absent. Read only; one read for all the ids.
 */
export interface AccountNames {
  names(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** `db` is the accounts module's own database (`ModuleDatabases.for("accounts")`). */
export function createAccountNames(db: ModuleDatabase): AccountNames {
  return {
    names: (householdId, ids) => db.inHousehold(householdId, (q) => accountNames(q, householdId, ids)),
  };
}

/**
 * The space's accounts as the budget's «Рахунки бюджету» lists them (BUD-02@PoC FR 10): each account, closed ones too,
 * with its kind and state, in the order of «Рахунки». Read only; every call is bound to one space.
 */
export interface AccountList {
  accounts(householdId: string): Promise<
    readonly {
      readonly accountId: string;
      readonly kind: AccountKind;
      readonly status: "active" | "closed";
    }[]
  >;
}

/** `db` is the accounts module's own database (`ModuleDatabases.for("accounts")`). */
export function createAccountList(db: ModuleDatabase): AccountList {
  return {
    accounts: (householdId) =>
      db.inHousehold(householdId, async (q) =>
        (
          await accountsListTx(q).listAccounts(householdId, {
            includeClosed: true,
            kinds: null,
            after: null,
            limit: null,
          })
        ).map((a) => ({ accountId: a.id, kind: a.kind, status: a.status })),
      ),
  };
}

/**
 * What counts in net worth on each of some dates (FIN-12@accounts FR 4, FR 10; ARC-10@accounts FR 2, module reports),
 * summed the way the accounts summary sums it. Read only; every call is bound to one space.
 */
export interface NetWorthHoldings {
  at(householdId: string, dates: readonly string[], today: string): Promise<readonly Holdings[]>;
}

/** `db` is the accounts module's own database; `ledger` the journal; `loanInterest` as the routes' (FIN-01 FR 26). */
export function createNetWorthHoldings(deps: {
  readonly db: ModuleDatabase;
  readonly ledger: Pick<Ledger, "balancesAt">;
  readonly loanInterest?: LoanInterest;
}): NetWorthHoldings {
  return {
    async at(householdId, dates, today) {
      const { accounts, subaccounts } = await deps.db.inHousehold(householdId, async (q) => {
        const tx = accountsListTx(q);
        const accounts = await tx.listAccounts(householdId, {
          includeClosed: true,
          kinds: null,
          after: null,
          limit: null,
        });
        return {
          accounts,
          subaccounts:
            accounts.length === 0
              ? []
              : await tx.subaccountsOf(
                  householdId,
                  accounts.map((a) => a.id),
                ),
        };
      });
      return netWorthHoldings(deps, householdId, accounts, subaccounts, dates, today);
    },
  };
}

/**
 * The space's active accounts as the import step matches a statement to one (IMP-08@PoC FR 2; owner, 2026-11-26,
 * row 230b): each account's institution name and the last 4 characters of its number — never the sealed number. At
 * most `ACCOUNT_CANDIDATES_MAX` accounts (in the order of «Рахунки»). Read only; every call is bound to one space.
 */
export interface AccountCandidates {
  candidates(householdId: string): Promise<
    readonly {
      readonly accountId: string;
      readonly institution: string | null;
      readonly last4: string | null;
    }[]
  >;
}

export const ACCOUNT_CANDIDATES_MAX = 500;

/** `db` is the accounts module's own database (`ModuleDatabases.for("accounts")`). */
export function createAccountCandidates(db: ModuleDatabase): AccountCandidates {
  return {
    candidates: (householdId) =>
      db.inHousehold(householdId, async (q) =>
        (
          await accountsListTx(q).listAccounts(householdId, {
            includeClosed: false,
            kinds: null,
            after: null,
            limit: ACCOUNT_CANDIDATES_MAX,
          })
        ).map((a) => ({ accountId: a.id, institution: a.institutionName, last4: a.numberLast4 })),
      ),
  };
}

/**
 * The numbers of the space's active accounts for module transfer-matching (IMP-03@PoC FR 15, AC15: a card payment whose
 * line names the IBAN or the masked number of an own account is a transfer at once): the last 4 characters and the full
 * number opened with the space's key (`open`: `SpaceKeys.open`); null — none kept. The full number is returned to the
 * caller's comparison only — never answered, logged or stored. Read only; at most `ACCOUNT_CANDIDATES_MAX` accounts.
 */
export interface AccountNumbers {
  numbers(householdId: string): Promise<
    readonly {
      readonly accountId: string;
      readonly last4: string | null;
      readonly full: string | null;
    }[]
  >;
}

export function createAccountNumbers(
  db: ModuleDatabase,
  seal: { open(householdId: string, field: string, sealed: string): Promise<string> },
): AccountNumbers {
  return {
    async numbers(householdId) {
      const accounts = await db.inHousehold(householdId, (q) =>
        accountsListTx(q).listAccounts(householdId, {
          includeClosed: false,
          kinds: null,
          after: null,
          limit: ACCOUNT_CANDIDATES_MAX,
        }),
      );
      return Promise.all(
        accounts.map(async (a) => ({
          accountId: a.id,
          last4: a.numberLast4,
          full: a.numberSealed === null ? null : await seal.open(householdId, NUMBER_FIELD, a.numberSealed),
        })),
      );
    },
  };
}

/**
 * A debt as «Борги» reads it (BUD-19@PoC FR 11; module debt-payoff): an active credit card or loan of the space with
 * its name and each wallet with its journal account and the date of its opening balance. Read only; the debt itself is
 * the journal's balance, the rate and the payment are module liabilities'.
 */
export interface CreditAccount {
  readonly accountId: string;
  readonly kind: "credit-card" | "loan";
  readonly name: string;
  readonly subaccounts: readonly {
    readonly id: string;
    readonly currency: string;
    readonly ledgerAccountId: string;
    readonly balanceDate: string;
  }[];
}

export interface CreditAccounts {
  /** The space's active credit cards and loans, in the order they were added. */
  list(householdId: string): Promise<readonly CreditAccount[]>;
  /** BUD-08@PoC (#656): the same, closed ones too — «Грошовий потік» shows the past payments of a loan closed later. */
  listWithClosed(householdId: string): Promise<readonly CreditAccount[]>;
}

/** `db` is the accounts module's own database (`ModuleDatabases.for("accounts")`). */
export function createCreditAccounts(db: ModuleDatabase): CreditAccounts {
  const read = (householdId: string, includeClosed: boolean): Promise<readonly CreditAccount[]> =>
    db.inHousehold(householdId, async (q) => {
      const tx = accountsListTx(q);
      const accounts = await tx.listAccounts(householdId, {
        includeClosed,
        kinds: ["credit-card", "loan"],
        after: null,
        limit: null,
      });
      const subaccounts = await tx.subaccountsOf(
        householdId,
        accounts.map((a) => a.id),
      );
      return accounts.map((a) => ({
        accountId: a.id,
        kind: a.kind === "loan" ? ("loan" as const) : ("credit-card" as const),
        name: a.name,
        subaccounts: subaccounts
          .filter((s) => s.accountId === a.id)
          .map((s) => ({
            id: s.id,
            currency: s.currency,
            ledgerAccountId: s.ledgerAccountId,
            balanceDate: s.balanceDate,
          })),
      }));
    });
  return {
    list: (householdId) => read(householdId, false),
    listWithClosed: (householdId) => read(householdId, true),
  };
}

/**
 * IMP-16@main-flows FR 3, issue #1653 item 2: what «Скасувати імпорт» does to the accounts of the batch — the opening
 * balance put back to what it was, and an account the import made taken away when nothing else lives on it. Every
 * step is idempotent, so a cancel that crashed is finished by running it again.
 */
export interface ImportedAccountRollback {
  /**
   * IMP-16@main-flows FR 3 (issue #1653 item 2): the live opening balance of a currency of any account of the space,
   * a decimal string in the journal's sign; `amount: null` — no opening event yet. Read before the batch sets it, so
   * «Скасувати імпорт» can put it back.
   */
  openingBalanceOf(
    householdId: string,
    accountId: string,
    currency: string,
  ): Promise<{ readonly kind: "read"; readonly amount: string | null } | { readonly kind: "not-found" }>;
  /**
   * IMP-16@main-flows FR 3: puts the opening balance back to `amount` (null — before there was none: zero) while it is still `expected` (else `changed`, left as it is). Idempotent:
   * the one live event is corrected keeping its date. `postings-pending`, `closed` and `not-found` as for
   * `setOpeningBalance`; an account taken away already is `closed` (the caller counts that as done).
   */
  restoreOpeningBalance(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    balance: { readonly amount: string | null; readonly currency: string; readonly expected?: string | null },
  ): Promise<{ readonly kind: "set" | "changed" | "postings-pending" | "not-found" | "closed" | "invalid" }>;
  /**
   * IMP-16@main-flows FR 3: takes an account made from a file away (closed, off the lists, free for a new import of the
   * same account). `removed` or `already` — gone; `kept` — it still holds money; `not-from-file` — a manual account;
   * `postings-pending` — try again. Idempotent.
   */
  removeImportedAccount(
    householdId: string,
    actorAccountId: string,
    accountId: string,
  ): Promise<{
    readonly kind: "removed" | "already" | "kept" | "not-found" | "not-from-file" | "postings-pending";
  }>;
  /**
   * IMP-16@main-flows FR 3 (owner, 2026-12-14, #1782): takes a currency (wallet) the import added to an existing account
   * away when it has no other records: no transaction that is not rolled back, no adjustment, a zero opening balance.
   * `removed` or `already` — gone; `kept` — it holds something (or is the main currency, or the account is closed);
   * `postings-pending` — try again. Idempotent; another space's account is `not-found`.
   */
  removeImportedWallet(
    householdId: string,
    actorAccountId: string,
    accountId: string,
    currency: string,
  ): Promise<{ readonly kind: "removed" | "already" | "kept" | "not-found" | "postings-pending" }>;
  /**
   * IMP-16@main-flows FR 3 (#1801): of `wallets` (account, currency), those `removeImportedWallet` keeps for the
   * accounts module's own reasons (the main currency, a closed account, an adjustment, a non-zero opening balance), as
   * `accountId/CURRENCY` keys (account id lower-case) — the dialog's read of the same checks. Read only; another space's
   * account is not in the set.
   */
  walletsKept(
    householdId: string,
    wallets: readonly { readonly accountId: string; readonly currency: string }[],
  ): Promise<ReadonlySet<string>>;
  /**
   * IMP-16@main-flows FR 3: the currencies an account of the space has wallets for now (the apply records which ones its
   * rows add); null — no such account in the space. Read only.
   */
  walletCurrencies(householdId: string, accountId: string): Promise<readonly string[] | null>;
  /** IMP-17@engine: the account's latest date in one currency, for a balance the import sets by itself. Read only. */
  statementState(householdId: string, accountId: string, currency: string): Promise<StatementState | null>;
}

/** `db` is the accounts module's own database; `services` the same as the routes'. */
export function createImportedAccountRollback(
  db: ModuleDatabase,
  services: AccountsServices,
): ImportedAccountRollback {
  return {
    async statementState(householdId, accountId, currency) {
      const deps = await withTodayOnce(services.deps, householdId);
      return db.inHousehold(householdId, (q) =>
        statementState(deps, accountsTx(q), householdId, accountId, currency),
      );
    },
    async openingBalanceOf(householdId, accountId, currency) {
      const deps = await withTodayOnce(services.deps, householdId);
      return db.inHousehold(householdId, (q) =>
        openingBalanceOf(deps, accountsTx(q), householdId, accountId, currency),
      );
    },
    async restoreOpeningBalance(householdId, actorAccountId, accountId, balance) {
      const deps = await withTodayOnce(services.deps, householdId);
      const settled = await settlePending(deps, householdId, accountId);
      if (settled.kind !== "settled") return { kind: "postings-pending" };
      const result = await db.inHousehold(householdId, (q) =>
        restoreOpeningBalance(
          deps,
          accountsTx(q),
          { householdId, accountId: actorAccountId },
          accountId,
          balance,
          settled,
        ),
      );
      if (result.kind === "set") {
        if (result.handOff) await handOffAfterCommit(deps, db, householdId, result.handOff);
        return { kind: "set" };
      }
      if (
        result.kind === "not-found" ||
        result.kind === "closed" ||
        result.kind === "postings-pending" ||
        result.kind === "changed"
      )
        return { kind: result.kind };
      return { kind: "invalid" };
    },
    async removeImportedAccount(householdId, actorAccountId, accountId) {
      const deps = await withTodayOnce(services.deps, householdId);
      const settled = await settlePending(deps, householdId, accountId);
      if (settled.kind !== "settled") return { kind: "postings-pending" };
      const result = await db.inHousehold(householdId, (q) =>
        removeImportedAccount(
          deps,
          accountsTx(q),
          { householdId, accountId: actorAccountId },
          accountId,
          settled,
        ),
      );
      if (result.kind === "removed") {
        await handOffAfterCommit(deps, db, householdId, result.handOff);
        return { kind: "removed" };
      }
      return { kind: result.kind };
    },
    async walletsKept(householdId, wallets) {
      if (wallets.length === 0) return new Set<string>();
      const deps = await withTodayOnce(services.deps, householdId);
      return db.inHousehold(householdId, (q) =>
        walletsKeptByAccounts(deps, accountsTx(q), householdId, wallets),
      );
    },
    async walletCurrencies(householdId, accountId) {
      const account = await createAccountDirectory(db).postingAccount(householdId, accountId);
      return account === null ? null : account.subaccounts.map((s) => s.currency);
    },
    async removeImportedWallet(householdId, actorAccountId, accountId, currency) {
      const deps = await withTodayOnce(services.deps, householdId);
      const settled = await settlePending(deps, householdId, accountId);
      if (settled.kind !== "settled") return { kind: "postings-pending" };
      const result = await db.inHousehold(householdId, (q) =>
        removeImportedWallet(
          deps,
          accountsTx(q),
          { householdId, accountId: actorAccountId },
          accountId,
          currency,
          settled,
        ),
      );
      if (result.kind === "removed") {
        await handOffAfterCommit(deps, db, householdId, result.handOff);
        return { kind: "removed" };
      }
      return { kind: result.kind };
    },
  };
}

// NFR-01@PoC FR 3: the sealed values of a space, for the data-key rotation (scripts/kms-rotate-data-keys.ts).
export { accountsResealPart } from "./adapters/db/reseal.ts";
