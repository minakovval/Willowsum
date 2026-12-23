import { balanceCurrency } from "./account-currency.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import type { FileChecks } from "./account-balances.ts";
import { reissuedOf } from "./decisions.ts";
import { ADD_CURRENCIES_MAX, type Decided, type FileAccountAction, type FileReview } from "./review.ts";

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
  /**
   * IMP-02@main-flows FR 1, FR 3 (G14): every currency the account's rows print (sorted; the same account of several
   * files — all of them); [] — not known. The apply makes an account with more than one a multi-currency one.
   */
  readonly currencies: readonly string[];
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
  /** IMP-08@main-flows FR 8 (G3 part 2): the balance for today the person gave, by currency; empty — none. */
  readonly balances: readonly { readonly currency: string; readonly amount: string }[];
  /**
   * IMP-08@main-flows FR 8: the file's own closing balance as the offer for the balance for today, with its date; null —
   * the file prints none, or holds several accounts (a printed balance then belongs to none of them, IMP-15 FR 4).
   */
  readonly suggestedBalance: {
    readonly amount: string;
    readonly currency: string;
    readonly source: "statement";
    readonly date: string;
  } | null;
  /** «Додати до іншого…»: the rows other accounts of the file put into this one (already in `rowCount`). */
  readonly mergedRows: number;
  /** The keys of the accounts put into this one. */
  readonly mergedFrom: readonly string[];
  /**
   * IMP-08@main-flows FR 7 (G3 part 3): the space's accounts a new card number of this row may be the re-issue of — offered
   * as «Це мій наявний» (the default stays «Створити рахунок»); empty — none. Only the file's own account has them.
   */
  readonly reissuedOf: readonly string[];
  /** IMP-02@main-flows FR 3 (G14 part 2): with «Це мій наявний», the currencies chosen to be added to the account; none — empty. */
  readonly addCurrencies: readonly string[];
  /** The account will be made and has no balance for today yet: its balance is incomplete until one is typed (FR 8). */
  readonly balanceMissing: boolean;
  /**
   * IMP-04@main-flows FR 3: the space's account the same table's rows of this account went to last time (told by the
   * rows' fingerprints, not the file's name) — the step's default «Це мій наявний»; null — a new table or none found.
   */
  readonly previousAccountId: string | null;
}

/** The counts of the step (what the response sums up for its header and its buttons). */
export interface AccountRowCounts {
  readonly accounts: number;
  readonly create: number;
  readonly existing: number;
  readonly merge: number;
  readonly skip: number;
  readonly undecided: number;
  readonly lackingFigure: number;
  readonly awaitingConfirmation: number;
}

export function accountRowCounts(rows: readonly AccountRow[]): AccountRowCounts {
  const by = (action: FileAccountAction) => rows.filter((r) => r.decision === action).length;
  return {
    accounts: rows.length,
    create: by("create"),
    existing: by("existing"),
    merge: by("merge"),
    skip: by("skip"),
    undecided: rows.filter((r) => r.decision === null).length,
    lackingFigure: rows.filter((r) => r.balanceMissing).length,
    awaitingConfirmation: rows.filter((r) => r.awaitsConfirmation).length,
  };
}

