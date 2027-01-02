import { suggestedBalanceOf } from "./account-currency.ts";
import { joinFiles, judgeFiles, overtakenDefaults, type JoinGroup, type JoinReason } from "./account-join.ts";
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
 * one row (FR 2): two parts naming the same space account. Files of one account over different periods are one row too
 * (IMP-08@main-flows FR 21): a proven group the person has not decided, and the files put into another file.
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
  /**
   * Rows of the account; null — not known (a file with its one account whose checks were recorded without its card).
   * A joined row counts a day two of its files repeat once (IMP-08@main-flows FR 21).
   */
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
  /** IMP-08@main-flows FR 8: every file of the row was read and states no balance at all. */
  readonly balanceAbsent: boolean;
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
  /** IMP-08@main-flows FR 21: one row of several files of one account — why they are one; null — not such a row. */
  readonly joined: Pick<JoinGroup, "status" | "reasons" | "gaps"> | null;
  /** IMP-08@main-flows FR 21: the files this row's file may be one account with, only offered; null — no offer. */
  readonly offer: { readonly fileIds: readonly string[]; readonly reasons: readonly JoinReason[] } | null;
  /**
   * IMP-08@main-flows FR 21: a name for the account to be made, from what the file shows (bank, last 4 digits,
   * currency), never its file name; null — neither a bank nor a number, or an account of a file with several.
   */
  readonly suggestedName: string | null;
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

function suggestedName(files: readonly FileReview[]): string | null {
  const first = <T>(of: (f: FileReview) => T | null | undefined) => files.map(of).find((v) => v) ?? null;
  const bank = first((f) => f.checks.detected?.bank);
  const last4 = first((f) => f.checks.detected?.mask?.replace(/^…/u, ""));
  if (!bank && !last4) return null;
  return [bank, last4 && `··${last4}`, first((f) => f.checks.currency)].filter(Boolean).join(" ");
}

/** The one earlier account the files name (IMP-04@main-flows FR 3); two different ones — none. */
function oneEarlier(rows: readonly AccountRow[]): string | null {
  const named = new Set(rows.flatMap((r) => r.previousAccountId ?? []));
  return named.size === 1 ? [...named][0]! : null;
}

/**
 * IMP-08@main-flows FR 21: the proven groups the person has skipped as a whole — their files are decided, so
 * `joinFiles` leaves them out; the row stays one, or «Пропустити» would take it apart.
 */
function skippedGroups(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
  forms: ReadonlyMap<string, string>,
): readonly JoinGroup[] {
  const skipped = new Set<string>();
  const others = decisions.filter(({ decision: d }) => {
    if (d.kind !== "file-account" || d.account !== OWN_ACCOUNT || d.action !== "skip") return true;
    skipped.add(d.fileId);
    return false;
  });
  if (skipped.size === 0) return [];
  return joinFiles(reviews, others, forms).filter(
    (g) => g.status === "proven" && g.fileIds.every((id) => skipped.has(id)),
  );
}

/**
 * IMP-08@main-flows FR 21: a row of files which went to one existing account, each by its own decision, is still the
 * joined row it was — only with the whole proof a join without asking needs (bound to no account, one currency each,
 * one form, `judgeFiles` proven). Its parts are in the order of the periods. Without the proof the row is as it was.
 */
function provenShare(
  row: AccountRow,
  parts: readonly AccountRow[],
  reviews: readonly FileReview[],
  forms: ReadonlyMap<string, string>,
): AccountRow {
  if (parts.some((p) => p.parts[0]!.key !== null)) return row;
  const ids = new Set(parts.flatMap((p) => p.parts.map((x) => x.fileId)));
  const files = reviews.filter((f) => ids.has(f.batchFileId));
  const form = forms.get(row.parts[0]!.fileId);
  const alike = files.every(
    (f) =>
      f.accountId === null &&
      (f.checks.currencies?.length ?? 0) <= 1 &&
      form !== undefined &&
      forms.get(f.batchFileId) === form,
  );
  if (files.length < 2 || !alike) return row;
  const { fileIds, status, reasons, gaps, repeatedRows } = judgeFiles(files);
  if (status !== "proven") return row;
  return {
    ...row,
    // Counted from the files: a part that is a joined row already had its own borders taken off.
    rowCount: less(
      files.reduce<number | null>((n, f) => {
        const parsed = f.checks.card?.rows.parsed;
        return n === null || parsed === undefined ? null : n + parsed;
      }, 0),
      repeatedRows,
    ),
    parts: fileIds.map((fileId) => ({ fileId, key: null })),
    previousAccountId: oneEarlier(parts),
    joined: { status, reasons, gaps },
    suggestedName: suggestedName(files),
  };
}

