import { Decimal } from "@willowsum/domain-kernel";
import {
  AMBIGUITY_POINTS,
  PROPOSAL_MIN_SCORE,
  confidenceOf,
  type Confidence,
  type Evidence,
} from "./scoring.ts";
import { type TransferSide } from "./matching.ts";
import { merchantKey } from "./refunds.ts";
import { rivalsOf } from "./rivals.ts";

/**
 * IMP-03@PoC FR 4, FR 5, FR 11, AC7 (the hold part): a «холд → списання» — a card hold (a pending debit) and the final
 * charge (a posted debit) of the same account, currency and merchant, the charge on the day of the hold or up to 10 days
 * after it, for an amount that differs from the hold by up to 40 % (either way). Pure; money is `Money` (integer minor
 * units through Decimal), never a float.
 */

/** FR 5: the final charge comes up to this many days after the hold. */
export const HOLD_WINDOW_DAYS = 10;
/** FR 5: the charge differs from the hold by at most this share of the hold. */
export const HOLD_MAX_DIFFERENCE = new Decimal("0.4");
/** Within this share of the hold the amounts count as «close». */
const CLOSE_SHARE = new Decimal("0.05");

/** The merchant, the text and the date of a side, as the rule compares them. */
export interface HoldSide extends TransferSide {
  readonly counterparty: string | null;
  /** The counterparty and the description as one text, for the marker words. */
  readonly text: string;
}

export interface HoldCandidate {
  /** The hold: a pending debit (negative). */
  readonly hold: HoldSide;
  /** The final charge: a posted debit (negative). */
  readonly charge: HoldSide;
}

export type HoldProposal = HoldCandidate & {
  /** The hold's date (the earlier side). */
  readonly date: string;
  readonly pairKind: "hold";
  readonly kind: "hold";
  readonly score: number;
  readonly confidence: Confidence;
  readonly evidence: readonly Evidence[];
  readonly ambiguousWith: readonly { readonly transactionId: string; readonly score: number }[];
};

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** The days from the hold to its charge (negative — the charge is before the hold). */
export const holdDays = (c: HoldCandidate): number => dayNumber(c.charge.date) - dayNumber(c.hold.date);

/** The charge's difference from the hold as a share of the hold (unsigned). */
const differenceShare = (c: HoldCandidate): Decimal =>
  c.charge.amount.amount.minus(c.hold.amount.amount).abs().div(c.hold.amount.amount.abs());

/** Whether the two transactions are a hold and its final charge by FR 5 (their states are checked by the caller). */
export function isHoldPair(c: HoldCandidate): boolean {
  const merchant = merchantKey(c.hold.counterparty);
  const days = holdDays(c);
  return (
    c.hold.amount.isNegative() &&
    !c.hold.amount.isZero() &&
    c.charge.amount.isNegative() &&
    !c.charge.amount.isZero() &&
    c.hold.transactionId !== c.charge.transactionId &&
    c.hold.accountId === c.charge.accountId &&
    c.hold.amount.currency === c.charge.amount.currency &&
    days >= 0 &&
    days <= HOLD_WINDOW_DAYS &&
    merchant !== null &&
    merchant === merchantKey(c.charge.counterparty) &&
    differenceShare(c).lessThanOrEqualTo(HOLD_MAX_DIFFERENCE)
  );
}

/**
 * FR 4: words that mark a hold, in the languages of the first release's users (the list grows with the 37 languages of
 * FR 4). Compared on lower case, as a part of the text.
 */
export const HOLD_WORDS: readonly string[] = [
  "холд",
  "утримання",
  "блокування коштів",
  "резервування",
  "заблоковано",
  "hold",
  "pre-authorization",
  "preauthorization",
  "authorisation",
  "authorization",
  "pending",
  "reservation",
  "vorautorisierung",
  "reservierung",
  "blokada",
  "rezerwacja",
  "retenue",
  "réservation",
  "retención",
  "reserva",
  "blocco",
  "prenotazione",
];

