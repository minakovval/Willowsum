import { fingerprintForAccount } from "../../duplicate-matching/index.ts";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan } from "./review.ts";

/**
 * IMP-04@main-flows FR 3 («Зіставлення рахунків … з минулого імпорту цієї таблиці діють знову»): a table imported before
 * is told by its rows' fingerprints (IMP-18@main-flows FR 1), not by the file's name. For each account of a table with
 * an account column (`checks.accounts`), the first rows of the account are fingerprinted as the apply would write them
 * into each of the space's accounts, and the space is asked which of those fingerprints it holds. An account whose known
 * rows all sit in one space account gets that account as its earlier one; none, or rows in two accounts — none (the
 * person chooses, as for a new table). The «Рахунки» step offers it as «Це мій наявний» (`AccountRow.previousAccountId`).
 *
 * Bounded: at most {@link PREVIOUS_SAMPLE} rows an account and {@link PREVIOUS_FINGERPRINTS_MAX} fingerprints a file;
 * a file with more accounts × space accounts than that is not looked up. Only the fingerprints leave (no text, amount
 * or date).
 */
export const PREVIOUS_SAMPLE = 10;
export const PREVIOUS_FINGERPRINTS_MAX = 5000;

export interface PreviousAccount {
  /** The account's key in the file (`a0`…). */
  readonly key: string;
  /** The space's account the same table's rows of this account went to last time. */
  readonly accountId: string;
}

/** The space's account holding each fingerprint asked (transactions' `SheetFingerprintAccounts`). */
export type SheetAccountsLookup = (fingerprints: readonly string[]) => Promise<ReadonlyMap<string, string>>;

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
  const accounts = checks.accounts?.accounts ?? [];
  if (checks.card?.kind !== "table" || accounts.length === 0 || candidates.length === 0) return [];
  const sample = Math.min(
    PREVIOUS_SAMPLE,
    Math.floor(PREVIOUS_FINGERPRINTS_MAX / (accounts.length * candidates.length)),
  );
  if (sample < 1) return [];
  // fingerprint asked → the file's account and the space account it stands for.
  const asked = new Map<string, { readonly key: string; readonly accountId: string }>();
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
      accounts: [{ key: a.key, accountId: PLACEHOLDER }],
    };
    for (const currency of currencies) {
      const { rows } = fileRows(events, plan, { accountCurrency: currency, checks, accountId: PLACEHOLDER });
      const prints = [...rows]
        .sort((x, y) => x.row - y.row)
        .slice(0, sample)
        .flatMap((r) => (r.sheetFingerprint === undefined ? [] : [r.sheetFingerprint]));
      for (const fp of prints)
        for (const c of candidates) {
          if (c.currency !== currency) continue;
          const moved = fingerprintForAccount(fp, c.accountId);
          if (moved !== null) asked.set(moved, { key: a.key, accountId: c.accountId });
        }
    }
  }
  if (asked.size === 0) return [];
  const held = await lookup([...asked.keys()]);
  const found = new Map<string, Set<string>>();
  for (const [fp, accountId] of held) {
    const at = asked.get(fp);
    if (!at || at.accountId !== accountId) continue;
    const set = found.get(at.key) ?? new Set<string>();
    set.add(accountId);
    found.set(at.key, set);
  }
  return accounts.flatMap((a) => {
    const set = found.get(a.key);
    return set && set.size === 1 ? [{ key: a.key, accountId: [...set][0]! }] : [];
  });
}

const KEY = /^a\d{1,3}$/;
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
    const p = v as { key?: unknown; accountId?: unknown } | null;
    if (typeof p?.key !== "string" || typeof p.accountId !== "string") continue;
    if (!KEY.test(p.key) || !keys.has(p.key) || seen.has(p.key) || !UUID.test(p.accountId)) continue;
    seen.add(p.key);
    out.push({ key: p.key, accountId: p.accountId.toLowerCase() });
  }
  return out.length > 0 ? { previousAccounts: out } : {};
}
