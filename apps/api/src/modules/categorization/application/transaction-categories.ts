import {
  carriedBack,
  carryTakes,
  categoryAllowed,
  staleMergeEvent,
  refusal,
  UNCATEGORIZED,
  type CategorizableFacts,
  type CategorizableIssue,
  type CategoryFacts,
  type CarryRecord,
  type CategorySource,
  type TransactionCategory,
} from "../domain/index.ts";
import type { CategoryHandOff } from "./hand-off.ts";

/**
 * The category of a transaction (BUD-01@PoC FR 1, FR 4, FR 5, FR 8, FR 9, FR 12; AC8; wave 2 row 20). The transaction
 * itself belongs to module transactions; this module keeps only its category and the category's source, by the
 * transaction's opaque id. A change by the user is «вручну» (FR 4) and changes only that transaction (AC8).
 */

/** A row of `transaction_categories`; a transaction without one is «Без категорії» at version 0. */
export interface StoredTransactionCategory extends TransactionCategory {
  readonly transactionId: string;
  readonly version: number;
  /** BUD-14 FR 13: the rule that set the category (the source «rule»); null otherwise. */
  readonly ruleId: string | null;
  /** BUD-14 FR 8, AC3: the rule that set the tags («Застосовано правила: №…»); null — none. */
  readonly tagRuleId?: string | null;
}

/** A category as written: with the source «rule», the rule that set it (BUD-14 FR 13). */
export type NextCategory = TransactionCategory & { readonly ruleId?: string | null };

