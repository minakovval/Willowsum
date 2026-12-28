import { Decimal } from "@willowsum/domain-kernel";
import type { ModuleDatabase, ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import type { FxRateStore, RatesOfDate } from "../../application/index.ts";
import type { PivotRate } from "../../domain/index.ts";

/** The rate tables by base currency (fixed names, never from input): the NBU's to the hryvnia, the ECB's to the euro. */
const TABLES = { UAH: "rates", EUR: "eur_rates" } as const;

/** Rows of one INSERT: a loaded past is tens of thousands of rows, written in portions of one transaction. */
const WRITE_PORTION = 5000;

/**
 * Inserts the rates into the table of each base, in portions. A stored rate of a date before `keepStoredBefore` is
 * kept (null: every stored rate is replaced; `infinity`: none is).
 */
async function insertRates(
  q: ModuleQueryRunner,
  rates: readonly PivotRate[],
  at: Date,
  keepStoredBefore: string | null,
): Promise<void> {
  for (const base of ["UAH", "EUR"] as const) {
    const ofBase = rates.filter((r) => (r.base ?? "UAH") === base);
    for (let i = 0; i < ofBase.length; i += WRITE_PORTION) {
      const part = ofBase.slice(i, i + WRITE_PORTION);
      await q.query(
        `INSERT INTO ${TABLES[base]} (rate_date, currency, rate, source, fetched_at)
         SELECT d, c, r::numeric, s, $5 FROM unnest($1::date[], $2::text[], $3::text[], $4::text[]) AS t(d, c, r, s)
         ON CONFLICT (rate_date, currency)
         DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source, fetched_at = EXCLUDED.fetched_at
         WHERE $6::date IS NULL OR EXCLUDED.rate_date >= $6::date`,
        [
          part.map((r) => r.date),
          part.map((r) => r.currency),
          part.map((r) => r.rate.toFixed()),
          part.map((r) => r.source),
          at,
          keepStoredBefore,
        ],
      );
    }
  }
}

/** The rate history through the module's own role (ARC-01; tables in migrations/0001_rates.sql). */
export function databaseFxRateStore(db: ModuleDatabase): FxRateStore {
  return {
    async saveUpdate({ rates, feed, requestedDate, completedAt, keepStoredBefore }) {
      const at = new Date(completedAt);
      await db.transaction(async (q) => {
        await insertRates(q, rates, at, keepStoredBefore ?? null);
        // The currencies of the update, not its rows: a loaded past has many dates of each.
        const currencies = new Set(rates.map((r) => `${r.base ?? "UAH"}|${r.currency}`)).size;
        await q.query(
          `INSERT INTO updates (feed, requested_date, currencies, completed_at) VALUES ($1, $2, $3, $4)`,
          [feed, requestedDate, currencies, at],
        );
      });
    },
    async savePast(rates) {
      await db.transaction((q) => insertRates(q, rates, new Date(), "infinity"));
    },
    async storedHistory(edge, today) {
      // Missing days lie between a stored day and the next one (after the last stored day: up to yesterday).
      const { rows } = await db.transaction((q) =>
        q.query<{ nbu: string | null; ecb: string | null; missing: string | null }>(
          `SELECT
             (SELECT to_char(min(rate_date), 'YYYY-MM-DD') FROM rates WHERE source = 'NBU') AS nbu,
             (SELECT to_char(min(rate_date), 'YYYY-MM-DD') FROM eur_rates WHERE source = 'ECB') AS ecb,
             (SELECT to_char(min(greatest(rate_date + 1, $1::date)), 'YYYY-MM-DD')
              FROM (SELECT rate_date, lead(rate_date, 1, $2::date) OVER (ORDER BY rate_date) AS next
                    FROM (SELECT DISTINCT rate_date FROM rates WHERE source = 'NBU' AND rate_date <= $2::date) d) n
              WHERE next > rate_date + 1 AND next > $1::date) AS missing`,
          [edge, today],
        ),
      );
      return { nbuFirst: rows[0]!.nbu, ecbFirst: rows[0]!.ecb, nbuMissingFrom: rows[0]!.missing };
    },
    async lastSuccessAt() {
      const { rows } = await db.transaction((q) =>
        q.query<{ at: Date | null }>(`SELECT max(completed_at) AS at FROM updates`),
      );
      return rows[0]?.at ? rows[0].at.getTime() : null;
    },
    async claimStaleAlert(period, at) {
      const { rows } = await db.transaction((q) =>
        q.query(
          `INSERT INTO stale_alerts (period, claimed_at) VALUES ($1, $2) ON CONFLICT (period) DO NOTHING RETURNING period`,
          [period, new Date(at)],
        ),
      );
      return rows.length === 1;
    },
    async releaseStaleAlert(period) {
      await db.transaction((q) => q.query(`DELETE FROM stale_alerts WHERE period = $1`, [period]));
    },
    async ratesOnOrBefore(currencies, date, base = "UAH"): Promise<RatesOfDate | null> {
      const table = TABLES[base];
      const wanted = [...new Set(currencies)];
      return db.transaction(async (q) => {
        if (wanted.length === 0) {
          // UAH to UAH needs no rate; the date and source still come from the latest stored rates.
          const { rows } = await q.query<{ d: string; s: string }>(
            `SELECT to_char(rate_date, 'YYYY-MM-DD') AS d, source AS s FROM ${table}
             WHERE rate_date <= $1::date ORDER BY rate_date DESC LIMIT 1`,
            [date],
          );
          return rows[0] ? { date: rows[0].d, source: rows[0].s, rates: new Map() } : null;
        }
        // The nearest date on or before the requested one with every wanted currency from one source (FR 3).
        const { rows } = await q.query<{ d: string; s: string; c: string; r: string; l: string }>(
          `WITH day AS (
             SELECT rate_date, source FROM ${table}
             WHERE currency = ANY($1::text[]) AND rate_date <= $2::date
             GROUP BY rate_date, source HAVING count(*) = $3
             ORDER BY rate_date DESC LIMIT 1)
           SELECT to_char(r.rate_date, 'YYYY-MM-DD') AS d, r.source AS s, r.currency AS c, r.rate::text AS r,
                  (SELECT to_char(max(rate_date), 'YYYY-MM-DD') FROM ${table} WHERE rate_date <= $2::date) AS l
           FROM ${table} r JOIN day USING (rate_date, source) WHERE r.currency = ANY($1::text[])`,
          [wanted, date, wanted.length],
        );
        if (rows.length === 0) return null;
        return {
          date: rows[0]!.d,
          source: rows[0]!.s,
          latest: rows[0]!.l,
          rates: new Map(rows.map((row) => [row.c, new Decimal(row.r)])),
        };
      });
    },
    async ratesOnOrBeforeEach(requests) {
      if (requests.length === 0) return [];
      // Each request names its table and one or two currencies, sorted: (base, a, b), b null for one.
      const keyed = requests.map((r) => {
        const wanted = [...new Set(r.currencies)].sort();
        if (wanted.length < 1 || wanted.length > 2)
          throw new Error("fx-rates: each request needs one or two currencies");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) throw new Error("fx-rates: a request date is YYYY-MM-DD");
        const base = r.base ?? "UAH";
        if (base !== "UAH" && base !== "EUR" && base !== "BLENDED")
          throw new Error("fx-rates: a request base is UAH, EUR or BLENDED");
        return { base, a: wanted[0]!, b: wanted[1] ?? null, date: r.date };
      });
      const key = (base: string, a: string, b: string | null, date: string) =>
        `${base}|${a}|${b ?? ""}|${date}`;
      // The third source's requests (base BLENDED, VAL-05@accounts FR 8) are index lookups by (currency,
      // rate_date), not a scan of its history (about a million rows): the latest day up to the asked date, for two
      // currencies the latest day both have, looked for from the earlier of their two latest days.
      // One query for every request of both tables (security review of PR #129: no lookup per currency and day;
      // DAT-01@PoC FR 12: the ECB's rates of VAL-05@accounts FR 3 come in the same query). `src`: both rate tables,
      // each row with its base. `days`: the dates with rates of every currency of a pair from one source in the
      // pair's table, up to the latest requested date; at most one row per pair and date (the primary key is
      // (rate_date, currency), so a second source cannot also hold both). `marks` puts the days and the asked dates
      // on one line, a day before a request of the same date, and `numbered` opens a group at each day. So a group
      // is one day row and the requests up to the next day: `max` over it only copies that day's values to them
      // (NFR-04@accounts: no join back to `days`). A rate from after the requested date is never picked.
      const { rows } = await db.transaction((q) =>
        q.query<{
          base: string;
          a: string;
          b: string | null;
          asked: string;
          d: string | null;
          s: string | null;
          ra: string | null;
          rb: string | null;
          l: string | null;
        }>(
          `WITH req AS (
             SELECT DISTINCT base, a, b, d
             FROM unnest($1::text[], $2::text[], $3::text[], $4::date[]) AS t(base, a, b, d)),
           pairs AS (SELECT DISTINCT base, a, b FROM req WHERE base <> 'BLENDED'),
           src AS (
             SELECT 'UAH'::text AS base, rate_date, currency, rate, source FROM rates
             UNION ALL
             SELECT 'EUR'::text AS base, rate_date, currency, rate, source FROM eur_rates),
           days AS (
             SELECT p.base, p.a, p.b, r.rate_date, r.source,
                    max(r.rate) FILTER (WHERE r.currency = p.a) AS ra,
                    max(r.rate) FILTER (WHERE r.currency = p.b) AS rb
             FROM pairs p JOIN src r ON r.base = p.base AND (r.currency = p.a OR r.currency = p.b)
             WHERE r.rate_date <= (SELECT max(d) FROM req)
             GROUP BY p.base, p.a, p.b, r.rate_date, r.source
             HAVING count(*) = CASE WHEN p.b IS NULL THEN 1 ELSE 2 END),
           marks AS (
             SELECT base, a, b, d AS at, NULL::date AS day, NULL::text AS source,
                    NULL::numeric AS ra, NULL::numeric AS rb, 1 AS kind
             FROM req WHERE base <> 'BLENDED'
             UNION ALL
             SELECT base, a, b, rate_date, rate_date, source, ra, rb, 0 FROM days),
           numbered AS (
             SELECT base, a, b, at, day, source, ra, rb, kind,
                    count(day) OVER (PARTITION BY base, a, b ORDER BY at, kind ROWS UNBOUNDED PRECEDING) AS grp
             FROM marks),
           carried AS (
             SELECT base, a, b, at, kind, max(day) OVER w AS day, max(source) OVER w AS source,
                    max(ra) OVER w AS ra, max(rb) OVER w AS rb
             FROM numbered WINDOW w AS (PARTITION BY base, a, b, grp))
           SELECT base, a, b, to_char(at, 'YYYY-MM-DD') AS asked, to_char(day, 'YYYY-MM-DD') AS d,
                  source AS s, ra::text AS ra, rb::text AS rb,
                  -- The table's newest day up to the asked one (VAL-05@accounts FR 8): the end of the key.
                  to_char(CASE base
                    WHEN 'UAH' THEN (SELECT max(rate_date) FROM rates WHERE rate_date <= at)
                    ELSE (SELECT max(rate_date) FROM eur_rates WHERE rate_date <= at)
                  END, 'YYYY-MM-DD') AS l
           FROM carried WHERE kind = 1
           UNION ALL
           SELECT q.base, q.a, q.b, to_char(q.d, 'YYYY-MM-DD'), to_char(h.day, 'YYYY-MM-DD'), h.source,
                  h.ra::text, h.rb::text, NULL
           FROM req q
           LEFT JOIN LATERAL (
             (SELECT x.rate_date AS day, x.source, x.rate AS ra, NULL::numeric AS rb
              FROM blended_rates x
              WHERE q.b IS NULL AND x.currency = q.a AND x.rate_date <= q.d
              ORDER BY x.rate_date DESC LIMIT 1)
             UNION ALL
             (SELECT x.rate_date, x.source, x.rate, y.rate
              FROM blended_rates x
              JOIN blended_rates y ON y.currency = q.b AND y.rate_date = x.rate_date
              WHERE q.b IS NOT NULL AND x.currency = q.a
                -- The earlier of the two latest days, null without one of them: a bound of the index scan.
                AND x.rate_date <= (
                  SELECT CASE WHEN count(m.day) = 2 THEN min(m.day) END
                  FROM (VALUES
                    ((SELECT max(rate_date) FROM blended_rates WHERE currency = q.a AND rate_date <= q.d)),
                    ((SELECT max(rate_date) FROM blended_rates WHERE currency = q.b AND rate_date <= q.d))
                  ) m(day))
              ORDER BY x.rate_date DESC LIMIT 1)
           ) h ON true
           WHERE q.base = 'BLENDED'`,
          [keyed.map((k) => k.base), keyed.map((k) => k.a), keyed.map((k) => k.b), keyed.map((k) => k.date)],
        ),
      );
      const found = new Map<string, RatesOfDate | null>();
      for (const row of rows) {
        const rates = new Map<string, Decimal>();
        if (row.d !== null && row.s !== null && row.ra !== null) {
          rates.set(row.a, new Decimal(row.ra));
          if (row.b !== null && row.rb !== null) rates.set(row.b, new Decimal(row.rb));
        }
        found.set(
          key(row.base, row.a, row.b, row.asked),
          rates.size === 0
            ? null
            : { date: row.d!, source: row.s!, rates, ...(row.l === null ? {} : { latest: row.l }) },
        );
      }
      return keyed.map((k) => found.get(key(k.base, k.a, k.b, k.date)) ?? null);
    },
  };
}
