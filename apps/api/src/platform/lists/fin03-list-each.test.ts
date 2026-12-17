import { Decimal, Money, exchangeRate, type ExchangeRate } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { createListTotals, type DatedRates } from "./list-total.ts";

/**
 * FIN-03@accounts FR 13 (E-2, part 2): the amount of each row in the base currency — the same rate source and rule as the
 * totals row (`total`), in one rate read for the page. Rates are synthetic NBU rates (UAH per unit by date).
 */
const TODAY = "2026-11-12";

function rates(pivot: Record<string, Record<string, string>>): DatedRates & { reads: number } {
  const fake = {
    reads: 0,
    async rates(requests: readonly { from: string; to: string; date: string }[]) {
      fake.reads += 1;
      return requests.map((r): ExchangeRate | null => {
        const dates = Object.keys(pivot[r.from] ?? {})
          .filter((d) => d <= r.date)
          .sort();
        const d = dates.at(-1);
        return d === undefined
          ? null
          : exchangeRate({
              base: r.from,
              quote: r.to,
              rate: new Decimal(1).dividedBy(new Decimal(pivot[r.from]![d]!)),
              date: d,
              source: "NBU",
            });
      });
    },
    staleForToday: (rateDate: string, today: string) =>
      Date.parse(`${today}T00:00:00Z`) - Date.parse(`${rateDate}T00:00:00Z`) > 3 * 86_400_000,
    covers: (rateDate: string, date: string) => rateDate === date,
  };
  return fake;
}

const record = (currency: string, amount: string, date: string | null) => ({
  amount: Money.of(amount, currency),
  date,
});

describe("FIN-03@accounts FR 13: each row's amount in the base currency, as the totals convert", () => {
  it("FIN-03@accounts FR 13: a row in another currency is converted at its date's rate, exact (not rounded), in one rate read", async () => {
    const r = rates({ UAH: { "2026-10-01": "40" } });
    const [a, b] = await createListTotals({ rates: r }).each(
      [record("UAH", "-1000.00", "2026-10-01"), record("UAH", "-333.33", "2026-10-01")],
      "EUR",
      { today: TODAY },
    );
    expect(a?.amount?.toJSON()).toEqual({ amount: "-25", currency: "EUR" });
    // Not rounded here: 333.33 / 40 = 8.33325 (the screen rounds half to even).
    expect(b?.amount?.toJSON()).toEqual({ amount: "-8.33325", currency: "EUR" });
    expect(a).toMatchObject({ converted: true, approximate: false, unavailable: null });
    expect(a?.rate).toEqual({ source: "NBU", date: "2026-10-01" });
    expect(r.reads).toBe(1);
  });

  it("FIN-03@accounts FR 13: the sum of the rows equals the total of the same records (one source, one rule)", async () => {
    const r = rates({ UAH: { "2026-10-01": "40", "2026-10-05": "50" } });
    const totals = createListTotals({ rates: r });
    const rows = [record("UAH", "-1000", "2026-10-01"), record("UAH", "-500.50", "2026-10-05")];
    const each = await totals.each(rows, "EUR", { today: TODAY });
    const total = await totals.total(
      rows.map((x) => ({ currency: "UAH", date: x.date, sum: x.amount, count: 1 })),
      "EUR",
      { today: TODAY },
    );
    const sum = each.reduce((s, c) => s.plus(c.amount!), Money.zero("EUR"));
    expect(sum.equals(total.total!)).toBe(true);
  });

  it("FIN-03@accounts FR 13: a row in the base currency is as it is, not converted", async () => {
    const r = rates({});
    const [c] = await createListTotals({ rates: r }).each([record("EUR", "-12.34", "2026-10-01")], "EUR", {
      today: TODAY,
    });
    expect(c).toMatchObject({ converted: false, approximate: false, rate: null, unavailable: null });
    expect(c?.amount?.toJSON()).toEqual({ amount: "-12.34", currency: "EUR" });
    expect(r.reads).toBe(0);
  });

  it("FIN-03@accounts FR 13: no rate on or before the date gives no amount and the reason «no-rate», never 0 and never a later rate", async () => {
    const r = rates({ UAH: { "2026-11-01": "40" } });
    const [c] = await createListTotals({ rates: r }).each([record("UAH", "-1000", "2026-10-01")], "EUR", {
      today: TODAY,
    });
    expect(c).toEqual({
      amount: null,
      converted: true,
      approximate: false,
      rate: null,
      unavailable: "no-rate",
    });
  });

  it("FIN-03@accounts FR 13: a date without its own rate takes the nearest earlier one and is «approximate»", async () => {
    const r = rates({ UAH: { "2026-10-01": "40" } });
    const [c] = await createListTotals({ rates: r }).each([record("UAH", "-1000", "2026-10-03")], "EUR", {
      today: TODAY,
    });
    expect(c?.amount?.toJSON()).toEqual({ amount: "-25", currency: "EUR" });
    expect(c).toMatchObject({ approximate: true, rate: { date: "2026-10-01" } });
  });

  it("FIN-03@accounts FR 13: a rate read that fails rejects the call, it is not shown as «no-rate»", async () => {
    const failing: DatedRates = {
      rates: () => Promise.reject(new Error("rates down")),
      staleForToday: () => false,
      covers: () => true,
    };
    await expect(
      createListTotals({ rates: failing }).each([record("UAH", "-1", "2026-10-01")], "EUR", { today: TODAY }),
    ).rejects.toThrow("rates down");
  });
});
