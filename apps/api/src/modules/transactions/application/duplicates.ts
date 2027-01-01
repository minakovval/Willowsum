import {
  dismissalPair,
  dismissIssues,
  issuesOfRequest,
  mergeIssues,
  mergeRoles,
  replacesPending,
  TAGS_PER_TRANSACTION_MAX,
  waitsForBank,
  type FieldIssue,
} from "../domain/index.ts";
import { transactionAuditValues, type TransactionHandOff } from "./hand-off.ts";
import { manualFieldList } from "./manual-fields.ts";
import type { StoredTransaction } from "./stored.ts";
import { showLonelyCopies, type Caller, type TransactionsDeps, type TransactionsTx } from "./transactions.ts";
import { anyClosed, lockBoth, type InTransactions } from "./transfers.ts";

/**
 * Duplicates (FIN-03@PoC FR 11, FR 12, FR 27, edge case 4; wave 2 row 16c): «Об'єднати» of a «Можливий дубль» and
 * «Об'єднати з іншою» merge a duplicate into the transaction that stays; «Роз'єднати» gives it back; «Не дубль» keeps
 * the pair out of «Можливий дубль» for good. Only the duplicate's row changes (the one that stays keeps every field),
 * under the lock of both rows in the order of their ids, with its hand-off (ARC-04): merged, its own journal event is
 * reversed (hand-off.ts), so the operation counts once; unmerged, it is posted again. Never automatic (FR 12).
 */

export type DuplicateResult =
  | {
      readonly kind: "ok";
      /** The transaction the action was on, as it is now. */
      readonly transaction: StoredTransaction;
      /** Run them in order once the transaction has committed; the worker runs them too. Empty: nothing changed. */
      readonly handOffs: readonly TransactionHandOff[];
    }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  /** FR 38: a manual one and the bank's «Очікує» one — merged only once the bank posts it; nothing was written. */
  | { readonly kind: "pending" }
  | { readonly kind: "closed" }
  | { readonly kind: "not-found" };

async function enqueue(
  tx: TransactionsTx,
  caller: Caller,
  action: TransactionHandOff["action"],
  before: StoredTransaction,
  after: StoredTransaction,
  audit = transactionAuditValues(action, before, after),
): Promise<TransactionHandOff> {
  const handOff: TransactionHandOff = {
    transactionId: after.id,
    actorAccountId: caller.accountId,
    action,
    version: after.version,
    audit,
  };
  await tx.enqueueHandOff(caller.householdId, handOff);
  return handOff;
}

/**
 * «Об'єднати»: `duplicateId` merged into `id`, which stays — on one account with the same amount and currency, neither
 * hidden, in a transfer or merged, the duplicate not one others were merged into (domain mergeIssues). Of a manual and
 * an imported transaction the imported one stays whichever the user acted on (FR 11, FR 17, AC26; domain mergeRoles):
 * the manual one is merged into it — not a split one, whose parts would not go over — and `transactions.import-merged`
 * in the outbox gives the bank's transaction the manual one's category (module categorization). Not while the bank's one
 * is «Очікує» (FR 38, owner 2026-11-28): `pending`. Of two imported ones with one «Очікує» the posted one stays the same
 * way (FR 24) and takes the person's counterparty, description, note, tags, «Одноразова витрата», category and — the
 * amounts equal — split; a split of another amount would not go over: `split`. Where tags go over, more than 20 together
 * would not either: `too_many`. The result is the one that stays.
 */
