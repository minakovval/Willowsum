import type { TransferProposal } from "./matching.ts";

/** A proposal as «Пари · N» reads it, with its IMP-03 FR 7 «неоднозначно з…» (the other candidates within 5 points). */
export type CardPaymentProposal = TransferProposal & {
  readonly ambiguousWith: readonly { readonly transactionId: string }[];
};

/**
 * BUD-01@PoC FR 7, AC4 — the one exception to «лише пропозиція»: a payment to a credit card from a known own account of
 * the space is a transfer at once, without the user's confirmation. Pure: of the proposals found (matching.ts, as
 * «Пари · N» reads them) the ones to mark now —
 * - a transfer between two accounts (`pairKind` `transfer`, never an exchange) whose credit is on a credit card of the
 *   space (`cards`) — the debit on another account of the space is the known own source;
 * - whose credit reads as the card's repayment (`repayment`, IMP-03@PoC FR 15: «payment received», автоплатіж,
 *   «Zahlungseingang», …; a refund, cashback, interest, a bonus, a reversal or a statement credit never — #731 item 2);
 * - with a side among `fresh` (the transactions that have just arrived: an import batch's rows, a transaction entered by
 *   hand) — a pair the person unmarked earlier (FIN-03 FR 9) is never marked again by a later arrival of something else;
 * - unambiguous: no «неоднозначно з…» (IMP-03 FR 7, `ambiguousWith`), and neither side is a side of another candidate
 *   (Рішення ведучого (2026-11-27; власник не схвалював; #722 D): a debit that fits two credits, or a credit that fits
 *   two debits, stays a proposal for the person). Since the proposals are one-to-one (IMP-03 FR 12) the other candidate
 *   is no proposal any more, so the sides are counted over `candidates` — every scored candidate of the read, the
 *   proposals among them; whatever the points between them (stricter than FR 7, issue #731).
 * A credit on a card with no debit of the space that fits it (the source unknown) is no proposal at all, so it stays an
 * income until the person confirms a transfer (Рішення ведучого 2026-11-26, BUD-01 FR 7).
 */
export function cardPaymentsOf<P extends CardPaymentProposal>(
  proposals: readonly P[],
  rule: {
    readonly cards: ReadonlySet<string>;
    readonly fresh: (transactionId: string) => boolean;
    /** IMP-03 FR 15: whether the card's credit `transactionId` reads as a repayment of the card. */
    readonly repayment: (transactionId: string) => boolean;
    readonly candidates: readonly TransferProposal[];
  },
): readonly P[] {
  const uses = new Map<string, number>();
  for (const p of rule.candidates)
    for (const id of [p.outflow.transactionId, p.inflow.transactionId]) uses.set(id, (uses.get(id) ?? 0) + 1);
  return proposals.filter(
    (p) =>
      p.pairKind === "transfer" &&
      p.outflow.accountId !== p.inflow.accountId &&
      rule.cards.has(p.inflow.accountId) &&
      rule.repayment(p.inflow.transactionId) &&
      (rule.fresh(p.outflow.transactionId) || rule.fresh(p.inflow.transactionId)) &&
      p.ambiguousWith.length === 0 &&
      uses.get(p.outflow.transactionId) === 1 &&
      uses.get(p.inflow.transactionId) === 1,
  );
}
