import type { ModuleDatabase, ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import type {
  SpaceMembership,
  SpaceSettings,
  SpaceSettingsTx,
  SpacesStore,
  SpacesTx,
} from "../../application/index.ts";
import type { SpaceRole, StoredSpaceKey } from "../../domain/index.ts";

/** The household schema through the module's own role (ARC-01, ARC-03; tables in migrations/0001_spaces.sql). */

const MEMBERSHIP = `SELECT space_id, role FROM account_spaces WHERE account_id = $1 ORDER BY created_at, space_id LIMIT 1`;

const MEMBERSHIP_IN = `SELECT space_id, role FROM account_spaces WHERE account_id = $1 AND space_id = $2`;
/** The canonical form of a space id; a client's value of any other shape names no space. */
const SPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function membership(
  q: ModuleQueryRunner,
  accountId: string,
  requested?: string,
): Promise<SpaceMembership | null> {
  if (requested !== undefined && !SPACE_ID.test(requested)) return null;
  const { rows } = await q.query<{ space_id: string; role: SpaceRole }>(
    requested === undefined ? MEMBERSHIP : MEMBERSHIP_IN,
    requested === undefined ? [accountId] : [accountId, requested],
  );
  return rows[0] ? { householdId: rows[0].space_id, role: rows[0].role } : null;
}

function tx(q: ModuleQueryRunner): SpacesTx {
  return {
    async lockAccount(accountId) {
      await q.query(`SELECT pg_advisory_xact_lock(hashtext('household:first-space'), hashtext($1))`, [
        accountId,
      ]);
    },
    async erasingAny(accountId) {
      const found = await q.query(`SELECT 1 FROM erasing_spaces WHERE account_id = $1 LIMIT 1`, [accountId]);
      return (found.rowCount ?? 0) > 0;
    },
    membershipOf: (accountId) => membership(q, accountId),
    async insertSpace(space) {
      await q.query(
        `INSERT INTO households (household_id, name, data_region, reporting_currency, time_zone, encryption_key_ref)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          space.householdId,
          space.name,
          space.dataRegion,
          space.reportingCurrency,
          space.timeZone,
          space.encryptionKeyRef,
        ],
      );
    },
    async insertOwnerPerson(person) {
      await q.query(
        `INSERT INTO persons (household_id, person_id, name, account_id, is_owner) VALUES ($1, $2, $3, $4, true)`,
        [person.householdId, person.personId, person.name, person.accountId],
      );
    },
    async addMember(accountId, householdId, role) {
      await q.query(`INSERT INTO account_spaces (account_id, space_id, role) VALUES ($1, $2, $3)`, [
        accountId,
        householdId,
        role,
      ]);
    },
    async ownedSpaceCount(accountId) {
      const { rows } = await q.query<{ owned: number }>(
        `SELECT count(*)::int AS owned FROM account_spaces WHERE account_id = $1 AND role = 'owner'`,
        [accountId],
      );
      return rows[0]!.owned;
    },
    // Keys of spaces (ARC-06; migrations/0002_space_keys.sql). The row policy binds the space; SQL filters it too.
    async encryptionKeyRef(householdId) {
      const { rows } = await q.query<{ ref: string }>(
        `SELECT encryption_key_ref AS ref FROM households WHERE household_id = $1`,
        [householdId],
      );
      return rows[0]?.ref ?? null;
    },
    async spaceKey(householdId) {
      const { rows } = await q.query<{
        key_id: string;
        master_key_version: string;
        wrapped_key: string;
        exposed: boolean;
      }>(`SELECT key_id, master_key_version, wrapped_key, exposed FROM space_keys WHERE household_id = $1`, [
        householdId,
      ]);
      const row = rows[0];
      return row
        ? {
            keyId: row.key_id,
            masterKeyVersion: row.master_key_version,
            wrappedKey: row.wrapped_key,
            exposed: row.exposed,
          }
        : null;
    },
    async insertSpaceKey(householdId, key: StoredSpaceKey) {
      await q.query(
        `INSERT INTO space_keys (household_id, key_id, master_key_version, wrapped_key, exposed)
         VALUES ($1, $2, $3, $4, $5)`,
        [householdId, key.keyId, key.masterKeyVersion, key.wrappedKey, key.exposed ?? true],
      );
    },
    // Replacing a space's data key (NFR-01@PoC FR 3; migrations/0005_space_key_rotation.sql).
    async keyRotation(householdId) {
      const { rows } = await q.query<{
        old_key_id: string;
        new_key_id: string;
        new_master_key_version: string;
        new_wrapped_key: string;
        done_parts: string[];
      }>(
        `SELECT old_key_id, new_key_id, new_master_key_version, new_wrapped_key, done_parts
           FROM space_key_rotations WHERE household_id = $1`,
        [householdId],
      );
      const row = rows[0];
      return row
        ? {
            oldKeyId: row.old_key_id,
            newKey: {
              keyId: row.new_key_id,
              masterKeyVersion: row.new_master_key_version,
              wrappedKey: row.new_wrapped_key,
              exposed: false,
            },
            doneParts: row.done_parts,
          }
        : null;
    },
    async insertKeyRotation(householdId, rotation) {
      await q.query(
        `INSERT INTO space_key_rotations
           (household_id, old_key_id, new_key_id, new_master_key_version, new_wrapped_key, done_parts)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          householdId,
          rotation.oldKeyId,
          rotation.newKey.keyId,
          rotation.newKey.masterKeyVersion,
          rotation.newKey.wrappedKey,
          rotation.doneParts,
        ],
      );
    },
    async markRotationPart(householdId, newKeyId, part) {
      const { rowCount } = await q.query(
        `UPDATE space_key_rotations
            SET done_parts = CASE WHEN $3 = ANY (done_parts) THEN done_parts ELSE done_parts || $3::text END,
                updated_at = now()
          WHERE household_id = $1 AND new_key_id = $2`,
        [householdId, newKeyId, part],
      );
      return rowCount === 1;
    },
    async replaceSpaceKey(householdId, oldKeyId, next) {
      const { rowCount } = await q.query(
        `UPDATE space_keys
            SET key_id = $3, master_key_version = $4, wrapped_key = $5, exposed = false, created_at = now(),
                rewrapped_at = NULL
          WHERE household_id = $1 AND key_id = $2`,
        [householdId, oldKeyId, next.keyId, next.masterKeyVersion, next.wrappedKey],
      );
      return rowCount === 1;
    },
    async deleteKeyRotation(householdId) {
      await q.query(`DELETE FROM space_key_rotations WHERE household_id = $1`, [householdId]);
    },
    async replaceKeyRef(householdId, expected, ref) {
      const { rowCount } = await q.query(
        `UPDATE households SET encryption_key_ref = $3, updated_at = now()
          WHERE household_id = $1 AND encryption_key_ref = $2`,
        [householdId, expected, ref],
      );
      return rowCount === 1;
    },
    async rewrapSpaceKey(householdId, keyId, fromVersion, to) {
      const { rowCount } = await q.query(
        `UPDATE space_keys SET master_key_version = $4, wrapped_key = $5, rewrapped_at = now()
          WHERE household_id = $1 AND key_id = $2 AND master_key_version = $3`,
        [householdId, keyId, fromVersion, to.masterKeyVersion, to.wrappedKey],
      );
      return rowCount === 1;
    },
    async lockSpace(householdId) {
      await q.query(`SELECT 1 FROM households WHERE household_id = $1 FOR UPDATE`, [householdId]);
    },
    async deleteSpace(householdId) {
      const { rows } = await q.query<{ account_id: string }>(
        `DELETE FROM account_spaces WHERE space_id = $1 RETURNING account_id`,
        [householdId],
      );
      await q.query(`DELETE FROM households WHERE household_id = $1`, [householdId]);
      return rows.map((r) => r.account_id);
    },
    async deleteSpaceKey(householdId, keyId) {
      await q.query(`DELETE FROM space_keys WHERE household_id = $1 AND key_id = $2`, [householdId, keyId]);
    },
  };
}

