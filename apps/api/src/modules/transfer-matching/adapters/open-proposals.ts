import type { HouseholdQueryRunner } from "../../../platform/db/module-db.ts";
import {
  listHoldProposals,
  listProposals,
  listRefundProposals,
  type HoldDeps,
  type ProposalDeps,
  type RefundDeps,
} from "../application/index.ts";
import {
  fittingPurchases,
  isAmbiguousPair,
  type ChosenProposal,
  type HoldProposal,
  type RefundProposal,
} from "../domain/index.ts";
import { rivalsOf } from "../domain/rivals.ts";
import { holdTx } from "./db/hold-store.ts";
import { proposalId, type PairFamily } from "./proposal-ids.ts";
import { refundTx } from "./db/refund-store.ts";

type OpenProposal = ChosenProposal | RefundProposal | HoldProposal;

/** A candidate of any kind as the confidence reads it (domain obvious.ts). */
function linkOf(
  first: { readonly transactionId: string },
  second: { readonly transactionId: string },
  score: number,
  refund = false,
) {
  return { firstId: first.transactionId, secondId: second.transactionId, score, refund };
}

export const linkOfProposal = (p: OpenProposal) =>
  p.kind === "hold"
    ? linkOf(p.hold, p.charge, p.score)
    : linkOf(p.outflow, p.inflow, p.score, p.kind === "refund");

export const familyOf = (p: OpenProposal): PairFamily =>
  p.kind === "hold" || p.kind === "refund" ? p.kind : "transfer";

/** The id of a proposal's card (FR 33). */
export function idOfProposal(p: OpenProposal): string {
  const link = linkOfProposal(p);
  return proposalId(familyOf(p), link.firstId, link.secondId);
}

/**
 * IMP-03 FR 34: «за всіма її елементами» — the most one read of the whole space takes (candidate pairs of a kind, or
 * rows); the lists stop at their own limits (500 candidate pairs, 200 rows). Years of data in different currencies can
 * pass it: then a total has no amount.
 */
export const TOTAL_MAX = 100_000;

/**
 * FR 32: the ids of the unambiguous proposals of the space, for the list and «Підтвердити» alike. `whole` — the read with
 * TOTAL_MAX, as another candidate may be past a shorter one; past its own limit a competitor may still be unread, so
 * nothing is unambiguous (as FR 34: no part for the whole).
 */
export const unambiguousOfSpace = (whole: Awaited<ReturnType<typeof openProposals>>): ReadonlySet<string> =>
  new Set(whole.more ? [] : whole.items.filter(whole.unambiguous).map(idOfProposal));

/**
 * The open proposals of every kind, as the tab lists them — what «Пари · N» counts, after a read, after «Шукати пари
 * знову» (IMP-03 FR 28) and for the bulk actions alike (FR 32, FR 33).
 */
export async function openProposals(
  services: {
    readonly deps: ProposalDeps;
    readonly refunds: RefundDeps | null;
    readonly holds: HoldDeps | null;
  },
  inSpace: <T>(work: (q: HouseholdQueryRunner) => Promise<T>) => Promise<T>,
  householdId: string,
  /** «Очевидна пара» is on: a refund that several purchases fit is one card with their list (FR 31). */
  capped: boolean,
  max?: number,
) {
  const { deps, refunds, holds } = services;
  const { proposals, candidates, more } = await listProposals(deps, householdId, max);
  // IMP-03@PoC FR 10: the refund pairs are in the same list, newest first; a transaction of a confirmed refund pair is
  // no side of a transfer proposal.
  const found = refunds
    ? await inSpace((q) => listRefundProposals(refunds, refundTx(q), householdId, max))
    : null;
  const transfers = found
    ? proposals.filter(
        (p) => !found.paired.has(p.outflow.transactionId) && !found.paired.has(p.inflow.transactionId),
      )
    : proposals;
  // IMP-03@PoC FR 11: the hold pairs too; open proposals are one-to-one across the kinds (FR 12), so a hold pair that
  // shares a transaction with a transfer or a refund proposal is left out (those kinds win).
  const heldFound = holds
    ? await inSpace((q) => listHoldProposals(holds, holdTx(q), householdId, max))
    : null;
  const byRefund = new Map<string, NonNullable<typeof found>["candidates"][number][]>();
  for (const c of found?.candidates ?? []) {
    const same = byRefund.get(c.inflow.transactionId);
    if (same) same.push(c);
    else byRefund.set(c.inflow.transactionId, [c]);
  }
  /** Every refund several purchases fit, whether or not its card lists them: never an unambiguous one (FR 32). */
  const fitted = new Map(
    (found?.proposals ?? []).flatMap((p) => {
      const fitting = fittingPurchases(p, byRefund.get(p.inflow.transactionId) ?? []);
      return fitting.length ? [[p.inflow.transactionId, fitting] as const] : [];
    }),
  );
  const choices: typeof fitted = capped ? fitted : new Map();
  const others = [...transfers, ...(found?.proposals ?? [])];
  const taken = new Set([
    ...others.flatMap((p) => [p.outflow.transactionId, p.inflow.transactionId]),
    ...[...choices.values()].flat().map((c) => c.outflow.transactionId),
  ]);
  const held = (heldFound?.proposals ?? []).filter(
    (p) => !taken.has(p.hold.transactionId) && !taken.has(p.charge.transactionId),
  );
  const items: OpenProposal[] = [...others, ...held].sort((a, b) => b.date.localeCompare(a.date));
  const links = [
    ...candidates.map((c) => linkOf(c.outflow, c.inflow, c.score)),
    ...(found?.candidates ?? []).map((c) => linkOf(c.outflow, c.inflow, c.score, true)),
    ...(heldFound?.candidates ?? []).map((c) => linkOf(c.hold, c.charge, c.score)),
  ];
  // By side: a whole space has thousands of proposals and candidates, too many to compare each with each.
  const rivals = rivalsOf(links, (l) => [l.firstId, l.secondId]);
  return {
    candidates,
    found,
    heldFound,
    choices,
    items,
    links,
    /** FR 32: no other candidate within 5 points and no card with a list of purchases. */
    unambiguous: (p: OpenProposal) =>
      !(p.kind === "refund" && fitted.has(p.inflow.transactionId)) &&
      p.ambiguousWith.length === 0 &&
      !isAmbiguousPair(linkOfProposal(p), rivals(linkOfProposal(p))),
    more: more || (found?.more ?? false) || (heldFound?.more ?? false),
  };
}
