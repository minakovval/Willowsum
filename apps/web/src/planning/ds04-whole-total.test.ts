import { Money, sumMoney } from "@willowsum/domain-kernel";
import { formatMoneyWhole } from "@willowsum/i18n";
import { describe, expect, it } from "vitest";
import { plain } from "../auth/testing.tsx";

describe("DS-04@PoC FR 2: the total of the whole-unit views comes from the exact values", () => {
  it("three parts of 33.33, 33.33 and 33.34 show «33 €» each, the product sum shows «100 €» (not 99 from the rounded parts)", () => {
    const parts = ["33.33", "33.33", "33.34"];
    const total = sumMoney(
      parts.map((p) => Money.of(p, "EUR")),
      "EUR",
    );
    expect(parts.map((p) => plain(formatMoneyWhole("uk", p, "EUR")))).toEqual(["33 €", "33 €", "33 €"]);
    expect(plain(formatMoneyWhole("uk", total.toDecimalString(), "EUR"))).toBe("100 €");
  });
});
