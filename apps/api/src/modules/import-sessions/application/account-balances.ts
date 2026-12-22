import { currencyInfo, Decimal, isCurrencyCode } from "@willowsum/domain-kernel";
import {
  ACCOUNT_SOURCES,
  chainBreaks,
  type StatementChecks,
  type StatementEvent,
} from "../../file-parsers/index.ts";

/**
 * IMP-15@main-flows FR 4 (G2 part 4): the balance of a file with several accounts is reconciled for each account on
 * its own. The file-level controls of the parser add up rows of every account together, so for such a file they are
 * set aside and each account's rows are checked against the balances printed on them. Pure: no clock, no I/O.
 *
 * What is checked: the balance chain (`chainBreaks`, the same walk and tolerance as a one-account statement).
 * An account is «not-checked» when its rows cannot be chained honestly: fewer than two rows with a balance, several
 * currencies, or a fee (the file does not say whether the amount includes it).
 */
export type AccountBalanceStatus = "verified" | "mismatch" | "not-checked";

export interface AccountBalance {
  /** The account's key in the file (`a0`…). */
  readonly key: string;
  readonly status: AccountBalanceStatus;
  /** `mismatch`: printed balance less the expected one at the first broken link, decimal text; otherwise null. */
  readonly difference: string | null;
  /** `mismatch`: the file's row where the chain first breaks, from 1, and how many links break. */
  readonly row: number | null;
  readonly breaks: number;
}

/** The checks of a file as import-sessions keeps them: the parser's, and the per-account balances of a multi-account file. */
export type FileChecks = StatementChecks & {
  readonly accountBalances?: readonly AccountBalance[];
  /** IMP-04@main-flows FR 3: the space account each account of a table imported before went to (`previousAccounts`). */
  readonly previousAccounts?: readonly { readonly key: string; readonly accountId: string }[];
};

const BALANCE_CHECKS: ReadonlySet<string> = new Set([
  "opening-balance",
  "closing-balance",
  "balance-equation",
  "balance-chain",
]);

const notChecked = (key: string): AccountBalance => ({
  key,
  status: "not-checked",
  difference: null,
  row: null,
  breaks: 0,
});

/**
 * One account's chain from its rows. IMP-17@import FR 4: a link may be off by 1 minor unit; rows with no balance are
 * added up across the gap. A break makes it a «mismatch» (a warning only, owner 2026-12-18); without one the account is
 * «verified» only when every row prints its balance.
 */
export function accountBalanceOf(key: string, events: readonly StatementEvent[]): AccountBalance {
  const ops = events.filter((e) => e.bankStatus !== "failed" && e.legs.length > 0);
  if (ops.some((e) => e.fee !== null && !new Decimal(e.fee.amount).isZero())) return notChecked(key);
  if (new Set(ops.map((e) => e.legs[0]!.currency)).size > 1) return notChecked(key);
  const currency = ops[0]?.legs[0]!.currency ?? null;
  let chain: ReturnType<typeof chainBreaks>;
  try {
    chain = chainBreaks(ops, currency);
  } catch {
    // A figure the engine could not read is no evidence either way.
    return notChecked(key);
  }
  if (chain === null) return notChecked(key);
  if (chain.broken === null)
    return ops.some((e) => e.balance === null)
      ? notChecked(key)
      : { key, status: "verified", difference: null, row: null, breaks: 0 };
  const difference = chain.broken.balance.minus(chain.broken.expected);
  const scale = currency !== null && isCurrencyCode(currency) ? currencyInfo(currency).minorUnits : 2;
  return {
    key,
    status: "mismatch",
    difference: difference.toFixed(Math.max(scale, difference.decimalPlaces())),
    row: chain.broken.row,
    breaks: chain.breaks,
  };
}

/**
 * The checks of a file with several accounts with the file-level balance controls set aside and each account's own
 * reconciliation added. A file with one account is returned as it is.
 */
export function withAccountBalances(checks: StatementChecks, events: readonly StatementEvent[]): FileChecks {
  // Only the accounts the boundary keeps (`maskedChecks`): with fewer than two the file stays a one-account file, and
  // its own balance controls must stay with it.
  const keys = keptKeys(checks.accounts);
  if (keys.length < 2) return checks;
  const accountBalances = keys.map((key) =>
    accountBalanceOf(
      key,
      events.filter((e) => e.account === key),
    ),
  );
  return {
    ...checks,
    controls: checks.controls.map((c) =>
      BALANCE_CHECKS.has(c.kind)
        ? { ...c, status: "not-checked" as const, declared: null, computed: null, difference: null }
        : c,
    ),
    flags: checks.flags.filter(
      (f) => !(f.code === "checksum-mismatch" && f.check && BALANCE_CHECKS.has(f.check)),
    ),
    accountBalances,
  };
}

const KEY = /^a\d{1,3}$/;

/** The keys of the accounts `maskedChecks` keeps of the worker's answer (the same tests, in the same order). */
function keptKeys(given: unknown): string[] {
  const found = given as { source?: unknown; accounts?: unknown } | undefined;
  const sources = ACCOUNT_SOURCES as readonly unknown[];
  if (!found || !Array.isArray(found.accounts) || !sources.includes(found.source)) return [];
  const keys = new Set<string>();
  for (const a of found.accounts as { key?: unknown; source?: unknown; name?: unknown }[]) {
    if (typeof a?.key !== "string" || !KEY.test(a.key) || keys.has(a.key)) continue;
    if (!sources.includes(a.source) || typeof a.name !== "string") continue;
    keys.add(a.key);
  }
  return [...keys];
}

const STATUSES: readonly unknown[] = ["verified", "mismatch", "not-checked"];

/**
 * The per-account balances as the boundary trusts them (recorded checks are re-read like the worker's answer): known
 * keys only (`a0`…), a status of the three, a difference as decimal text, counts as small whole numbers.
 */
export function accountBalancesOf(
  given: unknown,
  keys: ReadonlySet<string>,
): { readonly accountBalances: readonly AccountBalance[] } | Record<string, never> {
  if (!Array.isArray(given)) return {};
  const seen = new Set<string>();
  const out: AccountBalance[] = [];
  for (const b of given as Partial<AccountBalance>[]) {
    if (typeof b?.key !== "string" || !keys.has(b.key) || seen.has(b.key)) continue;
    if (!STATUSES.includes(b.status)) continue;
    seen.add(b.key);
    const mismatch = b.status === "mismatch";
    out.push({
      key: b.key,
      status: b.status!,
      difference:
        mismatch && typeof b.difference === "string" && /^-?\d{1,40}(\.\d{1,18})?$/.test(b.difference)
          ? b.difference
          : null,
      row: mismatch && Number.isInteger(b.row) && b.row! >= 1 ? b.row! : null,
      breaks: mismatch && Number.isInteger(b.breaks) && b.breaks! >= 0 ? b.breaks! : 0,
    });
  }
  return out.length > 0 ? { accountBalances: out } : {};
}
