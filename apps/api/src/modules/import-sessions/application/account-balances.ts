import type { FoundEvidence } from "./account-evidence-of.ts";
import type { PreviousAccount } from "./previous-accounts-of.ts";
import { Decimal } from "@willowsum/domain-kernel";
import { ACCOUNT_SOURCES, type StatementChecks, type StatementEvent } from "../../file-parsers/index.ts";

/**
 * IMP-15@main-flows FR 4 (G2 part 4): the balance of a file with several accounts is reconciled for each account on
 * its own. The file-level controls of the parser add up rows of every account together, so for such a file they are
 * set aside and each account's rows are checked against the balances printed on them. Pure: no clock, no I/O.
 *
 * What is checked: the balance chain — a row's printed balance is the previous row's plus its amount, the rows
 * taken in the file's order or in the reverse one (statements list the newest first as often as the oldest).
 * An account is «not-checked» when its rows cannot be chained honestly: fewer than two rows, a row with no balance,
 * several currencies, or a fee (the file does not say whether the amount includes it).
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
  readonly previousAccounts?: readonly PreviousAccount[];
  /** IMP-08@main-flows FR 7: what the parse found about the space's accounts (`account-evidence.ts`). */
  readonly accountEvidence?: readonly FoundEvidence[];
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

interface Broken {
  readonly breaks: number;
  readonly row: number;
  readonly difference: Decimal;
}

/** The links of `rows` (in this order) that do not hold: `balance[i] = balance[i-1] + amount[i]`. */
function chainOf(
  rows: readonly { event: StatementEvent; amount: Decimal; balance: Decimal }[],
): Broken | null {
  let breaks = 0;
  let first: Broken | null = null;
  for (let i = 1; i < rows.length; i += 1) {
    const expected = rows[i - 1]!.balance.plus(rows[i]!.amount);
    const difference = rows[i]!.balance.minus(expected);
    if (!difference.isZero()) {
      breaks += 1;
      first ??= { breaks: 0, row: rows[i]!.event.row, difference };
    }
  }
  return first ? { ...first, breaks } : null;
}

/** One account's chain from its rows (file order). */
export function accountBalanceOf(key: string, events: readonly StatementEvent[]): AccountBalance {
  const ops = events.filter((e) => e.bankStatus !== "failed" && e.legs.length > 0);
  if (ops.length < 2) return notChecked(key);
  if (ops.some((e) => e.balance === null)) return notChecked(key);
  if (ops.some((e) => e.fee !== null && !new Decimal(e.fee.amount).isZero())) return notChecked(key);
  if (new Set(ops.map((e) => e.legs[0]!.currency)).size > 1) return notChecked(key);
  let rows: { event: StatementEvent; amount: Decimal; balance: Decimal }[];
  try {
    rows = ops.map((event) => ({
      event,
      amount: new Decimal(event.legs[0]!.amount),
      balance: new Decimal(event.balance!),
    }));
  } catch {
    // A figure the engine could not read is no evidence either way.
    return notChecked(key);
  }
  const forward = chainOf(rows);
  if (forward === null) return { key, status: "verified", difference: null, row: null, breaks: 0 };
  // Newest first: row i is older than row i-1, so the chain read from the bottom holds.
  const backward = chainOf([...rows].reverse());
  if (backward === null) return { key, status: "verified", difference: null, row: null, breaks: 0 };
  const worse = backward.breaks < forward.breaks ? backward : forward;
  return {
    key,
    status: "mismatch",
    difference: worse.difference.toFixed(Math.max(2, worse.difference.decimalPlaces())),
    row: worse.row,
    breaks: worse.breaks,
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
