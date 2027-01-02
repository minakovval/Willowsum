import type { ProvenanceRow } from "./provenance.ts";
import { isCurrencyAcceptedOn, type Money } from "@willowsum/domain-kernel";
import {
  checkDate,
  counterpartyText,
  descriptionText,
  parseSignedAmount,
  reviewOnCreate,
  subaccountFor,
  type FieldIssue,
  type PostingAccount,
  type TransactionStatus,
  type TransferLink,
} from "../domain/index.ts";
import { transactionAuditValues, type HandOffDeps, type TransactionHandOff } from "./hand-off.ts";
import type { NewStoredTransaction, StoredTransaction } from "./stored.ts";
import { withManualEdit } from "./manual-fields.ts";

/**
 * Transactions entered by hand (FIN-03@PoC FR 1–3, FR 16, FR 20, FR 29, edge case 2; wave 2 row 15): create, change
 * and delete, each through the journal. A transaction is one `transaction` event of the ledger (source `transactions`
 * / its id): created by `post`, changed by `correct` (a reversal and the new entry in one journal transaction), deleted
 * by `reverse`.
 *
 * Order of one change, in this module's transaction with the row locked: checks → the row → the hand-off job (ARC-04
 * FR 2, hand-off.ts) → commit. The journal and the audit entry (П-10) follow only after the commit (the route right
 * away, the worker if that fails): a failure anywhere before the commit leaves nothing in another module.
 */

export type { MergeCarried, NewStoredTransaction, StoredTransaction } from "./stored.ts";

/** IMP-03@PoC FR 25–27: a transaction as the obvious-pair rule reads it. An id outside the space is absent. */
export interface ObviousFacts {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly counterparty: string | null;
  /** The description as typed or imported with the bank's own one. */
  readonly description: string | null;
  /** Posted, shown, not split, not merged, in no transfer, not rolled back, not marked «Це переказ». */
  readonly free: boolean;
  /** A person marked it «Це не переказ», or a bulk action of «Односторонні» changed it (FR 33). */
  readonly notTransfer: boolean;
}

/**
 * DS-03@PoC AC10 (lead decision 2026-12-04, wave-4.md): how long after «Видалити» the toast's «Відмінити» can put a
 * transaction entered by hand back. The toast with an action closes after 10 s, later while the pointer or the focus
 * is on it; the server keeps the deleted row a little longer than that and then erases it — no recycle bin.
 */
export const RESTORE_WINDOW_MS = 60_000;

/** DS-03@PoC AC10: the copy of a deleted transaction kept for «Відмінити» (migrations/0020_deleted_transactions.sql). */
export interface DeletedCopy {
  readonly transactionId: string;
  /** The row's version when it was deleted. */
  readonly version: number;
  /** The account the row was on. */
  readonly accountId: string;
  /** Epoch ms: «Відмінити» puts the row back only before this. */
  readonly restorableUntil: number;
  /** FIN-03 FR 35: the hidden copies the deletion showed again, with the version the show gave them. */
  readonly shownCopies: readonly { readonly transactionId: string; readonly version: number }[];
}

