import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { databaseFxRateStore } from "./adapters/index.ts";

/** Security review of PR #2671: a past longer than one INSERT portion (5000 rows) is stored whole. */
let db: RealModulesDatabase;
beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => {
  await db.close();
});

describe("sec#2671: a loaded past is written in portions (real PostgreSQL)", () => {
  it("VAL-05@accounts FR 1 (sec#2671): no row is lost between portions", async () => {
    const start = Date.parse("2000-01-01");
    const rates = Array.from({ length: 10_001 }, (_, i) => ({
      currency: "USD",
      rate: new Decimal(i + 1),
      date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
      source: "NBU",
    }));
    await databaseFxRateStore(db.databases.for("fx-rates")).saveUpdate({
      rates,
      feed: "nbu",
      requestedDate: "2027-12-31",
      completedAt: Date.UTC(2027, 11, 31),
      keepStoredBefore: "2027-12-31",
    });
    const { rows } = await db.owner.query<{ n: number; total: string }>(
      "SELECT count(*)::int AS n, sum(rate)::numeric(20,0)::text AS total FROM fx_rates.rates",
    );
    expect(rows[0]).toEqual({ n: 10_001, total: "50015001" });
  });
});
