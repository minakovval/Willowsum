import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type { HouseholdFreeDatabase } from "../../../../platform/http/route.ts";
import type { AuditLog } from "../../../audit/index.ts";
import { normalizeEmail } from "../../domain/index.ts";

/**
 * Erasure of an account on the person's request (NFR-12@PoC FR 3; ADR-0013): the owner's erasure script only. The
 * account goes with every row of it — confirmation and reset links, sign-up tokens, sessions (ON DELETE CASCADE), so
 * every open session ends at once. Short-lived throttle and sign-in-guard rows hold only keyed digests and are swept by
 * the daily task within their windows. The platform log gets the id and the reason first, never the address.
 */
export interface IdentityErasure {
  /** The id of the account with this address (normalised as at sign-up), or null. */
  accountIdByEmail(email: string): Promise<string | null>;
  /** The account's name (for the name of its fresh space after «clear all data»), or null. */
  displayNameOf(accountId: string): Promise<string | null>;
  /** Deletes the account and its rows; false if there was none. Throws for an account under legal hold. */
  eraseAccount(accountId: string): Promise<boolean>;
}

export function createIdentityErasure(options: {
  readonly db: HouseholdFreeDatabase;
  readonly audit: Pick<AuditLog, "recordPlatform">;
}): IdentityErasure {
  return {
    accountIdByEmail: (email) =>
      options.db.transaction(async (q) => {
        const { rows } = await q.query<{ id: string }>(
          `SELECT id FROM accounts WHERE email_normalized = $1`,
          [normalizeEmail(email)],
        );
        return rows[0]?.id ?? null;
      }),
    displayNameOf: (accountId) =>
      options.db.transaction(async (q) => {
        const { rows } = await q.query<{ display_name: string }>(
          `SELECT display_name FROM accounts WHERE id = $1`,
          [accountId],
        );
        return rows[0]?.display_name ?? null;
      }),
    async eraseAccount(accountId) {
      const exists = await options.db.transaction(
        async (q) => ((await q.query(`SELECT 1 FROM accounts WHERE id = $1`, [accountId])).rowCount ?? 0) > 0,
      );
      if (!exists) return false;
      const isHeld = () =>
        options.db.transaction(
          async (q) =>
            ((
              await q.query(`SELECT 1 FROM account_holds WHERE account_id = $1 AND lifted_at IS NULL`, [
                accountId,
              ])
            ).rowCount ?? 0) > 0,
        );
      // Before the log entry: nothing is deleted, so nothing is recorded as deleted.
      if (await isHeld()) throw new Error("Erasure: the account is under legal hold");
      // Recorded first: a failed write leaves the account for a repeat (at most a second entry, never none).
      await options.audit.recordPlatform({
        actor: { kind: "system" },
        channel: "system",
        entity: { type: "identity.account", id: accountId },
        action: "delete",
        changes: [{ field: "reason", before: null, after: "erasure-request", sensitive: false }],
      });
      const deleted = await options.db.transaction(
        async (q) => ((await q.query(`DELETE FROM accounts WHERE id = $1`, [accountId])).rowCount ?? 0) > 0,
      );
      // The database keeps a held account without an error (migrations/0009_legal_holds.sql): a hold that landed after the
      // check above must stop the run, never let it be recorded as completed.
      if (!deleted && (await isHeld())) throw new Error("Erasure: the account is under legal hold");
      return deleted;
    },
  };
}

/**
 * The name and time zone an account's first space is made with, for a return that finds it without one (after «clear all
 * data», ACC-08@accounts FR 10), or null. `db` is the identity module's own database.
 */
export async function firstSpaceOwnerOf(
  db: ModuleDatabase,
  accountId: string,
): Promise<{ accountId: string; displayName: string; timeZone: string | null } | null> {
  return db.transaction(async (q) => {
    const { rows } = await q.query<{ display_name: string; time_zone: string | null }>(
      `SELECT display_name, time_zone FROM accounts WHERE id = $1`,
      [accountId],
    );
    return rows[0] ? { accountId, displayName: rows[0].display_name, timeZone: rows[0].time_zone } : null;
  });
}
