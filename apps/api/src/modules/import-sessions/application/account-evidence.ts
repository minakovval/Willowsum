import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import {
  openingContinues,
  OPERATIONS_MIN,
  OPERATIONS_SAMPLE,
  operationsEvidence,
  EVIDENCE_ACCOUNTS_MAX,
  type OperationsHeld,
} from "../domain/account-proposal.ts";
import type { FoundEvidence } from "./account-evidence-of.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { fileRows } from "./apply.ts";
import type { FilePlan } from "./review.ts";

/**
 * IMP-08@main-flows FR 7: the reasons the parse step looks up for the account of a file — the space's account that
 * already holds a sample of its operations, and the one whose last applied statement ends with the file's opening
 * balance. The other reasons need no look up (`account-proposals.ts`).
 *
 * Bounded: at most {@link OPERATIONS_SAMPLE} operations an account of the file, spread from its first to its last, and
 * {@link OPERATIONS_ROWS_MAX} a file; over {@link OPERATIONS_ACCOUNTS_MAX} space accounts, none is looked up.
 */
export const OPERATIONS_ROWS_MAX = 1000;
export const OPERATIONS_ACCOUNTS_MAX = 200;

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

function spread<T>(rows: readonly T[], n: number): readonly T[] {
  if (rows.length <= n) return rows;
  return Array.from({ length: n }, (_, i) => rows[Math.round((i * (rows.length - 1)) / (n - 1))]!);
}

/** Each of the file's accounts with up to `sample` different operations (by date, amount and currency). */
function samples(
  events: readonly StatementEvent[],
  checks: StatementChecks,
  sample: number,
): readonly { readonly key: string; readonly operations: readonly SampledOperation[] }[] {
  const column = checks.accounts?.accounts ?? null;
  const accounts = column ?? [{ key: OWN_ACCOUNT, currency: checks.currency }];
  return accounts.map((a) => {
    const plan: FilePlan = {
      fileId: "evidence",
      balance: null,
      excluded: [],
      flipped: [],
      forced: [],
      readings: [],
      dateOrder: null,
      ...(column ? { accounts: [{ key: a.key, accountId: null }] } : {}),
    };
    const { rows } = fileRows(events, plan, { accountCurrency: a.currency, checks });
    const distinct = new Map<string, SampledOperation>();
    for (const r of [...rows].sort((x, y) => x.date.localeCompare(y.date) || x.row - y.row)) {
      const operation = { date: r.date, amount: r.amount.toString(), currency: r.amount.currency };
      distinct.set(`${operation.date} ${operation.amount} ${operation.currency}`, operation);
    }
    return { key: a.key, operations: spread([...distinct.values()], sample) };
  });
}

async function operationsOf(
  events: readonly StatementEvent[],
  checks: StatementChecks,
  accountIds: readonly string[],
  lookup: OperationsLookup,
): Promise<readonly FoundEvidence[]> {
  const files = checks.accounts?.accounts.length ?? 1;
  const sample = Math.min(OPERATIONS_SAMPLE, Math.floor(OPERATIONS_ROWS_MAX / files));
  if (sample < OPERATIONS_MIN || accountIds.length > OPERATIONS_ACCOUNTS_MAX) return [];
  const asked = samples(events, checks, sample).filter((s) => s.operations.length >= OPERATIONS_MIN);
  const all = asked.flatMap((s) => s.operations);
  if (all.length === 0) return [];
  const held = await lookup(accountIds, all);
  let from = 0;
  return asked.flatMap(({ key, operations }) => {
    const start = from;
    from += operations.length;
    const own = held.map((h) => ({
      ...h,
      held: h.held.filter((i) => i >= start && i < start + operations.length).map((i) => i - start),
    }));
    return operationsEvidence(
      operations.map((o) => o.date),
      own,
    ).map((c): FoundEvidence => ({ key, kind: "operations", ...c }));
  });
}

/** Only a file with one account of its own prints an opening balance of an account. */
async function balanceOf(
  checks: StatementChecks,
  accountIds: readonly string[],
  lookup: StatementEndsLookup,
): Promise<readonly FoundEvidence[]> {
  const { start, opening } = checks.bounds;
  if (checks.accounts || start === null || opening === null) return [];
  const file = { start, opening, currency: checks.bounds.currency ?? checks.currency };
  const active = new Set(accountIds);
  return (await lookup(accountIds))
    .filter((last) => active.has(last.accountId) && openingContinues(file, last))
    .slice(0, EVIDENCE_ACCOUNTS_MAX)
    .map((last) => ({ key: OWN_ACCOUNT, accountId: last.accountId, kind: "balance", date: last.end! }));
}

export async function accountEvidence(input: {
  readonly events: readonly StatementEvent[];
  readonly checks: StatementChecks;
  /** The space's active accounts. */
  readonly accountIds: readonly string[];
  readonly operations?: OperationsLookup | undefined;
  readonly statementEnds?: StatementEndsLookup | undefined;
}): Promise<readonly FoundEvidence[]> {
  const { events, checks, accountIds, operations, statementEnds } = input;
  if (accountIds.length === 0) return [];
  return [
    ...(operations ? await operationsOf(events, checks, accountIds, operations) : []),
    ...(statementEnds ? await balanceOf(checks, accountIds, statementEnds) : []),
  ];
}