export async function mergeDuplicate(
  deps: TransactionsDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
  duplicateId: string,
): Promise<DuplicateResult> {
  const householdId = caller.householdId;
  return inTransactions(async (tx) => {
    const [requested, other] = await lockBoth(tx, householdId, id, duplicateId);
    if (!requested) return { kind: "not-found" };
    // Another space's transaction and an unknown one answer the same (П-5).
    if (!other) return { kind: "invalid", issues: [{ field: "duplicateId", issue: "not_found" }] };
    const { kept, duplicate, swapped, intoBank } = mergeRoles(requested, other);
    // FIN-03@accounts FR 44: the bank's earlier version counts too — the rollback of the duplicate's batch would show it
    // beside the one that stays, and the operation would count twice.
    const nested = await tx.hasMergedInto(householdId, duplicate.id);
    const waits = waitsForBank(kept, duplicate);
    // FR 38: the pair's own «Очікує» issue is the refusal below; any other issue answers as before.
    // IMP-04@main-flows FR 7, AC12 (#1706): a pair an import stored as doubtful may differ in amount — «Одну» is the
    // person's answer, as «Обидві» is for `dismissDuplicate`; a pair no import stored keeps the rule.
    const [first, second] = dismissalPair(id, duplicateId);
    // Only the amount may differ: `amount_mismatch` also stands for another subaccount (currency), which stays refused.
    const amountOnly =
      kept.subaccountId === duplicate.subaccountId && kept.amount.currency === duplicate.amount.currency;
    const stored = amountOnly && (await tx.hasDoubtful(householdId, first, second));
    const issues = mergeIssues(kept, duplicate, nested).filter(
      (i) => !(waits && i.issue === "pending") && !(stored && i.issue === "amount_mismatch"),
    );
    const fromPending = replacesPending(kept, duplicate);
    // The split goes over only onto the same amount (a stored doubtful pair may differ); never lost silently.
    const splitStays =
      fromPending && duplicate.split !== null && kept.split === null && !kept.amount.equals(duplicate.amount);
    if ((intoBank && duplicate.split !== null) || splitStays)
      issues.push({ field: "duplicateId", issue: "split" });
    const tagIds = [...new Set([...kept.tagIds, ...duplicate.tagIds])];
    // BUD-13 FR 2: never dropped silently.
    if ((intoBank || fromPending) && tagIds.length > TAGS_PER_TRANSACTION_MAX)
      issues.push({ field: "duplicateId", issue: "too_many" });
    if (issues.length > 0) return { kind: "invalid", issues: issuesOfRequest(issues, swapped) };
    if (waits) return { kind: "pending" };
    if (await anyClosed(deps, tx, householdId, [kept])) return { kind: "closed" };
    const merged = await tx.update(householdId, {
      ...duplicate,
      hidden: true,
      mergedInto: kept.id,
      version: duplicate.version + 1,
    });
    const handOffs = [await enqueue(tx, caller, "merge", duplicate, merged)];
    let stays = kept;
    if (intoBank || fromPending) {
      // FR 11 «ручна транзакція зберігає … нотатки», BUD-13 FR 1 tags, BUD-06 FR 8 «Одноразова витрата»: the record that
      // stays takes them, as on an import's merge (IMP-04 FR 5); its own are kept. Texts only: no journal change.
      const note = kept.note ?? duplicate.note;
      const oneOff = kept.oneOff || duplicate.oneOff;
      // A split manual one is refused above; a pending bank one's split goes over (FR 24).
      const split = kept.split ?? duplicate.split;
      // FR 24: a name and a description the person typed on the «Очікує» one; the posted one's own changes win.
      const texts = (["counterparty", "description"] as const).filter(
        (f) => fromPending && duplicate.manualFields?.includes(f) && !kept.manualFields?.includes(f),
      );
      if (
        texts.length > 0 ||
        note !== kept.note ||
        tagIds.length !== kept.tagIds.length ||
        oneOff !== kept.oneOff ||
        split !== kept.split
      ) {
        const next = {
          ...kept,
          counterparty: texts.includes("counterparty") ? duplicate.counterparty : kept.counterparty,
          description: texts.includes("description") ? duplicate.description : kept.description,
          ...(texts.length > 0
            ? { manualFields: manualFieldList([...(kept.manualFields ?? []), ...texts]) }
            : {}),
          note,
          tagIds,
          oneOff,
          split,
          version: kept.version + 1,
        };
        stays = await tx.update(householdId, next);
        handOffs.push(await enqueue(tx, caller, "update", kept, stays));
      }
      await tx.publishImportMerged(householdId, {
        transactionId: kept.id,
        duplicateId: duplicate.id,
        actorAccountId: caller.accountId,
        mergeVersion: merged.version,
      });
    }
    return { kind: "ok", transaction: stays, handOffs };
  });
}

