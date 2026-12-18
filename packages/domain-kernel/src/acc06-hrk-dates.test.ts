import { describe, expect, it } from "vitest";
import { currencyAcceptedBefore, isCurrencyAcceptedOn, Money } from "./index.ts";

/** ACC-06@accounts AC6, owner decision 2026-12-04 («1а»): HRK amounts and rates only for dates before 2023-01-01. */
describe("ACC-06@accounts AC6 (owner decision 2026-12-04, «1а»): the kuna's dates", () => {
  it("ACC-06@accounts AC6: HRK on 2022-12-31 is accepted; on 2023-01-01 and later it is not", () => {
    expect(currencyAcceptedBefore("HRK")).toBe("2023-01-01");
    expect(isCurrencyAcceptedOn("HRK", "2022-12-31")).toBe(true);
    expect(isCurrencyAcceptedOn("HRK", "2023-01-01")).toBe(false);
    expect(isCurrencyAcceptedOn("HRK", "2026-11-16")).toBe(false);
  });

  it("ACC-06@accounts AC6: other codes keep every date; an unknown code none; an old HRK balance stays readable", () => {
    expect(currencyAcceptedBefore("EUR")).toBeNull();
    expect(currencyAcceptedBefore("BGN")).toBeNull();
    expect(currencyAcceptedBefore("constructor")).toBeNull();
    expect(isCurrencyAcceptedOn("EUR", "2023-01-01")).toBe(true);
    expect(isCurrencyAcceptedOn("SLL", "2022-12-31")).toBe(false);
    expect(Money.of("1.00", "HRK").currency).toBe("HRK");
  });
});
