import { transactionAuditValues, type HandOffDeps, type TransactionHandOff } from "./hand-off.ts";
import { ImportBusy, ImportWriteRefused, type ImportWriteTx } from "./imported.ts";
import { movedCarried, type NewStoredTransaction, type StoredTransaction } from "./stored.ts";
import { sameSplit, withoutTableValues } from "./duplicates.ts";

/**
 * «Відкотити» an applied import batch (IMP-04@PoC FR 8, AC7, EC4; IMP-16@PoC FR 1–5, FR 9; wave 2 row 44). Nothing is
 * deleted: one transaction of this module for the whole batch, in the order of the apply's write (imported.ts):
 *
 * 0. a waiter's place of the space (`ImportBusy` when none is free);
 * 1. the import lock of the batch's accounts in the order of their ids — so a write of another batch on them goes
 *    before or after, never in between;
 * 2. the batch's rollback record (`import_rollbacks`): found — rolled back already (a retry or a request at the same
 *    time): nothing changes, its result comes back (FR 3);
 * 3. the batch's rows and the rows merged into them locked in one statement in the order of their ids (as «Об'єднати»
 *    and the apply lock theirs); a row merged into one of them meanwhile that is held elsewhere — `ImportRollbackBusy`;
 * 4. the accounts' money lock (accounts `lockAccounts`) and their state: closed — refused, nothing changed;
 * 5. each row of the batch: a side of a transfer whose other side is outside the batch is unlinked first (FR 6: the other side goes back to «До розбору»), one whose other side is in the batch is kept; one the person changed after the
 *    apply (a split, a note of its own, a category set by hand — module categorization's port) is kept with «Залишити
 *    змінені» (the default, FR 4); any other is rolled back — hidden, `rolled_back_at` set, its hand-off reverses its
 *    journal event (a reversal entry, never a deletion) — and every transaction merged into it comes back
 *    («Роз'єднати»: a manual one merged on apply with its own category and note, a pending one it replaced; FR 5),
 *    after it, so the balance never counts both;
 * 6. the rollback record and the hand-off jobs (journal and audit, ARC-04 FR 2), then commit.
 *
 * After the commit (index.ts, `ImportedTransactions.rollback`) the refund and hold pairs of the rolled-back rows are taken
 * apart by module transfer-matching's port (IMP-16 FR 6, IMP-03 FR 10, FR 11): another database, so no shared transaction.
 */

export const ROLLBACK_MODES = ["keep-changed", "all"] as const;
export type RollbackMode = (typeof ROLLBACK_MODES)[number];

/** At most this many kept transactions are named in the result (the count names them all). */
export const ROLLBACK_KEPT_LISTED = 200;

/** At most this many recorded rollbacks are listed for module import-sessions' recovery in one run. */
export const ROLLBACK_RECOVERY_LISTED = 200;

export interface ImportRollbackInput {
  readonly batchId: string;
  readonly actorId: string;
  /** The accounts the batch's files wrote to; the accounts of its rows now are added. */
  readonly accountIds: readonly string[];
  readonly mode: RollbackMode;
}

export interface ImportRollbackCounts {
  /** Rolled back now: hidden, journal event reversed. */
  readonly rolledBack: number;
  /** Kept because the person changed them (FR 4, «Залишити змінені»). */
  readonly kept: number;
  /** Kept: sides of a transfer both of whose sides are in the batch. */
  readonly transfers: number;
  /** Transactions merged into a rolled-back one that came back (FR 5). */
  readonly restored: number;
  /** IMP-16@main-flows FR 2: pairs both of whose sides were in the batch, unlinked and rolled back (both sides are in `rolledBack`). */
  readonly pairs: number;
}

export interface ImportRollbackResult {
  /** False — rolled back before (by an earlier or a concurrent request): nothing changed now. */
  readonly first: boolean;
  /** The mode the batch was rolled back with — the first request's (a later one's mode changes nothing). */
  readonly mode: RollbackMode;
  /** Who rolled it back and when — the first request's. */
  readonly rolledBackBy: string;
  readonly rolledBackAt: Date;
  readonly counts: ImportRollbackCounts;
  /** The kept transactions (changed ones, then transfers), at most `ROLLBACK_KEPT_LISTED`. */
  readonly kept: readonly string[];
}

