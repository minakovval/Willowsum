import { type Money } from "@willowsum/domain-kernel";
import {
  AMBIGUITY_POINTS,
  EVIDENCE_POINTS,
  PROPOSAL_MIN_SCORE,
  confidenceOf,
  type Confidence,
  type Evidence,
} from "./scoring.ts";
import { type TransferSide } from "./matching.ts";
import { rivalsOf } from "./rivals.ts";

/**
 * IMP-03@PoC FR 5, FR 10, AC8 (the refund part; holds are a later part): a «повернення» — a credit that gives back a
 * purchase. The rule: the same account and currency, the credit on the day of the purchase or up to 120 days after it,
 * for the same amount or less (a partial refund), from the same merchant (the counterparty, compared without case and
 * extra spaces). Pure; money is `Money` (integer minor units through Decimal), never a float.
 */

/** FR 5: a refund comes up to this many days after the purchase. */
export const REFUND_WINDOW_DAYS = 120;

/** The merchant and date of a side, as the rule compares them. */
export interface RefundSide extends TransferSide {
  readonly counterparty: string | null;
}

export interface RefundCandidate {
  /** The purchase: a debit (negative). */
  readonly outflow: RefundSide;
  /** The refund: a credit (positive). */
  readonly inflow: RefundSide;
}

export type RefundProposal = RefundCandidate & {
  /** The purchase's date (the earlier side). */
  readonly date: string;
  readonly pairKind: "refund";
  readonly kind: "refund";
  /** The part of the purchase not given back (positive; zero — a full refund). */
  readonly shortfall: Money;
  readonly score: number;
  readonly confidence: Confidence;
  readonly evidence: readonly Evidence[];
  readonly ambiguousWith: readonly { readonly transactionId: string; readonly score: number }[];
};

