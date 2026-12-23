import type { Money } from "@willowsum/domain-kernel";
import type { HoldDeps, HoldTx } from "./holds.ts";
import type { RefundDeps, RefundTx } from "./refunds.ts";

/**
 * IMP-03@PoC FR 10, FR 11, FR 18 «Підтверджені»: the confirmed refund pairs and hold pairs, listed next to the transfers.
 * Their sides are read from module transactions as they are now (a hold hidden by its pair too).
 */
export interface ConfirmedExtraSide {
  readonly transactionId: string;
  readonly accountId: string;
  readonly amount: Money;
  readonly date: string;
  readonly counterparty: string | null;
  readonly description: string | null;
}

export interface ConfirmedExtraPair {
  readonly pairKind: "refund" | "hold";
  /** IMP-03@PoC FR 29: the system joined the pair (hold pairs never are). */
  readonly joinedBySystem: boolean;
  /** What «Роз'єднати» takes: the refund's id (`DELETE /v1/refund-pairs/{id}`) or the hold's (`/v1/hold-pairs/{id}`). */
  readonly id: string;
  /** The purchase or the hold. */
  readonly outflow: ConfirmedExtraSide;
  /** Its refund or its charge. */
  readonly inflow: ConfirmedExtraSide;
  /** The earlier side's date (FR 20, edge case 1). */
  readonly date: string;
}

/** Each kind newest first, at most `limit` of each; `count` — every confirmed refund pair and hold pair of the space. */
export async function listConfirmedRefundAndHoldPairs(
  deps: { readonly refunds: RefundDeps | null; readonly holds: HoldDeps | null },
  tx: { readonly refunds: RefundTx; readonly holds: HoldTx },
  householdId: string,
  limit: number,
): Promise<{ readonly items: readonly ConfirmedExtraPair[]; readonly count: number }> {
  const items: ConfirmedExtraPair[] = [];
  let count = 0;
  if (deps.refunds) {
    const { pairs, count: n } = await tx.refunds.confirmed(householdId, limit);
    count += n;
    const sides = byId(
      await deps.refunds.sides.refundSides(
        householdId,
        pairs.flatMap((p) => [p.purchaseId, p.refundId]),
      ),
    );
    for (const p of pairs) {
      const out = sides.get(p.purchaseId);
      const into = sides.get(p.refundId);
      if (out && into) items.push(extra("refund", p.refundId, out, into, p.joinedBySystem));
    }
  }
  if (deps.holds) {
    const { pairs, count: n } = await tx.holds.confirmed(householdId, limit);
    count += n;
    const sides = byId(
      await deps.holds.sides.holdSides(
        householdId,
        pairs.flatMap((p) => [p.holdId, p.chargeId]),
      ),
    );
    for (const p of pairs) {
      const out = sides.get(p.holdId);
      const into = sides.get(p.chargeId);
      if (out && into) items.push(extra("hold", p.holdId, out, into));
    }
  }
  return { items, count };
}

const byId = <S extends { readonly transactionId: string }>(sides: readonly S[]): ReadonlyMap<string, S> =>
  new Map(sides.map((s) => [s.transactionId, s]));

function extra(
  pairKind: "refund" | "hold",
  id: string,
  outflow: ConfirmedExtraSide,
  inflow: ConfirmedExtraSide,
  joinedBySystem = false,
): ConfirmedExtraPair {
  const side = (s: ConfirmedExtraSide): ConfirmedExtraSide => ({
    transactionId: s.transactionId,
    accountId: s.accountId,
    amount: s.amount,
    date: s.date,
    counterparty: s.counterparty,
    description: s.description,
  });
  return {
    pairKind,
    joinedBySystem,
    id,
    outflow: side(outflow),
    inflow: side(inflow),
    date: outflow.date < inflow.date ? outflow.date : inflow.date,
  };
}