export const hasHoldWord = (text: string): boolean => {
  const lower = text.toLowerCase();
  return HOLD_WORDS.some((w) => lower.includes(w));
};

/** Points of the hold evidence: the merchant is mandatory, so each pair admitted scores at least 55 (`PROPOSAL_MIN_SCORE`). */
export const HOLD_POINTS = {
  "same-merchant": 40,
  "exact-amount": 20,
  /** Within 5 % of the hold. */
  "hold-amount-close": 15,
  /** Above 5 % and up to 40 %. */
  "hold-amount-differs": 10,
  /** Up to 3 days after the hold; later (up to 10) — `hold-within-10-days`. */
  "hold-within-3-days": 15,
  "hold-within-10-days": 10,
  "hold-marker": 10,
} as const;

export function holdEvidence(c: HoldCandidate): Evidence[] {
  const evidence: Evidence[] = [{ code: "same-merchant", points: HOLD_POINTS["same-merchant"] }];
  const share = differenceShare(c);
  evidence.push(
    share.isZero()
      ? { code: "exact-amount", points: HOLD_POINTS["exact-amount"] }
      : share.lessThanOrEqualTo(CLOSE_SHARE)
        ? { code: "hold-amount-close", points: HOLD_POINTS["hold-amount-close"] }
        : { code: "hold-amount-differs", points: HOLD_POINTS["hold-amount-differs"] },
  );
  const days = holdDays(c);
  evidence.push(
    days <= 3
      ? { code: "hold-within-3-days", points: HOLD_POINTS["hold-within-3-days"], days }
      : { code: "hold-within-10-days", points: HOLD_POINTS["hold-within-10-days"], days },
  );
  if (hasHoldWord(c.hold.text) || hasHoldWord(c.charge.text))
    evidence.push({ code: "hold-marker", points: HOLD_POINTS["hold-marker"] });
  return evidence;
}

type Scored = HoldCandidate & { readonly score: number; readonly evidence: readonly Evidence[] };

/** The scored pair, or null when it is no hold pair or scores below 55. */
export function scoredHold(c: HoldCandidate): Scored | null {
  if (!isHoldPair(c)) return null;
  const evidence = holdEvidence(c);
  const score = Math.min(
    100,
    evidence.reduce((sum, e) => sum + e.points, 0),
  );
  return score < PROPOSAL_MIN_SCORE ? null : { ...c, score, evidence };
}

/** One-to-one (FR 12), as the refunds': the best (higher score, fewer days, then ids) takes both sides; FR 7 ambiguity. */
export function chooseHolds(candidates: readonly Scored[]): HoldProposal[] {
  const better = (a: Scored, b: Scored) =>
    b.score - a.score ||
    holdDays(a) - holdDays(b) ||
    a.hold.transactionId.localeCompare(b.hold.transactionId) ||
    a.charge.transactionId.localeCompare(b.charge.transactionId);
  const ranked = [...candidates].sort(better);
  const taken = new Set<string>();
  const chosen = new Set<Scored>();
  for (const p of ranked) {
    if (taken.has(p.hold.transactionId) || taken.has(p.charge.transactionId)) continue;
    taken.add(p.hold.transactionId);
    taken.add(p.charge.transactionId);
    chosen.add(p);
  }
  const rivals = rivalsOf(ranked, (c) => [c.hold.transactionId, c.charge.transactionId]);
  return candidates
    .filter((p) => chosen.has(p))
    .map((p) => ({
      ...p,
      date: p.hold.date,
      pairKind: "hold" as const,
      kind: "hold" as const,
      confidence: confidenceOf(p.score),
      ambiguousWith: rivals(p)
        .filter((q) => q !== p && Math.abs(p.score - q.score) <= AMBIGUITY_POINTS)
        .flatMap((q) =>
          q.hold.transactionId === p.hold.transactionId
            ? [{ transactionId: q.charge.transactionId, score: q.score }]
            : q.charge.transactionId === p.charge.transactionId
              ? [{ transactionId: q.hold.transactionId, score: q.score }]
              : [],
        ),
    }));
}
