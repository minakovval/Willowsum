import type { Money } from "@willowsum/domain-kernel";
import { normalized, OWN_ACCOUNT_WORDS, TRANSFER_WORDS } from "./one-sided.ts";
import { merchantKey } from "./refunds.ts";
import { AMBIGUITY_POINTS, type Confidence } from "./scoring.ts";

/**
 * IMP-03@PoC FR 25–27 «Очевидна пара», FR 30, pure: which proposals the system joins itself. Fail closed: whatever is not
 * proven here stays a proposal. Exchanges and «холд → списання» are never joined, so they have no condition.
 */

export const OBVIOUS_TRANSFER_DAYS = 1;
export const OBVIOUS_REFUND_DAYS = 30;

export type ObviousKind = "transfer" | "refund";

export interface ObviousSide {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly counterparty: string | null;
  readonly description: string | null;
}

/** Calendar days from `from` to `to` (ISO dates). */
const daysFrom = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** A marker at the start of a word: inflected forms follow it, another word's middle does not count. */
const TRANSFER_MARKER = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[...TRANSFER_WORDS, ...OWN_ACCOUNT_WORDS].join("|")})`,
  "u",
);

/** FR 25 «описи обох операцій»: the description alone, the counterparty is not read. */
const namesTransfer = (s: ObviousSide): boolean => TRANSFER_MARKER.test(normalized(s.description ?? ""));

/**
 * FR 25: equal amounts (exactly, one currency) and the condition of the kind. Also the check under the rows' locks, on
 * the rows as they are at the moment of the join. `inflow` is the credit (the refund).
 */
export function isObviousPair(kind: ObviousKind, outflow: ObviousSide, inflow: ObviousSide): boolean {
  if (!outflow.amount.isNegative() || outflow.amount.currency !== inflow.amount.currency) return false;
  if (!outflow.amount.plus(inflow.amount).isZero()) return false;
  if (kind === "transfer")
    return (
      outflow.accountId !== inflow.accountId &&
      Math.abs(daysFrom(outflow.date, inflow.date)) <= OBVIOUS_TRANSFER_DAYS &&
      namesTransfer(outflow) &&
      namesTransfer(inflow)
    );
  const days = daysFrom(outflow.date, inflow.date);
  const merchant = merchantKey(outflow.counterparty);
  return (
    outflow.accountId === inflow.accountId &&
    days >= 0 &&
    days <= OBVIOUS_REFUND_DAYS &&
    merchant !== null &&
    merchant === merchantKey(inflow.counterparty)
  );
}

/**
 * FR 26, FR 27: of the `eligible` proposals (scored from the threshold) the ones to join. `links` — every candidate pair
 * of every kind, the proposals among them, whatever its score, rejected ones too: each side of a joined pair is in exactly
 * one. For a refund pair a `partialRefund` link (a refund candidate of unequal amounts) does not count. The caller guarantees that an eligible pair is itself in `links`; only the sides' counts are checked. `truncated` — a read of some kind hit its cap, so no uniqueness is proven. `blocked` — rejected or unpaired by a
 * person, a category set by hand, or «Це не переказ».
 */
export function obviousPairs<
  P extends {
    readonly kind: ObviousKind;
    readonly outflow: ObviousSide;
    readonly inflow: ObviousSide;
    readonly blocked: boolean;
  },
>(input: {
  readonly eligible: readonly P[];
  readonly links: readonly {
    readonly firstId: string;
    readonly secondId: string;
    readonly partialRefund?: boolean;
  }[];
  readonly truncated: boolean;
}): readonly P[] {
  if (input.truncated) return [];
  const count = (links: typeof input.links) => {
    const uses = new Map<string, number>();
    for (const l of links) for (const id of [l.firstId, l.secondId]) uses.set(id, (uses.get(id) ?? 0) + 1);
    return uses;
  };
  const all = count(input.links);
  const forRefund = count(input.links.filter((l) => !l.partialRefund));
  return input.eligible.filter((p) => {
    const uses = p.kind === "refund" ? forRefund : all;
    return (
      !p.blocked &&
      uses.get(p.outflow.transactionId) === 1 &&
      uses.get(p.inflow.transactionId) === 1 &&
      isObviousPair(p.kind, p.outflow, p.inflow)
    );
  });
}

/** FR 30: a partial (unequal amounts in one currency) or ambiguous pair is at most «середня»; the score stays. */
export function shownConfidence(
  confidence: Confidence,
  pair: { readonly partial: boolean; readonly ambiguous: boolean },
): Confidence {
  return confidence === "high" && (pair.partial || pair.ambiguous) ? "medium" : confidence;
}

/** A scored candidate of any kind, as the confidence reads it: its two transactions and its score. */
export interface ScoredLink {
  readonly firstId: string;
  readonly secondId: string;
  readonly score: number;
  readonly refund: boolean;
}

/**
 * FR 30: whether a proposal is ambiguous — another candidate of any kind shares a side and is within `AMBIGUITY_POINTS`
 * of it, or the refund also fits another purchase.
 */
export function isAmbiguousPair(pair: ScoredLink, candidates: readonly ScoredLink[]): boolean {
  return candidates.some((other) => {
    if (other.firstId === pair.firstId && other.secondId === pair.secondId) return false;
    if (pair.refund && other.refund && other.secondId === pair.secondId) return true;
    const shares = [other.firstId, other.secondId].some((id) => id === pair.firstId || id === pair.secondId);
    return shares && other.score >= pair.score - AMBIGUITY_POINTS;
  });
}
