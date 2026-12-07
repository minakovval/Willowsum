import type { NewStoredTransaction, StoredTransaction } from "./stored.ts";

import { MANUAL_FIELDS, type ManualField } from "./manual-field-names.ts";

export { MANUAL_FIELDS, type ManualField };

/** The fields a person's own change of an imported row carries over when the bank posts a pending row (FR 7). */
export const CARRIED_TO_POSTED: readonly ManualField[] = [
  "counterparty",
  "description",
  "note",
  "tags",
  "oneOff",
  "split",
];

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The fields `next` changes of `current` (the split only as `also` names it: a write may rebuild it unchanged). */
function changed(current: StoredTransaction, next: NewStoredTransaction): ManualField[] {
  const out: ManualField[] = [];
  if (next.subaccountId !== current.subaccountId || next.accountId !== current.accountId) out.push("account");
  if (!next.amount.equals(current.amount)) out.push("amount");
  if (next.date !== current.date) out.push("date");
  if (next.counterparty !== current.counterparty) out.push("counterparty");
  if (next.description !== current.description) out.push("description");
  if (next.status !== current.status) out.push("status");
  if (next.note !== current.note) out.push("note");
  if (!sameIds(next.tagIds, current.tagIds)) out.push("tags");
  if (next.oneOff !== current.oneOff) out.push("oneOff");
  return out;
}

/** The list in the order of MANUAL_FIELDS, each once. */
export function manualFieldList(fields: Iterable<string>): ManualField[] {
  const set = new Set(fields);
  return MANUAL_FIELDS.filter((f) => set.has(f));
}

/**
 * FR 7: a person's change of an imported transaction — `next` with the fields it changes added to the row's list of
 * fields changed by hand (`also`: those the caller knows it changed, such as the split). A manual transaction, or a
 * change of nothing on the list, is returned as it is (its stored list kept).
 */
export function withManualEdit<T extends NewStoredTransaction>(
  current: StoredTransaction,
  next: T,
  also: readonly ManualField[] = [],
): T {
  if (current.source !== "imported") return next;
  const edited = [...changed(current, next), ...also];
  if (edited.length === 0) return next;
  return { ...next, manualFields: manualFieldList([...(current.manualFields ?? []), ...edited]) };
}