/** A row merged into one of the batch's meanwhile is held by another transaction: nothing changed, try again. */
export class ImportRollbackBusy extends Error {
  constructor() {
    super("A transaction of the batch is being changed");
    this.name = "ImportRollbackBusy";
  }
}

/** A transaction as the rollback locks it: rolled back ones too. */
export interface RollbackRow extends StoredTransaction {
  readonly importBatchId: string | null;
  readonly rolledBack: boolean;
}

/** The category of a transaction as module categorization keeps it (its `source`: «manual» is the person's). */
export interface RollbackCategory {
  readonly categoryId: string | null;
  readonly source: string;
}

export interface ImportRollbackTx extends Pick<
  ImportWriteTx,
  "enterImport" | "lockImport" | "lockAccounts" | "update" | "enqueueHandOff"
> {
  /** Step 2: the batch's rollback; null — none. */
  rolledBackBatch(householdId: string, batchId: string): Promise<Omit<ImportRollbackResult, "first"> | null>;
  /** The rollbacks recorded in `[since, before)`, earliest first, at most `limit`. */
  rolledBackSince(
    householdId: string,
    since: Date,
    before: Date,
    limit: number,
  ): Promise<readonly (Omit<ImportRollbackResult, "first"> & { readonly batchId: string })[]>;
  /** The ids and accounts of the batch's rows (rolled back ones too), unlocked. */
  batchRows(
    householdId: string,
    batchId: string,
  ): Promise<readonly { id: string; accountId: string; mergedInto?: string | null }[]>;
  /** IMP-16 FR 6: the other sides of the transfers `ids` are sides of (their ids, not those of `ids`), unlocked. */
  transferCounterparts(householdId: string, ids: readonly string[]): Promise<readonly string[]>;
  /** IMP-16 FR 6: the transfer's record removed (its two sides already carry no link). */
  removeTransfer(householdId: string, transferId: string): Promise<void>;
  /** The rows merged into `ids` (their ids), unlocked. */
  mergedInto(householdId: string, ids: readonly string[]): Promise<readonly string[]>;
  /** Step 3: `ids` locked in the order of their ids; absent — no such row. */
  lockRows(householdId: string, ids: readonly string[]): Promise<readonly RollbackRow[]>;
  /** `ids` as `lockRows` reads them, unlocked (the preview of the dialog, `previewRollback`). */
  rollbackPreviewRows(householdId: string, ids: readonly string[]): Promise<readonly RollbackRow[]>;
  markRolledBack(householdId: string, id: string, at: Date): Promise<void>;
  recordRollback(
    householdId: string,
    batchId: string,
    result: Omit<ImportRollbackResult, "first">,
  ): Promise<void>;
}

export interface ImportRollbackDeps {
  readonly accounts: HandOffDeps["accounts"];
  readonly now: () => Date;
  /** Module categorization: the categories of `ids` (absent — none). */
  readonly categories: (
    householdId: string,
    ids: readonly string[],
  ) => Promise<ReadonlyMap<string, RollbackCategory>>;
}

/**
 * FR 4: the person changed the row after the apply — split it, wrote a note of its own, or set its category by hand.
 * The note and the category a manual transaction merged into it on apply brought (IMP-04 FR 5) are not a change.
 */
export function changedAfterApply(
  row: StoredTransaction,
  mergedManual: StoredTransaction | null,
  categories: ReadonlyMap<string, RollbackCategory>,
): boolean {
  // IMP-04@main-flows FR 8: the split and the note of the table's twin merged on apply are not a change either.
  if (row.split !== null && !sameSplit(row.split, mergedManual?.split ?? null)) return true;
  if ((row.note ?? null) !== (mergedManual?.note ?? null)) return true;
  const category = categories.get(row.id);
  if (category?.source !== "manual") return false;
  const carried = mergedManual ? categories.get(mergedManual.id) : undefined;
  return !(carried?.source === "manual" && carried.categoryId === category.categoryId);
}

/** The manual transaction, or the table's twin (the same fingerprint), merged into a row on apply (IMP-04 FR 5, FR 6). */
export const mergedTwin = (
  merged: readonly StoredTransaction[],
  row: Pick<StoredTransaction, "sheetFingerprint"> | undefined,
): StoredTransaction | null =>
  merged.find(
    (m) =>
      !m.superseded &&
      (m.source === "manual" ||
        (m.sheetFingerprint != null && row !== undefined && m.sheetFingerprint === row.sheetFingerprint)),
  ) ?? null;