export interface TransactionsTx {
  insert(householdId: string, row: NewStoredTransaction): Promise<StoredTransaction>;
  find(householdId: string, id: string): Promise<StoredTransaction | null>;
  /** NFR-05@main-flows FR 1: what the row holds of its provenance; null — no such transaction in the space. */
  provenance(householdId: string, id: string): Promise<ProvenanceRow | null>;
  /** The row, locked until the transaction ends: one change of a transaction at a time. */
  lock(householdId: string, id: string): Promise<StoredTransaction | null>;
  /**
   * FIN-12@PoC FR 12 (merge.ts): every live row of the account (hidden and merged ones too), locked until the
   * transaction ends, in the order of their ids.
   */
  lockOnAccount(householdId: string, accountId: string): Promise<StoredTransaction[]>;
  update(householdId: string, row: NewStoredTransaction): Promise<StoredTransaction>;
  remove(householdId: string, id: string): Promise<void>;
  /** FIN-03 FR 7: the pair of a transfer, written before its two rows point at it. */
  insertTransfer(householdId: string, link: TransferLink): Promise<void>;
  /** The sides of a pair as the obvious-pair rule reads them, in this transaction (after `lock`: as they are). */
  obviousFacts(householdId: string, ids: readonly string[]): Promise<readonly ObviousFacts[]>;
  /** IMP-03@PoC FR 29: the mark that the system joined the pair `id`; `batchId` — the import batch whose search did. */
  markJoinedBySystem(householdId: string, id: string, batchId: string | null): Promise<void>;
  /** IMP-03@PoC FR 26: the system never joins this pair: «Не пара» said it, or a person took it apart. */
  isPairRefused(householdId: string, outflowId: string, inflowId: string): Promise<boolean>;
  /** IMP-03@PoC FR 33: a bulk action of «Односторонні» changed one of `ids`: only a person joins it. */
  isJoinBlocked(householdId: string, ids: readonly string[]): Promise<boolean>;
  /** «Роз'єднати» of a transfer: remembered, so the system does not join the pair again (it stays a proposal). */
  insertTransferUnpair(householdId: string, outflowId: string, inflowId: string): Promise<void>;
  /** IMP-03 FR 21: the category the budget counts the pair's fee or difference in; null — «Комісії банку». */
  setTransferFeeCategory(householdId: string, id: string, categoryId: string | null): Promise<void>;
  /** FR 9: the pair removed, once neither row points at it. */
  removeTransfer(householdId: string, id: string): Promise<void>;
  /** FIN-03 FR 11: the transactions merged into `id` as its duplicates, in the order of their ids. */
  duplicatesOf(householdId: string, id: string): Promise<string[]>;
  /** FIN-03@accounts FR 44: anything is merged into `id`, the bank's earlier version of it too (`duplicatesOf` leaves it out). */
  hasMergedInto(householdId: string, id: string): Promise<boolean>;
  /** «Не дубль» (FR 12): the pair stored in the order of its ids; false — it was stored already. */
  insertDismissal(householdId: string, firstId: string, secondId: string): Promise<boolean>;
  /** IMP-04@main-flows AC12: an import stored this pair (in the order of its ids) as doubtful. */
  hasDoubtful(householdId: string, firstId: string, secondId: string): Promise<boolean>;
  /** IMP-03@PoC FR 12 «Не пара»: the pair stored as (outflow, inflow); false — it was stored already. */
  insertTransferDismissal(householdId: string, outflowId: string, inflowId: string): Promise<boolean>;
  /**
   * The space's lock of duplicates until the transaction ends (FIN-03 FR 18, FR 35): taken first — before any row's
   * lock — by hiding, by a change of the amount, account or date, by «Видалити» and by «Не дубль», so a copy is never
   * hidden while its pair changes, and two copies are never hidden at once.
   */
  lockDuplicates(householdId: string): Promise<void>;
  /**
   * IMP-04@main-flows FR 4 (#1705): the space's lock of table fingerprints until the transaction ends, taken before any
   * row's lock (and before `lockDuplicates`) by an apply that gives rows a fingerprint, so `fingerprintHeld` and the
   * write that follows it are one step: two applies at once never give the same fingerprint to two rows.
   */
  lockFingerprints(householdId: string): Promise<void>;
  /**
   * IMP-04@main-flows FR 4: another row of the space (not `exceptId`) already stands for the table row `fingerprint`
   * (a row of a rolled-back batch does not).
   */
  fingerprintHeld(householdId: string, fingerprint: string, exceptId: string): Promise<boolean>;
  /**
   * FIN-01@PoC EC4, FIN-12@PoC FR 7, FR 8 (wave 2 row 198): the money lock of the accounts `accountIds` (module accounts'
   * `lockAccounts`, the one its closing, «Оновити залишок» and wallet removal take), until the transaction ends. Taken
   * after the rows' locks, all the change's accounts at once, before their state is read from `AccountDirectory`, so a
   * closing runs before the change (and the change sees the account closed) or after it (and sees the change).
   */
  lockAccounts(householdId: string, accountIds: readonly string[]): Promise<void>;
  /**
   * FR 18: the possible duplicates `id` is a side of now, by the search of `DuplicateCandidates` within `windowDays`;
   * read under `lockDuplicates`.
   */
  duplicatesForHiding(
    householdId: string,
    id: string,
    accountId: string,
    windowDays: number,
  ): Promise<readonly HidingPairSides[]>;
  /**
   * FR 35: the manual transactions hidden as a duplicate (not merged, no side of a transfer) that `side` — a shown
   * transaction as it is now — is a possible-duplicate pair of within `windowDays`, the pair not «Не дубль»; by id.
   */
  hiddenCopiesOf(
    householdId: string,
    side: { readonly id: string; readonly accountId: string; readonly amount: Money; readonly date: string },
    windowDays: number,
  ): Promise<string[]>;
  /** FR 35: the pairs the hidden transaction `id` would make with the shown ones, as if it were shown. */
  pairsOfHidden(householdId: string, id: string, windowDays: number): Promise<readonly DuplicatePairSides[]>;
  /** ARC-04 FR 2: the hand-off of this change to the journal and the audit log, enqueued in this transaction. */
  enqueueHandOff(householdId: string, handOff: TransactionHandOff): Promise<void>;
  /**
   * DS-03@PoC AC10: keeps the row `id` as it is now (with its split's parts and its «Не дубль» / «Не пара» pairs) for
   * «Відмінити» until `restorableUntil`, and enqueues the erasure of that copy then. Called before `remove`.
   */
  keepDeleted(
    householdId: string,
    id: string,
    kept: { readonly deletedBy: string; readonly deletedAt: Date; readonly restorableUntil: Date },
  ): Promise<void>;
  /** DS-03@PoC AC10: the kept copy of a deleted transaction, locked until the transaction ends; null — none. */
  lockDeleted(householdId: string, id: string): Promise<DeletedCopy | null>;
  /** DS-03@PoC AC10, FIN-03 FR 35: the copies the deletion of `id` showed again, kept with its copy. */
  noteShownCopies(
    householdId: string,
    id: string,
    shown: readonly { readonly transactionId: string; readonly version: number }[],
  ): Promise<void>;
  /** DS-03@PoC AC10: the kept row back with the next version; the copy is gone. Under `lockDeleted`. */
  restoreDeleted(householdId: string, id: string): Promise<StoredTransaction>;
  /** BUD-14 FR 8: «Нова транзакція» (`transactions.created`) in the outbox, in this transaction. */
  publishCreated(householdId: string, transactionId: string, fileCategoryId?: string): Promise<void>;
  /**
   * FIN-03 FR 11, FR 17: a manual transaction (`duplicateId`) merged by the user into the bank's (`transactionId`) —
   * `transactions.import-merged` in the outbox, in this transaction; module categorization carries the manual one's
   * category to the bank's transaction, as on an import's merge.
   */
  publishImportMerged(
    householdId: string,
    merge: {
      readonly transactionId: string;
      readonly duplicateId: string;
      readonly actorAccountId: string;
      readonly mergeVersion: number;
    },
  ): Promise<void>;
  /**
   * FR 11, edge case 4 (owner, 2026-11-28): «Роз'єднати» of a manual transaction merged into the bank's —
   * `transactions.import-unmerged` in the outbox, in this transaction; module categorization takes the carried category
   * off the bank's transaction again.
   */
  publishImportUnmerged(
    householdId: string,
    unmerge: {
      readonly transactionId: string;
      readonly duplicateId: string;
      readonly actorAccountId: string;
      readonly mergeVersion: number;
    },
  ): Promise<void>;
}

