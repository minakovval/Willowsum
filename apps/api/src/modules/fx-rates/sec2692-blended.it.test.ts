import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createFxRates, startBlendedRatesRefresh, type FxClock } from "./index.ts";

/** Security review of PR #2692: survivors of the mutation run, on a real PostgreSQL; invented rates. */
const NOW = Date.UTC(2026, 11, 28, 12, 0);
const clock: FxClock = { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined };
let db: RealModulesDatabase;

async function blended(rows: [string, string, string][]) {
  for (const [d, c, r] of rows)
    await db.owner.query(
      `INSERT INTO fx_rates.blended_rates (currency, rate_date, rate, source, fetched_at) VALUES ($2, $1, $3, 'FRANKFURTER', now())`,
      [d, c, r],
    );
}

beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.owner.query(
    "TRUNCATE fx_rates.rates, fx_rates.eur_rates, fx_rates.blended_rates, fx_rates.blended_updates",
  );
});

describe("VAL-05@accounts: the third source's stored history (sec#2692)", () => {
  it("VAL-05@accounts AC12 (sec#2692): after downtime the asked days before the stored end keep their rates", async () => {
    await blended([
      ["1999-01-01", "KES", "9"],
      ["2026-12-09", "KES", "9"],
      ["2026-12-10", "KES", "9"],
    ]);
    const loop = startBlendedRatesRefresh({
      db: db.databases.for("fx-rates"),
      mode: "test",
      // The source now gives another rate for days already stored, and one for a missed day.
      feed: {
        name: "invented",
        ratesBetween: async () =>
          ["2026-12-09", "2026-12-10", "2026-12-20"].map((date) => ({
            currency: "KES",
            rate: new Decimal("5"),
            date,
            source: "FRANKFURTER",
            base: "EUR",
          })),
      },
      clock,
      report: () => undefined,
    })!;
    expect(await loop.attempt()).toBe("updated");
    await loop.stop();
    const { rows } = await db.owner.query<{ d: string; r: string }>(
      `SELECT to_char(rate_date, 'YYYY-MM-DD') AS d, trim_scale(rate)::text AS r FROM fx_rates.blended_rates
       WHERE rate_date > '2026-01-01' ORDER BY rate_date`,
    );
    expect(rows).toEqual([
      { d: "2026-12-09", r: "9" },
      { d: "2026-12-10", r: "9" },
      { d: "2026-12-20", r: "5" },
    ]);
  });

  it("VAL-05@accounts AC15 (sec#2692): with interleaved days both legs come from the latest day both currencies have", async () => {
    await blended([
      ["2026-12-05", "KES", "100"],
      ["2026-12-05", "UAH", "50"],
      ["2026-12-10", "KES", "200"],
      ["2026-12-15", "UAH", "60"],
      ["2026-12-20", "KES", "300"],
    ]);
    const [rate] = await createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW }).rates([
      { from: "KES", to: "UAH", date: "2026-12-28" },
    ]);
    expect([rate?.rate.toFixed(), rate?.date]).toEqual(["0.5", "2026-12-05"]);
  });
});
