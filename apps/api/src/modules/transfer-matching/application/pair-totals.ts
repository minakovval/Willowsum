import type { Money } from "@willowsum/domain-kernel";
import type { ChosenProposal, HoldProposal, RefundProposal } from "../domain/index.ts";

/**
 * IMP-03@PoC FR 34 «Загальна сума» (and the sum of the chosen pairs, by the same rules): what a pair counts and the sum
 * of the operations taken, in the space's reporting currency. The conversion is fx-rates' (VAL-04), passed in as a port.
 */

/** The one operation of a pair that a total takes, or a one-sided transfer itself. */
export interface CountedOperation {
  readonly transactionId: string;
  readonly amount: Money;
  readonly date: string;
}

/** fx-rates' `FxReporting.total` in the space's reporting currency, by shape. */
export type ReportingTotals = (
  amounts: readonly { readonly amount: Money; readonly date: string }[],
) => Promise<{
  readonly currency: string;
  /** Null when there are amounts and none has a rate. */
  readonly total: Money | null;
  readonly nearestRateCount: number;
  readonly unavailableCount: number;
}>;

export interface PairSum {
  readonly currency: string;
  /** Unrounded; null when no operation has a rate. */
  readonly amount: Money | null;
  /** «приблизно»: some amount was converted at the rate of another date. */
  readonly approximate: boolean;
  /** Operations left out: their currency has no rate. */
  readonly withoutRateCount: number;
  /** Operations of the total, the ones left out among them. */
  readonly count: number;
}

/** A transfer and an exchange — what was sent; a refund — what came back; a hold — the charge. */
export function countedOfProposal(p: ChosenProposal | RefundProposal | HoldProposal): CountedOperation {
  if (p.kind === "hold") return p.charge;
  return p.kind === "refund" ? p.inflow : p.outflow;
}

const KINDS = ["transfer", "exchange", "refund", "hold"];

/**
 * «Операція, що є в кількох пропозиціях, рахується один раз»: a transfer and a refund may name the same operation, and
 * only one of them can be confirmed, so only one counts — the higher score, then the kind, as FR 7 prefers them.
 */
export function withoutSharedOperations<P extends ChosenProposal | RefundProposal | HoldProposal>(
  proposals: readonly P[],
): readonly P[] {
  const taken = new Set<string>();
  return [...proposals]
    .sort((a, b) => b.score - a.score || KINDS.indexOf(a.pairKind) - KINDS.indexOf(b.pairKind))
    .filter((p) => {
      const ids =
        p.kind === "hold"
          ? [p.hold.transactionId, p.charge.transactionId]
          : [p.outflow.transactionId, p.inflow.transactionId];
      if (ids.some((id) => taken.has(id))) return false;
      for (const id of ids) taken.add(id);
      return true;
    });
}

/** The same rule for a confirmed pair: `inflow` is the refund or the hold's charge. */
export function countedOfConfirmed(p: {
  readonly pairKind: "transfer" | "refund" | "hold";
  readonly outflow: CountedOperation;
  readonly inflow: CountedOperation;
}): CountedOperation {
  return p.pairKind === "transfer" ? p.outflow : p.inflow;
}

/**
 * The sum of the operations without their signs, each counted once however many pairs name it. `incomplete` — the read
 * stopped at its limit, so there is no amount: a part of a sum is never shown as the sum.
 */
export async function sumOfOperations(
  totals: ReportingTotals,
  operations: readonly CountedOperation[],
  incomplete = false,
): Promise<PairSum> {
  const once = [...new Map(operations.map((o) => [o.transactionId, o])).values()];
  const reported = await totals(
    once.map((o) => ({ amount: o.amount.isNegative() ? o.amount.negated() : o.amount, date: o.date })),
  );
  return {
    currency: reported.currency,
    amount: incomplete ? null : reported.total,
    approximate: !incomplete && reported.nearestRateCount > 0,
    withoutRateCount: incomplete ? 0 : reported.unavailableCount,
    count: once.length,
  };
}
