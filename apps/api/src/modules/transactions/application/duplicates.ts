import {
  dismissalPair,
  dismissIssues,
  issuesOfRequest,
  mergeIssues,
  mergeRoles,
  pendingBesidePosted,
  personTexts,
  staysOnPending,
  TAGS_PER_TRANSACTION_MAX,
  waitsForBank,
  type FieldIssue,
} from "../domain/index.ts";
import { transactionAuditValues, type TransactionHandOff } from "./hand-off.ts";
import { manualFieldList } from "./manual-fields.ts";
import type { MergeCarried, StoredTransaction } from "./stored.ts";
import { showLonelyCopies, type Caller, type TransactionsDeps, type TransactionsTx } from "./transactions.ts";
import { anyClosed, lockBoth, type InTransactions } from "./transfers.ts";

/**
 * Duplicates (FIN-03@PoC FR 11, FR 12, FR 27, edge case 4; wave 2 row 16c): «Об'єднати» of a «Можливий дубль» and
 * «Об'єднати з іншою» merge a duplicate into the transaction that stays; «Роз'єднати» gives it back; «Не дубль» keeps
 * the pair out of «Можливий дубль» for good. The one that stays keeps every field of its own and takes what a manual or
 * an «Очікує» duplicate holds of the person's. Under the lock of both rows in the order of their ids, each with its
 * hand-off (ARC-04): merged, the duplicate's own journal event is reversed (hand-off.ts), so the operation counts once;
 * unmerged, it is posted again. Never automatic (FR 12).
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
 * FR 24: whether another module keeps a person's entry on the transaction that «Об'єднати» cannot carry — a settled charge,
 * a confirmed «повернення»; not wired — taken as yes.
 */
async function heldElsewhere(deps: TransactionsDeps, householdId: string, id: string): Promise<boolean> {
  const elsewhere = deps.enteredElsewhere;
  if (!elsewhere) return true;
  const key = id.toLowerCase();
  return (await elsewhere.charge(householdId, key)) || elsewhere.refundPair(householdId, key);
}

/**
 * «Об'єднати»: `duplicateId` merged into `id`, which stays — on one account with the same amount and currency, neither
 * hidden, in a transfer or merged, the duplicate not one others were merged into (domain mergeIssues). Of a manual and
 * an imported transaction the imported one stays whichever the user acted on (FR 11, FR 17, AC26; domain mergeRoles):
 * the manual one is merged into it — not a split one, whose parts would not go over — and `transactions.import-merged`
 * in the outbox gives the bank's transaction the manual one's category (module categorization). Not while the bank's one
 * is «Очікує» (FR 38, owner 2026-11-28): `pending`. FR 24: of the bank's «Очікує» and «Проведена» ones the posted one
 * stays, whichever the user acted on, and takes the person's counterparty, description, note, tags, «Одноразова
 * витрата», category and — the amounts equal — split; its own win. What would not go over is never hidden silently:
 * `pending` (staysOnPending, heldElsewhere), `split` (another amount), `too_many` (over 20 tags together, a manual one's
 * too). The result is the one that stays.
 */
