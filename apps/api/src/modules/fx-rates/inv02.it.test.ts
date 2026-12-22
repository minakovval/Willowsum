import { readFileSync } from "node:fs";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordingFetch } from "../../platform/adapters/testing.ts";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { combinedRateFeed, ecbRateFeed, nbuRateFeed, syntheticRateFeed } from "./adapters/index.ts";
import {
  createFxRates,
  createFxReporting,
  startFxRatesRefresh,
  REFRESH_INTERVAL_MS,
  type FxClock,
  type FxRateFeed,
} from "./index.ts";

/**
 * INV-02@accounts (the rates) and ACC-06@accounts on a real PostgreSQL. The ECB and the NBU answer from recorded
 * synthetic files through a recording fetch (nothing leaves the machine). The fixtures are of Thursday 2026-11-12.
 */
const read = (name: string) =>
  readFileSync(new URL(`./adapters/feeds/fixtures/${name}`, import.meta.url), "utf8");
const NBU_JSON = read("nbu-exchange-2026-11-12.json");
const ECB_XML = read("ecb-eurofxref-daily-2026-11-12.xml");

let db: RealModulesDatabase;
let t = Date.UTC(2026, 10, 12, 14, 0);
let armed: number[] = [];
const clock: FxClock = {
  now: () => t,
  setTimeout: (callback, ms) => {
    armed.push(ms);
    if (ms < 10_000) queueMicrotask(callback);
    return 0;
  },
  clearTimeout: () => undefined,
};
const reader = () => createFxRates({ db: db.databases.for("fx-rates"), now: () => t });
const reporting = () => createFxReporting({ db: db.databases.for("fx-rates"), now: () => t });

function liveFeed(answer: (host: string) => Response): FxRateFeed {
  const recorder = recordingFetch((r) => answer(new URL(r.url).host));
  const options = { fetch: recorder.fetch, clock, random: () => 0 };
  return combinedRateFeed([nbuRateFeed(options), ecbRateFeed(options)]);
}
const recorded = () => liveFeed((host) => new Response(host === "bank.gov.ua" ? NBU_JSON : ECB_XML));
const down = () => liveFeed(() => new Response("", { status: 503 }));

async function refresh(feed: FxRateFeed) {
  const loop = startFxRatesRefresh({
    db: db.databases.for("fx-rates"),
    mode: "test",
    feed,
    clock,
    report: () => undefined,
  });
  armed = [];
  const outcome = await loop.attempt();
  await loop.stop();
  return outcome;
}

