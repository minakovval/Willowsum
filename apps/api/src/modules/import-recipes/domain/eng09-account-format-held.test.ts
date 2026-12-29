// ENG-09: the saved values of a format as a file's proof is compared with them.
import { describe, expect, it } from "vitest";
import {
  heldValues,
  nextFormat,
  replacedFields,
  type AccountFormat,
  type FileTable,
} from "./account-format.ts";

const look = (dateOrder: "dmy" | "mdy" | null = null) => ({
  type: null,
  dateOrder,
  decimalMark: null,
  signNotation: null,
});
const saved: AccountFormat = {
  schemaVersion: 1,
  headed: true,
  columns: [
    { name: "date", look: look("dmy") },
    { name: "debit", look: look() },
    { name: "credit", look: look() },
  ],
  fields: {
    dateOrder: { ground: "proof", value: "dmy", columns: [1] },
    amount: { ground: "person", value: "debit-credit", columns: [2, 3] },
    primaryDate: { undistinguished: true },
  },
};
const file = (...headers: string[]): FileTable => ({
  headed: true,
  columns: headers.map((header) => ({ header, look: look(header === "date" ? "mdy" : null) })),
});

describe("ENG-09 requirement FR-4: saved values beside a changed file", () => {
  it("keeps the value of a column whose look changed, and follows moved columns in their order", () => {
    expect(heldValues(saved, file("credit", "date", "debit"))).toEqual({
      dateOrder: { value: "dmy", columns: [2] },
      amount: { value: "debit-credit", columns: [3, 1] },
    });
  });

  it("a column that is not found, or is there twice, has no place", () => {
    expect(heldValues(saved, file("date", "debit", "debit")).amount!.columns).toEqual([null, null]);
  });

  it("a date order the person corrected is a correction though the column's look followed it (FR-7)", () => {
    const table = file("date", "debit", "credit");
    const fields = { dateOrder: { ground: "person" as const, value: "mdy" as const, columns: [1] } };
    const next = {
      ...saved,
      columns: [{ name: "date", look: look("mdy") }, ...saved.columns.slice(1)],
      fields,
    };
    expect(replacedFields(saved, { table, fields }, next)).toEqual(["dateOrder"]);
  });

  it("columns a file cannot tell apart correct nothing", () => {
    const told: AccountFormat = {
      ...saved,
      fields: { primaryDate: { ground: "person", value: null, columns: [1] } },
    };
    const now = { primaryDate: { undistinguished: true as const } };
    const confirmed = { table: file("date", "debit", "credit"), fields: now };
    expect(replacedFields(told, confirmed, { ...told, fields: now })).toEqual([]);
  });
});

describe("ENG-09 requirement FR-12: date columns that one file cannot tell apart", () => {
  const table = file("date", "debit", "credit");
  const before: AccountFormat = {
    ...saved,
    columns: saved.columns.map((c, i) => (i === 0 ? { ...c, look: look("mdy") } : c)),
    fields: { primaryDate: { ground: "person", value: null, columns: [1] } },
  };

  it("keep the primary date a person chose for them", () => {
    const told = { table, fields: { primaryDate: { undistinguished: true as const } } };
    expect(nextFormat(before, told)).toEqual({ kind: "same" });
  });
});