export async function mergeDuplicate(
  deps: TransactionsDeps,
  inTransactions: InTransactions,
  caller: Caller,
  id: string,
  duplicateId: string,
): Promise<DuplicateResult> {
  const householdId = caller.householdId;
  // Read before this transaction opens: «Зарахувати за місяць» holds a `recurring` connection while it asks for a
  // `transactions` one (a refund pair — a `transfer-matching` one), so asking for it while holding ours could leave both
  // pools waiting on each other. Which of the two is «Очікує» is known only under the lock: both are read.
  const requestedHeld = await heldElsewhere(deps, householdId, id);
  const otherHeld = await heldElsewhere(deps, householdId, duplicateId);
  return inTransactions(async (tx) => {
    const [requested, other] = await lockBoth(tx, householdId, id, duplicateId);
    if (!requested) return { kind: "not-found" };
    // Another space's transaction and an unknown one answer the same (П-5).
    if (!other) return { kind: "invalid", issues: [{ field: "duplicateId", issue: "not_found" }] };
    const onPending = pendingBesidePosted(requested, other);
    const fixed = onPending
      ? requestedHeld || staysOnPending(requested) || (await tx.hasMergedInto(householdId, requested.id))
      : otherHeld || staysOnPending(other);
    const postedStays = onPending && !fixed;
    const { kept, duplicate, swapped, intoBank } = mergeRoles(requested, other, postedStays);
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
    const fromPending = pendingBesidePosted(duplicate, kept);
    if (fromPending && fixed) issues.push({ field: "duplicateId", issue: "pending" });
    const splitLost =
      duplicate.split !== null &&
      (intoBank || (fromPending && kept.split === null && !kept.amount.equals(duplicate.amount)));
    if (splitLost) issues.push({ field: "duplicateId", issue: "split" });
    const tagIds = [...new Set([...kept.tagIds, ...duplicate.tagIds])];
    if ((intoBank || fromPending) && tagIds.length > TAGS_PER_TRANSACTION_MAX)
      issues.push({ field: "duplicateId", issue: "too_many" });
    if (issues.length > 0) return { kind: "invalid", issues: issuesOfRequest(issues, swapped) };
    if (waits) return { kind: "pending" };
    if (await anyClosed(deps, tx, householdId, [kept])) return { kind: "closed" };
    const mergeCarried = fromPending
      ? carriedOver(kept, duplicate, await mergedRows(tx, householdId, kept.id))
      : null;
    const merged = await tx.update(householdId, {
      ...duplicate,
      hidden: true,
      mergedInto: kept.id,
      mergeCarried,
      version: duplicate.version + 1,
    });
    const handOffs = [await enqueue(tx, caller, "merge", duplicate, merged)];
    let stays = kept;
    if (intoBank || fromPending) {
      // FR 11 «ручна транзакція зберігає … нотатки», BUD-13 FR 1 tags, BUD-06 FR 8 «Одноразова витрата»: the record that
      // stays takes them, as on an import's merge (IMP-04 FR 5); its own are kept. Texts only: no journal change.
      const note = kept.note ?? duplicate.note;
      const oneOff = kept.oneOff || duplicate.oneOff;
      // FR 24: a split manual one is refused above; an «Очікує» one's goes over, as do the texts the person typed on it.
      const split = kept.split ?? duplicate.split;
      const texts = mergeCarried?.fields.filter(isText).filter((f) => !personTexts(kept).includes(f)) ?? [];
      if (
        texts.length > 0 ||
        note !== kept.note ||
        tagIds.length !== kept.tagIds.length ||
        oneOff !== kept.oneOff ||
        split !== kept.split
      ) {
        stays = await tx.update(householdId, {
          ...kept,
          ...Object.fromEntries(texts.map((f) => [f, duplicate[f]])),
          manualFields: manualFieldList([...(kept.manualFields ?? []), ...texts]),
          note,
          tagIds,
          oneOff,
          split,
          version: kept.version + 1,
        });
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
 * One given back by the bank's takes back the category it gave it (`transactions.import-unmerged`, FR 11; nothing carried —
 * nothing changes), an «Очікує» one also what went over from it (`mergeCarried`, FR 24).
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
    const given = new Set(duplicates.map((d) => d.id));
    const stillMerged = (await mergedRows(tx, householdId, keptId)).filter((m) => !given.has(m.id));
    const handOffs: TransactionHandOff[] = [];
    let result = kept;
    for (const duplicate of duplicates) {
      const row = await tx.update(householdId, {
        ...duplicate,
        hidden: false,
        mergedInto: null,
        mergeCarried: null,
        version: duplicate.version + 1,
      });
      handOffs.push(await enqueue(tx, caller, "unmerge", duplicate, row));
      // IMP-04@main-flows FR 6, FIN-03@main-flows FR 4: the table's twin gives back what the statement side took from
      // it — the fingerprint, the split, the note and the tags it did not have of its own and nobody changed by hand.
      // FR 24: an «Очікує» one merged by the person gives back what its record says, never by comparing values alone.
      const recorded = duplicate.mergeCarried?.into === kept.id;
      if (recorded || isTableTwin(kept, duplicate)) {
        const next: StoredTransaction = recorded
          ? withoutPendingValues(kept, duplicate, stillMerged)
          : withoutTableValues(kept, duplicate);
        if (next !== kept) {
          const stripped = await tx.update(householdId, { ...next, version: kept.version + 1 });
          handOffs.push(await enqueue(tx, caller, "update", kept, stripped));
          kept = stripped;
          if (kept.id === id) result = stripped;
        }
      }
      // FR 11, edge case 4 (owner, 2026-11-28): the category the bank's transaction took from the duplicate at the merge
      // is taken off it again, so the expense is not counted twice in the category; module categorization takes off
      // only what it remembers carrying.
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

/** The transactions merged into `id` (the bank's earlier version is not one); read under the lock of `id`. */
async function mergedRows(tx: TransactionsTx, householdId: string, id: string): Promise<StoredTransaction[]> {
  const rows: StoredTransaction[] = [];
  for (const rowId of await tx.duplicatesOf(householdId, id)) {
    const row = await tx.find(householdId, rowId);
    if (row) rows.push(row);
  }
  return rows;
}

type CarriedField = MergeCarried["fields"][number];

const isText = (f: CarriedField): f is "counterparty" | "description" =>
  f === "counterparty" || f === "description";

const sameValue = (a: StoredTransaction, b: StoredTransaction, field: CarriedField) =>
  field === "split" ? sameSplit(a.split, b.split) : a[field] === b[field];

/**
 * Changed by hand on `kept` after the merge the record is of: marked now and not marked then. A mark from before the merge
 * says nothing about the carried value, nor does a text's: the merge itself marks it.
 */
const changedAfter = (kept: StoredTransaction, carried: MergeCarried, field: CarriedField | "tags") =>
  field !== "counterparty" &&
  field !== "description" &&
  kept.manualFields?.includes(field) === true &&
  !carried.byHand.includes(field);

/** The value `field` of `kept` is still the one its duplicate `from` gave it, by the record of their merge. */
const gave = (kept: StoredTransaction, from: StoredTransaction, field: CarriedField) =>
  from.mergeCarried?.into === kept.id &&
  from.mergeCarried.fields.includes(field) &&
  sameValue(kept, from, field) &&
  !changedAfter(kept, from.mergeCarried, field);

const gaveTag = (kept: StoredTransaction, from: StoredTransaction, tagId: string) =>
  from.mergeCarried?.into === kept.id &&
  from.mergeCarried.tagIds.includes(tagId) &&
  !changedAfter(kept, from.mergeCarried, "tags");

/**
 * FR 24: the record of what goes over from `pending` to `kept` — never a value `kept` had of its own. A value `kept` has
 * only from another «Очікує» one still merged into it (`others`) is this one's too, with what it replaced.
 */
function carriedOver(
  kept: StoredTransaction,
  pending: StoredTransaction,
  others: readonly StoredTransaction[],
): MergeCarried {
  const own = personTexts(kept);
  const fields = new Set<CarriedField>(personTexts(pending).filter((f) => !own.includes(f)));
  if (kept.note === null && pending.note !== null) fields.add("note");
  if (!kept.oneOff && pending.oneOff) fields.add("oneOff");
  if (kept.split === null && pending.split !== null) fields.add("split");
  const tagIds = new Set(pending.tagIds.filter((t) => !kept.tagIds.includes(t)));
  let { counterparty, description } = kept;
  for (const other of others) {
    for (const field of other.mergeCarried?.fields ?? []) {
      if (fields.has(field) || !gave(kept, other, field) || !sameValue(kept, pending, field)) continue;
      if (isText(field) && !personTexts(pending).includes(field)) continue;
      fields.add(field);
      const bank = other.mergeCarried!.completed ?? other.mergeCarried!;
      if (field === "counterparty") counterparty = bank.counterparty;
      if (field === "description") description = bank.description;
    }
    for (const t of pending.tagIds) if (gaveTag(kept, other, t)) tagIds.add(t);
  }
  const byHand = manualFieldList(kept.manualFields ?? []);
  return { into: kept.id, fields: [...fields], tagIds: [...tagIds], byHand, counterparty, description };
}

/**
 * FR 24: what `kept` took from the «Очікує» one (`mergeCarried`) goes back with «Роз'єднати», and the bank's texts are its
 * own again. Stays: what it had of its own, what was changed by hand after the merge, and what a duplicate still merged
 * gave it too (one without a record — what it has). Returns `kept` itself when nothing changes.
 */
function withoutPendingValues(
  kept: StoredTransaction,
  pending: StoredTransaction,
  stillMerged: readonly StoredTransaction[],
): StoredTransaction {
  const carried = pending.mergeCarried!;
  const bank = carried.completed ?? carried;
  const back = new Set(
    carried.fields.filter(
      (f) =>
        gave(kept, pending, f) &&
        !stillMerged.some((d) => (d.mergeCarried ? gave(kept, d, f) : sameValue(kept, d, f))),
    ),
  );
  const tagIds = kept.tagIds.filter(
    (t) =>
      !gaveTag(kept, pending, t) ||
      stillMerged.some((d) => (d.mergeCarried ? gaveTag(kept, d, t) : d.tagIds.includes(t))),
  );
  if (back.size === 0 && tagIds.length === kept.tagIds.length) return kept;
  return {
    ...kept,
    counterparty: back.has("counterparty") ? bank.counterparty : kept.counterparty,
    description: back.has("description") ? bank.description : kept.description,
    note: back.has("note") ? null : kept.note,
    oneOff: back.has("oneOff") ? false : kept.oneOff,
    split: back.has("split") ? null : kept.split,
    tagIds,
    manualFields: (kept.manualFields ?? []).filter(
      (f) => !back.has(f as CarriedField) || !isText(f as CarriedField),
    ),
  };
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
