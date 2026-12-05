import { AUDIT_MASK } from "../../audit/index.ts";
import {
  noteText,
  tagKey,
  tagName,
  tagNames,
  TAGS_PER_TRANSACTION_MAX,
  type FieldIssue,
} from "../domain/index.ts";
import {
  changeRow,
  type Caller,
  type SystemCaller,
  type TransactionResult,
  type TransactionsDeps,
  type TransactionsTx,
} from "./transactions.ts";
import type { TagAudit, TransactionHandOff } from "./hand-off.ts";
import { withManualEdit } from "./manual-fields.ts";

/**
 * The attributes of a transaction (BUD-13@PoC FR 1, FR 2, FR 5; wave 2 row 21): «Нотатка» and «Теги», and the space's
 * tags — renamed (onto another's name: merged), deleted from every transaction. No flags (FR 3) and no attachments
 * (FR 4) in this release.
 *
 * Locks, always in this order: the tags (`TagsTx.ensure` and `lockTags`, in the order of their ids), then the
 * transaction rows. A tag is attached only while its row is locked for share, and renamed, merged or deleted only while
 * it is locked for update, so a deleted tag is never left on a transaction.
 *
 * A change of one transaction's attributes is an `update` of the transaction with its hand-off (application/hand-off.ts:
 * the audit entry with `note` masked and `tags` as their ids; the journal unchanged). A change of a tag is its own audit
 * entry `transactions.tag` (job `transactions.tag-audit`), and each transaction that carried the tag gets a new version
 * (a bulk action's «Відмінити» does not restore one changed since, DAT-03 FR 9).
 */

export interface Tag {
  readonly id: string;
  readonly name: string;
  readonly version: number;
}

export interface TagsTx {
  /**
   * The space's tags of `names` by their keys, created when missing (with the name given), each locked for share until
   * the transaction ends; the map is by key.
   */
  ensure(householdId: string, names: readonly string[], newId: () => string): Promise<Map<string, Tag>>;
  /** The names of `ids` that are tags of the space (no lock); missing ids are absent. */
  names(householdId: string, ids: readonly string[]): Promise<Map<string, string>>;
  /** The tags `ids` of the space, locked for update in the order of their ids; missing ids are absent. */
  lockTags(householdId: string, ids: readonly string[]): Promise<Map<string, Tag>>;
  /** The tag of the space with this key (no lock), or null. */
  byKey(householdId: string, key: string): Promise<Tag | null>;
  rename(householdId: string, id: string, name: string, key: string): Promise<Tag>;
  /**
   * Every transaction of the space with the tag `fromId`: it is replaced by `toId` (kept once) or, with null, removed;
   * each such transaction gets a new version. Returns how many.
   */
  retag(householdId: string, fromId: string, toId: string | null): Promise<number>;
  remove(householdId: string, id: string): Promise<void>;
  /** ARC-04 FR 2: the tag change's audit entry, enqueued in this transaction. */
  enqueueTagAudit(householdId: string, entry: TagAudit): Promise<void>;
}

/** The fields of «Нотатка» and «Теги» that were sent; absent ones keep their value. */
export interface AttributesChange {
  /** null or empty removes the note. */
  readonly note?: string | null | undefined;
  /** The transaction's tags by name, replacing its tags; [] removes them. */
  readonly tags?: readonly string[] | undefined;
}

/**
 * The transaction's tags as the space's tag ids: the names checked (FR 2), each tag found by its key or created, in
 * the order given; at most 20.
 */
export async function resolveTags(
  tags: TagsTx,
  householdId: string,
  names: readonly string[],
  newId: () => string,
): Promise<string[] | FieldIssue> {
  const checked = tagNames(names);
  if ("issue" in checked) return checked.issue;
  const byKey = await tags.ensure(householdId, checked.names, newId);
  return checked.names.map((n) => byKey.get(tagKey(n))!.id);
}

