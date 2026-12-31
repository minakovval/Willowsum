import { describe, expect, it } from "vitest";
import { CHILDREN, SECTIONS } from "../routing/routes.ts";
import { filteredTransactionsPath, filtersFromHash } from "./filters.ts";

/**
 * BUD-14@poc FR 14: there is no merchant page in this release. The merchant's rules are on «Правила категорій» and in
 * the transaction detail (FR 13); the merchant's transactions are «Транзакції» filtered by «Отримувач / платник: <назва>».
 */
describe("BUD-14@poc FR 14: no merchant page", () => {
  it("BUD-14@poc FR 14: no section page and no child page of the router is a merchant page", () => {
    const paths = [...SECTIONS.flatMap((s) => s.pages.map((p) => p.path)), ...CHILDREN.map((c) => c.path)];
    expect(paths.filter((p) => /merchant/i.test(p))).toEqual([]);
    expect(CHILDREN.map((c) => c.id).filter((id) => /merchant/i.test(id))).toEqual([]);
  });

  it("BUD-14@poc FR 14: the merchant's transactions are the list «Транзакції» with the filter «Отримувач / платник: <назва>»", () => {
    const path = filteredTransactionsPath({ merchant: "Сільпо" });
    expect(path.startsWith("/money/transactions?")).toBe(true);
    expect(filtersFromHash(`#${path}`)).toMatchObject({ merchant: "Сільпо" });
  });
});
