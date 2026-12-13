import type { AccountItem } from "./api.ts";
import type { AccountRow, FileAccountDecision } from "./accountsApi.ts";

/**
 * IMP-08@main-flows FR 6–8 (G14 part 1): the pure rules of the step «Рахунки» — which row is shown, what is chosen by
 * default, which choice is complete and how many accounts will be made. No clock, no I/O, no money arithmetic.
 */
export type Action = "create" | "existing" | "merge" | "skip";

/** The person's (or the default) choice on one row: «Це мій наявний» has an account, «Додати до іншого…» a row. */
export interface Choice {
  readonly action: Action;
  readonly accountId?: string;
  /** The id of the row it is added to. */
  readonly into?: string;
}

/** The key of a file's only account (IMP-15 FR 3). */
const OWN = "own";

export const rowId = (r: AccountRow): string => `${r.parts[0]!.fileId}|${r.parts[0]!.key ?? OWN}`;

/** FR 6: the rows by the number of transactions, the most first; a row whose count is not known goes last. */
export function sortRows(rows: readonly AccountRow[]): readonly AccountRow[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (b.r.rowCount ?? -1) - (a.r.rowCount ?? -1) || a.i - b.i)
    .map((x) => x.r);
}

/** What the server holds for a row, as a choice; none — `null`. */
export function savedChoice(r: AccountRow, ids: ReadonlyMap<string, string>): Choice | null {
  if (r.decision === null) return null;
  if (r.decision === "existing")
    return { action: "existing", ...(r.accountId ? { accountId: r.accountId } : {}) };
  if (r.decision === "merge") {
    const into = r.into === null ? undefined : ids.get(`${r.parts[0]!.fileId}|${r.into}`);
    return { action: "merge", ...(into ? { into } : {}) };
  }
  return { action: r.decision };
}

/** The last four digits a name carries («··4417»), or null. */
const last4 = (name: string | null): string | null => /(\d{4})\s*$/.exec(name ?? "")?.[1] ?? null;

/**
 * FR 7: the default — the row that matches one open account by the card's mask is «Це мій наявний»; every other is
 * «Створити рахунок». (Matching by bank, IBAN and the file's own mask is part 2: the answer has no such data yet.)
 */
export function defaultChoice(r: AccountRow, accounts: readonly AccountItem[]): Choice {
  const tail = last4(r.name);
  if (tail) {
    const hit = accounts.filter((a) => a.number?.last4 === tail);
    if (hit.length === 1) return { action: "existing", accountId: hit[0]!.id };
  }
  // A row with no name cannot be made (the account needs one): the person chooses.
  return r.name ? { action: "create" } : { action: "existing" };
}

/** A choice is complete when «Це мій наявний» has its account and «Додати до іншого…» its row. */
export const complete = (c: Choice | undefined): boolean =>
  c !== undefined &&
  (c.action === "create" || c.action === "skip" || (c.action === "existing" ? !!c.accountId : !!c.into));

/** The rows that can be a target of `source`: of the same file, not itself, itself made or existing. */
export function targetsOf(
  source: AccountRow,
  rows: readonly AccountRow[],
  choices: ReadonlyMap<string, Choice>,
): readonly AccountRow[] {
  return rows.filter(isTargetOf(source, choices));
}

/** Whether `source` has any target: stops at the first, so a long list is not walked for every row. */
export function hasTarget(
  source: AccountRow,
  rows: readonly AccountRow[],
  choices: ReadonlyMap<string, Choice>,
): boolean {
  return rows.some(isTargetOf(source, choices));
}

function isTargetOf(source: AccountRow, choices: ReadonlyMap<string, Choice>): (r: AccountRow) => boolean {
  const file = source.parts[0]!.fileId;
  const sid = rowId(source);
  return (r) => {
    if (rowId(r) === sid || !r.parts.some((p) => p.fileId === file)) return false;
    const a = choices.get(rowId(r))?.action;
    return a === "create" || a === "existing";
  };
}

/** What «Додати до іншого…» leaves: the rows still shown, the target with the count and period of all it took in. */
export interface Shown {
  readonly row: AccountRow;
  readonly id: string;
  readonly choice: Choice;
  /** The names of the rows added to this one («також …»). */
  readonly also: readonly string[];
  readonly rowCount: number | null;
  readonly period: AccountRow["period"];
}

export function shownRows(
  rows: readonly AccountRow[],
  choices: ReadonlyMap<string, Choice>,
): readonly Shown[] {
  const merged = new Map<string, AccountRow[]>();
  for (const r of rows) {
    const c = choices.get(rowId(r));
    if (c?.action === "merge" && c.into) merged.set(c.into, [...(merged.get(c.into) ?? []), r]);
  }
  const out: Shown[] = [];
  for (const r of rows) {
    const id = rowId(r);
    const c = choices.get(id);
    if (c?.action === "merge" && c.into) continue;
    const taken = merged.get(id) ?? [];
    let rowCount = r.rowCount;
    let period = r.period;
    for (const t of taken) {
      rowCount = rowCount === null || t.rowCount === null ? null : rowCount + t.rowCount;
      period =
        period && t.period
          ? {
              from: period.from < t.period.from ? period.from : t.period.from,
              to: period.to > t.period.to ? period.to : t.period.to,
            }
          : (period ?? t.period);
    }
    out.push({
      row: r,
      id,
      choice: c ?? { action: "create" },
      also: taken.map((t) => t.name ?? ""),
      rowCount,
      period,
    });
  }
  return out;
}

/** FR 8: the accounts that will be made — the rows shown with «Створити рахунок». */
export const createdCount = (shown: readonly Shown[]): number =>
  shown.filter((s) => s.choice.action === "create").length;

/** The decisions of one row, one per part (the same space account from several files is one row). */
export function decisionsOf(
  r: AccountRow,
  c: Choice,
  rows: readonly AccountRow[],
): readonly FileAccountDecision[] {
  const into = c.into ? rows.find((x) => rowId(x) === c.into) : undefined;
  return r.parts.map((p) => {
    const base = { kind: "file-account" as const, fileId: p.fileId, account: p.key ?? OWN, action: c.action };
    if (c.action === "existing" && c.accountId) return { ...base, accountId: c.accountId };
    if (c.action === "merge" && into) {
      const part = into.parts.find((q) => q.fileId === p.fileId) ?? into.parts[0]!;
      return { ...base, into: part.key ?? OWN };
    }
    if (c.action === "create")
      return {
        ...base,
        ...(r.name ? { name: r.name } : {}),
        ...(r.currency ? { currency: r.currency } : {}),
      };
    return base;
  });
}
