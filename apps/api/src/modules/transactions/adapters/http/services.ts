import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import type { ListTotals } from "../../../../platform/lists/list-total.ts";
import type { AccountDirectory } from "../../../accounts/index.ts";
import type { CategoryDirectory, CategoryRef } from "../../../categories/index.ts";
import type { AuditLog } from "../../../audit/index.ts";
import { REPORTING_CURRENCY } from "../../../fx-rates/index.ts";
import { defaultZoneTodays, type SpaceTodays } from "../../../household/index.ts";
import type {
  DuplicateCheck,
  EnteredElsewhere,
  FeeCategoryCheck,
  FeeCategoryHold,
  SplitDeps,
  TransactionAudit,
  TransactionsDeps,
  TransferDeps,
} from "../../application/index.ts";

/** The release flag of «Очікує» and hiding (FIN-03 b, wave 2 row 16a); the routes of hiding are behind it too. */
export const STATES_FLAG = "transactions.states";
/** BUD-06@PoC FR 8: «Одноразова витрата» (adapters/http/routes.ts `ONE_OFF`). */
const ONE_OFF_FLAG = "transactions.one-off";
/** The release flag and feature key of transfers between own accounts (FIN-03 b, wave 2 row 16b). */
export const TRANSFERS_FLAG = "transactions.transfers";
/** The release flag and feature key of «Об'єднати», «Роз'єднати» and «Не дубль» (FIN-03 b, wave 2 row 16c). */
export const DUPLICATES_FLAG = "transactions.duplicates";

/** The release flag and feature key of «До розбору» (BUD-12 a, wave 2 row 24); requires `transactions.manual`. */
export const REVIEW_FLAG = "transactions.review";

/** The release flag and feature key of «Історія змін» (FIN-03 FR 27, #439); requires `transactions.manual`. */
export const HISTORY_FLAG = "transactions.history";

/**
 * BUD-06@PoC FR 9: module goals' `GoalSpends` (by shape: no import of that module) — which of the transactions are
 * written off from a savings goal («Витратити з цілі», BUD-05@PoC FR 8), for the mark «з цілі». Read only.
 */
export interface GoalSpendMarks {
  spent(householdId: string, transactionIds: readonly string[]): Promise<ReadonlyMap<string, unknown>>;
}