/**
 * «Роз'єднати» (edge case 4): on a merged duplicate it comes back alone; on the transaction that stays every duplicate
 * merged into it comes back. Each is shown again with its own fields and journal event; nothing merged — nothing changes.
 * One given back by the bank's takes back the category it gave it (`transactions.import-unmerged`, FR 11; nothing
 * carried — nothing changes); an «Очікує» one given back (FR 24) also takes back what went over from it.
 */
export async function unmergeDuplicate(
  deps: TransactionsDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
): Promise<DuplicateResult> {
  const householdId = caller.householdId;
  const pendingOutsideBalance = (await deps.pendingOutsideBalance?.(householdId)) ?? false;
  return inTransactions(async (tx) => {
    const seen = await tx.find(householdId, id);
    if (!seen) return { kind: "not-found" };
    const keptId = seen.mergedInto ?? id;
    const named = seen.mergedInto !== null ? [id] : await tx.duplicatesOf(householdId, id);
    if (named.length === 0) return { kind: "ok", transaction: seen, handOffs: [] };
    // Every row locked in the order of the ids, as a merge locks its two.
    const locked = new Map<string, StoredTransaction>();
    for (const rowId of [...new Set([keptId, ...named])].sort()) {
      const row = await tx.lock(householdId, rowId);
      if (row) locked.set(rowId, row);
    }
    let kept = locked.get(keptId);
    const duplicates = named
      .map((d) => locked.get(d))
      // FIN-03@accounts FR 44: the bank's earlier version of the one that stays is never given back.
      .filter((d): d is StoredTransaction => d?.mergedInto === keptId && !d.superseded);
    if (!kept || duplicates.length === 0) {
      const now = locked.get(id) ?? (await tx.find(householdId, id));
      return now ? { kind: "ok", transaction: now, handOffs: [] } : { kind: "not-found" };
    }
    // The duplicates' own accounts too: the one that stays may have moved to another account since the merge.
    if (await anyClosed(deps, tx, householdId, [kept, ...duplicates])) return { kind: "closed" };
    // What another duplicate that stays merged has too is not taken off (the bank's earlier version is not one).
    const stillMerged: StoredTransaction[] = [];
    for (const rowId of await tx.duplicatesOf(householdId, keptId)) {
      if (duplicates.some((d) => d.id === rowId)) continue;
      const row = await tx.find(householdId, rowId);
      if (row && !row.superseded) stillMerged.push(row);
    }
    const handOffs: TransactionHandOff[] = [];
    let result = kept;
    for (const duplicate of duplicates) {
      const row = await tx.update(householdId, {
        ...duplicate,
        hidden: false,
        mergedInto: null,
        version: duplicate.version + 1,
      });
      handOffs.push(await enqueue(tx, caller, "unmerge", duplicate, row));
      // IMP-04@main-flows FR 6, FIN-03@main-flows FR 4: the table's twin gives back what the statement side took from
      // it — the fingerprint, the split, the note and the tags it did not have of its own and nobody changed by hand.
      const twin = isTableTwin(kept, duplicate);
      // Not by the status of the one that stays: the person may have changed it since the merge.
      const fromPending =
        !twin &&
        kept.source === "imported" &&
        duplicate.source === "imported" &&
        duplicate.status === "pending";
      if (twin || fromPending) {
        const next: StoredTransaction = twin
          ? withoutTableValues(kept, duplicate)
          : withoutPendingValues(kept, duplicate, stillMerged);
        if (next !== kept) {
          const stripped = await tx.update(householdId, { ...next, version: kept.version + 1 });
          handOffs.push(await enqueue(tx, caller, "update", kept, stripped));
          kept = stripped;
          if (kept.id === id) result = stripped;
        }
      }
      // FR 11, edge case 4 (owner, 2026-11-28): the category the bank's transaction took from the manual one at the
      // merge is taken off it again (module categorization), so the expense is not counted twice in the category.
      // Every pair of the bank's one: module categorization takes off only what it remembers carrying.
      if (kept.source === "imported")
        await tx.publishImportUnmerged(householdId, {
          transactionId: kept.id,
          duplicateId: duplicate.id,
          actorAccountId: caller.accountId,
          mergeVersion: row.version,
        });
      if (row.id === id) result = row;
    }
    // IMP-01@engine FR 3: a «в обробці» row was in the balance only as the manual operation merged into it.
    if (
      pendingOutsideBalance &&
      kept.bankStatus === "processing" &&
      kept.status === "posted" &&
      duplicates.some((d) => d.source === "manual") &&
      (await tx.duplicatesOf(householdId, kept.id)).length === 0
    ) {
      const pending = await tx.update(householdId, { ...kept, status: "pending", version: kept.version + 1 });
      handOffs.push(await enqueue(tx, caller, "update", kept, pending));
      if (kept.id === result.id) result = pending;
    }
    return { kind: "ok", transaction: result, handOffs };
  });
}

