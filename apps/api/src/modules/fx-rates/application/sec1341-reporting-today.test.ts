import { Decimal, InvalidRateError, Money, exchangeRate, type ExchangeRate } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { createFxReportingReader } from "./reporting.ts";

/**
 * sec1341 (ARC-03@PoC FR 7, #1101): the reader itself refuses an amount without a date when no `today` (or a malformed
 * one) is passed — before any rate is read. A rates store that does not validate dates must never see the request:
 * otherwise a balance would silently become «Курс недоступний» instead of an error.
 */
const asked: string[] = [];
const reader = createFxReportingReader({
  fx: {
    async rates(requests): Promise<(ExchangeRate | null)[]> {
      // A lenient store: takes any date it is given, like a SQL lookup would.
      return requests.map((r) => {
        asked.push(String(r.date));
        return /^\d{4}-\d{2}-\d{2}$/.test(String(r.date))
          ? exchangeRate({
              base: r.from,
              quote: r.to,
              rate: new Decimal("0.025"),
              date: r.date,
              source: "NBU",
            })
          : null;
      });
    },
  },
});
const balance = { amount: Money.of("400", "UAH"), date: null };

describe("sec1341 ARC-03@PoC FR 7 (#1101): the reporting reader's own guard on today", () => {
  it("sec1341 ARC-03@PoC FR 7 (#1101): no today — refused before any rate is read", async () => {
    asked.length = 0;
    await expect(reader.total([balance])).rejects.toBeInstanceOf(InvalidRateError);
    await expect(reader.toReporting(balance)).rejects.toBeInstanceOf(InvalidRateError);
    expect(asked).toEqual([]);
  });

  it("sec1341 ARC-03@PoC FR 7 (#1101): a malformed today — refused before any rate is read", async () => {
    asked.length = 0;
    for (const today of ["16.11.2026", "2026-11-31", "2026-11-14T00:00:00Z", ""])
      await expect(reader.total([balance], undefined, { today })).rejects.toBeInstanceOf(InvalidRateError);
    expect(asked).toEqual([]);
  });
});
