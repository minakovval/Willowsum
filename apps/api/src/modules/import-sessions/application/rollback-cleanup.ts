import type { ImportedAccountRollback } from "../../accounts/index.ts";
import type {
  ImportedCategoriesResult,
  ImportedCategory,
  ImportedCategoryRemoval,
} from "../../categories/index.ts";
import type { ImportedTransactions } from "../../transactions/index.ts";
import type { BalanceToSet } from "./opening-balances.ts";
import type { AddedWallet } from "./added-wallets.ts";
import type { CreatedAccount } from "./created-accounts.ts";
import type { CreatedCategory } from "./created-categories.ts";
import { BatchStateErrorFor } from "./batches.ts";

/**
 * IMP-16@main-flows FR 3 (G4), issue #1653 item 2: what «Скасувати імпорт» does besides the transactions (step B2 of
 * `rollbackBatch`, after module transactions has rolled them back and before the batch is «відкочено»).
 *
 * 1. The opening balance an account had before the batch set it goes back (an account the batch made: to nothing).
 * 2. An account the batch made goes away when nothing else lives on it: no transaction that is not the batch's (a
 *    transaction «змінена вручну» that is kept stays on it); otherwise it stays.
 * 2b. A currency (wallet) the batch added to an account that existed goes when it has no other records (owner,
 *    2026-12-14, #1782): no transaction that is not rolled back, no adjustment, a zero opening balance; otherwise it
 *    stays. A wallet that was there before the batch is never in the batch's record.
 * 3. A category the batch made goes when nothing holds it; a group it made goes when no category is left in it.
 *
 * Every step is idempotent and its counts are stable on a repeat (`removed` = made by the batch and gone, `kept` = still
 * there), so a request that crashed in it is finished by running it again — also by the daily recovery — and a repeated
 * cancel reports the same. Nothing is deleted without a trace: each module writes its own audit entry and the journal
 * of an account is kept (the account is closed and off the lists, never deleted).
 */

/** A balance the batch gave an account, as it was before (`before` null — none: zero). */
export interface OpeningBefore {
  readonly accountId: string;
  readonly currency: string;
  /** Decimal text in the journal's sign. */
  readonly before: string | null;
  /**
   * The live figure right after the batch set it (null — no live event); left out — not recorded. The cancel puts
   * `before` back only while the figure is still `after`: one the person or a later batch set since stays.
   */
  readonly after?: string | null;
}

/** The batch's record of the balances' earlier values (table `batch_opening_balances`). */
export interface OpeningBalancesTx {
  /** Writes what the apply is about to overwrite; a row already there stays (a retried apply). */
  recordOpeningsBefore(batchId: string, rows: readonly OpeningBefore[], at: Date): Promise<void>;
  /** Writes the figure the batch left (`after`); a row recorded already stays. */
  recordOpeningsAfter(
    batchId: string,
    rows: readonly { readonly accountId: string; readonly currency: string; readonly after: string | null }[],
    at: Date,
  ): Promise<void>;
  /** The figure the batch's step is about to set (issue #2687): it takes the place of the one recorded at the apply. */
  replaceOpeningAfter(
    batchId: string,
    row: { readonly accountId: string; readonly currency: string; readonly after: string | null },
    at: Date,
  ): Promise<void>;
  openingsBefore(batchId: string): Promise<readonly OpeningBefore[]>;
}

