/**
 * The account's side of a legal hold (NFR-12@accounts FR 6): the operator's script only, in the same transaction as the
 * household module's row, as the owner of this schema.
 */
export interface AccountHoldRunner {
  query(sql: string, params?: unknown[]): Promise<{ readonly rowCount: number | null }>;
}

/** Places the account hold; false: there is no such account. The row lock waits for a deletion in progress. */
export async function placeAccountHold(
  q: AccountHoldRunner,
  accountId: string,
  reasonRef: string,
): Promise<boolean> {
  await q.query(`SET LOCAL ROLE ws_own_identity`);
  const found = await q.query(`SELECT 1 FROM identity.accounts WHERE id = $1 FOR UPDATE`, [accountId]);
  if ((found.rowCount ?? 0) === 0) return false;
  await q.query(
    `INSERT INTO identity.account_holds (account_id, reason_ref) VALUES ($1, $2)
     ON CONFLICT (account_id) WHERE lifted_at IS NULL DO NOTHING`,
    [accountId, reasonRef],
  );
  return true;
}

export async function liftAccountHold(q: AccountHoldRunner, accountId: string): Promise<void> {
  await q.query(`SET LOCAL ROLE ws_own_identity`);
  await q.query(
    `UPDATE identity.account_holds SET lifted_at = now() WHERE account_id = $1 AND lifted_at IS NULL`,
    [accountId],
  );
}