export interface TransactionsDeps extends HandOffDeps {
  /** The accounts module's public `AccountDirectory`: the account's state and its subaccounts with their journal accounts. */
  readonly accounts: HandOffDeps["accounts"];
  readonly newId: () => string;
  /** «Сьогодні» of the space (YYYY-MM-DD) for «Дата» (FR 29, AC29): `today(space)`, ARC-03 — never computed here. */
  readonly today: (householdId: string) => Promise<string>;
  /** The release flag `transactions.states` for the space: «Очікує» and hiding (FIN-03 b); off — «Проведена» only. */
  readonly statesEnabled: (householdId: string) => Promise<boolean>;
  /**
   * FR 18: whether the transaction is a «Можливий дубль» now (module duplicate-matching's rule: another shown transaction
   * on its account with the same amount and currency within 3 days, the pair not «Не дубль»); null when not wired —
   * hiding then answers 500.
   */
  readonly duplicates: DuplicateCheck | null;
  /** IMP-01@engine FR 3: whether a «в обробці» operation of the space is kept outside the balance; absent — no. */
  readonly pendingOutsideBalance?: (householdId: string) => Promise<boolean>;
  /**
   * FR 24: what other modules keep of a person's entries on a transaction, for «Об'єднати» of the bank's «Очікує» one;
   * absent — not known, refused.
   */
  readonly enteredElsewhere?: EnteredElsewhere;
}

/**
 * FIN-03@poc FR 24: a person's entries on a transaction that other modules keep and «Об'єднати» cannot carry; both are read
 * before the merge's transaction opens.
 */
export interface EnteredElsewhere {
  /** The regular payment's charge it settles. */
  readonly charge: (householdId: string, transactionId: string) => Promise<boolean>;
  /** It is a side of a confirmed «повернення» (or «холд → списання») pair. */
  readonly refundPair: (householdId: string, transactionId: string) => Promise<boolean>;
}

/** One side of a possible duplicate as the search finds it (FIN-03 FR 12). */
export interface DuplicateSideFound {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
}

export interface DuplicatePairSides {
  readonly first: DuplicateSideFound;
  readonly second: DuplicateSideFound;
}

/** A pair found for hiding (FR 17, FR 18): its sides with where each came from — entered by hand or imported. */
export interface HidingPairSides {
  readonly first: DuplicateSideFound & { readonly source: StoredTransaction["source"] };
  readonly second: DuplicateSideFound & { readonly source: StoredTransaction["source"] };
}

/**
 * FR 17, FR 18: whether the transaction is a side of a «Можливий дубль» of a manual and an imported transaction — while
 * that mark is on, neither is hidden (nor «Видалити» the imported one, which hides it): the user chooses «Об'єднати»
 * (the bank's posting stays) or «Не дубль».
 */
export function inManualImportedDuplicate(rule: DuplicateCheck, pairs: readonly HidingPairSides[]): boolean {
  return rule.isPossibleDuplicate(pairs.filter((p) => p.first.source !== p.second.source));
}

/** Module duplicate-matching's rule (wired in src/main.ts), pure: the window of the search and the decision. */
export interface DuplicateCheck {
  readonly windowDays: number;
  /** Whether any of the pairs the search found is a «Можливий дубль». */
  isPossibleDuplicate(pairs: readonly DuplicatePairSides[]): boolean;
}

export interface Caller {
  readonly householdId: string;
  /** The member's account (identity); in this release always the space's Owner. */
  readonly accountId: string;
}

/** A change made by the system in a space: a category rule's tags on a new transaction (BUD-14 FR 8). */
export interface SystemCaller {
  readonly householdId: string;
  readonly accountId: null;
}

export interface TransactionInput {
  readonly accountId: string;
  readonly amount: { readonly amount: string; readonly currency: string };
  readonly date: string;
  readonly counterparty?: string | null | undefined;
  readonly description?: string | null | undefined;
  /** «Статус» (FR 28): «Проведена» by default, or «Очікує» (FR 24). */
  readonly status?: TransactionStatus | undefined;
}

/** The fields of the edit form that were sent; absent ones keep their value. */
export type TransactionChange = { readonly [K in keyof TransactionInput]?: TransactionInput[K] | undefined };

