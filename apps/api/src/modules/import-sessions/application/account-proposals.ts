import { accountFor, type AccountCandidate } from "../domain/account-match.ts";
import {
  combineProposals,
  proposeAccount,
  type AccountEvidence,
  type Proposal,
  type ProposalOutcome,
} from "../domain/account-proposal.ts";
import type { FileChecks } from "./account-balances.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import type { AccountRow } from "./account-rows.ts";
import type { Decided, FileReview } from "./review.ts";

/**
 * IMP-08@main-flows FR 7: the account each row of «Рахунки» is offered, from what the checks keep and the space's
 * accounts as they are now: an account closed, gone or in another currency is never offered. Pure.
 */
export interface SpaceAccounts {
  /** The space's active accounts, as the person may see them. */
  readonly candidates: readonly AccountCandidate[];
  /** The currencies of an account the evidence names; an account absent here is not offered. */
  readonly currencies: ReadonlyMap<string, readonly string[]>;
}

/** The reasons for one account of one file; `key` null — the file's only account. */
function evidenceOf(
  review: FileReview,
  key: string | null,
  candidates: readonly AccountCandidate[],
): readonly AccountEvidence[] {
  const checks = review.checks as FileChecks;
  const own = key ?? OWN_ACCOUNT;
  const out: AccountEvidence[] = [];
  for (const p of checks.previousAccounts ?? [])
    if (p.key === own)
      out.push({
        accountId: p.accountId,
        reason: { kind: "earlier-import" },
        ...(p.few ? { weak: true as const } : {}),
      });
  for (const e of checks.accountEvidence ?? []) {
    if (e.key !== own) continue;
    out.push({
      accountId: e.accountId,
      reason:
        e.kind === "operations"
          ? { kind: e.kind, matched: e.matched, checked: e.checked }
          : { kind: e.kind, date: e.date },
    });
  }
  // The bank and the number a file prints are its own, not those of each of its accounts.
  const match = key === null && checks.detected ? accountFor(checks.detected, candidates) : null;
  if (match?.kind === "picked") out.push({ accountId: match.accountId, reason: { kind: match.by } });
  return out;
}

/** The accounts the evidence of any file names: their currencies are all {@link proposalFor} asks for. */
export function namedAccounts(
  reviews: readonly FileReview[],
  candidates: readonly AccountCandidate[],
): readonly string[] {
  const ids = reviews.flatMap((r) =>
    [null, ...(r.checks.accounts?.accounts.map((a) => a.key) ?? [])].flatMap((key) =>
      evidenceOf(r, key, candidates).map((e) => e.accountId),
    ),
  );
  const active = new Set(candidates.map((c) => c.accountId));
  return [...new Set(ids)].filter((id) => active.has(id));
}

export function proposalFor(
  parts: readonly { readonly fileId: string; readonly key: string | null }[],
  /** Every currency the row's operations are in; [] — not known. */
  currencies: readonly string[],
  reviews: readonly FileReview[],
  space: SpaceAccounts,
): Proposal | null {
  const active = new Set(space.candidates.map((c) => c.accountId));
  const holds = (id: string, currency: string) => space.currencies.get(id)?.includes(currency) ?? false;
  const outcomes: ProposalOutcome[] = parts.map((part) => {
    const review = reviews.find((r) => r.batchFileId === part.fileId);
    if (!review) return { proposed: null, conflict: false };
    return proposeAccount(
      evidenceOf(review, part.key, space.candidates).filter(
        ({ accountId }) =>
          active.has(accountId) &&
          space.currencies.has(accountId) &&
          (currencies.length === 0 || currencies.some((c) => holds(accountId, c))),
      ),
    );
  });
  const { proposed } = combineProposals(outcomes);
  if (!proposed) return null;
  // An account that lacks one of the row's currencies is only a guess.
  return currencies.every((c) => holds(proposed.accountId, c)) ? proposed : { ...proposed, sure: false };
}

/** The account a row of the step is offered; the currency the person chose for the row goes before the one read. */
export function proposalOfRow(
  row: Pick<AccountRow, "parts" | "currencies">,
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
  space: SpaceAccounts,
): Proposal | null {
  const { fileId, key } = row.parts[0]!;
  const slot = `account-currency:${fileId}:${key ?? OWN_ACCOUNT}`;
  const choice = decisions.find((d) => d.slot === slot)?.decision;
  const chosen = choice?.kind === "account-currency" ? choice.currency : null;
  return proposalFor(row.parts, chosen === null ? row.currencies : [chosen], reviews, space);
}
