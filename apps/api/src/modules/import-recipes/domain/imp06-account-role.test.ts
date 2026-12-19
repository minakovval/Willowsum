import { describe, expect, it } from "vitest";
import { checkRecipe, COLUMN_ROLES } from "./index.ts";

const errorsOf = (input: unknown) => {
  const result = checkRecipe(input);
  return result.ok ? [] : result.errors;
};

describe("IMP-06@main-flows FR 1: the role «рахунок» and the sheets of a workbook", () => {
  it("IMP-06@main-flows FR 1: «account» is a column role the recipe accepts", () => {
    expect(COLUMN_ROLES).toContain("account");
    expect(errorsOf({ schemaVersion: 1, columns: [{ column: 2, role: "account" }] })).toEqual([]);
  });

  it("IMP-06@main-flows FR 1: each sheet is one of «account», «continuation», «skip»; names are unique, at most 50", () => {
    const sheets = [
      { name: "Моно", use: "account" },
      { name: "2024", use: "continuation" },
      { name: "Зведення", use: "skip" },
    ];
    expect(errorsOf({ schemaVersion: 1, sheets })).toEqual([]);
    expect(
      errorsOf({
        schemaVersion: 1,
        sheets: [
          { name: "A", use: "account" },
          { name: "A", use: "skip" },
        ],
      }),
    ).not.toEqual([]);
    expect(errorsOf({ schemaVersion: 1, sheets: [{ name: "", use: "skip" }] })).not.toEqual([]);
    expect(errorsOf({ schemaVersion: 1, sheets: [{ name: "A", use: "merge" }] })).not.toEqual([]);
    const many = Array.from({ length: 51 }, (_, i) => ({ name: `S${i}`, use: "skip" }));
    expect(errorsOf({ schemaVersion: 1, sheets: many })).not.toEqual([]);
  });
});

describe("IMP-06@main-flows FR 1: the 24 column roles of the recipe", () => {
  it("IMP-06@main-flows FR 1: the recipe has exactly the 24 roles of the list, in its order, and accepts each of them", () => {
    const roles = [
      "date",
      "value-date",
      "amount",
      "debit",
      "credit",
      "balance",
      "currency",
      "description",
      "counterparty",
      "reference",
      "status",
      "fee",
      "original-amount",
      "original-currency",
      "exchange-rate",
      "bank-category",
      "mcc",
      "account",
      "category",
      "subcategory",
      "transfer-flag",
      "note",
      "tags",
      "ignore",
    ];
    expect([...COLUMN_ROLES]).toEqual(roles);
    const columns = roles.map((role, i) => ({ column: i + 1, role }));
    expect(errorsOf({ schemaVersion: 1, columns })).toEqual([]);
    expect(errorsOf({ schemaVersion: 1, columns: [{ column: 1, role: "iban" }] })).not.toEqual([]);
  });
});
