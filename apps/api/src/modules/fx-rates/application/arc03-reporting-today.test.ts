import { Decimal, InvalidRateError, Money, exchangeRate, type ExchangeRate } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { createFxReportingReader } from "./reporting.ts";

/**
 * ARC-03@PoC FR 7 (#1101): the reporting reader has no Kyiv clock; an amount without a date is converted at the rate of
 * the space's `today`, which the caller passes. Fake rates: one UAH → EUR rate per day. 2026-11-14T22:30Z is already
 * 2026-11-15 in Pacific/Auckland and still 2026-11-14 in America/Los_Angeles; Kyiv would be 2026-11-15 in both.
 */
const asked: { from: string; to: string; date: string }[] = [];
const reader = createFxReportingReader({
  fx: {
    async rates(requests): Promise<(ExchangeRate | null)[]> {
      return requests.map((r) => {
        asked.push({ from: r.from, to: r.to, date: r.date });
        return exchangeRate({
          base: r.from,
          quote: r.to,
          rate: new Decimal("0.025"),
          date: r.date,
          source: "NBU",
        });
      });
    },
  },
});
const amount = { amount: Money.of("400", "UAH"), date: null };

describe("ARC-03@PoC FR 7 (#1101): the reporting reader takes today from the space", () => {
  it("ARC-03@PoC FR 7 (#1101): an amount without a date is converted at the rate of the passed today, whatever the zone of the server", async () => {
    asked.length = 0;
    const auckland = await reader.total([amount], undefined, { today: "2026-11-15" });
    const losAngeles = await reader.total([amount], undefined, { today: "2026-11-14" });
    expect(asked.map((a) => a.date)).toEqual(["2026-11-15", "2026-11-14"]);
    expect(auckland.total?.toDecimalString()).toBe("10");
    expect(losAngeles.total?.toDecimalString()).toBe("10");
  });

  it("ARC-03@PoC FR 7 (#1101): toReporting uses the passed today for an amount without a date and the amount's own date for a dated one", async () => {
    asked.length = 0;
    await reader.toReporting(amount, undefined, { today: "2026-11-14" });
    await reader.toReporting({ ...amount, date: "2026-11-10" }, undefined, { today: "2026-11-14" });
    expect(asked.map((a) => a.date)).toEqual(["2026-11-14", "2026-11-10"]);
  });

  it("ARC-03@PoC FR 7 (#1101): an amount without a date and no today is refused, not dated by a server clock", async () => {
    await expect(reader.total([amount])).rejects.toBeInstanceOf(InvalidRateError);
    await expect(reader.toReporting(amount)).rejects.toBeInstanceOf(InvalidRateError);
  });

  it("ARC-03@PoC FR 7 (#1101): dated amounts need no today, and a malformed today is refused", async () => {
    const dated = await reader.total([{ amount: Money.of("400", "UAH"), date: "2026-11-10" }]);
    expect(dated.total?.toDecimalString()).toBe("10");
    await expect(reader.total([amount], undefined, { today: "16.11.2026" })).rejects.toBeInstanceOf(
      InvalidRateError,
    );
  });
});