async function seedNbu(date: string, currency: string, rate: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())`,
    [date, currency, rate],
  );
}

const usdToday = (today: string) =>
  reporting().toReporting({ amount: Money.of("100.00", "USD"), date: null }, "EUR", { today });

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

describe("INV-02@accounts: the service of rates (real PostgreSQL)", () => {
  it("INV-02@accounts FR 1: the rates come through the provider abstraction — swapping the provider changes nothing for the readers", async () => {
    for (const feed of [recorded(), syntheticRateFeed()]) {
      await db.owner.query("TRUNCATE fx_rates.rates, fx_rates.eur_rates, fx_rates.updates");
      expect(await refresh(feed)).toBe("updated");
      const { conversion } = await reader().convert(Money.of("10.00", "EUR"), "UAH", "2026-11-12");
      expect([conversion.to.currency, conversion.rateDate]).toEqual(["UAH", "2026-11-12"]);
    }
  });

  it("INV-02@accounts FR 2: the ECB serves the major currencies through the euro, the NBU the hryvnia", async () => {
    await refresh(recorded());
    const cross = (await reader().rate("GBP", "CHF", "2026-11-12")).rate;
    expect([cross.source, cross.rate.toFixed()]).toEqual(["ECB", "1.2"]); // 0.96 / 0.8, base EUR
    const uah = (await reader().rate("EUR", "UAH", "2026-11-12")).rate;
    expect([uah.source, uah.rate.toFixed()]).toEqual(["NBU", "45"]);
  });

  it("INV-02@accounts FR 3: the history keeps every day's rates with date, source and time of receipt, and serves them without the source", async () => {
    await seedNbu("2026-11-11", "USD", "41");
    await refresh(recorded());
    const { rows } = await db.owner.query(
      `SELECT to_char(rate_date, 'YYYY-MM-DD') AS d, source, fetched_at FROM fx_rates.rates
       WHERE currency = 'USD' ORDER BY rate_date`,
    );
    expect(rows.map((r) => [r.d, r.source])).toEqual([
      ["2026-11-11", "NBU"],
      ["2026-11-12", "NBU"],
    ]);
    expect(rows[1]!.fetched_at).toEqual(new Date(t));
    expect((await reader().rate("USD", "UAH", "2026-11-11")).rate.rate.toFixed()).toBe("41");
  });

  it("INV-02@accounts FR 4: every converted amount carries the rate, its date and its source", async () => {
    await refresh(recorded());
    const shown = await usdToday("2026-11-12");
    expect(shown.kind === "converted" && shown.conversion).toMatchObject({
      rateDate: "2026-11-12",
      source: "ECB",
    });
    expect(shown.kind === "converted" && shown.conversion.rate.toFixed()).toBe("0.8");
  });

  it("INV-02@accounts AC1: with the source down for 4 working days the amount is at the last known rate, marked stale from its date", async () => {
    await refresh(recorded());
    for (const day of [13, 16, 17, 18]) {
      t = Date.UTC(2026, 10, day, 14, 0);
      expect(await refresh(down())).toBe("failed");
    }
    const shown = await usdToday("2026-11-18");
    expect(shown).toMatchObject({ kind: "converted", rateStale: true });
    expect(shown.kind === "converted" && [shown.value.toDecimalString(), shown.conversion.rateDate]).toEqual([
      "80",
      "2026-11-12",
    ]);
    const one = await reader().convert(Money.of("100.00", "USD"), "EUR", "2026-11-18");
    expect(one.rateStale).toBe(true);
    // A day earlier, 3 working days: no mark.
    expect(await usdToday("2026-11-17")).toMatchObject({ kind: "converted", rateStale: false });
    expect((await reader().convert(Money.of("1.00", "USD"), "EUR", "2026-11-17")).rateStale).toBe(false);
  });

  it("INV-02@accounts EC1: over a weekend the last published rate is used without the mark", async () => {
    await seedNbu("2026-11-13", "USD", "41");
    await seedNbu("2026-11-13", "EUR", "45");
    for (const today of ["2026-11-14", "2026-11-15", "2026-11-18"])
      expect(await usdToday(today)).toMatchObject({ kind: "converted", rateStale: false });
  });

  it("INV-02@accounts AC2: an asset in UAH with the reporting currency EUR takes the NBU's rate of the report date, keeping rate, date and source", async () => {
    await seedNbu("2026-10-30", "EUR", "40");
    await refresh(recorded());
    const asset = await reporting().toReporting({ amount: Money.of("400.00", "UAH"), date: "2026-10-30" });
    expect(asset.kind).toBe("converted");
    if (asset.kind !== "converted") return;
    expect(asset.value.toDecimalString()).toBe("10");
    expect(asset.conversion.rate.toFixed()).toBe("0.025");
    expect([asset.conversion.rateDate, asset.conversion.source]).toEqual(["2026-10-30", "NBU"]);
  });

  it("INV-02@accounts FR 9: assets convert at the report date, transactions at their own date, and converting stores nothing", async () => {
    await seedNbu("2026-11-02", "EUR", "40");
    await seedNbu("2026-11-12", "EUR", "50");
    const snapshot = async () =>
      (
        await db.owner.query(
          `SELECT rate_date, currency, rate, fetched_at FROM fx_rates.rates ORDER BY rate_date, currency`,
        )
      ).rows;
    const before = await snapshot();
    const uah = Money.of("200.00", "UAH");
    const total = await reporting().total(
      [
        { amount: uah, date: "2026-11-02" }, // a transaction
        { amount: uah, date: null }, // a balance on the report date
      ],
      "EUR",
      { today: "2026-11-12" },
    );
    expect(total.items.map((i) => i.kind === "converted" && i.value.toDecimalString())).toEqual(["5", "4"]);
    expect(await snapshot()).toEqual(before);
  });

  it("INV-02@accounts FR 8: rates are updated once a day", async () => {
    expect(await refresh(recorded())).toBe("updated");
    expect(armed.at(-1)).toBe(REFRESH_INTERVAL_MS);
    expect(REFRESH_INTERVAL_MS).toBe(24 * 60 * 60 * 1000);
  });
});

describe("ACC-06@accounts: missing and replaced currencies (real PostgreSQL)", () => {
  it("ACC-06@accounts FR 5: without a rate of the date the last known one is used, marked as the nearest available", async () => {
    await seedNbu("2026-11-02", "EUR", "40");
    const shown = await reporting().toReporting({ amount: Money.of("80.00", "UAH"), date: "2026-11-05" });
    expect(shown.kind === "converted" && shown.conversion).toMatchObject({
      approximate: true,
      rateDate: "2026-11-02",
    });
  });

  it("ACC-06@accounts EC1: the nearest rate gives way to the date's own rate once it arrives", async () => {
    await seedNbu("2026-11-02", "EUR", "40");
    const amount = { amount: Money.of("200.00", "UAH"), date: "2026-11-05" };
    const early = await reporting().toReporting(amount);
    expect(
      early.kind === "converted" && [early.value.toDecimalString(), early.conversion.approximate],
    ).toEqual(["5", true]);
    await seedNbu("2026-11-05", "EUR", "50");
    const later = await reporting().toReporting(amount);
    expect(
      later.kind === "converted" && [later.value.toDecimalString(), later.conversion.approximate],
    ).toEqual(["4", false]);
  });

  it("ACC-06@accounts FR 6, AC6: a BGN balance after 2026-01-01 is at the fixed 1.95583 of the directory, not the market rate", async () => {
    await seedNbu("2026-11-12", "BGN", "20");
    await seedNbu("2026-11-12", "EUR", "45");
    const shown = await reporting().toReporting({ amount: Money.of("195.583", "BGN"), date: null }, "EUR", {
      today: "2026-11-12",
    });
    expect(shown.kind === "converted" && shown.conversion).toMatchObject({
      approximate: false,
      source: "EU",
    });
    expect(shown.kind === "converted" && shown.value.toDisplayDecimal().toFixed(2)).toBe("100.00");
    expect(shown).toMatchObject({ rateStale: false });
  });

  it("ACC-06@accounts FR 6, AC7: a HRK balance after 2023-01-01 is at the fixed 7.53450, with no market history at all", async () => {
    const shown = await reporting().toReporting({ amount: Money.of("753.45", "HRK"), date: null }, "EUR", {
      today: "2026-11-12",
    });
    expect(shown.kind === "converted" && shown.conversion.source).toBe("EU");
    expect(shown.kind === "converted" && shown.value.toDisplayDecimal().toFixed(2)).toBe("100.00");
  });
});