/** The transactions of the space as this module reads them (module transactions' `TransactionLookup`). */
export interface TransactionFactsPort {
  facts(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, CategorizableFacts>>;
}

/**
 * Decision 9 of #674: the transactions read for a change of their category, held (FOR SHARE in module transactions)
 * while `run` writes it, so the rollback of their import batch cannot interleave with the change (module transactions'
 * `TransactionLookup.holding`).
 */
export interface TransactionHoldPort extends TransactionFactsPort {
  holding<T>(
    householdId: string,
    ids: readonly string[],
    run: (facts: ReadonlyMap<string, CategorizableFacts>) => Promise<T>,
  ): Promise<T>;
}

/** The space's category tree (module categories' `CategoryDirectory`, FR 9). */
export interface CategoryFactsPort {
  category(householdId: string, categoryId: string): Promise<CategoryFacts | null>;
}

/** The categorization schema in one transaction of the module, bound to one space (adapters/db/store.ts). */
export interface CategorizationTx {
  /** The row of the transaction, locked for this transaction; null — none yet. */
  lock(householdId: string, transactionId: string): Promise<StoredTransactionCategory | null>;
  read(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, StoredTransactionCategory>>;
  /** A new row at version 1; false if another writer inserted it first. */
  insert(householdId: string, transactionId: string, next: NextCategory): Promise<boolean>;
  /** The locked row's next version. */
  update(householdId: string, transactionId: string, next: NextCategory, version: number): Promise<void>;
  /**
   * BUD-01 FR 4, AC10 «як раніше»: the categories set by hand (`manual`, a category present) among the transactions
   * `ids`, the latest change first: transaction id, category id and the time the category was set (epoch ms; for a
   * category «з файлу» the time its import was applied). BUD-01@main-flows AC4: rows set at the same instant (one
   * import) come in no meaningful order here — the caller breaks the tie by the transaction's date.
   */
  manualAmong(
    householdId: string,
    ids: readonly string[],
  ): Promise<
    readonly { readonly transactionId: string; readonly categoryId: string; readonly setAt: number }[]
  >;
  /** The rows that have any of `categoryIds`: transaction id → category id. */
  withCategories(householdId: string, categoryIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * BUD-02@PoC FR 23: up to `limit` transaction ids of the rows with `categoryId`, after `after` in id order (keyset
   * paging on the index of the category).
   */
  transactionsOf(
    householdId: string,
    categoryId: string,
    after: string | null,
    limit: number,
  ): Promise<readonly string[]>;
  /** FR 8: every row of `sourceId` takes `targetId`; returns how many. */
  move(householdId: string, sourceId: string, targetId: string): Promise<number>;
  enqueueHandOff(householdId: string, handOff: CategoryHandOff): Promise<void>;
  /** BUD-14 FR 8: the rule that set the transaction's tags (a row is made if none), without a new version. */
  setTagRule(householdId: string, transactionId: string, ruleId: string | null): Promise<void>;
  /**
   * FIN-03 FR 11, edge case 4: what is remembered of the pair (the bank's transaction, the manual one merged into it),
   * locked for this transaction (a pair seen for the first time too); null — nothing applied yet.
   */
  lockCarry(householdId: string, transactionId: string, duplicateId: string): Promise<CarryRecord | null>;
  /** The pair's record, written (made if none). */
  saveCarry(
    householdId: string,
    transactionId: string,
    duplicateId: string,
    record: CarryRecord,
  ): Promise<void>;
}

export type WriteOutcome =
  | {
      readonly kind: "changed";
      readonly row: StoredTransactionCategory;
      readonly before: TransactionCategory;
    }
  | { readonly kind: "unchanged"; readonly row: StoredTransactionCategory }
  | { readonly kind: "conflict" };

const same = (a: TransactionCategory, b: TransactionCategory) =>
  a.categoryId === b.categoryId && a.source === b.source;

/**
 * Writes `next` as the transaction's category under the row's lock. With `expectedVersion` (a bulk action, DAT-03
 * FR 5) only if the row is still at that version (0 — no row); otherwise a `conflict`.
 */
export async function writeCategory(
  tx: CategorizationTx,
  householdId: string,
  transactionId: string,
  next: NextCategory,
  expectedVersion?: number,
): Promise<WriteOutcome> {
  const current = await tx.lock(householdId, transactionId);
  const version = current?.version ?? 0;
  if (expectedVersion !== undefined && expectedVersion !== version) return { kind: "conflict" };
  const before: TransactionCategory = current ?? UNCATEGORIZED;
  const unchangedRow = current ?? { transactionId, ...UNCATEGORIZED, version: 0, ruleId: null };
  if (same(before, next)) return { kind: "unchanged", row: unchangedRow };
  if (current === null) {
    if (!(await tx.insert(householdId, transactionId, next))) return { kind: "conflict" };
  } else await tx.update(householdId, transactionId, next, version + 1);
  const row = {
    transactionId,
    categoryId: next.categoryId,
    source: next.source,
    version: version + 1,
    ruleId: next.ruleId ?? null,
  };
  return { kind: "changed", row, before };
}

export type SetResult =
  | { readonly kind: "ok"; readonly row: StoredTransactionCategory; readonly handOff: CategoryHandOff | null }
  | { readonly kind: "not-found" }
  | { readonly kind: "refused"; readonly issue: CategorizableIssue }
  | { readonly kind: "invalid"; readonly field: "categoryId"; readonly issue: "not_found" }
  | { readonly kind: "conflict" };

export interface SetDeps {
  readonly transactions: TransactionHoldPort;
  readonly categories: CategoryFactsPort;
}

/**
 * The checks of a user's change that read other modules — before the categorization transaction (ARC-04). `facts` — the
 * transaction's facts as `TransactionHoldPort.holding` read them (undefined: missing or rolled back), so the change is
 * written while they hold (decision 9 of #674).
 */
export async function checkChange(
  deps: Pick<SetDeps, "categories">,
  householdId: string,
  facts: CategorizableFacts | undefined,
  categoryId: string | null,
): Promise<Exclude<SetResult, { kind: "ok" } | { kind: "conflict" }> | null> {
  if (!facts) return { kind: "not-found" };
  const issue = refusal(facts);
  if (issue !== null) return { kind: "refused", issue };
  if (categoryId !== null && !categoryAllowed(await deps.categories.category(householdId, categoryId)))
    return { kind: "invalid", field: "categoryId", issue: "not_found" };
  return null;
}

/**
 * FR 5, AC8: the user's change of one transaction's category in «Деталі транзакції» — «вручну»; null — «Без категорії»
 * (the source «немає»). Only this transaction changes. Writes the row and its hand-off (the audit entry, ADR-0015) in
 * the caller's categorization transaction; `checkChange` ran before it.
 */
export async function setCategory(
  tx: CategorizationTx,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly transactionId: string;
    readonly categoryId: string | null;
  },
): Promise<SetResult> {
  const next: TransactionCategory =
    input.categoryId === null ? UNCATEGORIZED : { categoryId: input.categoryId, source: "manual" };
  const outcome = await writeCategory(tx, input.householdId, input.transactionId, next);
  if (outcome.kind === "conflict") return outcome;
  if (outcome.kind === "unchanged") return { kind: "ok", row: outcome.row, handOff: null };
  const handOff: CategoryHandOff = {
    transactionId: input.transactionId,
    actorAccountId: input.actorAccountId,
    version: outcome.row.version,
    before: { categoryId: outcome.before.categoryId, source: outcome.before.source },
    after: { categoryId: next.categoryId, source: next.source },
  };
  await tx.enqueueHandOff(input.householdId, handOff);
  return { kind: "ok", row: outcome.row, handOff };
}

/** The category of a transaction as shown: «Без категорії» without a row. */
export async function categoryOf(
  tx: CategorizationTx,
  householdId: string,
  transactionId: string,
): Promise<StoredTransactionCategory> {
  return (
    (await tx.read(householdId, [transactionId])).get(transactionId) ?? {
      transactionId,
      ...UNCATEGORIZED,
      version: 0,
      ruleId: null,
    }
  );
}

/**
 * FR 8 («Категорію об'єднано»): the transactions of the merged category take the target, keeping their source. Run by
 * the job of the event; running it again moves nothing more. The target is where the source points now: a later merge
 * of the target re-points the source (module categories), and this job may run after that merge's own job (a retry,
 * a dead job put back by the daily recovery), which then moved nothing of the source.
 */
export async function applyMerge(
  tx: CategorizationTx,
  categories: CategoryFactsPort,
  householdId: string,
  event: { readonly sourceId: string; readonly targetId: string },
  rules?: { moveRules(householdId: string, sourceId: string, targetId: string): Promise<number> },
): Promise<number> {
  const source = await categories.category(householdId, event.sourceId);
  const target = source?.mergedInto ?? event.targetId;
  // BUD-14 FR 10: the rules of the merged category are rewritten to the target too
  // (`moveRulesToCategory`: under the rules lock, with an audit entry per rule).
  await rules?.moveRules(householdId, event.sourceId, target);
  return tx.move(householdId, event.sourceId, target);
}

/**
 * IMP-04@PoC FR 5 (#658, «Злиття» on apply), FIN-03@PoC FR 11 («Об'єднати»): a manual transaction merged into the bank's
 * row gives it its category. The user's category («вручну») wins over what a rule or the bank set; otherwise the
 * stronger source stays (as `proposalApplies`; domain carryTakes). The manual one's row stays as it is, for
 * «Роз'єднати». What the bank's row had before is remembered for «Роз'єднати» (`carried_categories`). Run right after
 * the apply and again by the job of `transactions.import-merged`: an event at a version applied already
 * (`mergeVersion`, domain staleMergeEvent) — the second run, or a merge since unmerged — changes nothing.
 */
export async function carryImportMerged(
  tx: CategorizationTx,
  householdId: string,
  merge: {
    readonly transactionId: string;
    readonly duplicateId: string;
    readonly actorAccountId: string;
    readonly mergeVersion?: number | undefined;
    readonly supersededId?: string | undefined;
  },
): Promise<CategoryHandOff | null> {
  const mergeVersion = merge.mergeVersion ?? 0;
  // The pair's record first, then the bank's row: the same order as the unmerge's, so the two never deadlock. The pair's
  // lock keeps a merge's and an unmerge's job from passing each other, and the bank's row is read only under it (a row
  // the other one inserted is seen once it has committed).
  // FIN-03@accounts FR 44: the pair moved on to the bank's completed row — what the earlier row has is what goes on.
  const earlier = merge.supersededId
    ? await tx.lockCarry(householdId, merge.supersededId, merge.duplicateId)
    : null;
  const before = merge.supersededId ? await tx.lock(householdId, merge.supersededId) : null;
  const record = await tx.lockCarry(householdId, merge.transactionId, merge.duplicateId);
  const kept = await tx.lock(householdId, merge.transactionId);
  if (staleMergeEvent(record, mergeVersion)) return null;
  const from =
    before ?? (await tx.read(householdId, [merge.duplicateId])).get(merge.duplicateId) ?? undefined;
  const takes = from !== undefined && carryTakes(from, kept, record);
  const outcome = takes
    ? await writeCategory(tx, householdId, merge.transactionId, {
        categoryId: from.categoryId,
        source: from.source,
        ruleId: from.ruleId,
      })
    : null;
  // Another writer inserted the bank's row first: the job runs again and then sees it (nothing is remembered yet).
  if (outcome?.kind === "conflict") throw new Error("categorization.import-merged: version conflict");
  const carried = outcome?.kind === "changed";
  if (merge.supersededId) {
    // «Роз'єднати» takes off only what the manual one gave the earlier row and nobody changed since.
    // Of several manual ones moved together the first writes the category, whichever of them gave it: the giver's own
    // record takes that write over, so its «Роз'єднати» still takes the category off.
    const written = carried
      ? outcome.row.version
      : kept && before && kept.categoryId === before.categoryId && kept.source === before.source
        ? kept.version
        : null;
    const given =
      written !== null &&
      earlier?.merged === true &&
      before !== null &&
      earlier.carriedVersion === before.version;
    await tx.saveCarry(householdId, merge.transactionId, merge.duplicateId, {
      merged: true,
      mergeVersion,
      carriedVersion: given ? written : null,
      before: given ? earlier.before : null,
      revertedVersion: null,
    });
  }
  // A merge whose pair is still merged by an earlier event (the unmerge between them not applied yet: its job runs
  // later and is then stale) carries nothing new, but the earlier carry still stands: it is kept, so the next
  // «Роз'єднати» takes it off (FIN-03 FR 11, AC33).
  const standing = !carried && record?.merged === true ? record : null;
  if (!merge.supersededId)
    await tx.saveCarry(householdId, merge.transactionId, merge.duplicateId, {
      merged: true,
      mergeVersion,
      carriedVersion: carried ? outcome.row.version : (standing?.carriedVersion ?? null),
      before: carried
        ? {
            categoryId: outcome.before.categoryId,
            source: outcome.before.source,
            ruleId: kept?.ruleId ?? null,
          }
        : (standing?.before ?? null),
      revertedVersion: null,
    });
  if (!carried || from === undefined) return null;
  const handOff: CategoryHandOff = {
    transactionId: merge.transactionId,
    actorAccountId: merge.actorAccountId,
    version: outcome.row.version,
    before: { categoryId: outcome.before.categoryId, source: outcome.before.source },
    after: { categoryId: from.categoryId, source: from.source },
  };
  await tx.enqueueHandOff(householdId, handOff);
  return handOff;
}

/**
 * FIN-03@PoC FR 11, edge case 4 (owner, 2026-11-28, question 1 — a): «Роз'єднати» of a manual transaction merged into the
 * bank's takes the category the bank's row took at the merge off it again — back to what it had before — so the expense
 * is not counted twice in the category (the manual one, shown again, keeps its own). A row changed since the carry
 * keeps the user's choice (domain carriedBack). Run by the job of `transactions.import-unmerged`; an event at a version
 * applied already changes nothing. The audit entry is the unmerging user's.
 */
export async function takeCarriedBack(
  tx: CategorizationTx,
  householdId: string,
  unmerge: {
    readonly transactionId: string;
    readonly duplicateId: string;
    readonly actorAccountId: string;
    readonly mergeVersion: number;
  },
): Promise<CategoryHandOff | null> {
  // As the carry: the pair's record first, then the bank's row, read under it.
  const record = await tx.lockCarry(householdId, unmerge.transactionId, unmerge.duplicateId);
  const kept = await tx.lock(householdId, unmerge.transactionId);
  if (staleMergeEvent(record, unmerge.mergeVersion)) return null;
  const back = carriedBack(record, { version: kept?.version ?? 0 });
  const outcome = back ? await writeCategory(tx, householdId, unmerge.transactionId, back) : null;
  if (outcome?.kind === "conflict") throw new Error("categorization.import-unmerged: version conflict");
  const reverted = outcome?.kind === "changed";
  await tx.saveCarry(householdId, unmerge.transactionId, unmerge.duplicateId, {
    merged: false,
    mergeVersion: unmerge.mergeVersion,
    carriedVersion: null,
    before: null,
    revertedVersion: reverted ? outcome.row.version : null,
  });
  if (!reverted || !back) return null;
  const handOff: CategoryHandOff = {
    transactionId: unmerge.transactionId,
    actorAccountId: unmerge.actorAccountId,
    version: outcome.row.version,
    before: { categoryId: outcome.before.categoryId, source: outcome.before.source },
    after: { categoryId: back.categoryId, source: back.source },
  };
  await tx.enqueueHandOff(householdId, handOff);
  return handOff;
}

/**
 * FR 12 («порожня» категорія): which of `ids` an existing transaction of the space has. A row of a transaction deleted
 * since (module transactions keeps no category) is not a use.
 */
export async function categoriesInUse(
  tx: CategorizationTx,
  transactions: TransactionFactsPort,
  householdId: string,
  ids: readonly string[],
  /** IMP-16@main-flows FR 3: transactions (lower-case ids) a rollback is about to take — they hold no category. */
  ignoring?: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const rows = await tx.withCategories(householdId, ids);
  if (rows.size === 0) return new Set();
  const existing = await transactions.facts(householdId, [...rows.keys()]);
  const used = new Set<string>();
  for (const [transactionId, categoryId] of rows)
    if (existing.has(transactionId) && !ignoring?.has(transactionId.toLowerCase())) used.add(categoryId);
  return used;
}

/** One page of `countWithCategory`: bounded reads of the category's rows and of the transactions' facts. */
export const COUNT_PAGE = 1000;

/**
 * BUD-02@PoC FR 23, AC 19; BUD-01@PoC FR 13: how many existing transactions of the space (hidden ones too, not rolled
 * back) have `categoryId` as their own category. A split transaction is counted by its parts (module transactions),
 * so it is left out here: one transaction is never counted twice. Read in pages of `COUNT_PAGE`.
 */
export async function countWithCategory(
  tx: CategorizationTx,
  transactions: TransactionFactsPort,
  householdId: string,
  categoryId: string,
): Promise<number> {
  let count = 0;
  let after: string | null = null;
  for (;;) {
    const ids = await tx.transactionsOf(householdId, categoryId, after, COUNT_PAGE);
    if (ids.length === 0) return count;
    const facts = await transactions.facts(householdId, ids);
    for (const id of ids) if (facts.get(id)?.split === false) count++;
    if (ids.length < COUNT_PAGE) return count;
    after = ids[ids.length - 1]!;
  }
}

/**
 * BUD-14@main-flows AC 12: whether an existing transaction of the space (hidden ones too, not rolled back) has the
 * category «з файлу». `page` reads the rows with that source in id order; a row of a rolled-back transaction is not
 * one. Stops at the first page with an existing transaction; pages of `COUNT_PAGE`.
 */
export async function hasFileCategories(
  page: (after: string | null, limit: number) => Promise<readonly string[]>,
  transactions: TransactionFactsPort,
  householdId: string,
): Promise<boolean> {
  let after: string | null = null;
  for (;;) {
    const ids = await page(after, COUNT_PAGE);
    if (ids.length === 0) return false;
    const facts = await transactions.facts(householdId, ids);
    if (ids.some((id) => facts.has(id))) return true;
    if (ids.length < COUNT_PAGE) return false;
    after = ids[ids.length - 1]!;
  }
}

export type { CategorySource };
