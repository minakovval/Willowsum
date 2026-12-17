import { readFileSync } from "node:fs";
import { Decimal, Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordingFetch } from "../../platform/adapters/testing.ts";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { combinedRateFeed, ecbRateFeed, nbuRateFeed } from "./adapters/index.ts";
import {
  RateUnavailableError,
  createFxRates,
  createFxReporting,
  startFxRatesRefresh,
  type FxClock,
  type FxReporting,
} from "./index.ts";

/**
 * VAL-05@accounts FR 3 and ACC-06@accounts AC6 on a real PostgreSQL. ECB and NBU answer from recorded synthetic files
 * through a recording fetch (nothing leaves the machine); the clock is the test's own.
 */
const read = (name: string) =>
  readFileSync(new URL(`./adapters/feeds/fixtures/${name}`, import.meta.url), "utf8");
const NBU_JSON = read("nbu-exchange-2026-11-12.json");
const ECB_XML = read("ecb-eurofxref-daily-2026-11-12.xml");
let db: RealModulesDatabase;
let t = Date.UTC(2026, 10, 12, 14, 0);
const clock: FxClock = {
  now: () => t,
  setTimeout: (callback, ms) => {
    if (ms < 10_000) queueMicrotask(callback);
    return 0;
  },
  clearTimeout: () => undefined,
};
const reader = () => createFxRates({ db: db.databases.for("fx-rates"), now: () => t });
/**
 * The reader takes «today» of the space from its caller (ARC-03@poc FR 7): these tests are of a space in Kyiv's time
 * zone, whose date at the test's instant is passed.
 */
const reportingAt = (db: RealModulesDatabase, now: number): FxReporting => {
  const reader = createFxReporting({ db: db.databases.for("fx-rates"), now: () => now });
  const today = new Date(now).toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" });
  return {
    toReporting: (amount, currency) => reader.toReporting(amount, currency, { today }),
    total: (amounts, currency) => reader.total(amounts, currency, { today }),
  };
};
const reporting = (now: number) => reportingAt(db, now);

async function refreshLive(ecbBody = ECB_XML) {
  const recorder = recordingFetch(
    (r) => new Response(new URL(r.url).host === "bank.gov.ua" ? NBU_JSON : ecbBody),
  );
  const options = { fetch: recorder.fetch, clock, random: () => 0 };
  const loop = startFxRatesRefresh({
    db: db.databases.for("fx-rates"),
    mode: "test",
    feed: combinedRateFeed([nbuRateFeed(options), ecbRateFeed(options)]),
    clock,
    report: () => undefined,
  });
  const outcome = await loop.attempt();
  await loop.stop();
  return { outcome, recorder };
}

