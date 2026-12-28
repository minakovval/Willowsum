import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { accountsSummary } from "./summary.ts";

/** «Гроші разом» names the average central-bank rate as such (VAL-05@accounts FR 9); invented amounts. */
const converted = (currency: string, source: string, rateDate: string) => ({
  kind: "converted" as const,
  original: Money.of("10", currency),
  value: Money.of("2", "EUR"),
  restricted: false,
  conversion: { source, rateDate, approximate: false },
});

async function rateOf(...items: ReturnType<typeof converted>[]) {
  const total = {
    total: Money.of("4", "EUR"),
    approximate: false,
    unavailableCount: 0,
    staleRateCount: 0,
    items,
  };
  const summary = await accountsSummary(
    {
      today: async () => "2026-12-28",
      reportingCurrency: "EUR",
      fx: { total: async () => total },
    } as never,
    { listAccounts: async () => [] } as never,
    "household",
  );
  return summary.moneyTogether.rate;
}

describe("VAL-05@accounts: the source of «Гроші разом»", () => {
  it("VAL-05@accounts AC17: any average central-bank rate in the total names the line, on the earliest date", async () => {
    expect(
      await rateOf(converted("UAH", "NBU", "2026-12-27"), converted("KES", "FRANKFURTER", "2026-12-28")),
    ).toEqual({ source: "FRANKFURTER", date: "2026-12-27" });
    expect(await rateOf(converted("UAH", "NBU", "2026-12-27"))).toEqual({
      source: "NBU",
      date: "2026-12-27",
    });
  });
});
