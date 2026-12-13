import { describe, expect, it } from "vitest";
import { applyImportCategories, type ImportCategoryDeps } from "./import-categories.ts";
import type { CategorizationTx } from "./transaction-categories.ts";

const H = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

const deps = (category: unknown): ImportCategoryDeps =>
  ({
    inputs: {
      inputs: async () =>
        new Map([[T, { eligible: true, imported: true, accountId: "a", counterparty: null }]]),
    },
    categories: { category: async () => category },
    merchants: {},
    accounts: {},
  }) as unknown as ImportCategoryDeps;
const txWith = (current: unknown): CategorizationTx =>
  ({ lock: async () => current }) as unknown as CategorizationTx;
const audit = { enqueueAudit: async () => undefined };

describe("BUD-01@main-flows AC1 (G6 part 2): the job of a row with a category from the file", () => {
  it("BUD-01@main-flows AC1: a category of the file that is gone or archived gives nothing, and with the flag off nothing else is tried", async () => {
    const out = await applyImportCategories(
      txWith({ categoryId: null, source: "none", version: 0 }),
      audit,
      deps(null),
      H,
      T,
      { categoryId: C, only: true },
    );
    expect(out).toBe("none");
  });

  it("BUD-01@main-flows AC1: without a category from the file a rule's category stays; a manual and a file category are never replaced", async () => {
    for (const source of ["rule", "manual", "file"]) {
      const out = await applyImportCategories(
        txWith({ categoryId: C, source, version: 1 }),
        audit,
        deps(null),
        H,
        T,
      );
      expect(out, source).toBe("none");
    }
    const manual = await applyImportCategories(
      txWith({ categoryId: C, source: "manual", version: 1 }),
      audit,
      deps(null),
      H,
      T,
      { categoryId: C, only: false },
    );
    expect(manual).toBe("none");
  });
});
