import type { Money } from "@willowsum/domain-kernel";

/**
 * FIN-12@PoC FR 12, EC2 («Об'єднати з іншим рахунком»): which transaction of the kept account a moved one is a duplicate
 * of — the same subaccount (currency), date, amount and description, both posted or both «Очікує», neither hidden,
 * merged, split nor in a transfer. Each transaction of the kept account takes at most one duplicate; the first free one
 * in the order of the ids. Null — none: the moved transaction stays on its own.
 */
export interface MergeSideRow {
  readonly id: string;
  readonly subaccountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly description: string | null;
  readonly status: string;
  readonly hidden: boolean;
  readonly mergedInto: string | null;
  readonly split: unknown;
  readonly transfer: unknown;
}

const free = (t: MergeSideRow) =>
  !t.hidden && t.mergedInto === null && t.split === null && t.transfer === null;

export function accountMergeDuplicate<T extends MergeSideRow>(
  moved: T,
  subaccountId: string,
  kept: readonly T[],
  taken: ReadonlySet<string>,
): T | null {
  if (!free(moved)) return null;
  const candidates = kept
    .filter(
      (k) =>
        free(k) &&
        !taken.has(k.id) &&
        k.subaccountId === subaccountId &&
        k.date === moved.date &&
        k.status === moved.status &&
        k.amount.currency === moved.amount.currency &&
        k.amount.equals(moved.amount) &&
        (k.description ?? "") === (moved.description ?? ""),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return candidates[0] ?? null;
}