export type TransactionResult =
  | {
      readonly kind: "ok";
      readonly transaction: StoredTransaction;
      /** Run it once the transaction has committed (ARC-04 FR 2); the worker runs it too. Null: nothing changed. */
      readonly handOff: TransactionHandOff | null;
      /** FR 35: the hidden copies this change showed again, run after `handOff`. */
      readonly shown?: readonly TransactionHandOff[];
    }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  /** The account is «Закритий»: read only (FIN-12 FR 8). */
  | { readonly kind: "closed" }
  /**
   * A side of a transfer (FR 7, FR 18): never hidden, split or deleted, and its account, amount, date and state stay
   * until the mark is removed (FR 9). Nothing was written.
   */
  | { readonly kind: "in-transfer" }
  /**
   * FR 11, edge case 4: a duplicate merged into another changes only through «Роз'єднати», and a transaction that
   * others were merged into is deleted only once they are unmerged. Nothing was written.
   */
  | { readonly kind: "merged" }
  /** FR 18: hiding is for duplicates and technical records only. Nothing was written. */
  | { readonly kind: "not-hideable" }
  /**
   * FR 34 (owner, 2026-11-15, #281 item 4): the amount and the account of a transaction others were merged into change
   * only after «Роз'єднати». Nothing was written.
   */
  | { readonly kind: "has-duplicates" }
  | { readonly kind: "not-found" };

/** The hand-off of one change, with its audit values, enqueued in the caller's transaction. */
async function handOff(
  tx: TransactionsTx,
  caller: Caller | SystemCaller,
  action: TransactionHandOff["action"],
  before: StoredTransaction | null,
  after: StoredTransaction | null,
): Promise<TransactionHandOff> {
  const row = (after ?? before)!;
  const h: TransactionHandOff = {
    transactionId: row.id,
    actorAccountId: caller.accountId,
    action,
    version: row.version,
    audit: transactionAuditValues(action, before, after),
  };
  await tx.enqueueHandOff(caller.householdId, h);
  return h;
}

/** Optional texts: absent — `keep`; null or empty — none; else the text, or undefined when invalid. */
function text(
  value: string | null | undefined,
  parse: (t: string) => string | null | undefined,
  keep: string | null,
): string | null | undefined {
  if (value === undefined) return keep;
  if (value === null) return null;
  return parse(value);
}

export interface Checked {
  readonly account: PostingAccount;
  readonly subaccount: PostingAccount["subaccounts"][number];
  readonly amount: Money;
  readonly date: string;
  readonly counterparty: string | null;
  readonly description: string | null;
  readonly status: TransactionStatus;
}

/** Every field of the form against its rule, then the account and the currency (FR 2, FR 29, FR 32, edge case 2). */
export async function check(
  deps: TransactionsDeps,
  householdId: string,
  input: TransactionInput,
  current: StoredTransaction | null,
): Promise<Checked | { readonly issues: FieldIssue[] } | "closed"> {
  const issues: FieldIssue[] = [];
  const amount = parseSignedAmount(input.amount.amount, input.amount.currency);
  if (typeof amount === "string") issues.push({ field: "amount", issue: amount });
  const dateIssue = checkDate(input.date, await deps.today(householdId));
  if (dateIssue) issues.push({ field: "date", issue: dateIssue });
  // Owner decision 2026-12-04 («1а»): an HRK amount only with a date before 2023-01-01.
  else if (typeof amount !== "string" && !isCurrencyAcceptedOn(amount.currency, input.date))
    issues.push({ field: "amount", issue: "invalid" });
  const counterparty = text(input.counterparty, counterpartyText, current?.counterparty ?? null);
  if (counterparty === undefined) issues.push({ field: "counterparty", issue: "invalid" });
  const description = text(input.description, descriptionText, current?.description ?? null);
  if (description === undefined) issues.push({ field: "description", issue: "invalid" });
  const status = input.status ?? current?.status ?? "posted";
  // «Очікує» only behind its flag; a transaction already pending may stay so.
  if (status === "pending" && current?.status !== "pending" && !(await deps.statesEnabled(householdId)))
    issues.push({ field: "status", issue: "invalid" });
  // Another space's account and an unknown one answer the same: the space's accounts only (П-5).
  const account = await deps.accounts.postingAccount(householdId, input.accountId);
  if (!account) issues.push({ field: "accountId", issue: "not_found" });
  const subaccount = account && typeof amount !== "string" ? subaccountFor(account, amount.currency) : null;
  if (subaccount === "currency_mismatch")
    issues.push({ field: "amount.currency", issue: "currency_mismatch" });
  if (
    issues.length > 0 ||
    !account ||
    typeof amount === "string" ||
    !subaccount ||
    subaccount === "currency_mismatch"
  )
    return { issues };
  if (account.status === "closed") return "closed";
  return {
    account,
    subaccount,
    amount,
    date: input.date,
    counterparty: counterparty!,
    description: description!,
    status,
  };
}

/**
 * «Додати транзакцію» (FR 1–3): one journal event, the balance recounted at once (the balance is the journal's); with
 * «Статус: Очікує» no event until it is posted (FR 4, FR 24).
 */
