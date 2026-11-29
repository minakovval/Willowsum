import { Decimal } from "@willowsum/domain-kernel";

/**
 * IMP-07@PoC FR 8 (Рішення власника 2026-11-29, docs/decisions/log/2026-11-29-owner-import-answers.md, item 2): the
 * same row in two readings of one file is told by its date, amount, currency and description — never by its number in
 * the file. The amount is compared as a number (the kernel's Decimal: «-60.0» is «-60.00»), the description without
 * case, compatibility forms and runs of spaces. Rows of the same identity in one file pair by their order of occurrence
 * (the first of the old reading with the first of the new). Pure.
 */
export interface IdentityRow {
  /** The row of the file, from 1. */
  readonly row: number;
  readonly date: string | null;
  /** The row's main amount as decimal text; null — none read. */
  readonly amount: string | null;
  readonly currency: string | null;
  readonly description: string | null;
}

/** The description as identity compares it: NFKC, lower case, one space between words, none at the ends. */
const folded = (text: string | null): string | null =>
  text === null ? null : text.normalize("NFKC").toLocaleLowerCase("uk").replace(/\s+/gu, " ").trim();

/** The amount as a number's text; an amount that is no number compares as its own text. */
function amountKey(amount: string | null): string | null {
  if (amount === null) return null;
  try {
    return new Decimal(amount).toFixed();
  } catch {
    return `text:${amount}`;
  }
}

/** The row's identity (FR 8). */
export const rowIdentity = (r: IdentityRow): string =>
  JSON.stringify([r.date, amountKey(r.amount), r.currency, folded(r.description)]);

export interface RowMatch {
  /** The rows present in both readings: the old reading's row and the new reading's. */
  readonly pairs: readonly { readonly before: number; readonly after: number }[];
  /** Rows of the new reading only, in the order of the file. */
  readonly added: readonly number[];
  /** Rows of the old reading only, in the order of the file. */
  readonly removed: readonly number[];
}

const byRow = (rows: readonly IdentityRow[]) => [...rows].sort((a, b) => a.row - b.row);

/** The rows of two readings matched by identity, ties by order of occurrence. Pure. */
export function matchRows(before: readonly IdentityRow[], after: readonly IdentityRow[]): RowMatch {
  const waiting = new Map<string, number[]>();
  for (const r of byRow(before)) {
    const key = rowIdentity(r);
    const queue = waiting.get(key);
    if (queue) queue.push(r.row);
    else waiting.set(key, [r.row]);
  }
  const pairs: { before: number; after: number }[] = [];
  const added: number[] = [];
  for (const r of byRow(after)) {
    const match = waiting.get(rowIdentity(r))?.shift();
    if (match === undefined) added.push(r.row);
    else pairs.push({ before: match, after: r.row });
  }
  const removed = [...waiting.values()].flat().sort((a, b) => a - b);
  return { pairs: pairs.sort((a, b) => a.before - b.before), added, removed };
}
