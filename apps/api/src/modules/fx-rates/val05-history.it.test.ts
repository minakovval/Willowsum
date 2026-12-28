import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingFetch } from "../../platform/adapters/testing.ts";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { combinedRateFeed, databaseFxRateStore, ecbRateFeed, nbuRateFeed } from "./adapters/index.ts";
import { createFxRates, startFxRatesRefresh, type FxClock } from "./index.ts";

/** Past rates on a real PostgreSQL (VAL-05@accounts, NFR-04@accounts); the sources answer synthetically. */
const DAY = 24 * 60 * 60 * 1000;
const TODAY = "2026-11-12";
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
// The adapters' own time runs on a minute at every look, so the source queue (5 requests a minute) never waits.
let ticks = Date.UTC(2026, 10, 12, 14, 0);
const adapterClock: FxClock = { ...clock, now: () => (ticks += 61_000) };

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysOf = (from: string, to: string) => {
  const out: string[] = [];
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += DAY) out.push(iso(ms));
  return out;
};
const dmy = (d: string) => d.split("-").reverse().join(".");
const param = (url: URL, name: string) =>
  url.searchParams.get(name)!.replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");

/** The NBU: every calendar day; the ECB: working days of its whole history file. */
function sources(url: URL): Response {
  if (url.pathname.endsWith("eurofxref-hist.xml")) {
    const days = daysOf("2014-01-01", "2026-11-11")
      .filter((d) => new Date(d).getUTCDay() % 6 !== 0)
      .reverse();
    return new Response(
      days.map((d) => `<Cube time="${d}"><Cube currency="USD" rate="1.1"/></Cube>`).join(""),
    );
  }
  if (url.pathname.endsWith("eurofxref-daily.xml"))
    return new Response('<Cube time="2026-11-11"><Cube currency="USD" rate="1.2"/></Cube>');
  const range = url.pathname.endsWith("exchange_site");
  const days = range ? daysOf(param(url, "start"), param(url, "end")) : [param(url, "date")];
  return new Response(
    JSON.stringify(
      days.flatMap((d) =>
        ["USD", "EUR"].map((cc) => ({
          cc,
          exchangedate: dmy(d),
          rate: cc === "USD" ? 40 : 45,
          units: 1,
          rate_per_unit: cc === "USD" ? 40 : 45,
        })),
      ),
    ),
  );
}

async function refresh(broken: (url: URL) => Response | null = () => null) {
  const recorder = recordingFetch((r) => broken(new URL(r.url)) ?? sources(new URL(r.url)));
  const options = { fetch: recorder.fetch, clock: adapterClock, random: () => 0, history: true };
  const loop = startFxRatesRefresh({
    db: db.databases.for("fx-rates"),
    mode: "test",
    feed: combinedRateFeed([nbuRateFeed(options), ecbRateFeed(options)]),
    clock,
    report: () => undefined,
  });
  const outcome = await loop.attempt();
  await loop.stop();
  return { outcome, urls: recorder.requests.map((r) => new URL(r.url)) };
}

