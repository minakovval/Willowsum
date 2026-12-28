import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { FormatsTx, StoredFormat } from "../../application/index.ts";
import { enqueueHandOff } from "../queue/job.ts";

interface FormatRow {
  id: string;
  number: number;
  version: number;
  confirmed_at: Date;
  confirmed_sources: string[];
}

const storedFormat = (r: FormatRow): StoredFormat => ({
  id: r.id,
  number: r.number,
  version: r.version,
  confirmedAt: r.confirmed_at,
  sources: r.confirmed_sources,
});

/** Account memory in the transaction's space; every statement names the space too (row policies hold it anyway). */
export function formatsTx(q: HouseholdQueryRunner): FormatsTx {
  const h = q.householdId;
  return {
    async lockAccount(accountId) {
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('import-recipes:format:' || $1::text || ':' || $2::text, 0))`,
        [h, accountId],
      );
    },
    async formats(accountId) {
      const { rows } = await q.query<FormatRow>(
        `SELECT id, number, version, confirmed_at, confirmed_sources FROM account_formats
         WHERE household_id = $1 AND account_id = $2 ORDER BY number`,
        [h, accountId],
      );
      return rows.map(storedFormat);
    },
    async candidates(accountId, keys) {
      const { rows } = await q.query<FormatRow & { candidate: number; content_sealed: Buffer }>(
        `SELECT f.id, f.number, f.version, f.confirmed_at, f.confirmed_sources,
                v.version AS candidate, v.content_sealed
         FROM account_formats f
         JOIN account_format_versions v ON v.household_id = f.household_id AND v.format_id = f.id
         WHERE f.household_id = $1 AND f.account_id = $2
           AND (v.version = f.version OR (v.names_key = $4 AND v.version >= COALESCE(
             (SELECT max(o.version) FROM account_format_versions o
              WHERE o.household_id = f.household_id AND o.format_id = f.id AND o.look_key = $3), 1)))
         ORDER BY f.number, v.version`,
        [h, accountId, keys.look, keys.names],
      );
      return rows.map((r) => ({ format: storedFormat(r), version: r.candidate, sealed: r.content_sealed }));
    },
    async latest(accountId) {
      const { rows } = await q.query<FormatRow & { content_sealed: Buffer }>(
        `SELECT f.id, f.number, f.version, f.confirmed_at, f.confirmed_sources, v.content_sealed
         FROM account_formats f
         JOIN account_format_versions v
           ON v.household_id = f.household_id AND v.format_id = f.id AND v.version = f.version
         WHERE f.household_id = $1 AND f.account_id = $2 ORDER BY f.number`,
        [h, accountId],
      );
      return rows.map((r) => ({ format: storedFormat(r), version: r.version, sealed: r.content_sealed }));
    },
    async insertFormat(accountId, f, actorId) {
      await q.query(
        `INSERT INTO account_formats
           (household_id, id, account_id, number, version, confirmed_at, confirmed_sources, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8, $6)`,
        [h, f.id, accountId, f.number, f.version, f.confirmedAt, f.sources, actorId],
      );
    },
    async updateFormat(f) {
      await q.query(
        `UPDATE account_formats SET version = $3, confirmed_at = $4, confirmed_sources = $5::uuid[]
         WHERE household_id = $1 AND id = $2`,
        [h, f.id, f.version, f.confirmedAt, f.sources],
      );
    },
    async insertVersion(v, source, actorId, at) {
      await q.query(
        `INSERT INTO account_format_versions
           (household_id, format_id, version, content_sealed, source, saved_by, saved_at, names_key, look_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [h, v.formatId, v.version, v.sealed, source, actorId, at, v.keys.names, v.keys.look],
      );
    },
    async pruneVersions(formatId, upTo) {
      if (upTo < 1) return;
      await q.query(
        `DELETE FROM account_format_versions WHERE household_id = $1 AND format_id = $2 AND version <= $3`,
        [h, formatId, upTo],
      );
    },
    async removeFormat(formatId) {
      await q.query(`DELETE FROM account_formats WHERE household_id = $1 AND id = $2`, [h, formatId]);
    },
    enqueueHandOff: (handOff) => enqueueHandOff(q, handOff),
  };
}
