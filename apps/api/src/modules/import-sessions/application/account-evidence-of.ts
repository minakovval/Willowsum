import {
  EVIDENCE_ACCOUNTS_MAX,
  OPERATIONS_MIN,
  OPERATIONS_SAMPLE,
  type OperationsHeld,
} from "../domain/account-proposal.ts";

/**
 * IMP-08@main-flows FR 7: what the parse found out about the space's accounts for each account of a file, as the checks
 * keep it (`checks.accountEvidence`): an account's id, the kind of the reason, its counts or its date — never an amount,
 * a text or a number of an account. Pure; no import of the apply (ARC-01, no cycles): the lookup is `account-evidence.ts`.
 */
export type FoundEvidence = {
  /** The account's key in the file (`a0`…), or `own`. */
  readonly key: string;
  readonly accountId: string;
} & (
  | { readonly kind: "operations"; readonly matched: number; readonly checked: number }
  | { readonly kind: "balance"; readonly date: string }
);

export interface SampledOperation {
  readonly date: string;
  readonly amount: string;
  readonly currency: string;
}

/** The space's accounts holding the operations asked (transactions' `AccountOperations`). */
export type OperationsLookup = (
  accountIds: readonly string[],
  operations: readonly SampledOperation[],
) => Promise<readonly OperationsHeld[]>;

/** The end of each account's last applied statement. */
export interface StatementEnd {
  readonly accountId: string;
  readonly end: string | null;
  readonly closing: string | null;
  readonly currency: string | null;
}
export type StatementEndsLookup = (accountIds: readonly string[]) => Promise<readonly StatementEnd[]>;

const KEY = /^(?:a\d{1,3}|own)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const count = (v: unknown, min: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= OPERATIONS_SAMPLE;

/**
 * The evidence as the checks keep it: only for the file's own account keys, known kinds, well-formed values, one entry
 * of a kind for an account and at most {@link EVIDENCE_ACCOUNTS_MAX} accounts of a kind; anything else is dropped.
 */
export function accountEvidenceOf(
  value: unknown,
  keys: ReadonlySet<string>,
): { readonly accountEvidence: readonly FoundEvidence[] } | Record<string, never> {
  if (!Array.isArray(value)) return {};
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const out: FoundEvidence[] = [];
  for (const v of value as unknown[]) {
    const e = v as Record<string, unknown> | null;
    const { key, accountId, kind, matched, checked, date } = e ?? {};
    if (typeof key !== "string" || !KEY.test(key) || !keys.has(key)) continue;
    if (typeof accountId !== "string" || !UUID.test(accountId)) continue;
    const id = accountId.toLowerCase();
    let kept: FoundEvidence;
    if (kind === "operations" && count(matched, OPERATIONS_MIN) && count(checked, matched))
      kept = { key, accountId: id, kind, matched, checked };
    else if (kind === "balance" && typeof date === "string" && DATE.test(date))
      kept = { key, accountId: id, kind, date };
    else continue;
    const group = `${key}:${kept.kind}`;
    const n = counts.get(group) ?? 0;
    if (seen.has(`${group}:${id}`) || n >= EVIDENCE_ACCOUNTS_MAX) continue;
    seen.add(`${group}:${id}`);
    counts.set(group, n + 1);
    out.push(kept);
  }
  return out.length > 0 ? { accountEvidence: out } : {};
}
