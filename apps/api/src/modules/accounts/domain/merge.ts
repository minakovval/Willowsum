import type { Money } from "@willowsum/domain-kernel";
import type { AccountKind } from "./accounts.ts";

/**
 * FIN-12@PoC FR 12, AC8, EC2: «Об'єднати з іншим рахунком» — the pure rules of merging a duplicate into the account kept.
 * Only two active accounts of one space, of the same kind (a loan is never merged with a credit card; one kind is one
 * group); every currency of the merged account is one of the kept account's. When the opening balances differ, the
 * user chooses which stays (owner decision 2026-11-28: «питати користувача»): the manually created account's, the
 * imported account's, or the sum of both; without a choice nothing is merged.
 */
export const OPENING_CHOICES = ["manual", "import", "sum"] as const;
export type OpeningChoice = (typeof OPENING_CHOICES)[number];

/** One currency of an account as the merge reads it: its opening balance as the journal holds it, and its date. */
export interface MergeCurrency {
  readonly currency: string;
  /** «Початковий залишок» — the opening event's amount (zero when there is none). */
  readonly opening: Money;
  readonly date: string;
}

export interface MergeSide {
  readonly id: string;
  readonly kind: AccountKind;
  readonly source: "manual" | "import";
  readonly status: "active" | "closed";
  readonly currencies: readonly MergeCurrency[];
}

export type MergeRefusal =
  | { readonly kind: "invalid"; readonly field: "mergeAccountId" | "openingBalance"; readonly issue: string }
  /** The opening balances differ and the request carries no choice (FR 12: «без вибору об'єднання не виконується»). */
  | { readonly kind: "opening-choice-required" };

/** Per currency of the kept account that the merged one also has: the opening balance the kept account keeps. */
export interface MergeOpening {
  readonly currency: string;
  readonly opening: Money;
  /** The earlier of the two dates: the merged transactions are part of the kept account's history from then. */
  readonly date: string;
}

/** Whether the two accounts' opening balances differ in any currency they share. */
export function openingsDiffer(kept: MergeSide, merged: MergeSide): boolean {
  return merged.currencies.some((m) => {
    const k = kept.currencies.find((c) => c.currency === m.currency);
    return k !== undefined && !k.opening.equals(m.opening);
  });
}

/**
 * The plan of a merge, or why it is refused (nothing is written then). `choice` null — the request carries none; it is
 * needed only when the openings differ. «manual» and «import» name the account by its source, so they need one
 * manually created and one imported account (lead decision 2026-11-28; else `openingBalance: same_source`).
 */
export function mergePlan(
  kept: MergeSide,
  merged: MergeSide,
  choice: OpeningChoice | null,
): MergeRefusal | { readonly kind: "plan"; readonly openings: readonly MergeOpening[] } {
  const invalid = (issue: string): MergeRefusal => ({ kind: "invalid", field: "mergeAccountId", issue });
  if (kept.id === merged.id) return invalid("same_account");
  if (merged.status !== "active") return invalid("closed");
  if (merged.kind !== kept.kind) return invalid("kind_mismatch");
  if (merged.currencies.some((m) => !kept.currencies.some((k) => k.currency === m.currency)))
    return invalid("currency_missing");

  const differ = openingsDiffer(kept, merged);
  if (differ && choice === null) return { kind: "opening-choice-required" };
  if (differ && choice !== "sum" && kept.source === merged.source)
    return { kind: "invalid", field: "openingBalance", issue: "same_source" };

  const chosen = (k: MergeCurrency, m: MergeCurrency): Money => {
    if (!differ || choice === null) return k.opening;
    if (choice === "sum") return k.opening.plus(m.opening);
    return (kept.source === choice ? k : m).opening;
  };
  const openings = kept.currencies.flatMap((k) => {
    const m = merged.currencies.find((c) => c.currency === k.currency);
    if (!m) return [];
    return [{ currency: k.currency, opening: chosen(k, m), date: m.date < k.date ? m.date : k.date }];
  });
  return { kind: "plan", openings };
}