/** The other modules' steps, bound to the caller's space and to the person who cancels. */
export interface CleanupPorts {
  /** Module transactions' `accountsHolding`: of these accounts, the ones that hold a transaction still counted. */
  readonly accountsHolding: (accountIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Module accounts' `restoreOpeningBalance`. */
  readonly restoreOpening: (input: {
    readonly accountId: string;
    readonly currency: string;
    readonly amount: string | null;
    /** The figure the batch left: anything else now is the person's or a later batch's and stays (`changed`). */
    readonly expected?: string | null;
  }) => Promise<{
    readonly kind: "set" | "changed" | "postings-pending" | "not-found" | "closed" | "invalid";
  }>;
  /** Module accounts' `removeImportedAccount`. */
  readonly removeAccount: (accountId: string) => Promise<{
    readonly kind: "removed" | "already" | "kept" | "not-found" | "not-from-file" | "postings-pending";
  }>;
  /** Module accounts' `removeImportedWallet`. */
  readonly removeWallet: (
    accountId: string,
    currency: string,
  ) => Promise<{ readonly kind: "removed" | "already" | "kept" | "not-found" | "postings-pending" }>;
  /** Module categories' `ImportedCategoryRemoval.remove`. */
  readonly removeCategories: (items: readonly ImportedCategory[]) => Promise<ImportedCategoriesResult>;
}

/** The other modules' interfaces the cleanup is made of (wired in src/main.ts). */
export interface CleanupServices {
  readonly accounts: Pick<
    ImportedAccountRollback,
    "restoreOpeningBalance" | "removeImportedAccount" | "removeImportedWallet"
  >;
  readonly categories: Pick<ImportedCategoryRemoval, "remove">;
  readonly transactions: Pick<ImportedTransactions, "accountsHolding">;
}

/** The ports of one space; `actorId` is the person who cancels (their audit entries, their account locks). */
export function cleanupPortsFor(
  householdId: string,
  services: CleanupServices,
): (actorId: string) => CleanupPorts {
  return (actorId) => ({
    accountsHolding: (accountIds) =>
      accountIds.length === 0
        ? Promise.resolve(new Set<string>())
        : services.transactions.accountsHolding(householdId, accountIds, []),
    restoreOpening: ({ accountId, currency, amount, expected }) =>
      services.accounts.restoreOpeningBalance(householdId, actorId, accountId, {
        amount,
        currency,
        ...(expected !== undefined ? { expected } : {}),
      }),
    removeAccount: (accountId) => services.accounts.removeImportedAccount(householdId, actorId, accountId),
    removeWallet: (accountId, currency) =>
      services.accounts.removeImportedWallet(householdId, actorId, accountId, currency),
    removeCategories: (items) => services.categories.remove(householdId, actorId, items),
  });
}

/** What the batch made and gave, read from its records. */
export interface CleanupData {
  readonly accounts: readonly Pick<CreatedAccount, "accountId">[];
  /** The wallets the batch added to accounts that existed (empty — none recorded). */
  readonly wallets?: readonly AddedWallet[];
  /**
   * IMP-16 FR 7 (sec1792): accounts into which rows later batches skipped as duplicates of this batch are still to be
   * written after the cancel; such an account the batch made, and a wallet it added to one, stay (those rows need them).
   */
  readonly restoring?: readonly string[];
  readonly categories: readonly Pick<CreatedCategory, "categoryId" | "groupId" | "groupMade">[];
  readonly openings: readonly OpeningBefore[];
}

/** The accounts module has not taken the batch's postings yet: the request is retried (the batch stays «застосовано»). */
export class CleanupPending extends BatchStateErrorFor {
  constructor() {
    super("applied");
    this.name = "CleanupPending";
  }
}

/** Counts of the step, named like the rollback's own (lower-case camel names kept in `StoredRollback.counts`). */
export interface CleanupCounts {
  /** Balances the person or a later batch changed since the apply: left as they are. */
  readonly balancesKept?: number;
  readonly accountsRemoved?: number;
  readonly accountsKept?: number;
  readonly walletsRemoved?: number;
  readonly walletsKept?: number;
  readonly categoriesRemoved?: number;
  readonly categoriesKept?: number;
  readonly groupsRemoved?: number;
  readonly groupsKept?: number;
}

export async function cleanupImport(ports: CleanupPorts, data: CleanupData): Promise<CleanupCounts> {
  const made = new Set(data.accounts.map((a) => a.accountId.toLowerCase()));
  const holding = await ports.accountsHolding([...made]);
  // IMP-16 FR 7: rows a later batch skipped are still to be written into these accounts, so they stay open.
  const restoring = new Set((data.restoring ?? []).map((id) => id.toLowerCase()));
  const staying = new Set([...[...holding].map((id) => id.toLowerCase()), ...restoring]);

  // 1. The opening balances: of the space's accounts the batch only gave a figure to, and of the accounts that go —
  // only while the figure is still the one the batch left.
  let balancesKept = 0;
  for (const o of data.openings) {
    const id = o.accountId.toLowerCase();
    if (made.has(id) && staying.has(id)) continue;
    const out = await ports.restoreOpening({
      accountId: o.accountId,
      currency: o.currency,
      amount: o.before,
      ...(o.after !== undefined ? { expected: o.after } : {}),
    });
    if (out.kind === "postings-pending") throw new CleanupPending();
    if (out.kind === "changed") balancesKept += 1;
  }

  // 2. The accounts the batch made.
  let accountsRemoved = 0;
  let accountsKept = 0;
  for (const a of data.accounts) {
    if (staying.has(a.accountId.toLowerCase())) {
      accountsKept += 1;
      continue;
    }
    const out = await ports.removeAccount(a.accountId);
    if (out.kind === "postings-pending") throw new CleanupPending();
    if (out.kind === "removed" || out.kind === "already") accountsRemoved += 1;
    else if (out.kind === "kept") accountsKept += 1;
  }

  // 2b. The wallets the batch added to accounts that existed: the balance of each went back in step 1, the transactions
  // are rolled back; one with another record stays. A repeat reports the same (`already` counts as removed).
  let walletsRemoved = 0;
  let walletsKept = 0;
  for (const w of data.wallets ?? []) {
    if (made.has(w.accountId.toLowerCase())) continue;
    if (restoring.has(w.accountId.toLowerCase())) {
      walletsKept += 1;
      continue;
    }
    const out = await ports.removeWallet(w.accountId, w.currency);
    if (out.kind === "postings-pending") throw new CleanupPending();
    if (out.kind === "removed" || out.kind === "already") walletsRemoved += 1;
    else if (out.kind === "kept") walletsKept += 1;
  }

  // 3. The categories, then the groups.
  let categoriesRemoved = 0;
  let categoriesKept = 0;
  let groupsRemoved = 0;
  let groupsKept = 0;
  if (data.categories.length > 0) {
    const out = await ports.removeCategories(data.categories);
    for (const c of out.categories) {
      if (c.outcome === "kept") categoriesKept += 1;
      else categoriesRemoved += 1;
    }
    for (const g of out.groups) {
      if (g.outcome === "kept") groupsKept += 1;
      else groupsRemoved += 1;
    }
  }
  return {
    ...(balancesKept > 0 ? { balancesKept } : {}),
    ...(accountsRemoved > 0 ? { accountsRemoved } : {}),
    ...(accountsKept > 0 ? { accountsKept } : {}),
    ...(walletsRemoved > 0 ? { walletsRemoved } : {}),
    ...(walletsKept > 0 ? { walletsKept } : {}),
    ...(categoriesRemoved > 0 ? { categoriesRemoved } : {}),
    ...(categoriesKept > 0 ? { categoriesKept } : {}),
    ...(groupsRemoved > 0 ? { groupsRemoved } : {}),
    ...(groupsKept > 0 ? { groupsKept } : {}),
  };
}

/**
 * The apply's side (issue #1653 item 2): before the batch's balances are set, each account's figure now is recorded, so
 * the cancel can put it back. A figure that cannot be read or recorded is not set (counted as pending: the account shows
 * «Вказати залишок»), never set without its earlier value kept. Returns the balances that may be set.
 */
export async function recordOpeningsBefore(
  read: (
    accountId: string,
    currency: string,
  ) => Promise<{ readonly kind: "read"; readonly amount: string | null } | { readonly kind: "not-found" }>,
  save: (rows: readonly OpeningBefore[]) => Promise<void>,
  balances: readonly BalanceToSet[],
): Promise<{ readonly ready: readonly BalanceToSet[]; readonly skipped: number }> {
  const ready: BalanceToSet[] = [];
  let skipped = 0;
  for (const b of balances) {
    try {
      const was = await read(b.accountId, b.currency);
      // No such account or currency: the accounts module refuses the figure itself; nothing to put back.
      if (was.kind === "read")
        await save([{ accountId: b.accountId, currency: b.currency, before: was.amount }]);
      ready.push(b);
    } catch {
      skipped += 1;
    }
  }
  return { ready, skipped };
}

/** Why an account or a category stays (FR 3): `changed` — only transactions «змінені вручну», kept by the flag, hold it. */
export type StayReason = "changed" | "elsewhere" | "rule" | "recurring" | "budget" | "merged" | "system";

/** What the cancel's dialog says about one mode («Що зникне» / «Що лишиться», FR 6). */
export interface CleanupPlan {
  readonly accounts: { readonly remove: string[]; readonly keep: StayEntry[] };
  /** IMP-16@main-flows FR 3 (#1782): the wallets the import added to existing accounts. */
  readonly wallets: { readonly remove: WalletRef[]; readonly keep: WalletStay[] };
  readonly categories: { readonly remove: string[]; readonly keep: StayEntry[] };
  /** Groups the import made: those that go with their last category, and those that stay. */
  readonly groups: { readonly remove: string[]; readonly keep: string[] };
}

export interface WalletRef {
  readonly accountId: string;
  readonly currency: string;
}

export interface WalletStay extends WalletRef {
  readonly reasons: StayReason[];
}

export interface StayEntry {
  readonly id: string;
  readonly reasons: StayReason[];
}

/** The other modules' read-only steps for the dialog. */
export interface CleanupPreviewPorts {
  readonly accountsHolding: (
    accountIds: readonly string[],
    ignoring: readonly string[],
  ) => Promise<ReadonlySet<string>>;
  /** Module transactions' `walletsHolding`: the wallets (`accountId/CURRENCY` keys) that hold a transaction not ignored. */
  readonly walletsHolding: (
    wallets: readonly WalletRef[],
    ignoring: readonly string[],
  ) => Promise<ReadonlySet<string>>;
  /**
   * Module accounts' `walletsKept` (#1801): the wallets (`accountId/CURRENCY` keys) the cancel's step keeps for the
   * accounts module's own reasons — the same checks as the step. Absent — none.
   */
  readonly walletsKeptByAccounts?: (wallets: readonly WalletRef[]) => Promise<ReadonlySet<string>>;
  readonly planCategories: (
    items: readonly ImportedCategory[],
    ignoring: ReadonlySet<string>,
  ) => Promise<ImportedCategoriesResult>;
}

/**
 * IMP-16@main-flows FR 3, FR 6, AC3, AC4: what the cancel would remove and what stays with the reason, for both modes
 * («Залишити змінені вручну» on = `keepChanged`, off = `all`). `rolling` — the transactions the rollback takes in each
 * mode (module transactions' preview), which do not count as «used elsewhere». Read only; the cancel itself checks again
 * after the transactions are rolled back.
 */
export async function previewCleanup(
  ports: CleanupPreviewPorts,
  data: Pick<CleanupData, "accounts" | "categories" | "restoring"> & {
    readonly wallets?: readonly WalletRef[];
  },
  rolling: { readonly keepChanged: readonly string[]; readonly all: readonly string[] },
): Promise<{ readonly keepChanged: CleanupPlan; readonly all: CleanupPlan }> {
  const ids = data.accounts.map((a) => a.accountId);
  const heldAll = ids.length > 0 ? await ports.accountsHolding(ids, rolling.all) : new Set<string>();
  const heldKeep = ids.length > 0 ? await ports.accountsHolding(ids, rolling.keepChanged) : new Set<string>();
  const wallets = data.wallets ?? [];
  const walletsAll = wallets.length ? await ports.walletsHolding(wallets, rolling.all) : new Set<string>();
  const walletsKeep = wallets.length
    ? await ports.walletsHolding(wallets, rolling.keepChanged)
    : new Set<string>();
  const restoring = new Set((data.restoring ?? []).map((id) => id.toLowerCase()));
  const walletKey = (w: WalletRef) => `${w.accountId.toLowerCase()}/${w.currency}`;
  // #1801: what the accounts module keeps itself (an adjustment, a non-zero opening balance, the main currency) holds
  // the wallet in both modes, as in the step.
  const own =
    wallets.length && ports.walletsKeptByAccounts
      ? await ports.walletsKeptByAccounts(wallets)
      : new Set<string>();
  // IMP-16 FR 7 (sec1792): a later batch's skipped rows are written into the account after the cancel.
  const stays = (held: ReadonlySet<string>, w: WalletRef) =>
    held.has(walletKey(w)) || own.has(walletKey(w)) || restoring.has(w.accountId.toLowerCase());
  const walletsPlan = (held: ReadonlySet<string>, reason: (w: WalletRef) => StayReason) => ({
    remove: wallets.filter((w) => !stays(held, w)),
    keep: wallets
      .filter((w) => stays(held, w))
      .map((w) => ({
        ...w,
        reasons: [
          restoring.has(w.accountId.toLowerCase()) || own.has(walletKey(w)) ? "elsewhere" : reason(w),
        ],
      })),
  });
  const lower = (s: ReadonlySet<string>) => new Set([...s].map((x) => x.toLowerCase()));
  const all = lower(heldAll);
  const keep = lower(heldKeep);
  const categoriesAll = data.categories.length
    ? await ports.planCategories(data.categories, new Set(rolling.all))
    : { categories: [], groups: [] };
  const categoriesKeep = data.categories.length
    ? await ports.planCategories(data.categories, new Set(rolling.keepChanged))
    : { categories: [], groups: [] };
  const goesWithAll = new Set(
    categoriesAll.categories.filter((c) => c.outcome !== "kept").map((c) => c.categoryId.toLowerCase()),
  );

  const accountsPlan = (held: ReadonlySet<string>, reason: (id: string) => StayReason) => ({
    remove: ids.filter((id) => !held.has(id.toLowerCase()) && !restoring.has(id.toLowerCase())),
    keep: ids
      .filter((id) => held.has(id.toLowerCase()) || restoring.has(id.toLowerCase()))
      .map((id) => ({ id, reasons: [restoring.has(id.toLowerCase()) ? "elsewhere" : reason(id)] })),
  });
  const categoriesPlan = (out: ImportedCategoriesResult, keepChanged: boolean) => ({
    remove: out.categories.filter((c) => c.outcome !== "kept").map((c) => c.categoryId),
    keep: out.categories.flatMap((c): StayEntry[] =>
      c.outcome !== "kept"
        ? []
        : [
            {
              id: c.categoryId,
              reasons: c.reasons.map((r): StayReason =>
                r === "transactions"
                  ? keepChanged && goesWithAll.has(c.categoryId.toLowerCase())
                    ? "changed"
                    : "elsewhere"
                  : r,
              ),
            },
          ],
    ),
  });
  const groupsPlan = (out: ImportedCategoriesResult) => ({
    remove: out.groups.filter((g) => g.outcome !== "kept").map((g) => g.groupId),
    keep: out.groups.filter((g) => g.outcome === "kept").map((g) => g.groupId),
  });
  return {
    keepChanged: {
      accounts: accountsPlan(keep, (id) => (all.has(id.toLowerCase()) ? "elsewhere" : "changed")),
      wallets: walletsPlan(walletsKeep, (w) => (walletsAll.has(walletKey(w)) ? "elsewhere" : "changed")),
      categories: categoriesPlan(categoriesKeep, true),
      groups: groupsPlan(categoriesKeep),
    },
    all: {
      accounts: accountsPlan(all, () => "elsewhere"),
      wallets: walletsPlan(walletsAll, () => "elsewhere"),
      categories: categoriesPlan(categoriesAll, false),
      groups: groupsPlan(categoriesAll),
    },
  };
}