const unionPeriod = (a: AccountRow["period"], b: AccountRow["period"]): AccountRow["period"] =>
  a && b ? { from: a.from < b.from ? a.from : b.from, to: a.to > b.to ? a.to : b.to } : (a ?? b);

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
        currencies: f.checks.currencies ?? (f.checks.currency ? [f.checks.currency] : []),
        period:
          f.checks.bounds.start && f.checks.bounds.end
            ? { from: f.checks.bounds.start, to: f.checks.bounds.end }
            : null,
        rowCount: null,
        decision: decided?.action ?? null,
        // A skipped file goes to no account, also a bound one: it never joins the row of another file (FR 2).
        accountId:
          decided?.action === "existing"
            ? (decided.accountId ?? null)
            : decided?.action === "skip"
              ? null
              : f.accountId,
        into: null,
        awaitsConfirmation: false,
        balances: decided?.balances ?? [],
        addCurrencies: decided?.action === "existing" ? (decided.addCurrencies ?? []) : [],
        suggestedBalance:
          f.checks.bounds.end &&
          f.checks.bounds.closing !== null &&
          f.checks.currency &&
          balanceCurrency(f, decisions) !== null
            ? {
                amount: f.checks.bounds.closing,
                currency: f.checks.bounds.currency ?? f.checks.currency,
                source: "statement",
                date: f.checks.bounds.end,
              }
            : null,
        mergedRows: 0,
        mergedFrom: [],
        reissuedOf: reissuedOf(f.checks.detected?.reissuedAccountIds).reissuedAccountIds ?? [],
        balanceMissing: decided?.action === "create" && (decided.balances ?? []).length === 0,
        // IMP-04@main-flows FR 3: a table without an account column imported before — the account its rows went to.
        previousAccountId:
          (f.checks as FileChecks).previousAccounts?.find((p) => p.key === OWN_ACCOUNT)?.accountId ?? null,
      });
      continue;
    }
    // FR 7: the wide format's columns wait for «Підтвердити рахунки»; until then nothing is decided for them.
    const awaiting =
      found.source === "wide" &&
      at.get(`file-accounts-confirm:${f.batchFileId}`)?.kind !== "file-accounts-confirm";
    const previous = new Map(
      ((f.checks as FileChecks).previousAccounts ?? []).map((p) => [p.key, p.accountId]),
    );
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
        currencies: a.currency ? [a.currency] : [],
        period: a.period,
        rowCount: a.rowCount,
        decision: own?.action ?? null,
        accountId: own?.action === "existing" ? (own.accountId ?? null) : null,
        into: own?.action === "merge" ? (own.into ?? null) : null,
        awaitsConfirmation: awaiting,
        balances: own?.balances ?? [],
        addCurrencies: own?.action === "existing" ? (own.addCurrencies ?? []) : [],
        suggestedBalance: null,
        mergedRows: 0,
        mergedFrom: [],
        reissuedOf: [],
        balanceMissing: own?.action === "create" && (own.balances ?? []).length === 0,
        previousAccountId: previous.get(a.key) ?? null,
      });
    }
  }
  // «Додати до іншого…» (FR 8): the rows and the period of the account put into another are counted in the other, and
  // the figures of both are recounted from the decisions — taking the decision back (a new one in its slot) undoes it.
  for (const r of rows) {
    if (r.decision !== "merge" || r.into === null || r.rowCount === null) continue;
    const part = r.parts[0]!;
    const i = rows.findIndex((t) => t.parts[0]!.fileId === part.fileId && t.parts[0]!.key === r.into);
    const target = i < 0 ? null : rows[i]!;
    if (!target || target.rowCount === null || target.decision === "merge" || target.decision === "skip")
      continue;
    rows[i] = {
      ...target,
      rowCount: target.rowCount + r.rowCount,
      period: unionPeriod(target.period, r.period),
      mergedRows: target.mergedRows + r.rowCount,
      mergedFrom: [...target.mergedFrom, part.key ?? ""],
    };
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
      currencies: [...new Set([...first.currencies, ...r.currencies])].sort().slice(0, ADD_CURRENCIES_MAX),
      period: unionPeriod(first.period, r.period),
      // The balance is one per space account: the first part's figures, else the later part's.
      balances: first.balances.length > 0 ? first.balances : r.balances,
      addCurrencies: [...new Set([...first.addCurrencies, ...r.addCurrencies])]
        .sort()
        .slice(0, ADD_CURRENCIES_MAX),
      mergedRows: first.mergedRows + r.mergedRows,
      mergedFrom: [...first.mergedFrom, ...r.mergedFrom],
      reissuedOf: [...new Set([...first.reissuedOf, ...r.reissuedOf])],
      balanceMissing: first.balanceMissing && r.balanceMissing,
    };
  }
  return merged;
}
