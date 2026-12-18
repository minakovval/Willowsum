import { describe, expect, it } from "vitest";
import { applyImportCategories, type ImportCategoryDeps } from "./import-categories.ts";
import type { CategorizationTx } from "./transaction-categories.ts";

const H = "11111111-1111-4111-8111-111111111111";
const NEW = "22222222-2222-4222-8222-222222222222";
const CAFE = "33333333-3333-4333-8333-333333333331";
const PRODUCTS = "33333333-3333-4333-8333-333333333332";
const HOME = "33333333-3333-4333-8333-333333333333";
const OLD_MANUAL = "44444444-4444-4444-8444-444444444441";
const FILE_NOV_2 = "44444444-4444-4444-8444-444444444442";
const FILE_NOV_20 = "44444444-4444-4444-8444-444444444443";

const DEC_3 = Date.parse("2026-12-03T10:00:00Z");
const DEC_11 = Date.parse("2026-12-11T09:00:00Z");
const DEC_12 = Date.parse("2026-12-12T09:00:00Z");

const dates = new Map([
  [OLD_MANUAL, "2026-12-02"],
  [FILE_NOV_2, "2025-11-02"],
  [FILE_NOV_20, "2025-11-20"],
]);

/** The statement row of «Сільпо» and the three earlier ones of the same merchant (module ports faked). */
function deps(): ImportCategoryDeps {
  return {
    inputs: {
      inputs: async (_h: string, ids: readonly string[]) =>
        new Map(
          ids.map((id) => [
            id,
            id === NEW
              ? {
                  id,
                  eligible: true,
                  imported: true,
                  accountId: "a",
                  counterparty: "SILPO",
                  date: "2026-12-14",
                }
              : {
                  id,
                  eligible: true,
                  imported: true,
                  accountId: "a",
                  counterparty: "SILPO",
                  date: dates.get(id),
                },
          ]),
        ),
      counterparties: async () => ["SILPO"],
      idsOfCounterparties: async () => [NEW, OLD_MANUAL, FILE_NOV_2, FILE_NOV_20],
    },
    categories: { category: async () => ({ state: "active", kind: "expense" }) },
    merchants: {
      names: async () => new Map([["SILPO", "Сільпо"]]),
      knownNames: async () => new Map([["SILPO", "Сільпо"]]),
    },
    accounts: {},
  } as unknown as ImportCategoryDeps;
}

function tx(
  history: readonly { transactionId: string; categoryId: string; setAt: number }[],
  written: { categoryId: string | null }[],
): CategorizationTx {
  return {
    lock: async () => null,
    manualAmong: async () => history,
    read: async () => new Map(),
    insert: async (_h: string, _t: string, next: { categoryId: string | null }) => {
      written.push(next);
      return true;
    },
  } as unknown as CategorizationTx;
}
const audit = { enqueueAudit: async () => undefined };

describe("BUD-01@main-flows FR 1 («як раніше», part): the later decision, then — among rows set at one instant — the later transaction date", () => {
  it("BUD-01@main-flows FR 1 (the tie-break only; the criterion of 3 Dec / 11 Dec stays open until the rows of one import share their time, see Follow-ups): manual «Кафе» of 3 Dec, a table of 11 Dec with «Сільпо» of 2 Nov and 20 Nov 2025 — the next statement row gets the category of 20 Nov", async () => {
    const written: { categoryId: string | null }[] = [];
    const history = [
      { transactionId: OLD_MANUAL, categoryId: CAFE, setAt: DEC_3 },
      // The rows of one import come in any order: the one of 2 Nov is listed first.
      { transactionId: FILE_NOV_2, categoryId: PRODUCTS, setAt: DEC_11 },
      { transactionId: FILE_NOV_20, categoryId: HOME, setAt: DEC_11 },
    ];
    const out = await applyImportCategories(tx(history, written), audit, deps(), H, NEW);
    expect(out).toBe("applied");
    expect(written).toMatchObject([{ categoryId: HOME, source: "merchant" }]);
  });

  it("BUD-01@main-flows AC5: a table older than the manual change does not win — «Кафе» set on 12 Dec stays over the import of 11 Dec", async () => {
    const written: { categoryId: string | null }[] = [];
    const history = [
      { transactionId: FILE_NOV_20, categoryId: HOME, setAt: DEC_11 },
      { transactionId: OLD_MANUAL, categoryId: CAFE, setAt: DEC_12 },
    ];
    await applyImportCategories(tx(history, written), audit, deps(), H, NEW);
    expect(written).toMatchObject([{ categoryId: CAFE }]);
  });
});
