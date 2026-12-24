import { Decimal } from "@willowsum/domain-kernel";

/**
 * IMP-08@main-flows FR 7 (Рішення власника (2026-12-22): «система має пропонувати і пояснювати вибір»): the existing
 * account a row of «Рахунки» is offered, how surely, and why — the one place of the rule. An unsure guess is never given
 * as sure. Pure: the callers gather the evidence.
 */
export const PROPOSAL_KINDS = ["earlier-import", "number", "operations", "balance", "only-bank"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export type ProposalReason =
  | { readonly kind: "earlier-import" }
  | { readonly kind: "number" }
  | { readonly kind: "operations"; readonly matched: number; readonly checked: number }
  | { readonly kind: "balance"; readonly date: string }
  | { readonly kind: "only-bank" };

/** One reason that speaks for one account. */
export interface AccountEvidence {
  readonly accountId: string;
  readonly reason: ProposalReason;
  /** The reason is there, but too thin to be sure by itself (a few equal rows of a table). */
  readonly weak?: true;
}

export interface Proposal {
  readonly accountId: string;
  readonly sure: boolean;
  readonly reasons: readonly ProposalReason[];
}

export interface ProposalOutcome {
  readonly proposed: Proposal | null;
  /** Reasons speak for two accounts equally, so none is offered. */
  readonly conflict: boolean;
}

/** At most this many operations of a file (of each of its accounts) are looked for in the space's accounts. */
export const OPERATIONS_SAMPLE = 20;
export const OPERATIONS_MIN = 3;
export const OPERATIONS_SURE = 5;
/** The least share, in percent, of the checked operations a sure account holds. */
export const OPERATIONS_SURE_SHARE = 80;
export const BALANCE_GAP_DAYS = 45;
/** At most this many accounts of one kind of evidence are kept for one account of a file. */
export const EVIDENCE_ACCOUNTS_MAX = 5;

const order = (a: ProposalReason, b: ProposalReason) =>
  PROPOSAL_KINDS.indexOf(a.kind) - PROPOSAL_KINDS.indexOf(b.kind);

/** The accounts with evidence, each with its reasons. */
const byAccount = (evidence: readonly AccountEvidence[]): Map<string, ProposalReason[]> => {
  const found = new Map<string, ProposalReason[]>();
  for (const e of evidence) found.set(e.accountId, [...(found.get(e.accountId) ?? []), e.reason]);
  return found;
};

export function proposeAccount(evidence: readonly AccountEvidence[]): ProposalOutcome {
  const accounts = byAccount(evidence);
  const withOperations = new Set(
    evidence.filter((e) => e.reason.kind === "operations").map((e) => e.accountId),
  );
  const weak = new Set(evidence.filter((e) => e.weak).map((e) => e.reason));
  const sureOf = (accountId: string, reasons: readonly ProposalReason[]): boolean =>
    reasons.some(
      (r) =>
        (r.kind === "earlier-import" && !weak.has(r)) ||
        r.kind === "number" ||
        (r.kind === "operations" &&
          withOperations.size === 1 &&
          r.matched >= OPERATIONS_SURE &&
          r.matched * 100 >= r.checked * OPERATIONS_SURE_SHARE),
    ) ||
    // A balance alone is not sure; with another reason of the same account it is, unless another account holds the
    // file's operations.
    (reasons.some((r) => r.kind === "balance") &&
      reasons.some((r) => r.kind !== "balance") &&
      [...withOperations].every((id) => id === accountId));
  const all = [...accounts].map(([accountId, reasons]) => ({
    accountId,
    sure: sureOf(accountId, reasons),
    reasons: [...reasons].sort(order),
  }));
  const sure = all.filter((p) => p.sure);
  // A sure account beats the weaker ones; two of one strength are the person's to choose between.
  const best = sure.length > 0 ? sure : all;
  return best.length === 1
    ? { proposed: best[0]!, conflict: false }
    : { proposed: null, conflict: best.length > 1 };
}

/** IMP-08@main-flows FR 21: one reason of each kind — the one with most matches, the latest date. */
function joined(reasons: readonly ProposalReason[]): readonly ProposalReason[] {
  const kept = new Map<ProposalKind, ProposalReason>();
  for (const r of reasons) {
    const had = kept.get(r.kind);
    const better =
      !had ||
      (r.kind === "operations" && had.kind === "operations" && r.matched > had.matched) ||
      (r.kind === "balance" && had.kind === "balance" && r.date > had.date);
    if (better) kept.set(r.kind, r);
  }
  return [...kept.values()].sort(order);
}

/**
 * IMP-08@main-flows FR 21: the proposal of a row of several files — only when every file that has one names the same
 * account; sure when it is sure for one of them and no file has reasons in conflict.
 */
export function combineProposals(outcomes: readonly ProposalOutcome[]): ProposalOutcome {
  const named = outcomes.flatMap((o) => (o.proposed ? [o.proposed] : []));
  const ids = new Set(named.map((p) => p.accountId));
  const conflict = outcomes.some((o) => o.conflict);
  if (ids.size !== 1) return { proposed: null, conflict: conflict || ids.size > 1 };
  return {
    proposed: {
      accountId: named[0]!.accountId,
      sure: !conflict && named.some((p) => p.sure),
      reasons: joined(named.flatMap((p) => p.reasons)),
    },
    conflict,
  };
}

/** What the space's account holds of a file's sampled operations: its first and last date and the indexes it has. */
export interface OperationsHeld {
  readonly accountId: string;
  readonly from: string;
  readonly to: string;
  readonly held: readonly number[];
}

export interface OperationsCount {
  readonly accountId: string;
  readonly matched: number;
  /** The sampled operations within the period the account already has. */
  readonly checked: number;
}

/** The accounts holding at least {@link OPERATIONS_MIN} of the sample (`dates` — the sample's), the most first. */
export function operationsEvidence(
  dates: readonly string[],
  held: readonly OperationsHeld[],
): readonly OperationsCount[] {
  return held
    .map((h) => ({
      accountId: h.accountId,
      matched: h.held.length,
      checked: dates.filter((d) => d >= h.from && d <= h.to).length,
    }))
    .filter((c) => c.matched >= OPERATIONS_MIN && c.matched <= c.checked)
    .sort((a, b) => b.matched - a.matched || (a.accountId < b.accountId ? -1 : 1))
    .slice(0, EVIDENCE_ACCOUNTS_MAX);
}

const DAY = 86_400_000;

/**
 * The file's opening balance continues the account's last statement: the same non-zero amount in the same currency, the
 * file starting on its end or at most {@link BALANCE_GAP_DAYS} after it.
 */
export function openingContinues(
  file: { readonly start: string | null; readonly opening: string | null; readonly currency: string | null },
  last: { readonly end: string | null; readonly closing: string | null; readonly currency: string | null },
): boolean {
  if (file.start === null || file.opening === null || last.end === null || last.closing === null)
    return false;
  if (file.currency === null || file.currency !== last.currency) return false;
  const opening = new Decimal(file.opening);
  if (opening.isZero() || !opening.equals(new Decimal(last.closing))) return false;
  const gap = (Date.parse(file.start) - Date.parse(last.end)) / DAY;
  return gap >= 0 && gap <= BALANCE_GAP_DAYS;
}
