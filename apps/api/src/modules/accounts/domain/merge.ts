import type { Money } from "@willowsum/domain-kernel";
import type { AccountKind } from "./accounts.ts";

/**
 * FIN-12@PoC FR 12, AC8, EC2: «Об'єднати з іншим рахунком» — the pure rules of merging a duplicate into the account kept.
 * Only two active accounts of one space, of the same kind (a loan is never merged with a credit card; one kind is one
 * group); every currency of the merged account is one of the kept account's. When the opening balances differ, the
 * user chooses which stays (owner decision 2026-11-28: «питати користувача»): the manually created account's, the
 * imported account's, or the sum of both; without a choice nothing is merged. Of two accounts of one source (both
 * manual or both imported) «manual» and «import» name neither, so the choice names the account by its role instead —
 * the kept one's (`kept`, the default), the merged one's (`merged`) or the sum (owner decision 2026-11-28, 1 а).
 * `kept` and `merged` are accepted for any pair.
 */
export const OPENING_CHOICES = ["manual", "import", "kept", "merged", "sum"] as const;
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
 * The choices the dialog offers for the pair (owner decision 2026-11-28, 1 а): a manual and an imported account —
 * «manual» (the default, lead decision FR 12), «import», «sum»; two of one source — «kept» (the default), «merged»,
 * «sum». The first is the default.
 */
export function openingChoicesFor(
  kept: Pick<MergeSide, "source">,
  merged: Pick<MergeSide, "source">,
): readonly OpeningChoice[] {
  return kept.source === merged.source ? ["kept", "merged", "sum"] : ["manual", "import", "sum"];
}

/**
 * «manual» or «import» for two accounts of one source names neither account: 400 `openingBalance: not_offered` (the
 * request is wrong, not the merge — «kept», «merged» or «sum» merge them). Kept on its own with its test.
 */
export function choiceNotOffered(
  kept: Pick<MergeSide, "source">,
  merged: Pick<MergeSide, "source">,
  choice: OpeningChoice | null,
  differ: boolean,
): MergeRefusal | null {
  if (differ && (choice === "manual" || choice === "import") && kept.source === merged.source)
    return { kind: "invalid", field: "openingBalance", issue: "not_offered" };
  return null;
}

/**
 * The journal events a merge moves to the kept account (owner decision 2026-11-28, 2 а): the opening balance and the
 * «Оновити залишок» adjustment (this module), the transactions and their transfers (module transactions), a closing's
 * transfer (this module; one between the two accounts is reversed).
 */
export const MERGE_MOVED_EVENTS = [
  "opening-balance",
  "balance-adjustment",
  "transaction",
  "transfer",
  "fx-transfer",
] as const;

/**
 * The events a merge cannot move safely, so a merged account with one in effect is not merged (400 `mergeAccountId:
 * other_entries`): an asset's purchase, revaluation or sale, a mortgage payment, rental income (their owner modules
 * keep the account's id), and `fx-transaction` / `legs`, which no module that a merge calls owns. Kept on its own
 * with its test.
 */
export const MERGE_UNMOVABLE_EVENTS = [
  "asset-purchase",
  "asset-revaluation",
  "asset-sale",
  "mortgage-payment",
  "rental-income",
  "fx-transaction",
  "legs",
] as const;

/** `hasUnmovable` — the merged account has an entry in effect of an event outside MERGE_MOVED_EVENTS. */
export function otherEntriesRefusal(hasUnmovable: boolean): MergeRefusal | null {
  return hasUnmovable ? { kind: "invalid", field: "mergeAccountId", issue: "other_entries" } : null;
}

/** The openings the kept account gets with `choice`, per currency both have. Both the plan and the question read it. */
function openingsWith(
  kept: MergeSide,
  merged: MergeSide,
  choice: OpeningChoice | null,
): readonly MergeOpening[] {
  const chosen = (k: MergeCurrency, m: MergeCurrency): Money => {
    // Equal openings need no choice; one given (e.g. «sum») still applies.
    if (choice === null) return k.opening;
    if (choice === "sum") return k.opening.plus(m.opening);
    if (choice === "kept") return k.opening;
    if (choice === "merged") return m.opening;
    return (kept.source === choice ? k : m).opening;
  };
  return kept.currencies.flatMap((k) => {
    const m = merged.currencies.find((c) => c.currency === k.currency);
    if (!m) return [];
    return [{ currency: k.currency, opening: chosen(k, m), date: m.date < k.date ? m.date : k.date }];
  });
}

/** AC20: each choice offered with the openings its merge records, so the person does not choose blind. */
export interface ChoiceOpenings {
  readonly choice: OpeningChoice;
  readonly openings: readonly MergeOpening[];
}

export function openingsByChoice(kept: MergeSide, merged: MergeSide): readonly ChoiceOpenings[] {
  return openingChoicesFor(kept, merged).map((choice) => ({
    choice,
    openings: openingsWith(kept, merged, choice),
  }));
}

/**
 * The plan of a merge, or why it is refused (nothing is written then). `choice` null — the request carries none; it is
 * needed only when the openings differ. «manual» and «import» name the account by its source, «kept» and «merged» by
 * its role (`openingChoicesFor`).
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
  const notOffered = choiceNotOffered(kept, merged, choice, differ);
  if (notOffered) return notOffered;

  return { kind: "plan", openings: openingsWith(kept, merged, choice) };
}
