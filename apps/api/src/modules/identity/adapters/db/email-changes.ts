import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import type { EmailChangeRow, EmailChangeTx } from "../../application/index.ts";

/** The queries of `email_changes` (migrations/0009_email_changes.sql), part of the identity store's transaction. */

interface Row {
  id: string;
  seq: string;
  account_id: string;
  old_email: string;
  old_email_normalized: string;
  new_email: string;
  new_email_normalized: string;
  confirm_expires_at: Date;
  confirmed_at: Date | null;
  revoked_at: Date | null;
  cancel_expires_at: Date | null;
  cancelled_at: Date | null;
}

const at = (ms: number): Date => new Date(ms);
const ms = (value: Date | null): number | null => (value === null ? null : value.getTime());

const toChange = (r: Row): EmailChangeRow => ({
  id: r.id,
  seq: r.seq,
  accountId: r.account_id,
  oldEmail: r.old_email,
  oldNormalized: r.old_email_normalized,
  newEmail: r.new_email,
  newNormalized: r.new_email_normalized,
  confirmExpiresAt: r.confirm_expires_at.getTime(),
  confirmedAt: ms(r.confirmed_at),
  revokedAt: ms(r.revoked_at),
  cancelExpiresAt: ms(r.cancel_expires_at),
  cancelledAt: ms(r.cancelled_at),
});

const COLUMNS = `id, seq, account_id, old_email, old_email_normalized, new_email, new_email_normalized,
  confirm_expires_at, confirmed_at, revoked_at, cancel_expires_at, cancelled_at`;

export function emailChangeQueries(q: ModuleQueryRunner): EmailChangeTx {
  return {
    async lockAddresses(digests) {
      // Sorted, so two transactions that take the same two addresses never wait for each other in a circle.
      for (const key of digests.map((d) => d.toString("hex")).sort())
        await q.query(`SELECT pg_advisory_xact_lock(hashtext('identity:email'), hashtext($1))`, [key]);
    },
    async setEmail(accountId, email, normalizedEmail, now) {
      await q.query(`UPDATE accounts SET email = $2, email_normalized = $3, updated_at = $4 WHERE id = $1`, [
        accountId,
        email,
        normalizedEmail,
        at(now),
      ]);
    },
    async revokeNotMeLinks(accountId, now) {
      await q.query(`UPDATE not_me_links SET used_at = $2 WHERE account_id = $1 AND used_at IS NULL`, [
        accountId,
        at(now),
      ]);
    },
    async insertEmailChange(c) {
      await q.query(
        `INSERT INTO email_changes (account_id, old_email, old_email_normalized, new_email, new_email_normalized,
                                    confirm_token_digest, confirm_expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          c.accountId,
          c.oldEmail,
          c.oldNormalized,
          c.newEmail,
          c.newNormalized,
          c.confirmDigest,
          at(c.confirmExpiresAt),
          at(c.now),
        ],
      );
    },
    async findEmailChange(kind, digest, lock) {
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM email_changes
          WHERE ${kind === "confirm" ? "confirm_token_digest" : "cancel_token_digest"} = $1${lock ? " FOR UPDATE" : ""}`,
        [digest],
      );
      return rows[0] ? toChange(rows[0]) : null;
    },
    async pendingEmail(accountId, now) {
      const { rows } = await q.query<{ new_email: string }>(
        `SELECT new_email FROM email_changes
          WHERE account_id = $1 AND confirmed_at IS NULL AND revoked_at IS NULL AND confirm_expires_at > $2
          ORDER BY seq DESC LIMIT 1`,
        [accountId, at(now)],
      );
      return rows[0]?.new_email ?? null;
    },
    async emailChangeTimes(accountId, since) {
      const { rows } = await q.query<{ created_at: Date }>(
        `SELECT created_at FROM email_changes WHERE account_id = $1 AND created_at > $2 ORDER BY created_at`,
        [accountId, at(since)],
      );
      return rows.map((r) => r.created_at.getTime());
    },
    async revokePendingEmailChanges(accountId, now) {
      await q.query(
        `UPDATE email_changes SET revoked_at = $2
          WHERE account_id = $1 AND confirmed_at IS NULL AND revoked_at IS NULL`,
        [accountId, at(now)],
      );
    },
    async revokeEmailChange(id, now) {
      await q.query(`UPDATE email_changes SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`, [
        id,
        at(now),
      ]);
    },
    async revokeLaterEmailChanges(accountId, seq, now) {
      await q.query(
        `UPDATE email_changes SET revoked_at = $3 WHERE account_id = $1 AND seq > $2 AND revoked_at IS NULL`,
        [accountId, seq, at(now)],
      );
    },
    async markEmailChanged(id, cancelDigest, now, cancelExpiresAt) {
      await q.query(
        `UPDATE email_changes SET confirmed_at = $3, cancel_token_digest = $2, cancel_expires_at = $4 WHERE id = $1`,
        [id, cancelDigest, at(now), at(cancelExpiresAt)],
      );
    },
    async markEmailChangeCancelled(id, now) {
      await q.query(`UPDATE email_changes SET cancelled_at = $2 WHERE id = $1`, [id, at(now)]);
    },
    async addressReservedByOther(normalizedEmail, accountId, now) {
      const { rows } = await q.query(
        `SELECT 1 FROM email_changes
          WHERE old_email_normalized = $1 AND account_id IS DISTINCT FROM $2::uuid AND confirmed_at IS NOT NULL
            AND cancelled_at IS NULL AND revoked_at IS NULL AND cancel_expires_at > $3
          LIMIT 1`,
        [normalizedEmail, accountId, at(now)],
      );
      return rows.length > 0;
    },
  };
}
