import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createFxRates } from "./index.ts";

// Security confirmation of PR #1119: the one-query batch read equals the one-pair reads on random data.
let db: RealModulesDatabase;
const t = Date.UTC(2026, 10, 25, 14, 0);
const reader = () => createFxRates({ db: db.databases.for("fx-rates"), now: () => t });
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}`;

beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => {
  await db.close();
});

describe("VAL-05@accounts FR 3 (sec#1119): the one-query batch read equals the one-pair reads", () => {
  for (let round = 0; round < 6; round++) {
    it(`round ${round}: batch == single`, async () => {
      await db.owner.query(
        "TRUNCATE fx_rates.rates, fx_rates.eur_rates, fx_rates.updates, fx_rates.stale_alerts",
      );
      for (let d = 1; d <= 20; d++) {
        for (const c of ["USD", "PLN", "GBP", "XAU", "EUR", "CHF"]) {
          if (rnd() < 0.5)
            await db.owner.query(
              `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'NBU', now())`,
              [day(d), c, (1 + Math.floor(rnd() * 5000) / 100).toString()],
            );
        }
        for (const c of ["USD", "PLN", "GBP", "CHF"]) {
          if (rnd() < 0.4)
            await db.owner.query(
              `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, 'ECB', now())`,
              [day(d), c, (0.5 + Math.floor(rnd() * 500) / 100).toString()],
            );
        }
      }
      const cur = ["UAH", "EUR", "USD", "PLN", "GBP", "XAU", "CHF"];
      const reqs: { from: string; to: string; date: string }[] = [];
      while (reqs.length < 60) {
        const from = cur[Math.floor(rnd() * cur.length)]!;
        const to = cur[Math.floor(rnd() * cur.length)]!;
        if (from !== to) reqs.push({ from, to, date: day(1 + Math.floor(rnd() * 24)) });
      }
      const batch = await reader().rates(reqs);
      const singles = [];
      for (const r of reqs) {
        try {
          const one = (await reader().rate(r.from, r.to, r.date)).rate;
          singles.push([one.rate.toFixed(), one.source, one.date]);
        } catch {
          singles.push(null);
        }
      }
      const shaped = batch.map((b) => (b ? [b.rate.toFixed(), b.source, b.date] : null));
      expect(shaped).toEqual(singles);
      expect(shaped.filter((s) => s && s[1] === "ECB").length).toBeGreaterThan(0);
      expect(shaped.filter((s) => s && s[1] === "NBU").length).toBeGreaterThan(0);
    });
  }
});
