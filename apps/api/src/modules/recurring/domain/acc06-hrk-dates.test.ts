import { describe, expect, it } from "vitest";
import { checkPayment, type PaymentInput } from "./index.ts";

/**
 * ACC-06@accounts AC6, owner decision 2026-12-05 (decision «1а» extended to regular payments): a payment in HRK is
 * accepted only when both the day it is set (the space's today) and its anchor date are before 2023-01-01. Synthetic.
 */
const hrk: PaymentInput = {
  name: "Синтетична оренда",
  amount: { amount: "4900.00", currency: "HRK" },
  frequency: "month",
  anchorDate: "2022-12-31",
  type: "expense",
};
const refused = { kind: "invalid", issues: [{ field: "amount", issue: "invalid" }] };

describe("ACC-06@accounts AC6 (owner decision 2026-12-05): HRK regular payments", () => {
  it("ACC-06@accounts AC6: a HRK regular payment set on 2022-12-31 and anchored on 2022-12-31 is accepted; set on 2023-01-01 or later its amount is invalid", () => {
    expect(checkPayment(hrk, "2022-12-31").kind).toBe("ok");
    for (const today of ["2023-01-01", "2026-11-16"]) expect(checkPayment(hrk, today)).toEqual(refused);
  });

  it("ACC-06@accounts AC6: a HRK regular payment set on 2022-12-31 but anchored on 2023-01-01 is refused; EUR on any day is accepted", () => {
    expect(checkPayment({ ...hrk, anchorDate: "2023-01-01" }, "2022-12-31")).toEqual(refused);
    const eur = { ...hrk, amount: { amount: "650.00", currency: "EUR" } };
    expect(checkPayment({ ...eur, anchorDate: "2023-01-01" }, "2026-11-16").kind).toBe("ok");
  });
});