/** ENG-08@engine AC 12: while a table's question keeps the rows unread, they are still the account's rows. */
function rowsOfFile({ card, engine }: FileReview["checks"]): number | null {
  if (!card) return null;
  return engine?.open.some(({ table }) => table !== null) ? card.rows.inTable : card.rows.parsed;
}

/** The count without the operations two files both hold; unknown stays unknown. */
const less = (rows: number | null, repeated: number): number | null =>
  rows === null ? null : rows - repeated;

type Offered = AccountRow["suggestedBalance"];

/**
 * Two rows that are one account. The balance offered for today is the printed closing one of the file which ends latest.
 * A figure taken from the rows of one file (`fromRows`) is not offered: it says nothing of the other file's rows, and a
 * «pending» one is written to the account too (IMP-08@main-flows FR 8). Nor is a figure of one file offered where the
 * other has «в обробці» rows (`pending`, the files with the mark): it does not hold them.
 */
function combine(
  first: AccountRow,
  r: AccountRow,
  fromRows: ReadonlySet<Offered>,
  pending: ReadonlySet<string>,
): AccountRow {
  const end = (x: AccountRow) => x.period?.to ?? "";
  const marked = (x: AccountRow) => x.parts.some((p) => pending.has(p.fileId));
  const printed = (x: AccountRow) =>
    fromRows.has(x.suggestedBalance) || marked(x === first ? r : first) ? null : x.suggestedBalance;
  return {
    ...first,
    parts: [...first.parts, ...r.parts],
    name: first.name ?? r.name,
    rowCount: first.rowCount === null || r.rowCount === null ? null : first.rowCount + r.rowCount,
    currency: first.currency ?? r.currency,
    currencies: [...new Set([...first.currencies, ...r.currencies])].sort().slice(0, ADD_CURRENCIES_MAX),
    period: unionPeriod(first.period, r.period),
    // The balance is one per space account: the first part's figures, else the later part's.
    balances: first.balances.length > 0 ? first.balances : r.balances,
    addCurrencies: [...new Set([...first.addCurrencies, ...r.addCurrencies])]
      .sort()
      .slice(0, ADD_CURRENCIES_MAX),
    suggestedBalance:
      end(r) > end(first)
        ? printed(r)
        : end(r) === end(first)
          ? (printed(first) ?? printed(r))
          : printed(first),
    balanceAbsent: first.balanceAbsent && r.balanceAbsent,
    mergedRows: first.mergedRows + r.mergedRows,
    mergedFrom: [...first.mergedFrom, ...r.mergedFrom],
    reissuedOf: [...new Set([...first.reissuedOf, ...r.reissuedOf])],
    balanceMissing: first.balanceMissing && r.balanceMissing,
  };
}

/**
 * IMP-08@main-flows FR 21: makes one row of the files that are one account — the file another was put into first, or a
 * proven group in the order of its periods — and puts the offer on the rows of an offered group.
 */
function joinRows(
  rows: readonly AccountRow[],
  reviews: readonly FileReview[],
  at: ReadonlyMap<string, Decided["decision"]>,
  groups: readonly JoinGroup[],
  fromRows: ReadonlySet<Offered>,
  pending: ReadonlySet<string>,
): AccountRow[] {
  const byFile = new Map(reviews.map((f) => [f.batchFileId, f]));
  // The row each file's own account is in.
  const own = new Map(rows.flatMap((r) => (r.parts[0]!.key === null ? [[r.parts[0]!.fileId, r]] : [])));
  const together = new Map<string, string[]>();
  for (const fileId of own.keys()) {
    const d = at.get(`file-account:${fileId}:${OWN_ACCOUNT}`);
    if (d?.kind !== "file-account" || d.intoFile === undefined || !own.has(d.intoFile)) continue;
    // A target that became the space's own account since: this file is asked again, on a row of its own.
    const target = at.get(`file-account:${d.intoFile}:${OWN_ACCOUNT}`);
    if (target?.kind === "file-account" && target.action === "existing") {
      own.set(fileId, { ...own.get(fileId)!, decision: null });
      continue;
    }
    together.set(d.intoFile, [...(together.get(d.intoFile) ?? [d.intoFile]), fileId]);
  }
  for (const g of groups) if (g.status === "proven") together.set(g.fileIds[0]!, [...g.fileIds]);
  const offers = new Map(
    groups.flatMap((g) =>
      g.status === "offered"
        ? g.fileIds.map((id) => [id, { fileIds: g.fileIds, reasons: g.reasons }] as const)
        : [],
    ),
  );
  const taken = new Set([...together].flatMap(([head, ids]) => ids.filter((id) => id !== head)));
  return rows.flatMap((r) => {
    const { fileId, key } = r.parts[0]!;
    if (key !== null) return [r];
    if (taken.has(fileId)) return [];
    const ids = together.get(fileId);
    const row = own.get(fileId)!;
    if (!ids) return [{ ...row, offer: offers.get(fileId) ?? null }];
    const files = ids.map((id) => byFile.get(id)!);
    const all = ids.map((id) => own.get(id)!).reduce((a, b) => combine(a, b, fromRows, pending));
    const { status, reasons, gaps, repeatedRows } = judgeFiles(files);
    // FR 7: the row's currency is the one chosen on the head file, also before the other files are put into it.
    const choice = at.get(`account-currency:${fileId}:${OWN_ACCOUNT}`);
    const only = choice?.kind === "account-currency" ? choice.currency : null;
    const suggested = all.suggestedBalance;
    return [
      {
        ...all,
        rowCount: less(all.rowCount, repeatedRows),
        // The decision on the head file is the row's.
        balances: row.balances,
        balanceMissing: row.balanceMissing,
        suggestedBalance: only !== null && suggested?.currency !== only ? null : suggested,
        previousAccountId: oneEarlier(ids.map((id) => own.get(id)!)),
        joined: { status, reasons, gaps },
        suggestedName: suggestedName(files),
      },
    ];
  });
}

