import { Decimal, Money, convert } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { FIXED_CONVERSION_SOURCE, fixedConversionRate, kyivDate, quotedOn, rateCoversDate } from "./index.ts";

/**
 * ACC-06@accounts, pure rules: a HRK balance after 2023-01-01 is EUR at the fixed rate 7.53450 kuna = 1 euro. Money
 * is Decimal; display rounding is half to even to the currency's minor units (NFR-06 FR 2), and nothing is rounded
 * before display.
 */
describe("ACC-06@accounts: the kuna", () => {
  it("ACC-06@accounts AC6: from 2023-01-01 HRK converts to EUR at the fixed rate 7.53450, source «EU», no «приблизно»", () => {
    const rate = fixedConversionRate("HRK", "EUR", "2024-06-15");
    expect(rate).not.toBeNull();
    expect([rate!.base, rate!.quote, rate!.source, rate!.date]).toEqual([
      "HRK",
      "EUR",
      FIXED_CONVERSION_SOURCE,
      "2024-06-15",
    ]);
    expect(rate!.rate.toFixed()).toBe(
      new Decimal("1").dividedBy("7.5345").toDecimalPlaces(18, Decimal.ROUND_HALF_EVEN).toFixed(),
    );
    const c = convert(Money.of("753.45", "HRK"), rate!, "2024-06-15");
    expect([c.to.currency, c.to.toDisplayDecimal().toFixed(2)]).toEqual(["EUR", "100.00"]);
    expect(rateCoversDate(rate!.date, "2024-06-15")).toBe(true);
    // EUR → HRK is the published rate exactly.
    expect(fixedConversionRate("EUR", "HRK", "2023-01-01")!.rate.toFixed()).toBe("7.5345");
  });

  it("ACC-06@accounts AC6: the date boundary — 2022-12-31 has no fixed rate, 2023-01-01 has; the date is the space's (Kyiv) day", () => {
    expect(fixedConversionRate("HRK", "EUR", "2022-12-31")).toBeNull();
    expect(fixedConversionRate("HRK", "EUR", "2023-01-01")).not.toBeNull();
    // 22:30 UTC on 2022-12-31 is already 2023-01-01 in Kyiv (UTC+2); 21:30 UTC is still 2022-12-31.
    expect(kyivDate(Date.UTC(2022, 11, 31, 21, 30))).toBe("2022-12-31");
    expect(kyivDate(Date.UTC(2022, 11, 31, 22, 30))).toBe("2023-01-01");
    expect(fixedConversionRate("HRK", "EUR", kyivDate(Date.UTC(2022, 11, 31, 21, 30)))).toBeNull();
    expect(fixedConversionRate("HRK", "EUR", kyivDate(Date.UTC(2022, 11, 31, 22, 30)))).not.toBeNull();
  });

  it("ACC-06@accounts AC6: rounding is only at display, half to even — 10.00 EUR = 75.345 HRK shows 75.34, 30.00 EUR = 226.035 HRK shows 226.04", () => {
    const rate = fixedConversionRate("EUR", "HRK", "2023-01-01")!;
    const ten = convert(Money.of("10.00", "EUR"), rate, "2023-01-01").to;
    expect(ten.toDecimalString()).toBe("75.345"); // nothing rounded in the calculation
    expect(ten.toDisplayDecimal().toFixed(2)).toBe("75.34"); // an exact half: the even neighbour
    const thirty = convert(Money.of("30.00", "EUR"), rate, "2023-01-01").to;
    expect(thirty.toDecimalString()).toBe("226.035");
    expect(thirty.toDisplayDecimal().toFixed(2)).toBe("226.04");
  });

  it("ACC-06@accounts AC6: the kuna is a unit the kernel knows (an old balance stays readable), a pair outside the directory has nothing", () => {
    expect(Money.of("1.00", "HRK").currency).toBe("HRK");
    expect(fixedConversionRate("HRK", "USD", "2024-01-01")).toBeNull();
    expect(fixedConversionRate("USD", "HRK", "2024-01-01")).toBeNull();
  });
});

describe("ACC-06@accounts AC6 (owner decision 2026-12-04, «1а»): HRK market rates only before 2023-01-01", () => {
  it("ACC-06@accounts AC6: a pair with HRK has a market rate on 2022-12-31; on 2023-01-01 and later it has none, other pairs keep theirs", () => {
    expect(quotedOn("HRK", "UAH", "2022-12-31")).toBe(true);
    expect(quotedOn("USD", "HRK", "2022-12-31")).toBe(true);
    expect(quotedOn("HRK", "UAH", "2023-01-01")).toBe(false);
    expect(quotedOn("USD", "HRK", "2026-11-12")).toBe(false);
    expect(quotedOn("USD", "UAH", "2026-11-12")).toBe(true);
    expect(quotedOn("BGN", "UAH", "2026-11-12")).toBe(true);
  });
});