const one = async (sql: string) => (await db.owner.query<Record<string, unknown>>(sql)).rows[0]!;
async function seed(table: "rates" | "eur_rates", rows: [string, string, string, string?][]) {
  for (const [d, c, r, s] of rows)
    await db.owner.query(
      `INSERT INTO fx_rates.${table} (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, $4, now())`,
      [d, c, r, s ?? (table === "rates" ? "NBU" : "ECB")],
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

describe("VAL-05@accounts: the past 12 years come with the daily update (real PostgreSQL)", () => {
  it("VAL-05@accounts AC7: the first update loads 12 years with 4 NBU requests and 1 ECB, keeps stored past rates and replaces today's", async () => {
    await seed("rates", [
      ["2026-11-01", "USD", "39"],
      [TODAY, "USD", "38"],
    ]);
    const { outcome, urls } = await refresh();
    expect(outcome).toBe("updated");
    expect(
      urls.filter((u) => u.host === "bank.gov.ua").map((u) => [param(u, "start"), param(u, "end")]),
    ).toEqual([
      ["2023-11-13", TODAY],
      ["2020-11-13", "2023-11-12"],
      ["2017-11-13", "2020-11-12"],
      ["2014-11-13", "2017-11-12"],
    ]);
    expect(urls.filter((u) => u.host !== "bank.gov.ua").map((u) => u.pathname.split("/").at(-1))).toEqual([
      "eurofxref-hist.xml",
    ]);
    expect(
      await one(
        "SELECT count(*)::int AS n, to_char(min(rate_date), 'YYYY-MM-DD') AS first FROM fx_rates.rates",
      ),
    ).toEqual({ n: daysOf("2014-11-13", TODAY).length * 2, first: "2014-11-13" });
    expect(
      await one("SELECT to_char(min(rate_date), 'YYYY-MM-DD') AS first FROM fx_rates.eur_rates"),
    ).toEqual({
      first: "2014-11-13",
    });
    expect(
      (
        await db.owner.query(
          `SELECT to_char(rate_date, 'YYYY-MM-DD') AS d, rate::float8 AS r FROM fx_rates.rates
           WHERE currency = 'USD' AND rate_date IN ('2026-11-01', '${TODAY}') ORDER BY 1`,
        )
      ).rows,
    ).toEqual([
      { d: "2026-11-01", r: 39 },
      { d: TODAY, r: 40 },
    ]);
    // One row for the update; it counts currencies (NBU: USD, EUR; ECB: USD), not the loaded rows.
    expect(await one("SELECT count(*)::int AS n, max(currencies) AS c FROM fx_rates.updates")).toEqual({
      n: 1,
      c: 3,
    });
    // An operation of two years ago now has its rate.
    const old = await createFxRates({ db: db.databases.for("fx-rates"), now: () => t }).rate(
      "USD",
      "UAH",
      "2024-11-15",
    );
    expect([old.rate.rate.toFixed(), old.rate.date]).toEqual(["40", "2024-11-15"]);
  });

  it("VAL-05@accounts FR 1: the scheduler's own live feed asks for the past", async () => {
    // Stored from 2017 on: one older part is left, so the source queue's real minute is never waited for.
    await seed("rates", [["2017-11-01", "USD", "30"]]);
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      asked.push(new URL(request.url).pathname.split("/").at(-1)!);
      return sources(new URL(request.url));
    });
    try {
      const loop = startFxRatesRefresh({
        db: db.databases.for("fx-rates"),
        mode: "live",
        clock,
        report: () => undefined,
      });
      await expect(loop.attempt()).resolves.toBe("updated");
      await loop.stop();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(asked.sort()).toEqual(["eurofxref-hist.xml", "exchange_site", "exchange_site"]);
  });

  it("VAL-05@accounts FR 2: then only today is asked, and after missed days the range starts at the first of them", async () => {
    await refresh();
    t += DAY;
    const next = await refresh();
    expect(next.urls.map((u) => u.pathname.split("/").at(-1)).sort()).toEqual([
      "eurofxref-daily.xml",
      "exchange",
    ]);
    t += 4 * DAY;
    const after = await refresh();
    const nbu = after.urls.find((u) => u.host === "bank.gov.ua")!;
    expect([param(nbu, "start"), param(nbu, "end")]).toEqual(["2026-11-14", "2026-11-17"]);
    expect(await one("SELECT count(DISTINCT rate_date)::int AS n FROM fx_rates.rates")).toEqual({
      n: daysOf("2014-11-13", "2026-11-17").length,
    });
  });

  it("VAL-05@accounts AC8: the past left by a failed part is loaded by the next day's update, the loaded parts are not asked again", async () => {
    let parts = 0;
    const failed = await refresh((url) =>
      url.pathname.endsWith("exchange_site") && ++parts === 3 ? new Response("", { status: 503 }) : null,
    );
    expect(failed.outcome).toBe("updated");
    expect(failed.urls.filter((u) => u.host === "bank.gov.ua")).toHaveLength(3);
    t += DAY;
    const next = await refresh();
    expect(
      next.urls
        .filter((u) => u.pathname.endsWith("exchange_site"))
        .map((u) => [param(u, "start"), param(u, "end")]),
    ).toEqual([
      ["2017-11-13", "2020-11-12"],
      ["2014-11-14", "2017-11-12"],
    ]);
  });

  it("VAL-05@accounts FR 1: an older part never changes a stored rate and records no update", async () => {
    await seed("rates", [["2016-03-01", "USD", "8"]]);
    const store = databaseFxRateStore(db.databases.for("fx-rates"));
    const part = ["2016-03-01", "2016-03-02"].map((date) => ({
      currency: "USD",
      rate: new Decimal("9"),
      date,
      source: "NBU",
    }));
    await store.savePast!(part);
    expect(
      (await db.owner.query("SELECT rate::float8 AS r FROM fx_rates.rates ORDER BY rate_date")).rows,
    ).toEqual([{ r: 8 }, { r: 9 }]);
    expect(await store.lastSuccessAt()).toBeNull();
  });

  // The next update goes on from the oldest stored day, so half a part (its oldest rows are written first) would
  // hide its missing days for good.
  it("VAL-05@accounts FR 2: a part refused in its second portion leaves none of its rows", async () => {
    const start = Date.parse("2005-01-01");
    // 5001 rows: the last one, alone in the second portion, breaks CHECK (rate > 0).
    const part = Array.from({ length: 5001 }, (_, i) => ({
      currency: "USD",
      rate: new Decimal(i === 5000 ? "0" : "8"),
      date: iso(start + i * DAY),
      source: "NBU",
    }));
    await expect(databaseFxRateStore(db.databases.for("fx-rates")).savePast!(part)).rejects.toThrow();
    expect(await one("SELECT count(*)::int AS n FROM fx_rates.rates")).toEqual({ n: 0 });
  });

  it("VAL-05@accounts FR 1: days without a rate older than 3 years ask for nothing", async () => {
    await refresh();
    await db.owner.query("DELETE FROM fx_rates.rates WHERE rate_date BETWEEN '2018-01-01' AND '2018-02-01'");
    t += DAY;
    const next = await refresh();
    expect(next.urls.map((u) => u.pathname.split("/").at(-1)).sort()).toEqual([
      "eurofxref-daily.xml",
      "exchange",
    ]);
  });

  it("VAL-05@accounts FR 1: the first step of a full 12 years (57k NBU and 90k ECB rows) is written in one transaction", async () => {
    const codes = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `A${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + ((i / 26) | 0))}`,
      );
    const rows = (source: string, days: number, currencies: number) => {
      const start = Date.parse("2000-01-01");
      return Array.from({ length: days }, (_, d) => iso(start + d * DAY)).flatMap((date) =>
        codes(currencies).map((currency) => ({
          currency,
          rate: new Decimal("41.123456"),
          date,
          source,
          ...(source === "ECB" ? { base: "EUR" as const } : {}),
        })),
      );
    };
    const all = [...rows("NBU", 1100, 52), ...rows("ECB", 3000, 30)];
    await databaseFxRateStore(db.databases.for("fx-rates")).saveUpdate({
      rates: all,
      feed: "nbu",
      requestedDate: TODAY,
      completedAt: t,
      keepStoredBefore: TODAY,
    });
    expect(await one("SELECT count(*)::int AS n FROM fx_rates.rates")).toEqual({ n: 57_200 });
    expect(await one("SELECT count(*)::int AS n FROM fx_rates.eur_rates")).toEqual({ n: 90_000 });
  }, 60_000);

  it("VAL-05@accounts FR 2: the stored history: the first day of each source and the first missed one since the edge", async () => {
    const store = databaseFxRateStore(db.databases.for("fx-rates"));
    const state = () => store.storedHistory!("2026-11-01", "2026-11-10");
    expect(await state()).toEqual({ nbuFirst: null, ecbFirst: null, nbuMissingFrom: null });
    // Synthetic rates are not the NBU's history.
    await seed("rates", [["2020-01-01", "USD", "1", "synthetic"]]);
    await seed("rates", [["2026-10-01", "USD", "1"]]);
    await seed("eur_rates", [["2026-10-02", "USD", "1"]]);
    expect(await state()).toEqual({
      nbuFirst: "2026-10-01",
      ecbFirst: "2026-10-02",
      nbuMissingFrom: "2026-11-01",
    });
    await seed(
      "rates",
      daysOf("2026-11-01", "2026-11-09")
        .filter((d) => d !== "2026-11-05")
        .map((d) => [d, "USD", "1", "NBU"]),
    );
    await db.owner.query("DELETE FROM fx_rates.rates WHERE rate_date = '2026-10-01'");
    expect((await state()).nbuMissingFrom).toBe("2026-11-05");
    await seed("rates", [["2026-11-05", "USD", "1"]]);
    expect((await state()).nbuMissingFrom).toBeNull();
  });
});

