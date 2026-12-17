import { Money, exchangeRate } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { createListTotals, type DatedRates } from "./list-total.ts";

const NOW = Date.UTC(2026, 10, 12, 10, 0);
const rates: DatedRates = {
  async rates(requests) {
    return requests.map((r) =>
      exchangeRate({
        base: r.from,
        quote: r.to,
        rate: "2",
        date: r.date,
        source: r.from === "UAH" ? "NBU" : "ECB",
      }),
    );
  },
  covers: () => true,
  staleForToday: () => false,
};

describe("DAT-01@accounts FR 13 (security review): rateSources is sorted whatever the group order", () => {
  it("DAT-01@accounts FR 13: a first group at the NBU's rate and a second at the ECB's give [ECB, NBU]", async () => {
    const g = (currency: string) => ({
      currency,
      date: "2026-11-03",
      sum: Money.of("-10", currency),
      count: 1,
    });
    const result = await createListTotals({ rates, now: () => NOW }).total([g("UAH"), g("USD")], "EUR", {
      today: "2026-11-12",
    });
    expect(result.rateSources).toEqual(["ECB", "NBU"]);
  });
});