/** «Зберегти» of «Нотатка» and «Теги» in the transaction's details (FR 1, FR 2, AC1). */
export async function setAttributes(
  deps: TransactionsDeps,
  tx: TransactionsTx,
  tags: TagsTx,
  caller: Caller,
  id: string,
  change: AttributesChange,
): Promise<TransactionResult> {
  const issues: FieldIssue[] = [];
  const note = change.note === undefined || change.note === null ? change.note : noteText(change.note);
  if (note === undefined && change.note !== undefined) issues.push({ field: "note", issue: "invalid" });
  const checked = change.tags === undefined ? undefined : tagNames(change.tags);
  if (checked && "issue" in checked) issues.push(checked.issue);
  if (issues.length > 0) return { kind: "invalid", issues };
  // Before any tag is created: a transaction that is not there (or not to be changed) creates none.
  const seen = await tx.find(caller.householdId, id);
  if (!seen) return { kind: "not-found" };
  if (seen.mergedInto !== null) return { kind: "merged" };
  // The tags locked before the row (the order of every tag change, see above).
  const tagIds =
    change.tags === undefined
      ? undefined
      : await resolveTags(tags, caller.householdId, change.tags, deps.newId);
  if (tagIds !== undefined && !Array.isArray(tagIds)) return { kind: "invalid", issues: [tagIds] };
  return changeRow(deps, tx, caller, id, "update", (current) => {
    const next = {
      ...current,
      note: change.note === undefined ? current.note : (note ?? null),
      tagIds: tagIds ?? current.tagIds,
    };
    const same =
      next.note === current.note &&
      next.tagIds.length === current.tagIds.length &&
      next.tagIds.every((t, i) => t === current.tagIds[i]);
    // NFR-05@PoC v2 FR 7: a person's note or tags on an imported row are changes by hand.
    return same ? null : withManualEdit(current, next);
  });
}

/**
 * BUD-06@PoC FR 8, AC4 «Одноразова витрата» in the transaction's details: the person marks (or unmarks) an expense; it
 * stays in the fact of its period, and the averages leave it out (`BudgetTransactions`, `GoalTransactions`). An `update`
 * of the transaction with its audit entry (field `oneOff`); the journal unchanged; the same value — nothing. Only an
 * expense (a negative amount) is marked — an income is 400 `oneOff: not_expense`; a side of a transfer between own
 * accounts is neither income nor expense — 409 `TRANSACTION_IN_TRANSFER`. Unmarking is always allowed.
 */
export async function setOneOff(
  deps: TransactionsDeps,
  tx: TransactionsTx,
  caller: Caller,
  id: string,
  oneOff: boolean,
): Promise<TransactionResult> {
  return changeRow(deps, tx, caller, id, "update", (current) => {
    if (current.oneOff === oneOff) return null;
    if (oneOff && current.transfer !== null) return "in-transfer";
    if (oneOff && !current.amount.isNegative()) return [{ field: "oneOff", issue: "not_expense" }];
    return withManualEdit(current, { ...current, oneOff });
  });
}

export type TagResult =
  | { readonly kind: "ok"; readonly tag: Tag; readonly audit: readonly TagAudit[] }
  | { readonly kind: "invalid"; readonly issues: readonly FieldIssue[] }
  | { readonly kind: "not-found" };

/**
 * «Перейменувати» a tag (FR 2): onto a name no other tag of the space has (without regard to case) — the tag's new name;
 * onto another tag's name — the two are merged: that tag stays, every transaction of this one gets it (once), this one
 * goes. The same name — nothing.
 */
export async function renameTag(tags: TagsTx, caller: Caller, id: string, text: string): Promise<TagResult> {
  const name = tagName(text);
  if (name === undefined) return { kind: "invalid", issues: [{ field: "name", issue: "invalid" }] };
  const other = await tags.byKey(caller.householdId, tagKey(name));
  const locked = await tags.lockTags(caller.householdId, other && other.id !== id ? [id, other.id] : [id]);
  const tag = locked.get(id);
  if (!tag) return { kind: "not-found" };
  // The other tag, if it still has the name now that it is locked (it may have been renamed away meanwhile).
  const lockedOther = other && other.id !== id ? locked.get(other.id) : undefined;
  const target = lockedOther && tagKey(lockedOther.name) === tagKey(name) ? lockedOther : undefined;
  const actorAccountId = caller.accountId;
  if (!target) {
    // The other tag went meanwhile, or none has the name: a rename (the case may change, FR 2).
    if (tag.name === name) return { kind: "ok", tag, audit: [] };
    const renamed = await tags.rename(caller.householdId, id, name, tagKey(name));
    await tags.retag(caller.householdId, id, id);
    const entry: TagAudit = {
      tagId: id,
      actorAccountId,
      action: "update",
      key: `transactions.tag.rename:${id}:${renamed.version}`,
      changes: [{ field: "name", before: AUDIT_MASK, after: AUDIT_MASK, sensitive: true }],
    };
    await tags.enqueueTagAudit(caller.householdId, entry);
    return { kind: "ok", tag: renamed, audit: [entry] };
  }
  const moved = await tags.retag(caller.householdId, id, target.id);
  await tags.remove(caller.householdId, id);
  const entry: TagAudit = {
    tagId: id,
    actorAccountId,
    action: "delete",
    key: `transactions.tag.merge:${id}:${tag.version}`,
    changes: [
      { field: "name", before: AUDIT_MASK, after: null, sensitive: true },
      { field: "mergedInto", before: null, after: target.id, sensitive: false },
      { field: "transactions", before: String(moved), after: null, sensitive: false },
    ],
  };
  await tags.enqueueTagAudit(caller.householdId, entry);
  return { kind: "ok", tag: target, audit: [entry] };
}