const otherSide = (link: { outflowId: string; inflowId: string }, id: string) =>
  link.outflowId.toLowerCase() === id.toLowerCase() ? link.inflowId : link.outflowId;

export async function rollbackImport(
  deps: ImportRollbackDeps,
  tx: ImportRollbackTx,
  householdId: string,
  input: ImportRollbackInput,
): Promise<ImportRollbackResult & { readonly handOffs: readonly TransactionHandOff[] }> {
  if (!(await tx.enterImport(householdId))) throw new ImportBusy();
  // The accounts of the batch's rows now (a row may have been moved) with those of its files.
  const unlocked = await tx.batchRows(householdId, input.batchId);
  const accountIds = [
    ...new Set([...input.accountIds, ...unlocked.map((r) => r.accountId)].map((id) => id.toLowerCase())),
  ].sort();
  await tx.lockImport(householdId, accountIds);
  const earlier = await tx.rolledBackBatch(householdId, input.batchId);
  if (earlier) return { first: false, ...earlier, handOffs: [] };

  // Step 3: the batch's rows (no write of the batch can come: it is written once, under this lock) and the rows merged
  // into them, all in the order of their ids.
  const batchIds = new Set(unlocked.map((r) => r.id.toLowerCase()));
  const merged = await tx.mergedInto(householdId, [...batchIds]);
  const sides = await tx.transferCounterparts(householdId, [...batchIds]);
  const sideIds = new Set(sides.map((i) => i.toLowerCase()));
  // IMP-04@main-flows FR 8: a row of the batch merged into a transaction of another batch (the table's twin of a
  // statement row) — that one gives back what it took, so it is locked with the rest.
  const targets = unlocked
    .map((r) => r.mergedInto?.toLowerCase())
    .filter((id): id is string => id !== undefined && !batchIds.has(id));
  const locked = await tx.lockRows(
    householdId,
    [...new Set([...batchIds, ...merged, ...sides, ...targets])].sort(),
  );
  const byId = new Map(locked.map((r) => [r.id.toLowerCase(), r]));
  // IMP-01@engine FR 3: what a «Невдала» record gave back to the person (`releaseManual`). It is theirs since: deleted
  // or moved meanwhile, it never refuses the rollback.
  const releasedBy = (r: StoredTransaction) => r.superseded === true && r.bankStatus === "failed";
  const releasedIds = new Set(
    locked.flatMap((r) =>
      batchIds.has(r.id.toLowerCase()) && releasedBy(r) && r.mergedInto ? [r.mergedInto.toLowerCase()] : [],
    ),
  );
  // A batch row merged into another one after the unlocked read: the target is not locked in order — try again.
  for (const r of locked)
    if (
      batchIds.has(r.id.toLowerCase()) &&
      r.mergedInto !== null &&
      !releasedBy(r) &&
      !byId.has(r.mergedInto.toLowerCase())
    )
      throw new ImportRollbackBusy();
  // A row merged into one of the batch's, or paired with one, after the unlocked read: not in the order of ids — try again.
  for (const id of [
    ...(await tx.mergedInto(householdId, [...batchIds])),
    ...(await tx.transferCounterparts(householdId, [...batchIds])),
  ])
    if (!byId.has(id.toLowerCase())) throw new ImportRollbackBusy();
  for (const r of locked)
    if (
      !sideIds.has(r.id.toLowerCase()) &&
      !releasedIds.has(r.id.toLowerCase()) &&
      !accountIds.includes(r.accountId.toLowerCase())
    )
      throw new ImportWriteRefused("account-changed", { accountId: r.accountId });

  // Step 4: the money lock, then the accounts as they are under it.
  // FR 6: the account of a transfer's other side too — its event is reversed with the pair's.
  const moneyAccountIds = [
    ...new Set([
      ...accountIds,
      ...locked.filter((r) => sideIds.has(r.id.toLowerCase())).map((r) => r.accountId.toLowerCase()),
    ]),
  ].sort();
  await tx.lockAccounts(householdId, moneyAccountIds);
  for (const accountId of moneyAccountIds) {
    const account = await deps.accounts.postingAccount(householdId, accountId);
    if (!account) throw new ImportWriteRefused("account-not-found", { accountId });
    if (account.status === "closed") throw new ImportWriteRefused("account-closed", { accountId });
  }

  const rows = locked.filter((r) => batchIds.has(r.id.toLowerCase()) && !r.rolledBack);
  const into = (id: string) => locked.filter((m) => m.mergedInto?.toLowerCase() === id.toLowerCase());
  const manualOf = (id: string) =>
    mergedTwin(
      into(id),
      locked.find((r) => r.id === id),
    );
  const categories =
    input.mode === "all"
      ? new Map<string, RollbackCategory>()
      : await deps.categories(householdId, [
          ...rows.map((r) => r.id),
          ...rows.flatMap((r) => into(r.id).map((m) => m.id)),
        ]);

  const at = deps.now();
  const handOffs: TransactionHandOff[] = [];
  const handOff = async (
    action: TransactionHandOff["action"],
    before: StoredTransaction,
    after: StoredTransaction,
    extra: TransactionHandOff["audit"] = [],
    transferId?: string,
  ) => {
    const h: TransactionHandOff = {
      transactionId: after.id,
      actorAccountId: input.actorId,
      action,
      version: after.version,
      ...(transferId !== undefined ? { transferId } : {}),
      audit: [...transactionAuditValues(action, before, after), ...extra],
    };
    await tx.enqueueHandOff(householdId, h);
    handOffs.push(h);
  };
  const keptChanged: string[] = [];
  const keptTransfers: string[] = [];
  let rolledBack = 0;
  let restored = 0;
  let pairs = 0;
  // A row rolled back: hidden, out of any merge; its hand-off (with the row out of every read) reverses its event. What
  // was merged into it comes back — a manual one with its own fields and event, a replaced pending one (FR 5).
  const rollBack = async (row: RollbackRow, current: StoredTransaction): Promise<void> => {
    const next: NewStoredTransaction = {
      ...current,
      hidden: true,
      mergedInto: null,
      version: current.version + 1,
    };
    const after = await tx.update(householdId, next);
    // The statement transaction this row was merged into gives back the fingerprint, split, note and tags it took.
    const target = current.mergedInto !== null ? byId.get(current.mergedInto.toLowerCase()) : undefined;
    if (
      target &&
      !current.superseded &&
      // FIN-03@poc FR 24: the person's edits an «Очікує» row gave by «Об'єднати» stay (as its category does).
      current.mergeCarried?.into !== target.id &&
      !batchIds.has(target.id.toLowerCase()) &&
      target.sheetFingerprint === current.sheetFingerprint
    ) {
      const stripped = await tx.update(householdId, {
        ...withoutTableValues(target, current),
        version: target.version + 1,
      });
      await handOff("update", target, stripped);
    }
    await tx.markRolledBack(householdId, row.id, at);
    await handOff("rollback", current, after, [
      { field: "rolledBack", before: null, after: input.batchId, sensitive: false },
    ]);
    rolledBack += 1;
    // FIN-03@accounts FR 44: the bank's earlier version comes back and takes back what was merged into it.
    const back = into(row.id).filter((m) => !batchIds.has(m.id.toLowerCase()) && !m.rolledBack);
    const earlierRow = back.find((m) => m.superseded);
    for (const m of back) {
      if (earlierRow && !m.superseded) {
        const moved = await tx.update(householdId, {
          ...m,
          ...movedCarried(m, row.id, earlierRow.id),
          mergedInto: earlierRow.id,
          version: m.version + 1,
        });
        await handOff("merge", m, moved);
        continue;
      }
      // IMP-01@engine FR 3: the «в обробці» one comes back — the manual one it gave up is merged into it again, unless the
      // person has changed it in a way a merge would hide. Without it the bank's row is outside the balance: it was
      // «Проведена» only as the manual operation merged into it.
      const gaveBack = releasedBy(current);
      const own = gaveBack && current.mergedInto ? byId.get(current.mergedInto.toLowerCase()) : undefined;
      const again =
        own !== undefined &&
        own.source === "manual" &&
        !own.hidden &&
        own.mergedInto === null &&
        own.transfer === null &&
        own.split === null &&
        own.accountId === m.accountId &&
        own.subaccountId === m.subaccountId &&
        own.amount.equals(m.amount)
          ? own
          : null;
      const shown = await tx.update(householdId, {
        ...m,
        hidden: false,
        mergedInto: null,
        version: m.version + 1,
        ...(m.superseded ? { superseded: false } : {}),
        ...(gaveBack && again === null && m.bankStatus === "processing"
          ? { status: "pending" as const }
          : {}),
      });
      await handOff("unmerge", m, shown);
      restored += 1;
      if (again) {
        const merged = await tx.update(householdId, {
          ...again,
          hidden: true,
          mergedInto: shown.id,
          version: again.version + 1,
        });
        await handOff("merge", again, merged);
      }
    }
  };
  // A pair is unlinked, the outflow first (as «Скасувати переказ»).
  const unlink = async (link: NonNullable<RollbackRow["transfer"]>, sides: readonly RollbackRow[]) => {
    const out: StoredTransaction[] = [];
    for (const side of sides) {
      const after = await tx.update(householdId, { ...side, transfer: null, version: side.version + 1 });
      await handOff("untransfer", side, after, [], link.id);
      out.push(after);
    }
    return out;
  };
  const done = new Set<string>();
  for (const row of rows) {
    if (done.has(row.id.toLowerCase())) continue;
    const otherId = row.transfer === null ? null : otherSide(row.transfer, row.id);
    const other = otherId === null ? null : (byId.get(otherId.toLowerCase()) ?? null);
    // A transfer whose other side cannot be found stays as it is.
    if (row.transfer !== null && other === null) {
      keptTransfers.push(row.id);
      continue;
    }
    if (row.transfer !== null && other !== null && batchIds.has(other.id.toLowerCase())) {
      // IMP-16@main-flows FR 2, FR 6: a pair both of whose sides are in the batch goes as one — unlinked and both sides
      // rolled back; with «Залишити змінені» a pair of which a side was changed stays whole.
      done.add(row.id.toLowerCase()).add(other.id.toLowerCase());
      if (other.rolledBack) continue;
      if (
        input.mode === "keep-changed" &&
        (changedAfterApply(row, manualOf(row.id), categories) ||
          changedAfterApply(other, manualOf(other.id), categories))
      ) {
        keptTransfers.push(row.id, other.id);
        continue;
      }
      const link = row.transfer;
      const sidesOf = row.id.toLowerCase() === link.outflowId.toLowerCase() ? [row, other] : [other, row];
      const unlinked = await unlink(link, sidesOf);
      await tx.removeTransfer(householdId, link.id);
      for (const [i, side] of sidesOf.entries()) await rollBack(side, unlinked[i]!);
      pairs += 1;
      continue;
    }
    if (input.mode === "keep-changed" && changedAfterApply(row, manualOf(row.id), categories)) {
      keptChanged.push(row.id);
      continue;
    }
    let current: StoredTransaction = row;
    if (row.transfer !== null && other !== null) {
      // FR 6: the pair is unlinked, the outflow first (as «Скасувати переказ»); the other side goes back to «До розбору».
      const link = row.transfer;
      const sidesOf = row.id.toLowerCase() === link.outflowId.toLowerCase() ? [row, other] : [other, row];
      for (const side of sidesOf) {
        const own = side.id === row.id;
        const after = await tx.update(householdId, {
          ...side,
          transfer: null,
          review: own ? side.review : "queued",
          version: side.version + 1,
        });
        await handOff("untransfer", side, after, [], link.id);
        if (own) current = after;
      }
      await tx.removeTransfer(householdId, link.id);
    }
    await rollBack(row, current);
  }
  const result: Omit<ImportRollbackResult, "first"> = {
    mode: input.mode,
    rolledBackBy: input.actorId,
    rolledBackAt: at,
    counts: { rolledBack, kept: keptChanged.length, transfers: keptTransfers.length, restored, pairs },
    kept: [...keptChanged, ...keptTransfers].slice(0, ROLLBACK_KEPT_LISTED),
  };
  await tx.recordRollback(householdId, input.batchId, result);
  return { first: true, ...result, handOffs };
}

