import { Decimal } from "@willowsum/domain-kernel";
import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type { MarketPriceStore } from "../../application/index.ts";
import type { InstrumentKind } from "../../domain/index.ts";

/** The price history through the module's own role (migrations/0004_market_prices.sql). */
export function databaseMarketPriceStore(db: ModuleDatabase): MarketPriceStore {
  return {
    async saveUpdate({ prices, feed, requestedDate, completedAt }) {
      const at = new Date(completedAt);
      await db.transaction(async (q) => {
        await q.query(
          `INSERT INTO market_prices (kind, symbol, price_date, price, currency, source, fetched_at)
           SELECT k, s, d, p::numeric, c, o, $7
           FROM unnest($1::text[], $2::text[], $3::date[], $4::text[], $5::text[], $6::text[]) AS t(k, s, d, p, c, o)
           ON CONFLICT (kind, symbol, price_date)
           DO UPDATE SET price = EXCLUDED.price, currency = EXCLUDED.currency, source = EXCLUDED.source,
                         fetched_at = EXCLUDED.fetched_at`,
          [
            prices.map((p) => p.kind),
            prices.map((p) => p.symbol),
            prices.map((p) => p.date),
            prices.map((p) => p.price.toFixed()),
            prices.map((p) => p.currency),
            prices.map((p) => p.source),
            at,
          ],
        );
        await q.query(
          `INSERT INTO market_updates (feed, requested_date, prices, completed_at) VALUES ($1, $2, $3, $4)`,
          [feed, requestedDate, prices.length, at],
        );
      });
    },
    async lastSuccessAt() {
      const { rows } = await db.transaction((q) =>
        q.query<{ at: Date | null }>(`SELECT max(completed_at) AS at FROM market_updates`),
      );
      return rows[0]?.at ? rows[0].at.getTime() : null;
    },
    async closesOnOrBeforeEach(requests) {
      if (requests.length === 0) return [];
      const { rows } = await db.transaction((q) =>
        q.query<{
          n: number;
          k: InstrumentKind;
          s: string;
          d: string;
          p: string;
          c: string;
          o: string;
          f: Date;
        }>(
          `SELECT r.n::int AS n, p.kind AS k, p.symbol AS s, to_char(p.price_date, 'YYYY-MM-DD') AS d,
                  p.price::text AS p, p.currency AS c, p.source AS o, p.fetched_at AS f
           FROM unnest($1::text[], $2::text[], $3::date[]) WITH ORDINALITY AS r(kind, symbol, day, n)
           JOIN LATERAL (
             SELECT * FROM market_prices m
             WHERE m.kind = r.kind AND m.symbol = r.symbol AND m.price_date <= r.day
             ORDER BY m.price_date DESC LIMIT 1) p ON true`,
          [requests.map((r) => r.kind), requests.map((r) => r.symbol), requests.map((r) => r.date)],
        ),
      );
      const found = new Map(rows.map((row) => [row.n, row]));
      return requests.map((_, i) => {
        const row = found.get(i + 1);
        return row
          ? {
              kind: row.k,
              symbol: row.s,
              price: new Decimal(row.p),
              currency: row.c,
              date: row.d,
              source: row.o,
              fetchedAt: row.f.toISOString(),
            }
          : null;
      });
    },
  };
}