/** IMP-04@main-flows FR 6: the duplicate is the table's twin of the transaction that stays (the same fingerprint). */
const isTableTwin = (kept: StoredTransaction, duplicate: StoredTransaction): boolean =>
  duplicate.source === "imported" &&
  kept.source === "imported" &&
  duplicate.sheetFingerprint != null &&
  kept.sheetFingerprint === duplicate.sheetFingerprint;

export const sameSplit = (a: StoredTransaction["split"], b: StoredTransaction["split"]): boolean =>
  a !== null &&
  b !== null &&
  a.mode === b.mode &&
  a.parts.length === b.parts.length &&
  a.parts.every(
    (p, i) =>
      p.categoryId === b.parts[i]!.categoryId &&
      p.month === b.parts[i]!.month &&
      p.amount.equals(b.parts[i]!.amount),
  );

/**
 * FIN-03@main-flows FR 4: what the statement's transaction took from the table's twin goes back with «Роз'єднати» — its
 * fingerprint, a split, a note, tags and «Одноразова витрата» that are still the twin's (a value changed by hand after the
 * merge stays on the statement's side, and so does one it had of its own). Returns `kept` itself when nothing changes.
 */
export function withoutTableValues(kept: StoredTransaction, twin: StoredTransaction): StoredTransaction {
  const byHand = new Set(kept.manualFields ?? []);
  const tagIds = byHand.has("tags") ? kept.tagIds : kept.tagIds.filter((t) => !twin.tagIds.includes(t));
  return {
    ...kept,
    sheetFingerprint: null,
    split: !byHand.has("split") && sameSplit(kept.split, twin.split) ? null : kept.split,
    note: !byHand.has("note") && twin.note !== null && kept.note === twin.note ? null : kept.note,
    tagIds,
    oneOff: !byHand.has("oneOff") && twin.oneOff ? false : kept.oneOff,
  };
}

/**
 * FIN-03@poc FR 24: what the posted transaction took from the bank's «Очікує» one goes back with «Роз'єднати», by the
 * rule of the table's twin (`withoutTableValues`); its own table fingerprint stays, and so does what a duplicate still
 * merged (`stillMerged`) has too. A description that is still the pending one's hand-typed one gives way to the bank's
 * own; the bank's counterparty is not stored apart from the row, so that one stays. Returns `kept` itself when nothing
 * changes.
 */
