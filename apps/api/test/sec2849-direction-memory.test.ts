// ENG-09@engine FR 2, FR 4 and ENG-03@engine FR 5: a remembered or a masked answer never signs what was not shown.
// Every file here is invented.
import { describe, expect, it } from "vitest";
import { zlibUnzip } from "../src/modules/file-parsers/adapters/excel/unzip.ts";
import { readEngineFile } from "../src/modules/file-parsers/application/engine/read-engine-file.ts";
import type { EngineAnswers, EngineInput } from "../src/modules/file-parsers/application/engine/types.ts";
import { compareTables, contentOf, heldValues, recall } from "../src/modules/import-recipes/domain/index.ts";
import { fillFromMemory, rememberable } from "../src/modules/import-sessions/application/account-memory.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "UAH", holds: "money" },
};
const AMOUNTS = ["240.00", "84.50", "1260.30", "320.00", "55.10", "17.00"];
const file = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const read = (bytes: Uint8Array, answers: EngineAnswers = {}) =>
  readEngineFile(bytes, input, answers, zlibUnzip);
const amounts = (bytes: Uint8Array, answers: EngineAnswers) =>
  read(bytes, answers).tables.flatMap((t) => t.operations.map((o) => o.amount));
const month = (plusAt: number | null) =>
  file([
    "Date;Description;Amount",
    ...AMOUNTS.map((a, i) => `${13 + i}.05.2026;Shop ${i};${i === plusAt ? "+" : ""}${a}`),
  ]);
const sign = (value: "as-marked" | "reversed"): EngineAnswers => ({
  tables: { "1": { roles: { amount: 2, balance: null }, direction: [{ field: "table", value }] } },
});
const told = (bytes: Uint8Array, answers: EngineAnswers) => {
  const reading = read(bytes, answers);
  const rows = new Set(reading.tables[0]!.operations.map(({ row }) => row));
  return rememberable(reading, answers, rows, "f0000000-0000-4000-8000-000000000001")[0]!.confirmed;
};
/** The fields memory offers for the second file after the first was confirmed. */
const offered = async (first: Uint8Array, answers: EngineAnswers, second: Uint8Array) => {
  const saved = contentOf(told(first, answers));
  const found = await fillFromMemory({
    accountId: "acc-1",
    person: {},
    reading: read(second),
    reads: 4,
    read: (more) => Promise.resolve(read(second, more)),
    find: (table) => {
      const now = {
        headed: table.headed,
        columns: table.columns.map(({ header, look }) => ({ name: header?.toLowerCase() ?? null, look })),
      };
      return Promise.resolve({
        formatId: "f",
        version: 1,
        number: 1,
        ...compareTables(saved, now),
        recall: recall(saved, table),
        held: heldValues(saved, table),
      });
    },
  });
  return found.flatMap(({ fields }) => fields.filter((f) => f.mark === "as-previous").map((f) => f.field));
};

describe("sec2849: the sign of a month that signs only its income", () => {
  it("the two months read one answer in opposite ways", () => {
    expect(amounts(month(null), sign("reversed")).every((a) => a!.startsWith("-"))).toBe(true);
    expect(amounts(month(3), sign("reversed"))).toEqual(["240", "84.5", "1260.3", "-320", "55.1", "17"]);
  });
  it("an answer for a month without signs is not offered for it", async () => {
    expect(await offered(month(null), sign("reversed"), month(3))).toEqual(["amount"]);
  });
  it("its own answer is not offered for a month without signs", async () => {
    expect(await offered(month(3), sign("as-marked"), month(null))).toEqual(["amount"]);
  });
  it("between two months without signs the answer is still offered", async () => {
    expect(await offered(month(null), sign("reversed"), month(null))).toEqual(["amount", "direction"]);
  });
});

describe("sec2849: a type named by its record", () => {
  const card = `Payment ${"4".padEnd(16, "1")}`;
  const typed = (types: readonly string[]) =>
    file([
      "Date;Description;Type;Status;Amount",
      ...AMOUNTS.map(
        (a, i) => `${13 + i}.05.2026;Shop ${i};${types[i]};${i === 0 ? "Foo" : "Completed"};${a}`,
      ),
    ]);
  const base: EngineAnswers = {
    tables: { "1": { roles: { amount: 4, balance: null }, states: [{ value: "Foo", meaning: "void" }] } },
  };
  it.each([
    ["no such word in the file", [card, "Refund", card, "Refund", "Refund", "Refund"]],
    ["another type written «#3»", [card, "#3", card, "#3", "Refund", "Refund"]],
  ])("after a void row the answer signs the row it showed: %s", (_, types) => {
    const bytes = typed(types);
    const field = read(bytes, base).open.find((f) => f.field === "direction" && f.example === 3)!;
    const after = read(bytes, field.variants[0]!.answers);
    expect(after.rejected).toEqual([]);
    const signed = after.tables[0]!.operations.filter((o) => o.amount !== null).map((o) => o.record);
    expect(signed).toEqual([3]);
  });
  it("a record that shows no type is refused, not read as the type written so", () => {
    const bytes = typed(["Payment", "#9", "Payment", "#9", "Refund", "Refund"]);
    const table = {
      ...base.tables!["1"]!,
      direction: [{ field: "type", type: "#9", value: "out" }] as const,
    };
    const after = read(bytes, { tables: { "1": table } });
    expect(after.rejected).toHaveLength(1);
    expect(after.tables[0]!.operations.every((o) => o.amount === null)).toBe(true);
  });
  it("the name of a record is not kept in memory", () => {
    const bytes = file([
      "Date;Description;Type;Amount",
      ...AMOUNTS.map((a, i) => `${13 + i}.05.2026;Shop ${i};${i % 2 ? "Refund" : card};${a}`),
    ]);
    const answers: EngineAnswers = {
      tables: {
        "1": {
          roles: { amount: 3, balance: null },
          direction: [
            { field: "type", type: "#1", value: "out" },
            { field: "type", type: "Refund", value: "in" },
          ],
        },
      },
    };
    expect(read(bytes, answers).rejected).toEqual([]);
    expect(told(bytes, answers).fields.direction).toMatchObject({
      value: { rule: "type", types: [{ value: "Refund", side: "in" }] },
    });
  });
});
