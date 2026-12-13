import { describe, expect, it } from "vitest";
import { applyImportCategories, type ImportCategoryDeps } from "./import-categories.ts";
import type { CategorizationTx } from "./transaction-categories.ts";

const H = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333";
const RULE = "44444444-4444-4444-8444-444444444444";
const GROCERIES = "55555555-5555-4555-8555-555555555555";

const active = { kind: "expense", state: "active" } as const;

/** A row of a statement whose bank category maps to the space's «groceries»; `fileAllowed` — the file's category is usable. */
const deps = (fileAllowed: boolean): ImportCategoryDeps =>
  ({
    inputs: {
      inputs: async () =>
        new Map([
          [
            T,
            {
              eligible: true,
              imported: true,
              accountId: "a",
              counterparty: null,
              bankCategory: "Супермаркети",
            },
          ],
        ]),
    },
    categories: {
      category: async (_h: string, id: string) =>
        id === FILE ? (fileAllowed ? active : null) : id === GROCERIES || id === RULE ? active : null,
    },
    merchants: {},
    accounts: {},
    systemCategories: async () => new Map([["groceries", GROCERIES]]),
  }) as unknown as ImportCategoryDeps;

/** A transaction category store that records what is written. */
function store(current: { categoryId: string | null; source: string; version: number } | null) {
  const writes: { categoryId: string | null; source: string }[] = [];
  const tx = {
    lock: async () => current,
    insert: async (_h: string, _t: string, next: { categoryId: string | null; source: string }) => {
      writes.push({ categoryId: next.categoryId, source: next.source });
      return true;
    },
    update: async (_h: string, _t: string, next: { categoryId: string | null; source: string }) => {
      writes.push({ categoryId: next.categoryId, source: next.source });
    },
  } as unknown as CategorizationTx;
  return { tx, writes };
}
const audit = { enqueueAudit: async () => undefined };

describe("BUD-01@main-flows AC1 (G6 part 2, security review): the job of a row with a category from the file", () => {
  it("BUD-01@main-flows AC1: with the import-categories flag off and the file's category gone, the bank's category is not given either", async () => {
    const { tx, writes } = store(null);
    const out = await applyImportCategories(tx, audit, deps(false), H, T, { categoryId: FILE, only: true });
    expect(out).toBe("none");
    expect(writes).toEqual([]);
    // Control: the flag on, the same row takes the bank's category.
    const on = store(null);
    expect(
      await applyImportCategories(on.tx, audit, deps(false), H, T, { categoryId: FILE, only: false }),
    ).toBe("applied");
    expect(on.writes).toEqual([{ categoryId: GROCERIES, source: "bank" }]);
  });

  it("BUD-01@main-flows FR 2, AC1: a usable category of the file replaces a rule's with the source «з файлу», and never a manual or an earlier file one", async () => {
    const overRule = store({ categoryId: RULE, source: "rule", version: 1 });
    expect(
      await applyImportCategories(overRule.tx, audit, deps(true), H, T, { categoryId: FILE, only: true }),
    ).toBe("applied");
    expect(overRule.writes).toEqual([{ categoryId: FILE, source: "file" }]);
    for (const source of ["manual", "file"]) {
      const kept = store({ categoryId: RULE, source, version: 1 });
      expect(
        await applyImportCategories(kept.tx, audit, deps(true), H, T, { categoryId: FILE, only: false }),
        source,
      ).toBe("none");
      expect(kept.writes, source).toEqual([]);
    }
  });
});
