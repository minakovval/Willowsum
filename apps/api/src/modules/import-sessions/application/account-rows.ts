import { OWN_ACCOUNT } from "./created-accounts.ts";
import type { Decided, FileAccountAction, FileReview } from "./review.ts";

/**
 * The rows of the «Рахунки» step (IMP-15@main-flows FR 2, FR 3; G2 part 2): every account of every file of the batch
 * with where it comes from, its currency, period, row count and the person's decision. Pure: no clock, no I/O. Names
 * are what the checks keep (numbers already masked); nothing of the file's rows.
 *
 * The source is the word the person sees: «колонка» for an account column and for the columns of the wide format alike
 * (AC7), «аркуш», «блок», and «виписка» for a file with one account of its own. The same account in several files is
 * one row (FR 2): two parts naming the same space account.
 */
export type AccountRowSource = "column" | "sheet" | "block" | "statement";

export interface AccountRowPart {
  readonly fileId: string;
  /** The account's key in the file (`a0`…); null — the file's only account. */
  readonly key: string | null;
}

export interface AccountRow {
  readonly parts: readonly AccountRowPart[];
  readonly name: string | null;
  readonly source: AccountRowSource;
  readonly currency: string | null;
  readonly period: { readonly from: string; readonly to: string } | null;
  /** Rows of the account; null — not known without opening the file's rows (a file with its one account). */
  readonly rowCount: number | null;
  /** The person's decision; null — none yet. */
  readonly decision: FileAccountAction | null;
  /** The space's account it goes to (a file with one account: the file's own); null — none or skipped. */
  readonly accountId: string | null;
  /** «Додати до іншого…»: the key of the account of the same file it is added to. */
  readonly into: string | null;
  /** The wide format's column: the person has to confirm the accounts before «Перевірка» (FR 7); false once confirmed. */
  readonly awaitsConfirmation: boolean;
}

export function accountRows(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
): readonly AccountRow[] {
  const at = new Map(decisions.map((d) => [d.slot, d.decision]));
  const rows: AccountRow[] = [];
  for (const f of reviews) {
    const found = f.checks.accounts;
    if (!found) {
      // IMP-08@main-flows FR 8 (G3): the file's one account — the person's decision on it, once there is one.
      const d = at.get(`file-account:${f.batchFileId}:${OWN_ACCOUNT}`);
      const decided = d?.kind === "file-account" ? d : null;
      rows.push({
        parts: [{ fileId: f.batchFileId, key: null }],
        name: decided?.action === "create" ? (decided.name ?? null) : (f.checks.detected?.mask ?? null),
        source: "statement",
        currency: f.checks.currency,
        period:
          f.checks.bounds.start && f.checks.bounds.end
            ? { from: f.checks.bounds.start, to: f.checks.bounds.end }
            : null,
        rowCount: null,
        decision: decided?.action ?? null,
        accountId: decided?.action === "existing" ? (decided.accountId ?? null) : f.accountId,
        into: null,
        awaitsConfirmation: false,
      });
      continue;
    }
    // FR 7: the wide format's columns wait for «Підтвердити рахунки»; until then nothing is decided for them.
    const awaiting =
      found.source === "wide" &&
      at.get(`file-accounts-confirm:${f.batchFileId}`)?.kind !== "file-accounts-confirm";
    for (const a of found.accounts) {
      const d = at.get(`file-account:${f.batchFileId}:${a.key}`);
      const own = d?.kind === "file-account" ? d : null;
      // AC9: a column the person took out of the accounts and confirmed is no row of the step (its rows are not imported).
      if (found.source === "wide" && !awaiting && own?.action === "skip") continue;
      rows.push({
        parts: [{ fileId: f.batchFileId, key: a.key }],
        name: own?.name ?? a.name,
        // The wide format's columns read as «колонка» like an account column (AC7).
        source: a.source === "wide" ? "column" : a.source,
        currency: a.currency,
        period: a.period,
        rowCount: a.rowCount,
        decision: own?.action ?? null,
        accountId: own?.action === "existing" ? (own.accountId ?? null) : null,
        into: own?.action === "merge" ? (own.into ?? null) : null,
        awaitsConfirmation: awaiting,
      });
    }
  }
  // FR 2: the same space account from several files — one row.
  const merged: AccountRow[] = [];
  const byAccount = new Map<string, number>();
  for (const r of rows) {
    const at2 = r.accountId === null ? undefined : byAccount.get(r.accountId);
    if (at2 === undefined) {
      if (r.accountId !== null) byAccount.set(r.accountId, merged.length);
      merged.push(r);
      continue;
    }
    const first = merged[at2]!;
    merged[at2] = {
      ...first,
      parts: [...first.parts, ...r.parts],
      rowCount: first.rowCount === null || r.rowCount === null ? null : first.rowCount + r.rowCount,
      currency: first.currency ?? r.currency,
      period:
        first.period && r.period
          ? {
              from: first.period.from < r.period.from ? first.period.from : r.period.from,
              to: first.period.to > r.period.to ? first.period.to : r.period.to,
            }
          : (first.period ?? r.period),
    };
  }
  return merged;
}