export function accountRows(
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
  /** IMP-08@main-flows FR 21: each file's form (its columns and header), by batch file id; absent — not known. */
  forms: ReadonlyMap<string, string> = new Map(),
): readonly AccountRow[] {
  // FR 21: files which only the screen's defaults speak of and which are proven one account now are one undecided row,
  // so the step saves that row's own default in their place; kept, the defaults would make an account per file.
  const groups = [...joinFiles(reviews, decisions, forms), ...skippedGroups(reviews, decisions, forms)];
  const overtaken = overtakenDefaults(decisions, groups);
  const standing = decisions.filter(
    ({ decision: d }) => !(d.kind === "file-account" && d.byDefault && overtaken.has(d.fileId)),
  );
  const at = new Map(standing.map((d) => [d.slot, d.decision]));
  const rows: AccountRow[] = [];
  // The offers taken from the rows' balances, not from a printed closing one.
  const fromRows = new Set<Offered>();
  const pending = new Set(reviews.flatMap((f) => (f.checks.bounds.pendingRows ? [f.batchFileId] : [])));
  for (const f of reviews) {
    const found = f.checks.accounts;
    if (!found) {
      // IMP-08@main-flows FR 8 (G3): the file's one account — the person's decision on it, once there is one.
      const d = at.get(`file-account:${f.batchFileId}:${OWN_ACCOUNT}`);
      const decided = d?.kind === "file-account" ? d : null;
      const offered = suggestedBalanceOf(f, standing);
      if (f.checks.bounds.closing === null) fromRows.add(offered);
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
        // FR 6: the rows the parse read (date and amount), recorded with the file's card; checks recorded before it
        // have none — unknown, never guessed.
        rowCount: rowsOfFile(f.checks),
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
        suggestedBalance: offered,
        balanceAbsent: f.checks.bounds.noBalances === true,
        mergedRows: 0,
        mergedFrom: [],
        reissuedOf: reissuedOf(f.checks.detected?.reissuedAccountIds).reissuedAccountIds ?? [],
        balanceMissing: decided?.action === "create" && (decided.balances ?? []).length === 0,
        // IMP-04@main-flows FR 3: a table without an account column imported before — the account its rows went to.
        previousAccountId:
          (f.checks as FileChecks).previousAccounts?.find((p) => p.key === OWN_ACCOUNT)?.accountId ?? null,
        joined: null,
        offer: null,
        suggestedName: suggestedName([f]),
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
        balanceAbsent: false,
        mergedRows: 0,
        mergedFrom: [],
        reissuedOf: [],
        balanceMissing: own?.action === "create" && (own.balances ?? []).length === 0,
        previousAccountId: previous.get(a.key) ?? null,
        joined: null,
        offer: null,
        suggestedName: null,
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
  const shared: AccountRow[][] = [];
  const byAccount = new Map<string, number>();
  for (const r of joinRows(rows, reviews, at, groups, fromRows, pending)) {
    const at2 = r.accountId === null ? undefined : byAccount.get(r.accountId);
    if (at2 === undefined) {
      if (r.accountId !== null) byAccount.set(r.accountId, merged.length);
      merged.push(r);
      shared.push([r]);
      continue;
    }
    merged[at2] = combine(merged[at2]!, r, fromRows, pending);
    shared[at2]!.push(r);
  }
  return merged.map((r, i) => (shared[i]!.length > 1 ? provenShare(r, shared[i]!, reviews, forms) : r));
}