export async function createTransaction(
  deps: TransactionsDeps,
  tx: TransactionsTx,
  caller: Caller,
  input: TransactionInput,
): Promise<TransactionResult> {
  // Row 198: the account's money lock before its state is read, held until the row and its hand-off have committed.
  await tx.lockAccounts(caller.householdId, [input.accountId]);
  const checked = await check(deps, caller.householdId, input, null);
  if (checked === "closed") return { kind: "closed" };
  if ("issues" in checked) return { kind: "invalid", issues: checked.issues };
  const id = deps.newId();
  const row = await tx.insert(caller.householdId, {
    id,
    accountId: checked.account.accountId,
    subaccountId: checked.subaccount.subaccountId,
    amount: checked.amount,
    date: checked.date,
    counterparty: checked.counterparty,
    description: checked.description,
    status: checked.status,
    source: "manual",
    hidden: false,
    split: null,
    transfer: null,
    mergedInto: null,
    note: null,
    tagIds: [],
    oneOff: false,
    // BUD-12 FR 8: a transaction entered by hand never goes into «До розбору».
    review: reviewOnCreate({ importedFromStatement: false }),
    version: 1,
  });
  await tx.publishCreated(caller.householdId, id);
  return { kind: "ok", transaction: row, handOff: await handOff(tx, caller, "create", null, row) };
}

/**
 * The edit form's «Зберегти»: the texts change only the row; the account, amount or date change the journal event
 * (`correct`). The account the transaction is on and the one it moves to must both be active.
 */
export async function updateTransaction(
  deps: TransactionsDeps,
  tx: TransactionsTx,
  caller: Caller,
  id: string,
  change: TransactionChange,
): Promise<TransactionResult> {
  const householdId = caller.householdId;
  // FR 35: a change of the amount, account or date may end a hidden copy's pair; their rows are locked with this one.
  const copies =
    change.accountId !== undefined || change.amount !== undefined || change.date !== undefined
      ? await lockWithCopies(deps, tx, householdId, id)
      : [];
  const current = await tx.lock(householdId, id);
  if (!current) return { kind: "not-found" };
  if (current.mergedInto !== null) return { kind: "merged" };
  // Row 198: both accounts' money locks (the one it is on and the one it moves to), after the rows', at once.
  await tx.lockAccounts(householdId, [current.accountId, change.accountId ?? current.accountId]);
  const holder = await deps.accounts.postingAccount(householdId, current.accountId);
  if (holder?.status === "closed") return { kind: "closed" };
  const checked = await check(
    deps,
    householdId,
    {
      accountId: change.accountId ?? current.accountId,
      amount: change.amount ?? {
        amount: current.amount.toDecimalString(),
        currency: current.amount.currency,
      },
      date: change.date ?? current.date,
      counterparty: change.counterparty,
      description: change.description,
      status: change.status,
    },
    current,
  );
  if (checked === "closed") return { kind: "closed" };
  if ("issues" in checked) return { kind: "invalid", issues: checked.issues };
  // FR 37: «Витрата» ↔ «Дохід» only for one entered by hand — the bank sets the sign of an imported one.
  if (current.source === "imported" && checked.amount.isNegative() !== current.amount.isNegative())
    return { kind: "invalid", issues: [{ field: "amount", issue: "sign" }] };
  const moneyChanged =
    checked.subaccount.subaccountId !== current.subaccountId ||
    !checked.amount.equals(current.amount) ||
    checked.date !== current.date;
  const textsChanged =
    checked.counterparty !== current.counterparty || checked.description !== current.description;
  const statusChanged = checked.status !== current.status;
  // A hidden row is posted only once it is shown: a manual hidden row has no journal event (hand-off.ts), so posting it
  // hidden would take a posted amount out of the balances unseen (a hold hidden by its «холд → списання» pair, IMP-03 FR 11).
  if (current.hidden && statusChanged && checked.status === "posted")
    return { kind: "invalid", issues: [{ field: "status", issue: "invalid" }] };
  if (!moneyChanged && !textsChanged && !statusChanged)
    return { kind: "ok", transaction: current, handOff: null };
  // The texts of a transfer's side may change; its money and state only once the mark is removed (FR 9).
  if (current.transfer && (moneyChanged || statusChanged)) return { kind: "in-transfer" };
  // FR 34: a new amount (or currency) or account of one others were merged into — «Роз'єднати» first; the date,
  // texts and state change (lead decision, 2026-11-15).
  if (
    (!checked.amount.equals(current.amount) || checked.account.accountId !== current.accountId) &&
    (await tx.duplicatesOf(householdId, id)).length > 0
  )
    return { kind: "has-duplicates" };
  // BUD-01 FR 6: the parts have the transaction's currency and sign. A new currency or sign would leave them of the old
  // one, so the edit is refused until «Об'єднати назад» (lead decision, 2026-11-16; owner question in the PR); nothing
  // was written.
  if (current.split) {
    if (checked.amount.currency !== current.amount.currency) {
      const field = checked.account.accountId !== current.accountId ? "accountId" : "amount";
      return { kind: "invalid", issues: [{ field, issue: "split" }] };
    }
    if (checked.amount.isNegative() !== current.amount.isNegative())
      return { kind: "invalid", issues: [{ field: "amount", issue: "split" }] };
  }
  // BUD-01 FR 6: a split outlives a change of the amount, marked «потребує перегляду».
  const split =
    current.split && !checked.amount.equals(current.amount)
      ? { ...current.split, needsReview: true }
      : current.split;
  // NFR-05@import FR 7: the fields a person changes on an imported row are recorded as changed by hand.
  const next = await tx.update(
    householdId,
    withManualEdit(current, {
      id,
      accountId: checked.account.accountId,
      subaccountId: checked.subaccount.subaccountId,
      amount: checked.amount,
      date: checked.date,
      counterparty: checked.counterparty,
      description: checked.description,
      status: checked.status,
      source: current.source,
      hidden: current.hidden,
      split,
      transfer: current.transfer,
      mergedInto: current.mergedInto,
      note: current.note,
      tagIds: current.tagIds,
      oneOff: current.oneOff,
      // BUD-12: a change after the confirmation does not put it back into the queue (business rules).
      review: current.review,
      version: current.version + 1,
    }),
  );
  const updated = await handOff(tx, caller, "update", current, next);
  if (!moneyChanged) return { kind: "ok", transaction: next, handOff: updated };
  // FR 35: its hidden copies whose pair it was, and the row itself when it is a hidden copy, shown if no pair is left.
  const shown = await showLonelyCopies(deps, tx, caller, next.hidden ? [...copies, id] : copies);
  return {
    kind: "ok",
    transaction: shown.rows.get(id) ?? next,
    handOff: updated,
    shown: shown.handOffs,
  };
}