/** «Видалити тег» (FR 2, AC6): after the confirmation with the count, the tag is taken off every transaction. */
export async function deleteTag(
  tags: TagsTx,
  caller: Caller,
  id: string,
): Promise<
  { readonly kind: "ok"; readonly removed: number; readonly audit: TagAudit } | { readonly kind: "not-found" }
> {
  const tag = (await tags.lockTags(caller.householdId, [id])).get(id);
  if (!tag) return { kind: "not-found" };
  const removed = await tags.retag(caller.householdId, id, null);
  await tags.remove(caller.householdId, id);
  const audit: TagAudit = {
    tagId: id,
    actorAccountId: caller.accountId,
    action: "delete",
    key: `transactions.tag.delete:${id}:${tag.version}`,
    changes: [
      { field: "name", before: AUDIT_MASK, after: null, sensitive: true },
      { field: "transactions", before: String(removed), after: null, sensitive: false },
    ],
  };
  await tags.enqueueTagAudit(caller.householdId, audit);
  return { kind: "ok", removed, audit };
}

/** A category rule's tags on one transaction (BUD-14@PoC FR 5, FR 7, FR 9), the names before and after. */
export type RuleTagsResult =
  | {
      readonly kind: "changed";
      readonly before: string[];
      readonly after: string[];
      readonly handOff: TransactionHandOff | null;
    }
  | { readonly kind: "unchanged" }
  /** Not there, a merged duplicate, a closed account, more than 20 tags or an invalid name: the tags stay. */
  | { readonly kind: "refused" };

const namesOf = async (tags: TagsTx, householdId: string, ids: readonly string[]) => {
  const names = await tags.names(householdId, ids);
  return ids.filter((t) => names.has(t)).map((t) => names.get(t)!);
};

const sameKeys = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((n, i) => tagKey(n) === tagKey(b[i]!));

/**
 * BUD-14@PoC FR 5, FR 9: «Застосувати» a category rule's tags — added after the transaction's own, the same tag once
 * (without regard to case), created in the space when missing; the rules of one change of the attributes (a merged
 * duplicate and a closed account are refused, at most 20 tags) with its hand-off (the audit entry: the system's on a
 * new transaction, the user's on «Застосувати до N наявних…»). The transaction's category is not this module's.
 */
export async function addRuleTags(
  deps: Pick<TransactionsDeps, "accounts" | "newId">,
  tx: TransactionsTx,
  tags: TagsTx,
  caller: Caller | SystemCaller,
  id: string,
  names: readonly string[],
): Promise<RuleTagsResult> {
  const checked = tagNames(names);
  if ("issue" in checked || checked.names.length === 0) return { kind: "refused" };
  const seen = await tx.find(caller.householdId, id);
  if (!seen || seen.mergedInto !== null) return { kind: "refused" };
  // Only a change that will be made creates a missing tag (review of #492): not when the transaction has the rule's
  // tags already, would pass 20 tags or is in a closed account. Read without the row's lock; under it, the change
  // below decides again.
  const have = new Set((await namesOf(tags, caller.householdId, seen.tagIds)).map(tagKey));
  const missing = checked.names.filter((n) => !have.has(tagKey(n)));
  if (missing.length === 0) return { kind: "unchanged" };
  if (seen.tagIds.length + missing.length > TAGS_PER_TRANSACTION_MAX) return { kind: "refused" };
  if ((await deps.accounts.postingAccount(caller.householdId, seen.accountId))?.status === "closed")
    return { kind: "refused" };
  // The tags locked before the row (the order of every tag change, see above).
  const added = await resolveTags(tags, caller.householdId, checked.names, deps.newId);
  if (!Array.isArray(added)) return { kind: "refused" };
  let before: string[] = [];
  let tooMany = false;
  const result = await changeRow(deps, tx, caller, id, "update", async (current) => {
    before = await namesOf(tags, caller.householdId, current.tagIds);
    const next = [...current.tagIds, ...added.filter((t) => !current.tagIds.includes(t))];
    if (next.length === current.tagIds.length) return null;
    tooMany = next.length > TAGS_PER_TRANSACTION_MAX;
    return tooMany ? null : { ...current, tagIds: next };
  });
  if (result.kind !== "ok" || tooMany) return { kind: "refused" };
  if (result.handOff === null) return { kind: "unchanged" };
  return {
    kind: "changed",
    before,
    after: await namesOf(tags, caller.householdId, result.transaction.tagIds),
    handOff: result.handOff,
  };
}

