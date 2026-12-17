import { describe, expect, it } from "vitest";
import { checkName, columnsSchema, nameKey, viewStateSchema } from "./index.ts";

const state = {
  filters: { type: ["wine"], amount: { from: "100.00", to: null }, archived: false },
  sort: { key: "attr.vintage", direction: "desc" },
  columns: [{ key: "name", width: 240 }],
  mode: "table",
};

describe("DAT-01@accounts FR 7: the name and the state of a saved view", () => {
  it("DAT-01@accounts FR 7: a name is trimmed, its spaces and control characters collapsed, NFC, 1–60 characters", () => {
    expect(checkName("  Вина \t до\u0000продажу  ")).toEqual({ kind: "ok", name: "Вина до продажу" });
    expect(checkName("e\u0301")).toEqual({ kind: "ok", name: "\u00e9" });
    expect(checkName(" \n ")).toEqual({ kind: "invalid", issue: "empty" });
    expect(checkName("я".repeat(60)).kind).toBe("ok");
    expect(checkName("я".repeat(61))).toEqual({ kind: "invalid", issue: "too_long" });
    // An emoji is one character of the 60, not two.
    expect(checkName("🍷".repeat(60)).kind).toBe("ok");
  });

  it("DAT-01@accounts FR 7: names differ by case only are the same name", () => {
    expect(nameKey("Вина ДО Продажу")).toBe(nameKey("вина до продажу"));
    expect(nameKey("Інший")).toBe("інший");
  });

  it("DAT-01@accounts FR 7: the state holds filters, sorting, columns with widths and the mode «Картки / Таблиця»", () => {
    expect(viewStateSchema.parse(state)).toEqual(state);
    expect(viewStateSchema.safeParse({ ...state, sort: null, mode: "cards" }).success).toBe(true);
    for (const bad of [
      { ...state, mode: "grid" },
      { ...state, filters: { amount: 12.5 } },
      { ...state, filters: { amount: { from: "1", extra: "2" } } },
      { ...state, filters: { "bad key": "x" } },
      { ...state, filters: { tags: Array.from({ length: 101 }, (_, i) => `t${i}`) } },
      { ...state, filters: { note: "x".repeat(201) } },
      { ...state, sort: { key: "name", direction: "up" } },
      { ...state, extra: 1 },
      { filters: {}, sort: null, columns: [] },
    ])
      expect(viewStateSchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
  });

  it("DAT-01@accounts FR 9: columns are unique, at most 40, each width a whole 40–1200 px or none", () => {
    expect(
      columnsSchema.safeParse([
        { key: "date", width: 40 },
        { key: "amount", width: 1200 },
        { key: "x", width: null },
      ]).success,
    ).toBe(true);
    expect(columnsSchema.safeParse([{ key: "date", width: 39 }]).success).toBe(false);
    expect(columnsSchema.safeParse([{ key: "date", width: 1201 }]).success).toBe(false);
    expect(columnsSchema.safeParse([{ key: "date", width: 99.5 }]).success).toBe(false);
    expect(
      columnsSchema.safeParse([
        { key: "date", width: 100 },
        { key: "date", width: null },
      ]).success,
    ).toBe(false);
    expect(
      columnsSchema.safeParse(Array.from({ length: 41 }, (_, i) => ({ key: `c${i}`, width: null }))).success,
    ).toBe(false);
  });
});
