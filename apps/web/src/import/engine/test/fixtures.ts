import type { OpenField, Read, Reading, Remembered } from "../readingApi.ts";

/** Invented readings of a three-row file for the tests of the card. */
export const readOf = (record: number, date: string, magnitude: string, amount = `-${magnitude}`): Read => ({
  record,
  date,
  amount,
  magnitude,
  fee: null,
  balance: null,
  currency: "EUR",
  original: null,
  marks: [],
});

type Variant = OpenField["variants"][number];

/** «03.04.2024» as the third of April or the fourth of March. */
export const fieldD = (order: "dmy" | "mdy"): Variant => ({
  answers: { tables: { "0": { dateOrder: order } } },
  reads: [readOf(1, order === "dmy" ? "2024-04-03" : "2024-03-04", "12.50")],
});

export const fieldA = (column: string, sum: string): Variant => ({
  answers: { tables: { "0": { roles: { amount: Number(column) } } } },
  reads: [readOf(1, "2024-04-03", sum)],
});

/** Whole readings of one row: every order with every direction. */
export const variantsOf = (
  orders: readonly ("dmy" | "mdy")[],
  signs: readonly ("as-marked" | "reversed")[],
): Variant[] =>
  orders.flatMap((order) =>
    signs.map((sign) => ({
      answers: { tables: { "0": { dateOrder: order, direction: [{ field: "table", value: sign }] } } },
      reads: [
        readOf(
          1,
          order === "dmy" ? "2024-04-03" : "2024-03-04",
          "12.50",
          sign === "as-marked" ? "-12.50" : "12.50",
        ),
      ],
    })),
  );

type Given = Partial<OpenField> & { field: string };

export const readingOf = (fields: readonly Given[], over: Partial<Reading> = {}): Reading => ({
  parseId: "00000000-0000-4000-8000-0000000000a1",
  status: { status: "verified-balance", groups: [], outOfMovement: [] },
  open: fields.map((f) => ({
    table: 0,
    block: null,
    blocks: true,
    variants: [],
    example: 1,
    unshown: 0,
    ...f,
  })),
  blocks: [],
  skippedSheets: [],
  tables: [
    {
      firstRecord: 0,
      rows: 3,
      columns: [
        { column: 0, header: "Date", role: "date" },
        { column: 1, header: "Posted", role: "posting-date" },
        { column: 2, header: "Branch code", role: "unused" },
      ],
    },
  ],
  lines: [
    { record: 1, row: 2, text: "Netflix" },
    { record: 2, row: 3, text: "Market" },
  ],
  review: false,
  answers: {},
  counts: { operations: 2, skipped: [], unplaced: 0 },
  balanceEntry: null,
  ...over,
});

/** What the account's memory holds about the table (ENG-08@engine FR 8). */
export const memoryOf = (...fields: Remembered["fields"][number][]): Pick<Reading, "remembered"> => ({
  remembered: [
    {
      table: 0,
      format: { id: "00000000-0000-4000-8000-0000000000e1", number: 1, version: 1 },
      similarity: 1,
      changedColumns: [],
      fields,
    },
  ],
});