/**
 * BUD-21@PoC FR 17, FR 26 (row 237): the tags of rules accepted from a history file — each one the space has not got is
 * created at the acceptance (named as the rule names it), with its audit entry `create` (the name masked). Returns how
 * many were created; invalid names — none.
 */
export async function createAcceptedTags(
  tags: TagsTx,
  householdId: string,
  actorAccountId: string,
  names: readonly string[],
  newId: () => string,
): Promise<number> {
  // The names of every accepted rule together: each checked on its own (a rule has at most 20, the acceptance many
  // rules — `tagNames` is the limit of one transaction); an invalid name is left out, the others are still created.
  const valid = new Map<string, string>();
  for (const raw of names) {
    const name = tagName(raw);
    if (name !== undefined && !valid.has(tagKey(name))) valid.set(tagKey(name), name);
  }
  const missing: string[] = [];
  for (const name of valid.values())
    if ((await tags.byKey(householdId, tagKey(name))) === null) missing.push(name);
  if (missing.length === 0) return 0;
  const ids = new Map<string, string>();
  const made = await tags.ensure(householdId, missing, () => {
    const id = newId();
    ids.set(id, id);
    return id;
  });
  let created = 0;
  for (const tag of made.values()) {
    // Only the tags this call inserted (another request may have created one in between).
    if (!ids.has(tag.id)) continue;
    created += 1;
    await tags.enqueueTagAudit(householdId, {
      tagId: tag.id,
      actorAccountId,
      action: "create",
      key: `transactions.tag.create:${tag.id}`,
      changes: [{ field: "name", before: null, after: AUDIT_MASK, sensitive: true }],
    });
  }
  return created;
}

/**
 * BUD-14@PoC FR 7, EC5: «Відмінити» of a rule's run gives the transaction its tags back (`next`) only while they are
 * still the ones the run left (`expected`, by key and order); a change since is kept (`changed`). `again` (#504): the
 * undo's intent saw `expected`, so tags already `next` were given back by an attempt that rolled back — `restored`.
 */
export async function restoreRuleTags(
  deps: Pick<TransactionsDeps, "accounts" | "newId">,
  tx: TransactionsTx,
  tags: TagsTx,
  caller: Caller,
  id: string,
  expected: readonly string[],
  next: readonly string[],
  again = false,
): Promise<{ readonly kind: "restored" | "changed"; readonly handOff: TransactionHandOff | null }> {
  const seen = await tx.find(caller.householdId, id);
  if (!seen || seen.mergedInto !== null) return { kind: "changed", handOff: null };
  // The tags given back are the space's tags still there: one deleted since the run is not created again, the record
  // stays as it is (review of #492). Locked before the row, in the order of their ids (the order of every tag change).
  const found = await Promise.all(next.map((n) => tags.byKey(caller.householdId, tagKey(n))));
  if (found.some((t) => t === null)) return { kind: "changed", handOff: null };
  const nextIds = found.map((t) => t!.id);
  const locked = await tags.lockTags(caller.householdId, [...new Set(nextIds)].sort());
  if (nextIds.some((t) => !locked.has(t))) return { kind: "changed", handOff: null };
  let stale = false;
  const result = await changeRow(deps, tx, caller, id, "update", async (current) => {
    const now = await namesOf(tags, caller.householdId, current.tagIds);
    // #504: already given back by this undo's attempt that rolled back; nothing to change. Without `again`, tags
    // already `next` were changed by hand before «Відмінити»: kept, «не відновлено».
    if (again && sameKeys(now, next)) return null;
    if (!sameKeys(now, expected)) {
      stale = true;
      return null;
    }
    return { ...current, tagIds: nextIds };
  });
  if (result.kind !== "ok" || stale) return { kind: "changed", handOff: null };
  return { kind: "restored", handOff: result.handOff };
}