/**
 * FR 35, the start of a change that may end a hidden copy's pair: the space's lock of duplicates first (as hiding takes
 * it), then the row and the hidden copies it is a pair of now, locked in the order of their ids (as a merge locks its
 * two). Returns those copies; none when the duplicate rule is not wired (nothing was hidden by it).
 */
export async function lockWithCopies(
  deps: Pick<TransactionsDeps, "duplicates">,
  tx: TransactionsTx,
  householdId: string,
  id: string,
): Promise<string[]> {
  await tx.lockDuplicates(householdId);
  const rule = deps.duplicates;
  const seen = await tx.find(householdId, id);
  // Only a shown transaction outside a transfer and not merged is a side of a pair; the copies cannot grow meanwhile:
  // a row is hidden as a duplicate only under the lock taken above.
  if (!rule || !seen || seen.hidden || seen.transfer || seen.mergedInto !== null) return [];
  const copies = await tx.hiddenCopiesOf(householdId, seen, rule.windowDays);
  for (const rowId of [...new Set([id, ...copies])].sort()) await tx.lock(householdId, rowId);
  return copies;
}

/**
 * FR 35 (owner, 2026-11-15, #281 item 5): each of `ids` that is a manual transaction hidden as a duplicate (not
 * merged, no side of a transfer) and is a «Можливий дубль» of no shown transaction any more is shown again, in the
 * caller's transaction, with its own hand-off (`show`): its journal event is posted again (hand-off.ts), so no
 * operation leaves the balance unseen. Rows locked already by the caller (lockWithCopies, or both sides of a pair).
 */
export async function showLonelyCopies(
  deps: Pick<TransactionsDeps, "duplicates">,
  tx: TransactionsTx,
  caller: Caller,
  ids: readonly string[],
): Promise<{ readonly handOffs: TransactionHandOff[]; readonly rows: Map<string, StoredTransaction> }> {
  const rule = deps.duplicates;
  const handOffs: TransactionHandOff[] = [];
  const rows = new Map<string, StoredTransaction>();
  if (!rule) return { handOffs, rows };
  for (const rowId of [...new Set(ids)].sort()) {
    const row = await tx.lock(caller.householdId, rowId);
    if (!row || !row.hidden || row.mergedInto !== null || row.transfer || row.source !== "manual") continue;
    if (rule.isPossibleDuplicate(await tx.pairsOfHidden(caller.householdId, rowId, rule.windowDays)))
      continue;
    const shown = await tx.update(caller.householdId, { ...row, hidden: false, version: row.version + 1 });
    handOffs.push(await handOff(tx, caller, "show", row, shown));
    rows.set(rowId, shown);
  }
  return { handOffs, rows };
}

/**
 * «Видалити» of a transaction entered by hand (FR 16, AC10): its postings are reversed, the row goes. An imported one is
 * hidden instead (FR 16, FR 18, AC9; IMP-04 FR 9): its journal entry stays. DS-03@PoC AC10: the deleted row is kept
 * until `now` + RESTORE_WINDOW_MS for «Відмінити» (`restoreTransaction`), then erased.
 */
export async function deleteTransaction(
  deps: TransactionsDeps,
  tx: TransactionsTx,
  caller: Caller,
  id: string,
  /** Epoch ms of the request (the services' clock), for the window of «Відмінити». */
  now: number,
): Promise<
  | {
      readonly kind: "ok";
      /** null: an imported transaction already hidden — nothing changed. */
      readonly handOff: TransactionHandOff | null;
      /** FR 35: the hidden copies of the deleted transaction shown again, run after `handOff`. */
      readonly shown: readonly TransactionHandOff[];
      /** DS-03@PoC AC10: epoch ms until which «Відмінити» puts it back; null — hidden instead (an imported one). */
      readonly restorableUntil: number | null;
    }
  | { readonly kind: "closed" }
  | { readonly kind: "in-transfer" }
  | { readonly kind: "merged" }
  | { readonly kind: "not-hideable" }
  | { readonly kind: "not-found" }