/**
 * IMP-16@PoC FR 4, IMP-04@PoC FR 8 (owner, 2026-11-26, decision 13): what the rollback dialog says before it is
 * confirmed — «Буде відкочено N транзакцій; змінені вручну транзакції (M) збережуться». Read only, unlocked, by the same
 * rule as `rollbackImport`: of the batch's transactions not rolled back, `transfers` are sides kept as they are (a pair
 * inside the batch of which a side was changed, with «Залишити змінені вручну» on; a transfer whose other side is missing;
 * any other pair inside the batch goes as one, `pairs`, and is counted in `transactions`; a transfer with a side outside
 * the batch is unlinked and counted in `transactions`), `changed` the ones the person changed after the apply (kept with «Залишити змінені вручну» on), and
 * `transactions` the ones rolled back with it on; with it off `transactions + changed` are. Null — rolled back already.
 * A change between this read and the rollback is the rollback's to see: its result is the count that holds.
 */
export interface RollbackPreview {
  readonly transactions: number;
  readonly changed: number;
  readonly transfers: number;
  /** IMP-16@main-flows FR 6: pairs both of whose sides are in the batch and go (their sides are in `transactions`). */
  readonly pairs: number;
  /**
   * The transactions the rollback takes with «Залишити змінені вручну» on (`keepChanged`) and off (`all`), for module
   * import-sessions' «вжито деінде» check of the accounts and categories (never sent to a client).
   */
  readonly rolling: { readonly keepChanged: readonly string[]; readonly all: readonly string[] };
}