/** Merchants compare as the same when they are equal without case and extra spaces. */
export const merchantKey = (name: string | null): string | null => {
  const key = (name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return key === "" ? null : key;
};

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** The days from the purchase to its refund (negative — the credit is before the debit). */
export const refundDays = (c: RefundCandidate): number =>
  dayNumber(c.inflow.date) - dayNumber(c.outflow.date);

/** Whether the two transactions are a purchase and its refund by FR 5. */
export function isRefundPair(c: RefundCandidate): boolean {
  const merchant = merchantKey(c.outflow.counterparty);
  const days = refundDays(c);
  return (
    c.outflow.amount.isNegative() &&
    !c.inflow.amount.isNegative() &&
    !c.inflow.amount.isZero() &&
    c.outflow.accountId === c.inflow.accountId &&
    c.outflow.amount.currency === c.inflow.amount.currency &&
    c.inflow.amount.amount.lessThanOrEqualTo(c.outflow.amount.amount.abs()) &&
    days >= 0 &&
    days <= REFUND_WINDOW_DAYS &&
    merchant !== null &&
    merchant === merchantKey(c.inflow.counterparty)
  );
}

/** Points of the refund evidence: the merchant is mandatory, so each pair admitted scores at least 55 (`PROPOSAL_MIN_SCORE`). */
export const REFUND_POINTS = {
  "same-merchant": 40,
  "exact-amount": EVIDENCE_POINTS["exact-amount"],
  "partial-refund": 25,
  /** Within 30 days of the purchase; later (up to 120) — `refund-after-30-days`. */
  "refund-30-days": 15,
  "refund-after-30-days": 10,
} as const;

export function refundEvidence(c: RefundCandidate): Evidence[] {
  const evidence: Evidence[] = [{ code: "same-merchant", points: REFUND_POINTS["same-merchant"] }];
  const full = c.inflow.amount.amount.equals(c.outflow.amount.amount.abs());
  evidence.push(
    full
      ? { code: "exact-amount", points: REFUND_POINTS["exact-amount"] }
      : { code: "partial-refund", points: REFUND_POINTS["partial-refund"] },
  );
  const days = refundDays(c);
  evidence.push(
    days <= 30
      ? { code: "refund-30-days", points: REFUND_POINTS["refund-30-days"], days }
      : { code: "refund-after-30-days", points: REFUND_POINTS["refund-after-30-days"], days },
  );
  return evidence;
}

type Scored = RefundCandidate & { readonly score: number; readonly evidence: readonly Evidence[] };

/** The scored pair, or null when it is no refund pair or scores below 55. */
export function scoredRefund(c: RefundCandidate): Scored | null {
  if (!isRefundPair(c)) return null;
  const evidence = refundEvidence(c);
  const score = Math.min(
    100,
    evidence.reduce((sum, e) => sum + e.points, 0),
  );
  return score < PROPOSAL_MIN_SCORE ? null : { ...c, score, evidence };
}

/**
 * One-to-one, as the transfers' proposals (FR 12): the best (higher score, fewer days, then ids) takes both sides; each
 * chosen one lists the candidates within 5 points that share a side with it (FR 7). Newest first.
 */
export function chooseRefunds(candidates: readonly Scored[]): RefundProposal[] {
  const better = (a: Scored, b: Scored) =>
    b.score - a.score ||
    refundDays(a) - refundDays(b) ||
    a.outflow.transactionId.localeCompare(b.outflow.transactionId) ||
    a.inflow.transactionId.localeCompare(b.inflow.transactionId);
  const ranked = [...candidates].sort(better);
  const taken = new Set<string>();
  const chosen = new Set<Scored>();
  for (const p of ranked) {
    if (taken.has(p.outflow.transactionId) || taken.has(p.inflow.transactionId)) continue;
    taken.add(p.outflow.transactionId);
    taken.add(p.inflow.transactionId);
    chosen.add(p);
  }
  const rivals = rivalsOf(ranked, (c) => [c.outflow.transactionId, c.inflow.transactionId]);
  return candidates
    .filter((p) => chosen.has(p))
    .map((p) => ({
      ...p,
      date: p.outflow.date,
      pairKind: "refund" as const,
      kind: "refund" as const,
      shortfall: p.outflow.amount.plus(p.inflow.amount).negated(),
      confidence: confidenceOf(p.score),
      ambiguousWith: rivals(p)
        .filter((q) => q !== p && Math.abs(p.score - q.score) <= AMBIGUITY_POINTS)
        .flatMap((q) =>
          q.outflow.transactionId === p.outflow.transactionId
            ? [{ transactionId: q.inflow.transactionId, score: q.score }]
            : q.inflow.transactionId === p.inflow.transactionId
              ? [{ transactionId: q.outflow.transactionId, score: q.score }]
              : [],
        ),
    }));
}

/**
 * IMP-03@PoC FR 31: the purchases one refund proposal offers — every scored candidate of its refund, also one that
 * another card offers (the exception of FR 12): once a card is confirmed with it, the other card no longer lists it.
 * The first is the suggested one: the nearest before the refund of exactly its amount, or, with none, the nearest of all;
 * the rest follow from the nearest date to the oldest. Equal dates are ordered by id. Fewer than two — there is nothing
 * to choose.
 */
export function fittingPurchases<C extends Scored>(
  proposal: RefundProposal,
  candidates: readonly C[],
): readonly C[] {
  const fitting = candidates.filter((c) => c.inflow.transactionId === proposal.inflow.transactionId);
  if (fitting.length < 2) return [];
  // Every candidate is dated on the refund's day or before it: a later date is a nearer one.
  fitting.sort(
    (a, b) =>
      b.outflow.date.localeCompare(a.outflow.date) ||
      a.outflow.transactionId.localeCompare(b.outflow.transactionId),
  );
  const suggested = fitting.find((c) => c.outflow.amount.plus(c.inflow.amount).isZero()) ?? fitting[0]!;
  return [suggested, ...fitting.filter((c) => c !== suggested)];
}
