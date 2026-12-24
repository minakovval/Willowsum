/**
 * IMP-04@main-flows FR 3: the earlier space account of each account of a re-imported table, as the parse checks keep it
 * (`checks.previousAccounts`). Pure; no import of the apply, so the parse and the decisions may use it (ARC-01, no
 * cycles); the lookup itself is `previous-accounts.ts`.
 */
export interface PreviousAccount {
  /** The account's key in the file (`a0`…), or `own` — the one account of a table without an account column. */
  readonly key: string;
  /** The space's account the same table's rows of this account went to last time. */
  readonly accountId: string;
  /** Only a few of the rows looked for were there: maybe another table with equal rows (FR 7: a guess, not sure). */
  readonly few?: true;
}

const KEY = /^(?:a\d{1,3}|own)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The earlier accounts as the checks keep them: only for the file's own account keys, one each, an id that is a UUID;
 * anything else a stored check or a caller holds is dropped.
 */
export function previousAccountsOf(
  value: unknown,
  keys: ReadonlySet<string>,
): { readonly previousAccounts: readonly PreviousAccount[] } | Record<string, never> {
  if (!Array.isArray(value)) return {};
  const seen = new Set<string>();
  const out: PreviousAccount[] = [];
  for (const v of value as unknown[]) {
    const p = v as { key?: unknown; accountId?: unknown; few?: unknown } | null;
    if (typeof p?.key !== "string" || typeof p.accountId !== "string") continue;
    if (!KEY.test(p.key) || !keys.has(p.key) || seen.has(p.key) || !UUID.test(p.accountId)) continue;
    seen.add(p.key);
    out.push({
      key: p.key,
      accountId: p.accountId.toLowerCase(),
      ...(p.few === true ? { few: true as const } : {}),
    });
  }
  return out.length > 0 ? { previousAccounts: out } : {};
}
