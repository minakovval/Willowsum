import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type { BlendedRateStore } from "../../application/index.ts";

/** Rows of one INSERT: a year is tens of thousands of rows, written in portions of one transaction. */
const WRITE_PORTION = 5000;

/** The third source's history through the module's own role (tables in migrations/0005_blended_rates.sql). */
export function databaseBlendedRateStore(db: ModuleDatabase): BlendedRateStore {
  return {
    async storedRange() {
      // Per currency the primary key answers only for one currency, so the whole range is one scan of the key: it
      // runs twice a day.
      const { rows } = await db.transaction((q) =>
        q.query<{ first: string | null; last: string | null }>(
          `SELECT to_char(min(rate_date), 'YYYY-MM-DD') AS first, to_char(max(rate_date), 'YYYY-MM-DD') AS last
           FROM blended_rates`,
        ),
      );
      const { first, last } = rows[0]!;
      return first === null || last === null ? null : { first, last };
    },
    async save(rates, settlingFrom) {
      const at = new Date();
      await db.transaction(async (q) => {
        for (let i = 0; i < rates.length; i += WRITE_PORTION) {
          const part = rates.slice(i, i + WRITE_PORTION);
          await q.query(
            `INSERT INTO blended_rates (currency, rate_date, rate, source, fetched_at)
             SELECT c, d, r::numeric, s, $5 FROM unnest($1::text[], $2::date[], $3::text[], $4::text[]) AS t(c, d, r, s)
             ON CONFLICT (currency, rate_date)
             DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source, fetched_at = EXCLUDED.fetched_at
             WHERE EXCLUDED.rate_date >= $6::date`,
            [
              part.map((r) => r.currency),
              part.map((r) => r.date),
              part.map((r) => r.rate.toFixed()),
              part.map((r) => r.source),
              at,
              settlingFrom,
            ],
          );
        }
      });
    },
    async recordUpdate({ requestedDate, currencies, completedAt }) {
      await db.transaction((q) =>
        q.query(
          `INSERT INTO blended_updates (requested_date, currencies, completed_at) VALUES ($1, $2, $3)`,
          [requestedDate, currencies, new Date(completedAt)],
        ),
      );
    },
    async lastSuccessAt() {
      const { rows } = await db.transaction((q) =>
        q.query<{ at: Date | null }>(`SELECT max(completed_at) AS at FROM blended_updates`),
      );
      return rows[0]?.at ? rows[0].at.getTime() : null;
    },
  };
}
