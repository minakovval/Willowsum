import { describe, expect, it } from "vitest";
import { cardOf } from "./engine/cardModel.ts";
import type { Answers } from "./engine/readingApi.ts";
import { fieldA, memoryOf, readingOf } from "./engine/test/fixtures.ts";

/** Synthetic tables: the column the card names is the column that is sent (ENG-08@engine FR 8). */
const table = (firstRecord: number, headers: readonly string[]) => ({
  firstRecord,
  rows: 3,
  columns: headers.map((header, column) => ({ column, header, role: "unused" })),
});
const said = (tables: readonly ReturnType<typeof table>[], roles: object) => {
  const answers = { tables: { "0": { roles } } } as Answers;
  const reading = readingOf([{ field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] }], {
    ...memoryOf({ field: "amount", mark: "as-previous", answers }),
    tables: [...tables],
  });
  const model = cardOf(reading, {
    locale: "uk",
    currency: null,
    asked: reading.open.map(({ field, table: of }) => ({ field, table: of })),
    reopened: new Set(),
  });
  return model!.fields[0]!.remembered!.lines.map((l) => l.map((x) => x.text).join(""))
    .join("; ")
    .replaceAll("\u00a0", " ");
};

describe("ENG-08@engine FR 8: the words name the column that is sent", () => {
  it("ENG-08@engine FR 8: of several tables the header is of the answer's own table", () => {
    const tables = [
      table(9, ["Date", "Text", "Fee", "Rate"]),
      table(0, ["Date", "Text", "Amount", "Balance"]),
    ];
    expect(said(tables, { amount: 2, balance: 3 })).toBe("сума з «Amount», залишок з «Balance»");
  });

  it("ENG-08@engine FR 8: of equal headers the number is the column's place in the table", () => {
    const tables = [table(0, ["Date", "Sum", "Sum", "Text"])];
    expect(said(tables, { amount: 2, balance: null })).toContain("№ 3 зліва");
  });

  it("ENG-08@engine FR 8: headers that look equal or empty are told by their place", () => {
    const twins = [table(0, ["Date", "Text", "Sum", "Sum\u200b"])];
    expect(said(twins, { amount: 2, balance: 3 })).toMatch(/№ 3 зліва.*№ 4 зліва/);
    const blank = [table(0, ["Date", "Text", "\u200b", "Sum"])];
    expect(said(blank, { amount: 2, balance: 3 })).toMatch(/стовпчика № 3 зліва/);
  });
});