describe("NFR-04@accounts: many rates in one query (real PostgreSQL)", () => {
  it("NFR-04@accounts: the batched query gives for every request what the single one gives", async () => {
    await seed("rates", [
      ["2026-01-02", "USD", "41"],
      ["2026-01-02", "EUR", "45"],
      ["2026-01-03", "USD", "42"],
      ["2026-01-05", "EUR", "46"],
      ["2026-01-09", "USD", "43", "NBU"],
      ["2026-01-09", "EUR", "47", "other"],
      ["2026-01-12", "USD", "44"],
      ["2026-01-12", "EUR", "48"],
      ["2026-01-12", "PLN", "11"],
    ]);
    await seed("eur_rates", [
      ["2026-01-02", "USD", "1.1"],
      ["2026-01-07", "PLN", "4.2"],
      ["2026-01-08", "USD", "1.2"],
      ["2026-01-08", "PLN", "4.3"],
    ]);
    const store = databaseFxRateStore(db.databases.for("fx-rates"));
    const pairs = [["USD"], ["EUR"], ["USD", "EUR"], ["EUR", "PLN"], ["USD", "PLN"], ["CHF"]];
    const requests = (["UAH", "EUR"] as const).flatMap((base) =>
      pairs.flatMap((currencies) =>
        daysOf("2026-01-01", "2026-01-14").map((date) => ({ currencies, date, base })),
      ),
    );
    // Repeated requests get the same answer each.
    const asked = [...requests, ...requests.slice(20, 60).reverse()];
    const batched = await store.ratesOnOrBeforeEach(asked);
    const plain = (r: Awaited<ReturnType<typeof store.ratesOnOrBefore>>) =>
      r && { date: r.date, source: r.source, rates: [...r.rates].map(([c, v]) => [c, v.toFixed()]).sort() };
    const single = [];
    for (const q of asked) single.push(await store.ratesOnOrBefore(q.currencies, q.date, q.base));
    expect(batched.map(plain)).toEqual(single.map(plain));
    expect(batched[0]).toBeNull();
    expect(batched.some((r) => r !== null)).toBe(true);
    expect(
      new Decimal("43").equals(batched[asked.findIndex((q) => q.date === "2026-01-10")]!.rates.get("USD")!),
    ).toBe(true);
  });
});
