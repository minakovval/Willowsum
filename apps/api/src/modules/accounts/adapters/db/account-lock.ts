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
 * The waits of one space do not hold the shared pool (#494): a space's transactions take at most its share of each
 * module pool (`ModuleDatabase`, `WS_DB_SPACE_SHARE`, default pool − 1) before they take a connection, so its surplus
 * waits queue in the process without a connection and another space's request still gets one. Here a free lock is
 * taken at once (`pg_try_advisory_xact_lock`), without touching `lock_timeout`; only a held one is waited for.
 */
export async function lockAccounts(
  q: Pick<ModuleQueryRunner, "query">,
  householdId: string,
  accountIds: readonly string[],
): Promise<void> {
  // One key and one order per account, whatever the letter case of the id a request sent (a uuid is read in both).
  const ids = [...new Set(accountIds.map((id) => id.toLowerCase()))].sort();
  let before: string | null = null;
  for (const id of ids) {
    const { rows } = await q.query<{ taken: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtextextended('accounts.money:' || $1 || ':' || $2, 0)) AS taken`,
      [householdId, id],
    );
    if (rows[0]?.taken === true) continue;
    if (before === null) {
      const { rows: setting } = await q.query<{ before: string }>(
        `SELECT current_setting('lock_timeout') AS before`,
      );
      before = setting[0]!.before;
      await q.query(`SELECT set_config('lock_timeout', $1, true)`, [LOCK_WAIT]);
    }
    await q.query(`SELECT pg_advisory_xact_lock(hashtextextended('accounts.money:' || $1 || ':' || $2, 0))`, [
      householdId,
      id,
    ]);
  }
  // The transaction's other lock waits as they were (a wait that gave up rolls the transaction back anyway).
  if (before !== null) await q.query(`SELECT set_config('lock_timeout', $1, true)`, [before]);
}

/** How long a change waits for an account's money lock before it gives up (see `lockAccounts`). */
export const LOCK_WAIT = "5s";
