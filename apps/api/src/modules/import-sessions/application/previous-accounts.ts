import { fingerprintForAccount } from "../../duplicate-matching/index.ts";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan } from "./review.ts";
import type { PreviousAccount } from "./previous-accounts-of.ts";

/**
 * IMP-04@main-flows FR 3 («Зіставлення рахунків … з минулого імпорту цієї таблиці діють знову»): a table imported before
 * is told by its rows' fingerprints (IMP-18@main-flows FR 1), not by the file's name. For each account of a table with
 * an account column (`checks.accounts`), or for the one account ({@link OWN_ACCOUNT}) of a table without one, up to {@link PREVIOUS_SAMPLE} rows spread from its first to its last are
 * fingerprinted as the apply would write them into each of the space's accounts, and the space is asked which of those fingerprints it holds. An account whose known
 * rows all sit in one space account gets that account as its earlier one; none, or rows in two accounts — none (the
 * person chooses, as for a new table). The «Рахунки» step offers it as «Це мій наявний» (`AccountRow.previousAccountId`).
 *
 * Bounded: at most {@link PREVIOUS_SAMPLE} rows an account and {@link PREVIOUS_FINGERPRINTS_MAX} fingerprints a file;
 * a file with more accounts × space accounts than that is not looked up. Only the fingerprints leave (no text, amount
 * or date).
 */
export const PREVIOUS_SAMPLE = 10;
export const PREVIOUS_FINGERPRINTS_MAX = 5000;

export type { PreviousAccount };

/** The space's account holding each fingerprint asked (transactions' `SheetFingerprintAccounts`). */
export type SheetAccountsLookup = (fingerprints: readonly string[]) => Promise<ReadonlyMap<string, string>>;

/**
 * `n` rows spread evenly over `rows` (the first and the last among them): an updated table may add its new rows at the
 * top or at the bottom, so the known rows are found either way.
 */
function spread<T>(rows: readonly T[], n: number): readonly T[] {
  if (rows.length <= n) return rows;
  if (n === 1) return [rows[0]!];
  return Array.from({ length: n }, (_, i) => rows[Math.round((i * (rows.length - 1)) / (n - 1))]!);
}

/** Fingerprinted in place of the space account, then re-pointed to each candidate (`fingerprintForAccount`). */
const PLACEHOLDER = "previous-import";

export async function previousAccounts(input: {
  readonly events: readonly StatementEvent[];
  readonly checks: StatementChecks;
  /**
   * The space's active accounts, each with its one currency (null — several): a row the table prints no currency for
   * is written in the account's, so it is fingerprinted with it.
   */
  readonly candidates: readonly { readonly accountId: string; readonly currency: string | null }[];
  readonly lookup: SheetAccountsLookup;
}): Promise<readonly PreviousAccount[]> {
  const { events, checks, candidates, lookup } = input;
  // A table without an account column is one account of its own: all its rows (scenario 5, the table uploaded again
  // without the column).
  const column = checks.accounts?.accounts ?? null;
  const accounts = column ?? [{ key: OWN_ACCOUNT }];
  if (checks.card?.kind !== "table" || accounts.length === 0 || candidates.length === 0) return [];
  const sample = Math.min(
    PREVIOUS_SAMPLE,
    Math.floor(PREVIOUS_FINGERPRINTS_MAX / (accounts.length * candidates.length)),
  );
  if (sample < 1) return [];
  // fingerprint asked → the file's account and the space account it stands for.
  const asked = new Map<
    string,
    { readonly key: string; readonly accountId: string; readonly checked: number }
  >();
  const currencies = [...new Set(candidates.map((c) => c.currency))];
  for (const a of accounts) {
    const plan: FilePlan = {
      fileId: "previous",
      balance: null,
      excluded: [],
      flipped: [],
      forced: [],
      readings: [],
      dateOrder: null,
      ...(column ? { accounts: [{ key: a.key, accountId: PLACEHOLDER }] } : {}),
    };
    for (const currency of currencies) {
      const { rows } = fileRows(events, plan, { accountCurrency: currency, checks, accountId: PLACEHOLDER });
      const sampled = spread(
        [...rows].sort((x, y) => x.row - y.row),
        sample,
      ).filter((r) => r.sheetFingerprint !== undefined);
      // A table imported before the stronger mask holds the fingerprint of the earlier text.
      const prints = sampled.flatMap((r) => [
        r.sheetFingerprint!,
        ...(r.oldSheetFingerprint === undefined ? [] : [r.oldSheetFingerprint]),
      ]);
      for (const fp of prints)
        for (const c of candidates) {
          if (c.currency !== currency) continue;
          const moved = fingerprintForAccount(fp, c.accountId);
          if (moved !== null)
            asked.set(moved, { key: a.key, accountId: c.accountId, checked: sampled.length });
        }
    }
  }
  if (asked.size === 0) return [];
  const held = await lookup([...asked.keys()]);
  const found = new Map<string, Set<string>>();
  const matched = new Map<string, number>();
  const few = new Map<string, boolean>();
  for (const [fp, accountId] of held) {
    const at = asked.get(fp);
    if (!at || at.accountId !== accountId) continue;
    const set = found.get(at.key) ?? new Set<string>();
    set.add(accountId);
    found.set(at.key, set);
    const n = (matched.get(at.key) ?? 0) + 1;
    matched.set(at.key, n);
    // Under half of the rows looked for: maybe another table with equal rows.
    few.set(at.key, n * 2 < at.checked);
  }
  return accounts.flatMap((a) => {
    const set = found.get(a.key);
    return set && set.size === 1
      ? [{ key: a.key, accountId: [...set][0]!, ...(few.get(a.key) ? { few: true as const } : {}) }]
      : [];
  });
}