export function databaseSpacesStore(db: Pick<ModuleDatabase, "inHousehold" | "transaction">): SpacesStore {
  return {
    inSpace: (householdId, work) => db.inHousehold(householdId, (q) => work(tx(q))),
    // The directory is read outside any space: the session has to find its space before one is bound.
    membershipOf: (accountId, requested) => db.transaction((q) => membership(q, accountId, requested)),
    async spacesOf(accountId) {
      const rows = await db.transaction(
        async (q) =>
          (
            await q.query<{ space_id: string; role: SpaceRole }>(
              `SELECT space_id, role FROM account_spaces WHERE account_id = $1 ORDER BY created_at, space_id`,
              [accountId],
            )
          ).rows,
      );
      const spaces = [];
      for (const { space_id: householdId, role } of rows) {
        const name = await db.inHousehold(householdId, async (q) => {
          const found = await q.query<{ name: string }>(
            `SELECT name FROM households WHERE household_id = $1`,
            [householdId],
          );
          return found.rows[0]?.name ?? null;
        });
        // A space erased between the two reads is not listed.
        if (name !== null) spaces.push({ householdId, role, name });
      }
      return spaces;
    },
    async idleTimeoutMinutes(accountId) {
      // The directory first, then each space's own record under its row policy.
      const spaceIds = await db.transaction(async (q) => {
        const { rows } = await q.query<{ space_id: string }>(
          `SELECT space_id FROM account_spaces WHERE account_id = $1`,
          [accountId],
        );
        return rows.map((r) => r.space_id);
      });
      let shortest: number | null = null;
      for (const spaceId of spaceIds) {
        const minutes = await db.inHousehold(spaceId, async (q) => {
          const { rows } = await q.query<{ session_idle_minutes: number }>(
            `SELECT session_idle_minutes FROM households WHERE household_id = $1`,
            [spaceId],
          );
          return rows[0]?.session_idle_minutes ?? null;
        });
        if (minutes !== null && (shortest === null || minutes < shortest)) shortest = minutes;
      }
      return shortest;
    },
    spaceIds: () =>
      db.transaction(async (q) => {
        const { rows } = await q.query<{ space_id: string }>(
          `SELECT DISTINCT space_id FROM account_spaces ORDER BY space_id`,
        );
        return rows.map((r) => r.space_id);
      }),
  };
}

