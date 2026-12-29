// Security review of #2742 (ENG-09@engine FR 9): a contradicted hint is not offered as checked. Every value is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { EngineAnswers, EngineInput } from "../src/modules/file-parsers/index.ts";
import { zlibUnzip } from "../src/modules/file-parsers/adapters/excel/unzip.ts";
import { readEngineFile } from "../src/modules/file-parsers/application/engine/read-engine-file.ts";
import type { FoundFormat } from "../src/modules/import-recipes/index.ts";
import type { AccountOperation } from "../src/modules/import-sessions/application/account-history.ts";
import {
  fillFromMemory,
  type RememberedTable,
} from "../src/modules/import-sessions/application/account-memory.ts";

const input = {
  uploadedOn: "2026-12-26",
  account: { id: "a", currency: "EUR", holds: "money" },
  chosenCurrency: "EUR",
  previous: null,
  country: null,
} as EngineInput;
const found = {
  formatId: "format-1",
  version: 1,
  number: 1,
  similarity: 1,
  changed: [],
  recall: {
    dateOrder: { value: "dmy", columns: [1] },
    amount: { value: "single", columns: [3] },
    balance: { value: "none", columns: [] },
    direction: { value: { rule: "as-marked" }, columns: [3] },
  },
} as unknown as FoundFormat;

const op = (date: string, amount: string, description: string): AccountOperation => ({
  date,
  amount: new Decimal(amount),
  currency: "EUR",
  description,
});
const day = (i: number) => `0${i + 1}`;

/** The hints of a file read by the real engine, against these operations of the account. */
async function filled(
  lines: readonly string[],
  operations: readonly AccountOperation[],
  person: EngineAnswers,
  prior?: readonly RememberedTable[],
) {
  const read = (answers: EngineAnswers) =>
    readEngineFile(Buffer.from(lines.join("\r\n")), input, answers, zlibUnzip);
  return fillFromMemory({
    accountId: "a",
    reads: 4,
    find: async () => found,
    read: async (answers) => read(answers),
    person,
    reading: read(person),
    ...(prior && { prior }),
    history: {
      descriptions: new Map(),
      currency: "EUR",
      debt: false,
      operations: async () => operations,
      previousEnd: async () => null,
    },
  });
}

describe("sec2742: ENG-09 requirement FR-9", () => {
  it("a table whose shared operations all have the opposite sign is not outvoted by another table", async () => {
    const own = Array.from({ length: 8 }, (_, i) => i);
    const other = own.slice(0, 4);
    const lines = [
      "Date;Description;Amount",
      ...own.map((i) => `${day(i)}.04.2026;Shop${i};-1${i}.00`),
      "",
      "Date;Description;Amount;Note",
      ...other.map((i) => `${day(i)}.04.2026;Pay${i};-50${i}.00;n`),
    ];
    const operations = [
      ...own.map((i) => op(`2026-04-${day(i)}`, `-1${i}`, `Shop${i}`)),
      ...other.map((i) => op(`2026-04-${day(i)}`, `50${i}`, `Pay${i} · n`)),
    ];
    // Alone the same table is contradicted: its operations are shared.
    const alone = await filled(lines.slice(own.length + 2), operations, {});
    expect(alone[0]!.fields).toContainEqual(
      expect.objectContaining({ field: "direction", answers: {}, mark: "differs-this-time" }),
    );
    const tables = await filled(lines, operations, { accounts: { split: "one" } } as EngineAnswers);
    expect(tables).toHaveLength(2);
    const direction = tables[1]!.fields.filter((f) => f.field === "direction");
    expect(direction).toEqual([expect.objectContaining({ answers: {}, mark: "differs-this-time" })]);
  });

  it("an answer other than the batch's own hint leaves the rest not checked", async () => {
    const lines = [
      "Date;Description;Amount",
      "03.04.2026;A;-10.00",
      "05.04.2026;B;-5.00",
      "07.04.2026;C;100.00",
    ];
    const operations = [
      op("2026-04-03", "-10", "A"),
      op("2026-04-05", "-5", "B"),
      op("2026-04-07", "100", "C"),
    ];
    const first = await filled(lines, operations, {});
    expect(first[0]!.checked).toBe(true);
    const same = { tables: { "1": { dateOrder: "dmy" } } } as EngineAnswers;
    expect((await filled(lines, operations, same, first))[0]!.checked).toBe(true);
    const changed = { tables: { "1": { dateOrder: "mdy" } } } as EngineAnswers;
    const again = await filled(lines, operations, changed, first);
    expect(again[0]!.fields.length).toBeGreaterThan(0);
    expect(again[0]!.checked).toBe(false);
  });
});