> {
  const householdId = caller.householdId;
  const copies = await lockWithCopies(deps, tx, householdId, id);
  const current = await tx.lock(householdId, id);
  if (!current) return { kind: "not-found" };
  await tx.lockAccounts(householdId, [current.accountId]);
  const holder = await deps.accounts.postingAccount(householdId, current.accountId);
  if (holder?.status === "closed") return { kind: "closed" };
  // A side of a transfer is deleted only once the mark is removed (FR 9), so the other side is never left half a pair.
  if (current.transfer) return { kind: "in-transfer" };
  // A duplicate merged into another, or one others were merged into: «Роз'єднати» first, so none is lost (FR 11).
  if (current.mergedInto !== null || (await tx.duplicatesOf(householdId, id)).length > 0)
    return { kind: "merged" };
  // FIN-03 FR 16, FR 18, AC9; IMP-04 FR 9: an imported transaction (bank data) is never deleted — «Видалити» hides it,
  // its journal event stays (hand-off), so the balance matches the bank and the next import still finds it.
  if (current.source === "imported") {
    if (current.hidden) return { kind: "ok", handOff: null, shown: [], restorableUntil: null };
    // FR 18: «Видалити», which hides it, is not for one side of a «Можливий дубль» with a manual transaction (under the
    // space's lock of duplicates, taken by lockWithCopies when the rule is wired).
    const rule = deps.duplicates;
    if (
      rule !== null &&
      inManualImportedDuplicate(
        rule,
        await tx.duplicatesForHiding(householdId, id, current.accountId, rule.windowDays),
      )
    )
      return { kind: "not-hideable" };
    const row = await tx.update(householdId, { ...current, hidden: true, version: current.version + 1 });
    return {
      kind: "ok",
      handOff: await handOff(tx, caller, "hide", current, row),
      shown: [],
      restorableUntil: null,
    };
  }
  const restorableUntil = now + RESTORE_WINDOW_MS;
  await tx.keepDeleted(householdId, id, {
    deletedBy: caller.accountId,
    deletedAt: new Date(now),
    restorableUntil: new Date(restorableUntil),
  });
  await tx.remove(householdId, id);
  const deleted = await handOff(tx, caller, "delete", current, null);
  // FR 35: the hidden copies whose pair it was, shown again if no other pair is left; «Відмінити» hides them again.
  const shown = (await showLonelyCopies(deps, tx, caller, copies)).handOffs;
  if (shown.length > 0)
    await tx.noteShownCopies(
      householdId,
      id,
      shown.map((h) => ({ transactionId: h.transactionId, version: h.version })),
    );
  return { kind: "ok", handOff: deleted, shown, restorableUntil };
}

/**
 * DS-03@PoC AC10: «Відмінити» in the toast after «Видалити» of a transaction entered by hand — within the window the
 * row is back as it was (its split, note, tags, «Не дубль» / «Не пара» pairs whose other side is still there), with the
 * next version; its hand-off (`create`, the audit entry marked `restored`) posts its journal event again, so the
 * balance is as before the deletion. Not found — no copy in the caller's space (never deleted, another space's, put
 * back already, or erased), or the window is over, or the account is gone; a closed account — 409 (FIN-12 FR 8).
 * A hidden duplicate shown again by the deletion (FR 35) and unchanged since is hidden again.
 */
export async function restoreTransaction(
  deps: Pick<TransactionsDeps, "accounts">,
  tx: TransactionsTx,
  caller: Caller,
  id: string,
  /** Epoch ms of the request (the services' clock). */
  now: number,
): Promise<TransactionResult> {
  const householdId = caller.householdId;
  // The copy's lock first: two «Відмінити» at once put the row back once; the other finds no copy.
  const copy = await tx.lockDeleted(householdId, id);
  if (!copy || now >= copy.restorableUntil) return { kind: "not-found" };
  // FIN-03 FR 35: the copies the deletion showed again, locked as a deletion locks them (the space's lock of
  // duplicates, then the rows in the order of their ids), before the account's lock.
  const shownCopies = [...copy.shownCopies].sort((a, b) => a.transactionId.localeCompare(b.transactionId));
  if (shownCopies.length > 0) {
    await tx.lockDuplicates(householdId);
    for (const c of shownCopies) await tx.lock(householdId, c.transactionId);
  }
  // Row 198: the account's money lock before its state is read, as for a create.
  await tx.lockAccounts(householdId, [copy.accountId]);
  const holder = await deps.accounts.postingAccount(householdId, copy.accountId);
  if (holder === null) return { kind: "not-found" };
  if (holder.status === "closed") return { kind: "closed" };
  const row = await tx.restoreDeleted(householdId, id);
  // A `create` hand-off (a worker of the previous version runs it too) with the row's new version: its own job and
  // audit key, the journal event posted by `transactions.post:<id>:<version>`; the entry says it was put back.
  const h: TransactionHandOff = {
    transactionId: row.id,
    actorAccountId: caller.accountId,
    action: "create",
    version: row.version,
    audit: [
      ...transactionAuditValues("create", null, row),
      { field: "restored", before: null, after: "true", sensitive: false },
    ],
  };
  await tx.enqueueHandOff(householdId, h);
  // FIN-03 FR 35: each copy the deletion showed again and nobody changed since is hidden again (its event reversed by
  // its `hide` hand-off), so the operation counts once, as before the deletion.
  const hidden: TransactionHandOff[] = [];
  for (const c of shownCopies) {
    const was = await tx.lock(householdId, c.transactionId);
    if (!was || was.version !== c.version || was.hidden || was.source !== "manual") continue;
    if (was.mergedInto !== null || was.transfer) continue;
    const again = await tx.update(householdId, { ...was, hidden: true, version: was.version + 1 });
    hidden.push(await handOff(tx, caller, "hide", was, again));
  }
  return { kind: "ok", transaction: row, handOff: h, shown: hidden };
}

