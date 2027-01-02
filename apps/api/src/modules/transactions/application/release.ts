import type { Decimal, Money } from "@willowsum/domain-kernel";
import {
  USUAL_WINDOW_DAYS,
  isLargeExpense,
  mayLeaveQueue,
  usualExpense,
  type UsualExpense,
} from "../domain/release.ts";
import { transactionAuditValues, type TransactionHandOff } from "./hand-off.ts";
import type { TransactionsTx } from "./transactions.ts";

/**
 * BUD-12 (owner, 2027-01-01): the rows of an import that leave «До розбору» by themselves. Asked in batches by module
 * categorization once it has given them a reliable category. What every row of a batch shares (the usual expense, the
 * rates, the regular payments, the proposed transfers) is read once per call. A released row has no review state:
 * nobody confirmed it. Each release is one change of the row under its lock, with its audit hand-off (no actor: the
 * system), so a second run finds nothing to do.
 */

export interface DatedExpense {
  /** As stored: below zero. */
  readonly amount: Money;
  readonly date: string;
}

export interface CandidateRow extends DatedExpense {
  readonly id: string;
}

export interface ReleaseReads {
  /** Of `ids`, the queued expenses (no lock). */
  candidates(householdId: string, ids: readonly string[]): Promise<readonly CandidateRow[]>;
  /** The space's expenses dated `from`…`to`, transfers (a one-sided one proposed too), hidden and merged rows left out. */
  expenses(householdId: string, from: string, to: string): Promise<readonly CandidateRow[]>;
}

export interface LockedReleaseReads {
  /** Of `ids`, those that are a side of an open «Можливий дубль» pair or that a person has changed since the import. */
  held(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
}

export interface ReleaseDeps {
  readonly read: <T>(householdId: string, run: (reads: ReleaseReads) => Promise<T>) => Promise<T>;
  readonly inTx: <T>(
    householdId: string,
    run: (tx: TransactionsTx, reads: LockedReleaseReads) => Promise<T>,
  ) => Promise<T>;
  /** The space's today (`today(space)`, YYYY-MM-DD). */
  readonly today: (householdId: string) => Promise<string>;
  /** Each amount in one common currency at the rate of its date, unrounded; null — no rate. In the order given. */
  readonly convert: (amounts: readonly DatedExpense[]) => Promise<readonly (Money | null)[]>;
  /** The transactions that pay a charge of a confirmed regular payment. */
  readonly regularPaid: (householdId: string) => Promise<ReadonlySet<string>>;
  /** Of `ids`, those that may be a side of a proposed transfer (any candidate pair); one that cannot be told counts. */
  readonly possibleSides: (householdId: string, ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Of `ids`, the sides of the transfers proposed and not yet confirmed; one that cannot be told counts as a side. */
  readonly proposedSides: (householdId: string, ids: readonly string[]) => Promise<ReadonlySet<string>>;
}

const daysBefore = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/**
 * The candidates that may go as far as the money says: no possible side of a transfer, and not large (and there is a
 * usual one) or a regular payment's charge.
 */
async function affordable(
  deps: ReleaseDeps,
  householdId: string,
  candidates: readonly CandidateRow[],
): Promise<readonly CandidateRow[]> {
  // Careful with a row that may leave: any candidate pair keeps it (asked about its few ids alone).
  const possible = await deps.possibleSides(
    householdId,
    candidates.map((row) => row.id),
  );
  const free = candidates.filter((row) => !possible.has(row.id));
  if (free.length === 0) return [];
  const today = await deps.today(householdId);
  const inWindow = await deps.read(householdId, (reads) =>
    reads.expenses(householdId, daysBefore(today, USUAL_WINDOW_DAYS - 1), today),
  );
  // A proposed transfer is no expense to compare with; one that only looks like a pair of it still is (#3026).
  const proposed = await deps.proposedSides(
    householdId,
    inWindow.map((row) => row.id),
  );
  const sample = inWindow.filter((row) => !proposed.has(row.id));
  const converted = await deps.convert([...sample, ...free]);
  const size = (value: Money): Decimal => value.amount.abs();
  const usual: UsualExpense | null = usualExpense(
    converted.slice(0, sample.length).flatMap((value) => (value === null ? [] : [size(value)])),
  );
  const asked = new Set<string>();
  const known: CandidateRow[] = [];
  free.forEach((candidate, i) => {
    const value = converted[sample.length + i] ?? null;
    // A row without a rate is asked about, a regular payment's too.
    if (value === null) return;
    known.push(candidate);
    if (usual === null || isLargeExpense(size(value), usual)) asked.add(candidate.id);
  });
  if (asked.size === 0) return known;
  const paid = await deps.regularPaid(householdId);
  return known.filter((c) => !asked.has(c.id) || paid.has(c.id));
}

/**
 * `stillDecided` — of the locked rows, those whose category is still the reliable one decided (module categorization,
 * read after the lock: a person's change of it holds the row meanwhile). Returns the released ids.
 */
export async function releaseFromQueue(
  deps: ReleaseDeps,
  householdId: string,
  ids: readonly string[],
  stillDecided: (ids: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<{ readonly released: readonly string[]; readonly handOffs: readonly TransactionHandOff[] }> {
  const none = { released: [], handOffs: [] };
  const candidates = await deps.read(householdId, (reads) => reads.candidates(householdId, ids));
  if (candidates.length === 0) return none;
  const cheap = await affordable(deps, householdId, candidates);
  if (cheap.length === 0) return none;
  const asRead = new Map(cheap.map((c) => [c.id, c]));

  return deps.inTx(householdId, async (tx, reads) => {
    const locked = [];
    // In id order, as every writer of several rows takes them.
    for (const id of [...asRead.keys()].sort()) {
      const row = await tx.lock(householdId, id);
      if (row) locked.push(row);
    }
    const lockedIds = locked.map((row) => row.id);
    const decided = await stillDecided(lockedIds);
    const held = await reads.held(householdId, lockedIds);
    const released: string[] = [];
    const handOffs: TransactionHandOff[] = [];
    for (const current of locked) {
      const read = asRead.get(current.id)!;
      // Changed since the money was judged: left for the person.
      if (!current.amount.equals(read.amount) || current.date !== read.date) continue;
      if (!mayLeaveQueue(current) || !decided.has(current.id) || held.has(current.id)) continue;
      const row = await tx.update(householdId, { ...current, review: null, version: current.version + 1 });
      const handOff: TransactionHandOff = {
        transactionId: row.id,
        actorAccountId: null,
        action: "update",
        version: row.version,
        audit: transactionAuditValues("update", current, row),
      };
      await tx.enqueueHandOff(householdId, handOff);
      released.push(row.id);
      handOffs.push(handOff);
    }
    return { released, handOffs };
  });
}