/** The categories of transactions (categorization's `TransactionCategories`, by shape: no import of that module). */
export interface ReviewCategories {
  categoriesOf(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/**
 * FIN-03@PoC FR 22 «Категорії» (BUD-01@PoC AC 20, BUD-02@PoC AC 19 «Показати транзакції»): module categorization's
 * index of the transactions' own categories (wired in src/main.ts). `withCategories` gives the ids of the space's
 * transactions whose own category is one of `categoryIds` — the exact categories, no others — at most `limit` ids
 * (more rows than that: `limit` of them, so the caller sees the bound was reached). A row of a deleted or split
 * transaction may be among them: the list's query decides what it shows.
 */
export interface CategoryTransactions {
  withCategories(
    householdId: string,
    categoryIds: readonly string[],
    limit: number,
  ): Promise<readonly string[]>;
  /**
   * BUD-12@main-flows AC 1 (`category.eq:none`): the ids of the space's transactions that have an own category, whatever
   * it is — the list takes the unsplit ones that are not among them. At most `limit` ids, as `withCategories`.
   */
  withAnyCategory(householdId: string, limit: number): Promise<readonly string[]>;
}

/** Module transfer-matching's `CardPaymentTransfers` by shape (BUD-01 FR 7): how many pairs it marked. */
export interface CardPayments {
  markFor(
    householdId: string,
    actorAccountId: string,
    fresh: { readonly transactionIds: readonly string[] },
  ): Promise<number>;
}

/** Module merchants' `MerchantNames` (by shape): the merchant a stored merchant key shows, for the list's first column. */
export interface ListMerchantNames {
  namesByKeys(
    householdId: string,
    keys: readonly string[],
  ): Promise<ReadonlyMap<string, { readonly id: string; readonly name: string }>>;
}

/** Module accounts' `AccountNames` (by shape): the names of the space's accounts, for the pair account of a transfer. */
export interface ListAccountNames {
  names(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** The space's category tree (categories' directory), as the totals of the list read it: `flowOf` of the kernel. */
export type FlowCategories = Pick<CategoryDirectory, "categories">;

const BRAND = Symbol("willowsum-transactions-services");

/**
 * What the API process wires for the transactions routes (src/api.ts → `ctx.services`): the accounts module's
 * directory, the journal (ledger), the totals of the list at the official dated rates (DAT-01, fx-rates), the audit
 * log and the clock. Every port takes the caller's space from `ctx.principal`.
 */
export interface TransactionsServices {
  readonly [BRAND]: true;
  readonly deps: TransactionsDeps;
  /** Epoch ms of the services' clock: the window of «Відмінити» after «Видалити» (DS-03@PoC AC10). */
  readonly now: () => number;
  /** «Розділити» (BUD-13 FR 6–8): the same ports and the space's category tree; null when it is not wired. */
  readonly splits: SplitDeps | null;
  /** Transfers (FIN-03 FR 7, FR 27): the same ports and the official rates; null when the rates are not wired. */
  readonly transfers: TransferDeps | null;
  /** IMP-03 FR 21: whether a category may take a pair's fee (the categories directory); null when it is not wired. */
  readonly feeCategory: FeeCategoryCheck | null;
  readonly totals: ListTotals;
  /**
   * BUD-12 FR 7: module categorization's category of each transaction (wired in src/main.ts), so «Підтвердити» on a
   * card whose category was changed in another window is refused; null when it is not wired.
   */
  readonly categoryOf: ReviewCategories | null;
  /** FIN-03 FR 22 «Категорії»: the transactions of a category (module categorization); null when it is not wired. */
  readonly categoryTransactions: CategoryTransactions | null;
  /** FIN-03 FR 13: the category tree by which the totals count a transaction (`flowOf`); null when it is not wired. */
  readonly flowCategories: FlowCategories | null;
  /**
   * BUD-01@PoC FR 7, AC4 (#722 D): module transfer-matching's `CardPaymentTransfers` (by shape: no import of that
   * module), run after «Нова транзакція» — a payment to a credit card from an own account becomes a transfer at once;
   * null when it is not wired.
   */
  readonly cardPayments: CardPayments | null;
  /** BUD-06@PoC FR 9: the ids among `ids` written off from a goal; none when goals are not wired. */
  readonly spentFromGoal: (householdId: string, ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /** The profile currency of the totals (EUR for every space in this release, ACC-06). */
  readonly reportingCurrency: string;
  /** «Історія змін» (FIN-03 FR 27): the audit log's entries of one entity; null when the log given cannot read. */
  readonly history: Pick<AuditLog, "entriesFor"> | null;
  /**
   * BUD-06@PoC FR 8 (#685): whether «Одноразова витрата» (`transactions.one-off`) is on for the space; off — every
   * transaction shows `oneOff: false`, as the budget's and the goals' reads see it. Without the flag runtime — on.
   */
  readonly oneOffEnabled: (householdId: string) => Promise<boolean>;
  /** FIN-03 FR 13: merchants' names of the list's rows; null when not wired (every row then has no merchant name). */
  readonly merchantNames: ListMerchantNames | null;
  /** FIN-03 FR 13: accounts' names of the pair accounts; null when not wired (no row then shows a pair account). */
  readonly accountNames: ListAccountNames | null;
}

export function createTransactionsServices(options: {
  readonly accounts: AccountDirectory;
  readonly ledger: TransactionsDeps["ledger"];
  /** `createListTotals` of platform/lists with fx-rates' `officialDatedRates`, on the same clock. */
  readonly totals: ListTotals;
  /** The audit log; with `entriesFor` (the API process's) it is also the source of «Історія змін» (FIN-03 FR 27). */
  readonly audit: Pick<AuditLog, "record"> & Partial<Pick<AuditLog, "entriesFor">>;
  readonly clock: { now(): number };
  readonly newId: () => string;
  /** The categories module's directory, for the categories of split parts; without it «Розділити» answers 500. */
  readonly categories?: Pick<CategoryDirectory, "category"> &
    Partial<Pick<CategoryDirectory, "holding" | "categories">>;
  /** The flag runtime (feature-flags), for `transactions.states` on the create and edit form; without it — off. */
  readonly flags?: { isEnabled(householdId: string, flag: string): Promise<boolean> };
  /** fx-rates' `rates`, for the rate a transfer in two currencies keeps (FR 8); without it transfers answer 500. */
  readonly rates?: TransferDeps["rates"];
  /** IMP-03 FR 12: module transfer-matching's refund-pair lookup — a side of a confirmed refund pair is no transfer leg. */
  readonly inRefundPair?: TransferDeps["inRefundPair"];
  /**
   * Module duplicate-matching's check whether a transaction is a «Можливий дубль» (FR 18: only duplicates are hidden);
   * without it «Приховати транзакцію» answers 500.
   */
  readonly duplicates?: DuplicateCheck;
  /** IMP-01@engine FR 3: the import's port of the same name, for «Роз'єднати»; without it — off. */
  readonly pendingOutsideBalance?: (householdId: string) => Promise<boolean>;
  /** FIN-03 FR 24: a person's entries on a transaction kept by other modules (src/wiring.ts `personEntriesElsewhere`). */
  readonly enteredElsewhere?: EnteredElsewhere;
  /** BUD-12 FR 7: the category each transaction has (module categorization), for the card's version check. */
  readonly categoryOf?: ReviewCategories;
  /** FIN-03 FR 22: the transactions of a category (module categorization); without it the filter answers 500. */
  readonly categoryTransactions?: CategoryTransactions;
  /** BUD-01 FR 7: module transfer-matching's card payments, run after «Нова транзакція»; without it — none. */
  readonly cardPayments?: CardPayments;
  /** BUD-06@PoC FR 9: module goals' spends, for the mark «з цілі»; without it no transaction carries the mark. */
  readonly goalSpends?: GoalSpendMarks;
  /**
   * `today(space)` (module household, ARC-03@PoC FR 7, П-27; FIN-03@PoC FR 29, AC29): «сьогодні» in the space's own time zone. src/main.ts
   * always wires `createSpaceTodays`; without it (module tests) — household's `defaultZoneTodays`, never a zone of
   * this module's own.
   */
  readonly spaceToday?: SpaceTodays;
  /** FIN-03 FR 13: module merchants' names of stored merchant keys; without it the list's rows have no merchant name. */
  readonly merchantNames?: ListMerchantNames;
  /** FIN-03 FR 13: module accounts' names; without it no row shows a pair account. */
  readonly accountNames?: ListAccountNames;
}): TransactionsServices {
  const spaceToday = options.spaceToday ?? defaultZoneTodays(() => options.clock.now());
  const deps: TransactionsDeps = {
    accounts: options.accounts,
    ledger: options.ledger,
    audit: transactionAudit(options.audit),
    newId: options.newId,
    // «Сьогодні» of the form (FR 29, AC29): the space's own, П-27.
    today: (householdId) => spaceToday.today(householdId),
    statesEnabled: (householdId) =>
      options.flags ? options.flags.isEnabled(householdId, STATES_FLAG) : Promise.resolve(false),
    duplicates: options.duplicates ?? null,
    ...(options.pendingOutsideBalance ? { pendingOutsideBalance: options.pendingOutsideBalance } : {}),
    ...(options.enteredElsewhere ? { enteredElsewhere: options.enteredElsewhere } : {}),
  };
  const tree = options.categories?.categories?.bind(options.categories);
  return {
    [BRAND]: true,
    deps,
    now: () => options.clock.now(),
    splits: options.categories ? { ...deps, categories: options.categories } : null,
    transfers: options.rates
      ? {
          ...deps,
          rates: options.rates,
          ...(options.inRefundPair ? { inRefundPair: options.inRefundPair } : {}),
        }
      : null,
    feeCategory: options.categories ? feeCategoryCheck(options.categories) : null,
    totals: options.totals,
    categoryOf: options.categoryOf ?? null,
    categoryTransactions: options.categoryTransactions ?? null,
    flowCategories: tree ? { categories: tree } : null,
    cardPayments: options.cardPayments ?? null,
    spentFromGoal: async (householdId, ids) =>
      options.goalSpends && ids.length > 0
        ? new Set((await options.goalSpends.spent(householdId, ids)).keys())
        : new Set<string>(),
    reportingCurrency: REPORTING_CURRENCY,
    history: options.audit.entriesFor ? { entriesFor: options.audit.entriesFor.bind(options.audit) } : null,
    oneOffEnabled: (householdId) =>
      options.flags ? options.flags.isEnabled(householdId, ONE_OFF_FLAG) : Promise.resolve(true),
    merchantNames: options.merchantNames ?? null,
    accountNames: options.accountNames ?? null,
  };
}

/** The services of a transactions route; without them (never in the API process) the route answers 500. */
export function transactionsServices(ctx: ProtectedContext): TransactionsServices {
  const services = ctx.services as Partial<TransactionsServices> | undefined;
  if (!services || services[BRAND] !== true) throw new ApiProblem("INTERNAL");
  return services as TransactionsServices;
}

/**
 * BUD-12 (#3025): whether the space's log has the system taking the transaction's review state `queued` away — what
 * only the release from «До розбору» does.
 */
export async function releaseAudited(
  audit: Pick<AuditLog, "entriesFor">,
  householdId: string,
  transactionId: string,
): Promise<boolean> {
  const entries = await audit.entriesFor(householdId, {
    type: "transactions.transaction",
    id: transactionId,
  });
  return entries.some(
    (e) =>
      e.actorKind === "system" &&
      e.changes.some((c) => c.field === "review" && c.before === "queued" && c.after === null),
  );
}

/**
 * The transaction's entries in the space's own log (FIN-03 FR 20, П-10), written by the hand-off (ARC-04) with its key:
 * the values come from the hand-off with the counterparty and the description masked already (application/hand-off.ts
 * `transactionAuditValues`); the log masks them again (`sensitive`). Also the worker's (src/wiring.ts).
 */
export function transactionAudit(audit: Pick<AuditLog, "record">): TransactionAudit {
  return {
    async changed(householdId, actorAccountId, transactionId, action, values, key) {
      await audit.record(householdId, {
        actor: actorAccountId === null ? { kind: "system" } : { kind: "user", id: actorAccountId },
        channel: actorAccountId === null ? "system" : "web",
        entity: { type: "transactions.transaction", id: transactionId },
        // The log knows create, update and delete: a split, hiding and showing are updates of the transaction, told
        // apart by their fields (`split.*`, `hidden`) and the key (`transactions.split:…`, `transactions.hide:…`).
        action: action === "create" || action === "delete" ? action : "update",
        changes: values.map((v) => ({
          field: v.field,
          before: v.before,
          after: v.after,
          sensitive: v.sensitive,
        })),
        key,
      });
    },
    async tagChanged(householdId, entry) {
      await audit.record(householdId, {
        actor: { kind: "user", id: entry.actorAccountId },
        channel: "web",
        entity: { type: "transactions.tag", id: entry.tagId },
        action: entry.action,
        changes: entry.changes.map((c) => ({ ...c })),
        key: entry.key,
      });
    },
  };
}

/**
 * IMP-03@PoC FR 21: a category that may take a pair's fee or currency difference — of the space (another space's and an
 * unknown one read null), not merged away, not a service one («Переказ», «Коригування»); hidden is allowed.
 */
export function feeCategoryCheck(
  categories: Pick<CategoryDirectory, "category"> & Partial<Pick<CategoryDirectory, "holding">>,
): FeeCategoryCheck {
  const allowed = (category: CategoryRef | null) =>
    category !== null && category.state !== "retired" && category.kind !== "service";
  const check = async (householdId: string, categoryId: string) =>
    allowed(await categories.category(householdId, categoryId));
  const holding = categories.holding?.bind(categories);
  if (!holding) return check;
  const hold: FeeCategoryHold = (householdId, categoryId, run) =>
    holding(householdId, categoryId, async (category) =>
      allowed(category) ? { kind: "held" as const, value: await run() } : { kind: "missing" as const },
    );
  return Object.assign(check, { hold });
}