async function seedNbu(rows: [date: string, currency: string, rate: string][]) {
  for (const [d, c, r] of rows)
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())`,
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
    "TRUNCATE fx_rates.rates, fx_rates.eur_rates, fx_rates.updates, fx_rates.stale_alerts",
  );
  t = Date.UTC(2026, 10, 12, 14, 0);
});

describe("VAL-05@accounts: ECB for the major currencies, NBU for the hryvnia (real PostgreSQL)", () => {
  it("VAL-05@accounts FR 3: one update stores the NBU's rates to the hryvnia and the ECB's to the euro, each with its date and source", async () => {
    const { outcome, recorder } = await refreshLive();
    expect(outcome).toBe("updated");
    expect(recorder.requests.map((r) => new URL(r.url).host).sort()).toEqual([
      "bank.gov.ua",
      "www.ecb.europa.eu",
    ]);
    const nbu = await db.owner.query(`SELECT count(*)::int AS n FROM fx_rates.rates WHERE source = 'NBU'`);
    const ecb = await db.owner.query(
      `SELECT currency, rate::text AS rate, to_char(rate_date, 'YYYY-MM-DD') AS d, source FROM fx_rates.eur_rates ORDER BY currency`,
    );
    expect(nbu.rows).toEqual([{ n: 5 }]);
    expect(ecb.rows).toEqual([
      { currency: "CHF", rate: "0.960000000000000000", d: "2026-11-12", source: "ECB" },
      { currency: "GBP", rate: "0.800000000000000000", d: "2026-11-12", source: "ECB" },
      { currency: "JPY", rate: "160.000000000000000000", d: "2026-11-12", source: "ECB" },
      { currency: "PLN", rate: "4.000000000000000000", d: "2026-11-12", source: "ECB" },
      { currency: "USD", rate: "1.250000000000000000", d: "2026-11-12", source: "ECB" },
    ]);
    const updates = await db.owner.query(`SELECT feed, currencies FROM fx_rates.updates`);
    expect(updates.rows).toEqual([{ feed: "nbu+ecb", currencies: 10 }]);
  });

  it("VAL-05@accounts FR 3: a pair of major currencies is converted at the ECB's rate, source ECB; a pair with the hryvnia at the NBU's", async () => {
    await refreshLive();
    const usd = await reader().convert(Money.of("100.00", "USD"), "EUR", "2026-11-12");
    expect([usd.conversion.rate.toFixed(), usd.conversion.source, usd.conversion.rateDate]).toEqual([
      "0.8",
      "ECB",
      "2026-11-12",
    ]);
    expect(usd.conversion.to.toDecimalString()).toBe("80");
    // USD → PLN: a cross through the euro on the ECB's day, 4 / 1.25.
    expect((await reader().rate("USD", "PLN", "2026-11-12")).rate.rate.toFixed()).toBe("3.2");
    // EUR → UAH and UAH → USD involve the hryvnia: the NBU, as before.
    const eur = await reader().rate("EUR", "UAH", "2026-11-12");
    expect([eur.rate.rate.toFixed(), eur.rate.source]).toEqual(["45", "NBU"]);
    expect((await reader().rate("UAH", "USD", "2026-11-12")).rate.source).toBe("NBU");
  });

  it("VAL-05@accounts FR 3: many pairs in one read pick the source each by the same rule as one pair", async () => {
    await refreshLive();
    const rates = await reader().rates([
      { from: "USD", to: "EUR", date: "2026-11-12" },
      { from: "EUR", to: "UAH", date: "2026-11-12" },
      { from: "USD", to: "PLN", date: "2026-11-12" },
      { from: "XAU", to: "EUR", date: "2026-11-12" }, // the ECB does not publish gold: the NBU through the hryvnia
      { from: "GBP", to: "EUR", date: "2026-11-11" }, // no rate on or before the date
    ]);
    expect(rates.map((r) => (r ? [r.rate.toFixed(), r.source] : null))).toEqual([
      ["0.8", "ECB"],
      ["45", "NBU"],
      ["3.2", "ECB"],
      ["2453.003777777777777778", "NBU"],
      null,
    ]);
  });

  it("VAL-05@accounts FR 3: a currency the ECB does not publish, or an ECB silent for more than 3 days, leaves the pair the NBU's rate", async () => {
    await seedNbu([
      ["2026-11-16", "EUR", "46"],
      ["2026-11-16", "USD", "41.4"],
    ]);
    await db.owner.query(
      `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at) VALUES ('2026-11-12', 'USD', 1.25, 'ECB', now())`,
    );
    // The ECB's day trails the NBU's by 4 days: a silent source, the NBU serves.
    expect((await reader().rate("USD", "EUR", "2026-11-16")).rate.source).toBe("NBU");
    await db.owner.query(`UPDATE fx_rates.eur_rates SET rate_date = '2026-11-13'`);
    // Friday's ECB beside Monday's NBU is a weekend, not a silence: the ECB serves.
    expect((await reader().rate("USD", "EUR", "2026-11-16")).rate.source).toBe("ECB");
  });

  it("VAL-05@accounts FR 3, FR 4: when either source fails nothing is stored and the last rates stay readable", async () => {
    await refreshLive();
    t += 25 * 60 * 60 * 1000;
    const { outcome } = await refreshLive("not a file");
    expect(outcome).toBe("failed");
    const rows = await db.owner.query(`SELECT count(*)::int AS n FROM fx_rates.eur_rates`);
    expect(rows.rows).toEqual([{ n: 5 }]);
    expect((await reader().rate("USD", "EUR", "2026-11-12")).rate.source).toBe("ECB");
  });
});

describe("ACC-06@accounts: the kuna on a real PostgreSQL", () => {
  // The space's day is Kyiv's: 21:30 UTC on 2022-12-31 is 23:30 there, 22:30 UTC is 00:30 on 2023-01-01.
  const BEFORE = Date.UTC(2022, 11, 31, 21, 30);
  const AFTER = Date.UTC(2022, 11, 31, 22, 30);

  it("ACC-06@accounts AC6: a HRK balance on 2022-12-31 is at the market (NBU) rate, on 2023-01-01 at the fixed 7.53450 (source EU), with no market rate read", async () => {
    // The NBU's last kuna rate is of 2022-12-30; none exists after the changeover.
    await seedNbu([
      ["2022-12-30", "HRK", "4.9"],
      ["2022-12-30", "EUR", "38"],
    ]);
    const balance = { amount: Money.of("753.45", "HRK"), date: null };
    const before = await reporting(BEFORE).toReporting(balance);
    const after = await reporting(AFTER).toReporting(balance);
    if (before.kind !== "converted" || after.kind !== "converted") throw new Error("expected conversions");
    expect([before.conversion.source, before.conversion.rateDate]).toEqual(["NBU", "2022-12-30"]);
    expect(before.conversion.approximate).toBe(false); // 2022-12-31 is a Saturday; Friday's rate covers it
    expect(after.conversion.source).toBe("EU");
    expect(after.conversion.approximate).toBe(false);
    expect(after.conversion.rate.toFixed()).toBe("0.132722808414626053");
    expect(after.value.toDisplayDecimal().toFixed(2)).toBe("100.00");
  });

  it("ACC-06@accounts AC6: a dated transaction follows its own date across the boundary, and a later date keeps the fixed rate with the history empty", async () => {
    const rep = reporting(Date.UTC(2026, 10, 16, 10, 0));
    const day = async (date: string) => rep.toReporting({ amount: Money.of("100.00", "HRK"), date });
    expect((await day("2023-01-01")).kind).toBe("converted");
    expect((await day("2024-05-05")).kind).toBe("converted");
    // 2022-12-31 has no kuna rate in an empty history: the pre-changeover day gets no fixed rate.
    expect((await day("2022-12-31")).kind).toBe("rate-unavailable");
  });
});

describe("ACC-06@accounts AC6 (owner decision 2026-12-04, «1а»): HRK rates only for dates before 2023-01-01", () => {
  it("ACC-06@accounts AC6: a HRK rate on 2022-12-31 is accepted; on 2023-01-01 and later there is none but the fixed one to EUR", async () => {
    await seedNbu([
      ["2022-12-30", "HRK", "4.9"],
      ["2022-12-30", "USD", "36.5686"],
      ["2023-01-02", "USD", "36.5686"],
    ]);
    const before = await reader().rate("HRK", "UAH", "2022-12-31");
    expect([before.rate.rate.toFixed(), before.rate.source, before.rate.date]).toEqual([
      "4.9",
      "NBU",
      "2022-12-30",
    ]);
    for (const date of ["2023-01-01", "2023-01-02", "2026-11-12"]) {
      await expect(reader().rate("HRK", "UAH", date), date).rejects.toBeInstanceOf(RateUnavailableError);
      await expect(reader().rate("USD", "HRK", date), date).rejects.toBeInstanceOf(RateUnavailableError);
      expect((await reader().rate("HRK", "EUR", date)).rate.source).toBe("EU");
    }
    const batch = await reader().rates([
      { from: "HRK", to: "UAH", date: "2022-12-31" },
      { from: "HRK", to: "UAH", date: "2023-01-01" },
      { from: "USD", to: "HRK", date: "2024-02-02" },
      { from: "HRK", to: "EUR", date: "2023-01-01" },
    ]);
    expect(batch.map((r) => r && [r.rate.toFixed(), r.source])).toEqual([
      ["4.9", "NBU"],
      null,
      null,
      ["0.132722808414626053", "EU"],
    ]);
  });

  it("ACC-06@accounts AC6: an update stores a HRK rate dated 2022-12-31 and skips one dated 2023-01-01 or later", async () => {
    const stored = async (date: string) => {
      t = Date.parse(`${date}T10:00:00Z`);
      const loop = startFxRatesRefresh({
        db: db.databases.for("fx-rates"),
        mode: "test",
        feed: {
          name: "nbu",
          dailyRates: async (d) =>
            ["HRK", "USD"].map((currency) => ({
              currency,
              rate: new Decimal("4.9"),
              date: d,
              source: "NBU",
            })),
        },
        clock,
        report: () => undefined,
      });
      expect(await loop.attempt()).toBe("updated");
      await loop.stop();
      const { rows } = await db.owner.query(
        `SELECT currency FROM fx_rates.rates WHERE rate_date = $1 ORDER BY currency`,
        [date],
      );
      return rows.map((r: { currency: string }) => r.currency);
    };
    expect(await stored("2022-12-31")).toEqual(["HRK", "USD"]);
    expect(await stored("2023-01-01")).toEqual(["USD"]);
    expect(await stored("2026-11-12")).toEqual(["USD"]);
  });
});
