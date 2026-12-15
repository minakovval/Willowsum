import { describe, expect, it } from "vitest";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { PlanTooLargeError, type SheetPlanDeps } from "../../application/index.ts";
import { bankMergePlanRoute, sheetComparisonRoute } from "./routes.ts";
import { createDuplicateMatchingServices } from "./services.ts";

/**
 * Security confirmation of PR #1681: a plan past its bound answers 422 IMPORT_PLAN_TOO_LARGE on both G5 routes, not
 * 500. The cap itself is pinned in sec1681-merge-bounds.test.ts; here the read of the account refuses, as it does past
 * PLAN_EXISTING_MAX, so no large input is needed. Synthetic data.
 */
const HOUSEHOLD = "00000000-0000-4000-8000-0000000000d1";
const ACC = "00000000-0000-4000-8000-0000000000d2";
const refusing: SheetPlanDeps = {
  importCandidates: {
    page: async () => {
      throw new PlanTooLargeError();
    },
  },
} as unknown as SheetPlanDeps;
const ctx = {
  principal: { householdId: HOUSEHOLD, scoped: false },
  services: createDuplicateMatchingServices({} as never, refusing),
} as unknown as ProtectedContext;
const money = { amount: "-10.00", currency: "UAH" };

async function problemOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return null;
}

describe("sec1681: a plan too large answers 422 on both G5 routes", () => {
  it("POST /v1/import/bank-merge-plan", async () => {
    const error = await problemOf(() =>
      bankMergePlanRoute.handler(
        {
          body: { accountId: ACC, kind: "statement", rows: [{ row: 1, date: "2026-03-01", amount: money }] },
        } as never,
        ctx,
      ),
    );
    expect(error).toBeInstanceOf(ApiProblem);
    expect((error as ApiProblem).code).toBe("IMPORT_PLAN_TOO_LARGE");
  });

  it("POST /v1/import/sheet-comparison", async () => {
    const error = await problemOf(() =>
      sheetComparisonRoute.handler(
        {
          body: {
            accountId: ACC,
            rows: [{ row: 1, date: "2026-03-01", amount: money, description: null, category: null }],
          },
        } as never,
        ctx,
      ),
    );
    expect(error).toBeInstanceOf(ApiProblem);
    expect((error as ApiProblem).code).toBe("IMPORT_PLAN_TOO_LARGE");
  });
});
