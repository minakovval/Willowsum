import { SESSION_IDLE_MIN_MS, sessionIdleMs, UNCONFIRMED_ACCOUNT_TTL_MS } from "../domain/index.ts";
import type {
  FirstSpace,
  IdentityStore,
  IdentityTx,
  MaintenanceDeps,
  SignInJournal,
  SweepCounts,
} from "./ports.ts";

/** Accounts deleted per transaction: a long backlog never holds one long transaction. */
export const DELETE_BATCH = 200;

/** Further attempts of one batch or sweep that PostgreSQL aborted as a deadlock victim (SQLSTATE 40P01). */
export const DEADLOCK_RETRIES = 2;

const isDeadlock = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "40P01";

/**
 * A confirmation locks its link row and then the account; the deletion locks the account and then its links
 * (cascade). When the two meet at the 30-day boundary PostgreSQL aborts one of them. The task's transaction holds
 * no work outside the database, so it is safe to run again: the batch is retried at once (its rows are rechecked,
 * so an account the confirmation committed meanwhile is kept), instead of waiting for the next daily run.
 */
async function withDeadlockRetry<T>(store: IdentityStore, work: (tx: IdentityTx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await store.transaction(work);
    } catch (error) {
      if (!isDeadlock(error) || attempt >= DEADLOCK_RETRIES) throw error;
    }
  }
}

interface IdleDeps {
  readonly store: IdentityStore;
  readonly spaces: Pick<FirstSpace, "idleTimeoutMinutes">;
}

export interface DailyCleanupReport extends SweepCounts {
  readonly unconfirmedAccounts: number;
  /** Open sessions that had lapsed, ended here (each written to the sign-in journal by the store). */
  readonly lapsedSessions: number;
}

/**
 * The idle limit of every account that may be idle at `now` (no limit is shorter than 5 min), read before the
 * transaction that ends the sessions. Last actions only move forward, so no other account becomes a candidate.
 */
async function idleLimits(deps: IdleDeps, now: number): Promise<Map<string, number>> {
  const ids = await deps.store.transaction((tx) => tx.accountsIdleSince(now - SESSION_IDLE_MIN_MS));
  const limits = new Map<string, number>();
  for (const id of ids) limits.set(id, sessionIdleMs(await deps.spaces.idleTimeoutMinutes(id)));
  return limits;
}

/**
 * The daily task of identity (ACC-01 FR 6, AC8, AC9; NFR-12; ADR-0010). Unconfirmed accounts whose latest sign-up
 * is 30 days old or older are deleted with all their rows; no reminder is ever sent. Then the rows that no longer
 * change any answer or limit are swept. Idempotent: running it twice, or on two instances, deletes nothing more.
 * Open sessions that lapsed are ended (and so journaled) before the sweep. The clock is read once, so one run judges
 * every row by the same time.
 */
export async function dailyCleanup(deps: MaintenanceDeps): Promise<DailyCleanupReport> {
  const now = deps.now();
  let unconfirmedAccounts = 0;
  for (;;) {
    const ids = await withDeadlockRetry(deps.store, (tx) =>
      tx.deleteUnconfirmedAccounts(now - UNCONFIRMED_ACCOUNT_TTL_MS, DELETE_BATCH),
    );
    // In the platform log after the deletion: the id and the state only, never the address (П-10).
    for (const id of ids) await deps.audit.accountDeleted(id);
    unconfirmedAccounts += ids.length;
    if (ids.length < DELETE_BATCH) break;
  }
  // A session nobody came back to has lapsed but was never ended: it ends now, with its reason, so its end is in the
  // sign-in journal (ACC-04 business rules) before the sweep deletes it.
  const idle = await idleLimits(deps, now);
  const lapsed = await withDeadlockRetry(deps.store, (tx) => tx.endLapsedSessions(now, idle));
  const swept = await withDeadlockRetry(deps.store, (tx) => tx.sweep(now));
  return { unconfirmedAccounts, lapsedSessions: lapsed.length, ...swept };
}

/**
 * Ends every open session of every account: after a restore of the database from a copy, which brings back sessions
 * ended after the moment restored to (NFR-16@cloud FR 10). A lapsed one ends with its own reason, as the daily task
 * would end it; a live one with `restore`. The journal entries are written inside the transaction that ends the
 * sessions, so a failed entry leaves every session open for a repeat: no session is ended without its entry. The
 * journal appends the end of a session once (its key), so the repeat adds no second one. Returns the number ended.
 */
export function endAllSessions(deps: {
  readonly store: IdentityStore;
  readonly journal: SignInJournal;
  readonly spaces: IdleDeps["spaces"];
  readonly now: () => number;
}): Promise<number> {
  return idleLimits(deps, deps.now()).then((idle) => endEvery(deps, idle));
}

function endEvery(
  deps: { readonly store: IdentityStore; readonly journal: SignInJournal; readonly now: () => number },
  idle: ReadonlyMap<string, number>,
): Promise<number> {
  return deps.store.transaction(async (tx) => {
    const now = deps.now();
    const ended = [...(await tx.endLapsedSessions(now, idle)), ...(await tx.endAllSessions(now, "restore"))];
    for (const session of ended)
      await deps.journal.record({
        kind: "session-ended",
        accountId: session.accountId,
        sessionId: session.id,
        reason: session.reason,
      });
    return ended.length;
  });
}