/**
 * «Приховати транзакцію» and showing it again (FIN-03 FR 16–18, FR 27): out of the list (unless asked for), the budget
 * and the reports; a manual row's journal entry is reversed on hiding and posted again on showing (FIN-03 FR 17; an imported row keeps its entry). Hiding twice changes nothing. FR 18: only a
 * duplicate or a technical record is hidden — a manual row while it is a «Можливий дубль» by module duplicate-matching's
 * rule, read under the space's lock of duplicates (so of two copies only one is ever hidden, and never one whose pair is
 * changing: FR 35); an imported row (a technical record, PoC v2 FR 18) unless it is a side of a «Можливий дубль» with a
 * manual one. A transfer between own accounts is never hidden. Without the rule wired, hiding throws (500).
 */
export async function setHidden(
  deps: TransactionsDeps,
  tx: TransactionsTx,
  caller: Caller,
  id: string,
  hidden: boolean,
  /** IMP-03 FR 11, FR 12: module transfer-matching's pair lookup — a hold hidden by a confirmed pair is shown only by «Роз'єднати». */
  inPair?: (householdId: string, ids: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<TransactionResult> {
  // The space's lock of duplicates before the row's, as every change that may end a pair takes them (FR 35).
  if (hidden) await tx.lockDuplicates(caller.householdId);
  return changeRow(deps, tx, caller, id, hidden ? "hide" : "show", async (current) => {
    if (current.hidden === hidden) return null;
    if (hidden && current.transfer) return "in-transfer";
    if (!hidden && current.status === "pending" && inPair && (await inPair(caller.householdId, [id])).has(id))
      return "in-transfer";
    if (hidden) {
      // FR 11 (#1225): one that duplicates are merged into is hidden only after «Роз'єднати», as «Видалити» refuses it,
      // so a merged duplicate never stays without the record it went into. Read under the row's lock: a merge holds
      // the same lock until it commits, so a merge that wins the lock is seen here, and one that loses it finds the
      // row hidden (domain mergeIssues).
      if ((await tx.duplicatesOf(caller.householdId, id)).length > 0) return "merged";
      const rule = deps.duplicates;
      if (rule === null) throw new Error("the duplicate rule is not wired");
      const pairs = await tx.duplicatesForHiding(caller.householdId, id, current.accountId, rule.windowDays);
      // FR 17, FR 18: a pair of a manual and an imported transaction is merged or called «Не дубль», never hidden.
      if (inManualImportedDuplicate(rule, pairs)) return "not-hideable";
      // FIN-03@accounts FR 18 (owner, 2026-11-15): an imported row is a technical record — it came from the bank — and is
      // hidden as «Видалити» hides it (its journal entry stays); a manual one only while it is a «Можливий дубль».
      if (current.source !== "imported" && !rule.isPossibleDuplicate(pairs)) return "not-hideable";
    }
    return { ...current, hidden };
  });
}

/**
 * One change of a row that does not change its amount or account (hiding, a split; hiding a manual row reverses its journal entry at the hand-off): under the row's lock, refused on a closed
 * account (FIN-12 FR 8), with its hand-off — the audit entry; `next` null: nothing to change.
 */
export async function changeRow(
  deps: Pick<TransactionsDeps, "accounts">,
  tx: TransactionsTx,
  caller: Caller | SystemCaller,
  id: string,
  action: TransactionHandOff["action"],
  next: (
    current: StoredTransaction,
  ) =>
    | StoredTransaction
    | FieldIssue[]
    | "in-transfer"
    | "not-hideable"
    | "merged"
    | null
    | Promise<StoredTransaction | "in-transfer" | "not-hideable" | "merged" | null>,
): Promise<TransactionResult> {
  const current = await tx.lock(caller.householdId, id);
  if (!current) return { kind: "not-found" };
  // A merged duplicate is hidden, split or shown only through «Роз'єднати» (FR 11).
  if (current.mergedInto !== null) return { kind: "merged" };
  await tx.lockAccounts(caller.householdId, [current.accountId]);
  const holder = await deps.accounts.postingAccount(caller.householdId, current.accountId);
  if (holder?.status === "closed") return { kind: "closed" };
  const changed = await next(current);
  if (changed === "in-transfer") return { kind: "in-transfer" };
  if (changed === "not-hideable") return { kind: "not-hideable" };
  if (changed === "merged") return { kind: "merged" };
  if (Array.isArray(changed)) return { kind: "invalid", issues: changed };
  if (changed === null) return { kind: "ok", transaction: current, handOff: null };
  const row = await tx.update(caller.householdId, { ...changed, version: current.version + 1 });
  return { kind: "ok", transaction: row, handOff: await handOff(tx, caller, action, current, row) };
}