export function withoutPendingValues(
  kept: StoredTransaction,
  pending: StoredTransaction,
  stillMerged: readonly StoredTransaction[],
): StoredTransaction {
  const stripped = withoutTableValues(kept, pending);
  const typed = (t: StoredTransaction) =>
    t.manualFields?.includes("description") === true && t.description === kept.description;
  // Of two «Очікує» nothing went over: the one that stays is not posted, and nobody changed its status.
  const bankPosted = kept.status === "posted" || kept.manualFields?.includes("status") === true;
  const description =
    bankPosted && typed(pending) && !stillMerged.some(typed)
      ? (kept.bankDescription ?? null)
      : kept.description;
  const next: StoredTransaction = {
    ...stripped,
    sheetFingerprint: kept.sheetFingerprint,
    split: stillMerged.some((d) => sameSplit(kept.split, d.split)) ? kept.split : stripped.split,
    note: stillMerged.some((d) => d.note === kept.note) ? kept.note : stripped.note,
    tagIds: kept.tagIds.filter(
      (t) => stripped.tagIds.includes(t) || stillMerged.some((d) => d.tagIds.includes(t)),
    ),
    oneOff: stillMerged.some((d) => d.oneOff) ? kept.oneOff : stripped.oneOff,
    description,
    ...(description !== kept.description
      ? { manualFields: (kept.manualFields ?? []).filter((f) => f !== "description") }
      : {}),
  };
  const same =
    next.split === kept.split &&
    next.note === kept.note &&
    next.tagIds.length === kept.tagIds.length &&
    next.oneOff === kept.oneOff &&
    next.description === kept.description;
  return same ? kept : next;
}

/**
 * «Не дубль» (FR 12): the mark is taken off the pair and never put on it again. The pair must be one that could be a
 * duplicate (one account, the same amount and currency; domain dismissIssues), neither merged. Twice: nothing changes.
 * The audit entry is the transaction's the action was on (`notDuplicateOf`). FR 35 (owner, 2026-11-15, #281 item 5): a
 * side hidden as a duplicate is shown again in the same transaction when no other pair is left to it, so «Не дубль»
 * never leaves a real operation out of the balance. Under the space's lock of duplicates first, then both rows.
 */
export async function dismissDuplicate(
  deps: TransactionsDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
  counterpartId: string,
): Promise<DuplicateResult> {
  const householdId = caller.householdId;
  return inTransactions(async (tx) => {
    await tx.lockDuplicates(householdId);
    const [current, counterpart] = await lockBoth(tx, householdId, id, counterpartId);
    if (!current) return { kind: "not-found" };
    if (!counterpart) return { kind: "invalid", issues: [{ field: "counterpartId", issue: "not_found" }] };
    const [first, second] = dismissalPair(id, counterpartId);
    // IMP-04@main-flows AC12: a pair an import stored as doubtful may differ in amount — «Обидві» is the person's answer.
    const stored = await tx.hasDoubtful(householdId, first, second);
    const issues = dismissIssues(current, counterpart).filter(
      (i) => !(stored && i.issue === "amount_mismatch"),
    );
    for (const [field, side] of [
      ["transactionId", current],
      ["counterpartId", counterpart],
    ] as const)
      if (side.mergedInto !== null) issues.push({ field, issue: "merged" });
    if (issues.length > 0) return { kind: "invalid", issues };
    if (await anyClosed(deps, tx, householdId, [current])) return { kind: "closed" };
    if (!(await tx.insertDismissal(householdId, first, second)))
      return { kind: "ok", transaction: current, handOffs: [] };
    const row = await tx.update(householdId, { ...current, version: current.version + 1 });
    const audit = [{ field: "notDuplicateOf", before: null, after: counterpartId, sensitive: false }];
    const dismissed = await enqueue(tx, caller, "not-duplicate", current, row, audit);
    const shown = await showLonelyCopies(deps, tx, caller, [id, counterpartId]);
    return {
      kind: "ok",
      transaction: shown.rows.get(id) ?? row,
      handOffs: [dismissed, ...shown.handOffs],
    };
  });
}
