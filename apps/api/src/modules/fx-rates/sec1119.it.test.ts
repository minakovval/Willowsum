import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createFxRates } from "./index.ts";

/** Security review of PR #1119 on a real PostgreSQL: a pair with the hryvnia is always the NBU's (FR 3). */
let db: RealModulesDatabase;
const t = Date.UTC(2026, 10, 12, 14, 0);
const reader = () => createFxRates({ db: db.databases.for("fx-rates"), now: () => t });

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
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at) VALUES ('2026-11-12', 'EUR', 45, 'NBU', now())`,
  );
  // A hryvnia row in the ECB table (the ECB does not publish one; a changed file might): it must never serve.
  await db.owner.query(
    `INSERT INTO fx_rates.eur_rates (rate_date, currency, rate, source, fetched_at) VALUES ('2026-11-12', 'UAH', 50, 'ECB', now())`,
  );
});

describe("sec#1119: the hryvnia is the NBU's", () => {
  it("VAL-05@accounts FR 3: EUR → UAH reads the NBU even when the ECB table has a hryvnia row — one pair and many", async () => {
    const one = await reader().rate("EUR", "UAH", "2026-11-12");
    expect([one.rate.rate.toFixed(), one.rate.source]).toEqual(["45", "NBU"]);
    const many = await reader().rates([
      { from: "EUR", to: "UAH", date: "2026-11-12" },
      { from: "UAH", to: "EUR", date: "2026-11-12" },
    ]);
    expect(many.map((r) => r && [r.rate.toFixed(), r.source])).toEqual([
      ["45", "NBU"],
      ["0.022222222222222222", "NBU"],
    ]);
  });
});
