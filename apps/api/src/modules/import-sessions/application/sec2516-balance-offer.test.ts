import { expect, it } from "vitest";
import { checksWithout } from "../adapters/http/routes.ts";
import { suggestedBalanceOf } from "./account-currency.ts";
import type { FileReview } from "./review.ts";

/** Security review of #2516 (#2492): the mark stops the offer and stays inside. Synthetic only. */
const reviewOf = (mark: object) =>
  ({
    batchFileId: "00000000-0000-4000-8000-0000000000d1",
    accountId: null,
    accountCurrency: "EUR",
    checks: {
      currency: "EUR",
      bounds: {
        start: "2026-10-01",
        end: "2026-10-02",
        opening: "0.00",
        closing: "15.00",
        currency: "EUR",
        ...mark,
      },
    },
  }) as unknown as FileReview;

it("IMP-17@poc FR 3: a balance of unknown meaning is not offered, and the mark is not in the answer", () => {
  const marked = reviewOf({ balanceUnclear: true });
  expect(suggestedBalanceOf(reviewOf({}), [])).toMatchObject({ amount: "15.00" });
  expect(suggestedBalanceOf(marked, [])).toBeNull();
  expect((checksWithout(marked.checks) as { bounds: object }).bounds).not.toHaveProperty("balanceUnclear");
});