export async function previewRollback(
  deps: Pick<ImportRollbackDeps, "categories">,
  tx: Pick<
    ImportRollbackTx,
    "rolledBackBatch" | "batchRows" | "mergedInto" | "rollbackPreviewRows" | "transferCounterparts"
  >,
  householdId: string,
  batchId: string,
): Promise<RollbackPreview | null> {
  if (await tx.rolledBackBatch(householdId, batchId)) return null;
  const batchIds = new Set((await tx.batchRows(householdId, batchId)).map((r) => r.id.toLowerCase()));
  const merged = await tx.mergedInto(householdId, [...batchIds]);
  const sides = await tx.transferCounterparts(householdId, [...batchIds]);
  const read = await tx.rollbackPreviewRows(
    householdId,
    [...new Set([...batchIds, ...merged, ...sides])].sort(),
  );
  const byId = new Map(read.map((r) => [r.id.toLowerCase(), r]));
  const rows = read.filter((r) => batchIds.has(r.id.toLowerCase()) && !r.rolledBack);
  const into = (id: string) => read.filter((m) => m.mergedInto?.toLowerCase() === id.toLowerCase());
  const categories = await deps.categories(
    householdId,
    rows.flatMap((r) => [r.id, ...into(r.id).map((m) => m.id)]),
  );
  const isChanged = (r: RollbackRow) => changedAfterApply(r, mergedTwin(into(r.id), r), categories);
  // The same rule as `rollbackImport`: a pair inside the batch goes as one (kept whole when a side was changed); a
  // transfer whose other side cannot be found stays; any other row is its own.
  const inPair = (r: RollbackRow) => {
    if (r.transfer === null) return null;
    const o = byId.get(otherSide(r.transfer, r.id).toLowerCase());
    return o && batchIds.has(o.id.toLowerCase()) && !o.rolledBack ? o : null;
  };
  const lone = rows.filter(
    (r) => r.transfer === null || (!inPair(r) && byId.has(otherSide(r.transfer, r.id).toLowerCase())),
  );
  const paired = rows.filter((r) => inPair(r) !== null);
  const keptPairs = paired.filter((r) => isChanged(r) || isChanged(inPair(r)!));
  const keptIds = new Set(keptPairs.map((r) => r.id.toLowerCase()));
  const changed = lone.filter(isChanged);
  const freePairs = paired.filter((r) => !keptIds.has(r.id.toLowerCase()));
  const loneFree = lone.filter((r) => !isChanged(r));
  const all = [...lone, ...paired].map((r) => r.id);
  const keepChanged = [...loneFree, ...freePairs].map((r) => r.id);
  return {
    transactions: loneFree.length + freePairs.length,
    changed: changed.length,
    transfers: rows.length - lone.length - freePairs.length,
    pairs: freePairs.length / 2,
    rolling: { keepChanged, all },
  };
}

/** The batch's rollback as recorded (the caller finishes its own record after a crash); null — not rolled back. */
export async function rolledBackImport(
  tx: Pick<ImportRollbackTx, "rolledBackBatch">,
  householdId: string,
  batchId: string,
): Promise<Omit<ImportRollbackResult, "first"> | null> {
  return tx.rolledBackBatch(householdId, batchId);
}
