import type { HouseholdFreeDatabase } from "../../../../platform/http/route.ts";
import type { SmokeAccountDeps } from "../../application/index.ts";

/** The smoke account's statements through the module's own role (column `release_check`, migration 0009). */
export function databaseSmokeAccountStore(db: HouseholdFreeDatabase): SmokeAccountDeps["store"] {
  return {
    transaction: (work) =>
      db.transaction((q) =>
        work({
          async find(normalizedEmail) {
            const { rows } = await q.query<{ id: string; password_hash: string; release_check: boolean }>(
              `SELECT id, password_hash, release_check FROM accounts WHERE email_normalized = $1`,
              [normalizedEmail],
            );
            const row = rows[0];
            return row
              ? { id: row.id, passwordHash: row.password_hash, releaseCheck: row.release_check }
              : null;
          },
          async insert(a) {
            const { rows } = await q.query<{ id: string }>(
              `INSERT INTO accounts (email, email_normalized, display_name, password_hash, email_confirmed_at,
                                     release_check, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, true, $5, $5)
               ON CONFLICT (email_normalized) DO NOTHING
               RETURNING id`,
              [a.email, a.normalizedEmail, a.displayName, a.passwordHash, new Date(a.now)],
            );
            return rows[0]?.id ?? null;
          },
        }),
      ),
  };
}
