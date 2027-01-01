import { describe, expect, it } from "vitest";
import { translate, type MessageKey, type Translate } from "@willowsum/i18n";
import { NO_FILTERS } from "./filters.ts";
import { totalsScope } from "./scope.ts";

const t: Translate = (key: MessageKey, params) => translate("uk", key, params);
const names = new Map([
  ["a", "Поточний"],
  ["b", "Кредитна"],
  ["c", "Готівка"],
  ["d", "Депозит"],
]);
const text = (filters: Partial<typeof NO_FILTERS>, search = "") =>
  totalsScope(t, "uk", { search, filters: { ...NO_FILTERS, ...filters } }, names).replace(/\u00a0/g, " ");

describe("FIN-03@poc FR 13, guide 3.6: the words of the totals' period and accounts", () => {
  it("FIN-03@poc FR 13: an open period has one end", () => {
    expect(text({ dateFrom: "2026-10-01" })).toMatch(/^Підсумки з 1 жовт\. 2026.* · усі рахунки$/);
    expect(text({ dateTo: "2026-10-31" })).toMatch(/^Підсумки по 31 жовт\. 2026.* · усі рахунки$/);
  });

  it("FIN-03@poc FR 13: a period that ends before it starts is said by its two ends, not thrown", () => {
    expect(text({ dateFrom: "2026-11-01", dateTo: "2026-10-01" })).toContain("з 1 лист.");
  });

  it("FIN-03@poc FR 13: up to three accounts by name, more by their number; an unknown name by the number", () => {
    expect(text({ accounts: ["a", "b"] })).toContain("рахунки: Поточний, Кредитна");
    expect(text({ accounts: ["a", "b", "c", "d"] })).toContain("обрано рахунків: 4");
    expect(text({ accounts: ["x"] })).toContain("обрано рахунків: 1");
  });

  it("FIN-03@poc FR 13: another filter says the totals are of the found records", () => {
    expect(text({ type: "out" })).toMatch(/· лише знайдені записи$/);
    expect(text({}, "  ")).not.toContain("знайдені");
  });
});
