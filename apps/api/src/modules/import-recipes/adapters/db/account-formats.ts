import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { FormatsTx } from "../../application/index.ts";
import { enqueueHandOff } from "../queue/job.ts";

interface FormatRow {
  id: string;
  number: number;
  version: number;
  confirmed_at: Date;
  confirmed_sources: string[];
}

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
      return rows.map((r) => ({
        id: r.id,
        number: r.number,
        version: r.version,
        confirmedAt: r.confirmed_at,
        sources: r.confirmed_sources,
      }));
    },
    async versions(accountId) {
      const { rows } = await q.query<{ format_id: string; version: number; content_sealed: Buffer }>(
        `SELECT v.format_id, v.version, v.content_sealed FROM account_format_versions v
         JOIN account_formats f ON f.household_id = v.household_id AND f.id = v.format_id
         WHERE v.household_id = $1 AND f.account_id = $2 ORDER BY v.format_id, v.version`,
        [h, accountId],
      );
      return rows.map((r) => ({ formatId: r.format_id, version: r.version, sealed: r.content_sealed }));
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
           (household_id, format_id, version, content_sealed, source, saved_by, saved_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [h, v.formatId, v.version, v.sealed, source, actorId, at],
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
