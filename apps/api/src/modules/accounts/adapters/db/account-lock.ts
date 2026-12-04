import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";

/**
 * FIN-01@PoC EC4, FIN-12@PoC FR 7, FR 8, FR 14 (wave 2 row 198; #455, #409, #240, #290): the one lock of an account's
 * money, shared by every module that changes it — the accounts module's closing, «Оновити залишок», wallets and the
 * other changes of the account (with its row), and every write of module transactions on the account. A
 * transaction-scoped advisory lock, so each module takes it in its own transaction on its own connection, and no
 * module touches another's tables: the key is the space and the account. Two of them on one account run one after the
 * other; the second sees what the first committed (a closed account, a new transaction).
 *
 * Order (no deadlock): the accounts of one change are locked together, in the order of their ids; a module takes them
 * after its own row locks and takes no other lock of its own after them, so no cycle can form with the accounts' row
 * locks (taken after this lock, in the same order) or another module's rows.
 *
 * The wait is bounded (`LOCK_WAIT`): a holder may need a connection of another module's pool (transactions reads the
 * account's state through accounts' directory; a closing asks transactions' queue), and the waiters hold connections
 * of those pools while they wait — with as many waiters as a pool has connections, the holder could wait for good.
 * After `LOCK_WAIT` a waiter gives up (PostgreSQL 55P03, `lock_not_available`): its transaction is rolled back, nothing
 * is written, its connection goes back to the pool and the holder goes on; the request answers 500 (try again).
 *
 * The waits of one space are bounded too (#494): a free lock is taken at once (`pg_try_advisory_xact_lock`); only a
 * lock another transaction holds is waited for. At most `LOCK_WAITERS_PER_SPACE` changes of a space wait the full
 * `LOCK_WAIT` at once in this process; another change of the space waits only `LOCK_WAIT_BRIEF`, then gives up the
 * same way (55P03). So repeated requests of one space on one locked account hold one connection of a shared pool for
 * long and each of the others briefly, and the other spaces' requests go on; changes that only queue behind a short
 * hold (a write takes the lock for milliseconds) still go through one after the other.
 */
export async function lockAccounts(
  q: Pick<ModuleQueryRunner, "query">,
  householdId: string,
  accountIds: readonly string[],
): Promise<void> {
  // One key and one order per account, whatever the letter case of the id a request sent (a uuid is read in both).
  const ids = [...new Set(accountIds.map((id) => id.toLowerCase()))].sort();
  if (ids.length === 0) return;
  let waiting: { readonly before: string; readonly leave: () => void } | null = null;
  try {
    for (const id of ids) {
      // A free lock is taken at once and holds no place in the space's waits (#494).
      const { rows } = await q.query<{ taken: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtextextended('accounts.money:' || $1 || ':' || $2, 0)) AS taken`,
        [householdId, id],
      );
      if (rows[0]?.taken === true) continue;
      if (waiting === null) {
        // The space's first waiter waits the full time; while it does, the others of the space only briefly.
        const leave = enterWait(householdId);
        try {
          const { rows: setting } = await q.query<{ before: string }>(
            `SELECT current_setting('lock_timeout') AS before`,
          );
          await q.query(`SELECT set_config('lock_timeout', $1, true)`, [leave ? LOCK_WAIT : LOCK_WAIT_BRIEF]);
          waiting = { before: setting[0]!.before, leave: leave ?? (() => {}) };
        } catch (error) {
          leave?.();
          throw error;
        }
      }
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('accounts.money:' || $1 || ':' || $2, 0))`,
        [householdId, id],
      );
    }
  } finally {
    // The space's place in the waits is free again, also when the wait gave up (55P03) or the query failed.
    waiting?.leave();
  }
  // The transaction's other lock waits as they were.
  if (waiting !== null) await q.query(`SELECT set_config('lock_timeout', $1, true)`, [waiting.before]);
}

/** How long a change waits for an account's money lock before it gives up (see `lockAccounts`). */
export const LOCK_WAIT = "5s";

/**
 * #494: how many changes of one space may wait the full `LOCK_WAIT` for money locks at once in this process. Each
 * waiter holds a connection of its module's pool (3, shared by every space): one space's long waits leave the others
 * the rest.
 */
export const LOCK_WAITERS_PER_SPACE = 1;

/** #494: how long another change of a space waits while the space's long waits are all taken (see `lockAccounts`). */
export const LOCK_WAIT_BRIEF = "500ms";

/** The space's long waits now, in this process (a space with none is not in the map). */
const waits = new Map<string, number>();

/** A place among the space's long waits and its release (once), or null when they are all taken (a brief wait). */
function enterWait(householdId: string): (() => void) | null {
  const now = waits.get(householdId) ?? 0;
  if (now >= LOCK_WAITERS_PER_SPACE) return null;
  waits.set(householdId, now + 1);
  let left = false;
  return () => {
    if (left) return;
    left = true;
    const rest = (waits.get(householdId) ?? 1) - 1;
    if (rest <= 0) waits.delete(householdId);
    else waits.set(householdId, rest);
  };
}

/** The space's long money-lock waits now in this process (tests). */
export function moneyLockWaits(householdId: string): number {
  return waits.get(householdId) ?? 0;
}
