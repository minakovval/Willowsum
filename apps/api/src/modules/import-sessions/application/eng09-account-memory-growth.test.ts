// ENG-09 with many tables in one file: account memory runs in the API process, outside the isolated parser, so its work
// grows with the tables and not with their square (IMP-19@PoC, ARC-06@PoC FR 4). Counted, never timed.
import { describe, expect, it, vi } from "vitest";

import type { EngineOpenField, EngineReading, EngineTable } from "../../file-parsers/index.ts";
import type { FoundFormat } from "../../import-recipes/index.ts";
import { fillFromMemory, type RememberedTable } from "./account-memory.ts";

const record = (i: number) => 1 + i * 10;

const table = (i: number) =>
  ({
    firstRecord: record(i),
    columns: ["date", "amount", "balance"].map((role, column) => ({ column, header: role, role })),
    roles: { amount: 1, balance: 2, date: 0 },
    operations: [{ row: record(i) + 1, marks: [] }],
    chronological: null,
    facts: { number: { basis: "proof", value: ",", columns: [1] } },
  }) as unknown as EngineTable;

/** Each table asks its date order and its amount. */
const asked = (i: number): EngineOpenField[] =>
  [
    ["date-order", { dateOrder: "dmy" }],
    ["amount", { roles: { amount: 1, balance: null } }],
  ].map(([field, answer]) => ({
    field: field as string,
    table: record(i),
    block: null,
    blocks: true,
    variants: [{ answers: { tables: { [String(record(i))]: answer as object } } }],
    example: null,
    unshown: 0,
  }));

const found = {
  formatId: "format-1",
  version: 1,
  number: 1,
  similarity: 1,
  changed: [],
  recall: {
    dateOrder: { ground: "person", value: "dmy", columns: [1] },
    amount: { ground: "person", value: 2, columns: [2] },
  },
  held: { number: { value: ".", columns: [2] } },
} as unknown as FoundFormat;

/** The list with the count of the items read from it. */
const counted = <T>(list: T[], count: { reads: number }): T[] =>
  new Proxy(list, {
    get(target, key, self) {
      if (typeof key === "string" && /^\d+$/.test(key)) count.reads++;
      return Reflect.get(target, key, self) as unknown;
    },
  });

async function run(tables: number) {
  const count = { reads: 0 };
  const ids = Array.from({ length: tables }, (_, i) => i);
  const reading = (open: EngineOpenField[], rejected: unknown[] = []) =>
    ({
      refused: null,
      tables: counted(ids.map(table), count),
      report: [],
      blocks: [],
      open: counted(open, count),
      rejected: counted(rejected, count),
      status: { status: "unchecked", groups: [], outOfMovement: [] },
    }) as unknown as EngineReading;
  // A field the hints opened before, on every table: looked up at the end.
  const prior: RememberedTable[] = ids.map((i) => ({
    table: record(i),
    format: { id: "format-1", version: 1 },
    number: 1,
    similarity: 1,
    changedColumns: [],
    fields: [{ field: "fee", answers: {}, mark: "as-previous", underHints: true }],
  }));
  const compare = vi.spyOn(JSON, "stringify");
  const got = await fillFromMemory({
    reads: 2,
    find: async () => found,
    // The date order of every other table is refused.
    read: async () =>
      reading(
        [],
        ids.filter((i) => i % 2 === 0).map((i) => ({ table: record(i), field: "dateOrder", code: "X" })),
      ),
    person: {},
    reading: reading(ids.flatMap(asked)),
    prior: counted(prior, count),
  });
  const compared = compare.mock.calls.length;
  compare.mockRestore();
  return { got, reads: count.reads, compared };
}

describe("ENG-09: a file of many tables", () => {
  it("IMP-19@PoC: the work grows with the number of tables, not with its square", async () => {
    const [few, many] = [await run(100), await run(400)];
    expect(many.reads).toBeLessThan(5 * few.reads);
    expect(many.compared).toBeLessThan(5 * few.compared);
  });

  it("ENG-09@engine FR 3: every table keeps its own hints and marks", async () => {
    const { got } = await run(3);
    expect(got.map((t) => [t.table, t.fields.map((f) => `${f.field}:${f.mark}`)])).toEqual(
      [0, 1, 2].map((i) => [
        record(i),
        [
          ...(i % 2 === 0 ? [] : ["date-order:as-previous"]),
          "amount:as-previous",
          "fee:as-previous",
          "number:conflict",
        ],
      ]),
    );
  });
});