/** The space's settings (ACC-08@PoC FR 2, FR 5) in a transaction bound to it; the row policy binds the space too. */
export function spaceSettingsTx(q: ModuleQueryRunner): SpaceSettingsTx {
  const read = async (householdId: string, lock: boolean): Promise<SpaceSettings | null> => {
    const { rows } = await q.query<{
      name: string;
      data_region: string;
      reporting_currency: string;
      time_zone: string;
      session_idle_minutes: number;
    }>(
      `SELECT name, data_region, reporting_currency, time_zone, session_idle_minutes FROM households WHERE household_id = $1${lock ? " FOR UPDATE" : ""}`,
      [householdId],
    );
    const row = rows[0];
    return row
      ? {
          name: row.name,
          dataRegion: row.data_region,
          reportingCurrency: row.reporting_currency,
          timeZone: row.time_zone,
          idleTimeoutMinutes: row.session_idle_minutes,
        }
      : null;
  };
  return {
    lockSettings: (householdId) => read(householdId, true),
    settings: (householdId) => read(householdId, false),
    async setName(householdId, name) {
      await q.query(`UPDATE households SET name = $2, updated_at = now() WHERE household_id = $1`, [
        householdId,
        name,
      ]);
    },
    async setIdleTimeout(householdId, minutes) {
      await q.query(
        `UPDATE households SET session_idle_minutes = $2, updated_at = now() WHERE household_id = $1`,
        [householdId, minutes],
      );
    },
    async setTimeZone(householdId, timeZone) {
      await q.query(`UPDATE households SET time_zone = $2, updated_at = now() WHERE household_id = $1`, [
        householdId,
        timeZone,
      ]);
    },
  };
}
