// ENG-09: the looks and facts of the engine in account memory, and the fields a file proves against it. Pure.
import type { EngineAnswers, EngineOpenField, EngineReading, EngineTable } from "../../file-parsers/index.ts";
import type { FoundFormat } from "../../import-recipes/index.ts";
import { describe, expect, it, vi } from "vitest";
import { fileTableOf, fillFromMemory, rememberable, type RememberedTable } from "./account-memory.ts";
import { readAnew } from "./engine-read.ts";
import { shownRemembered } from "./engine-reading.ts";

type Facts = NonNullable<EngineTable["facts"]>;

const ROLES = ["date", "description", "amount", "amount", "balance", "direction", "state", "currency", "fee"];
const LOOK = { type: "date", dateOrder: "dmy", decimalMark: null, signNotation: null } as const;

const table = (facts: Facts = {}, more: Partial<EngineTable> = {}): EngineTable => ({
  firstRecord: 1,
  columns: ROLES.map((role, column) => ({ column, header: `h${column}`, role })),
  roles: { amount: 2, balance: 4, date: 0 },
  operations: [
    { row: 3, marks: [] as string[] } as unknown as EngineTable["operations"][number],
    { row: 2, marks: [] as string[] } as unknown as EngineTable["operations"][number],
  ],
  chronological: null,
  facts,
  ...more,
});

const reading = (facts: Facts = {}, more: Partial<EngineReading> = {}): EngineReading =>
  ({
    refused: null,
    tables: [table(facts)],
    report: [],
    blocks: [],
    open: [],
    rejected: [],
    unplaced: [],
    replaced: [],
    skippedSheets: [],
    status: { status: "unchecked", groups: [], outOfMovement: [] },
    ...more,
  }) as unknown as EngineReading;

const own = (answers: Record<string, unknown>): EngineAnswers => ({ tables: { "1": answers } });
const open = (field: string, variants: EngineAnswers[] = []): EngineOpenField => ({
  field,
  table: 1,
  block: null,
  blocks: true,
  variants: variants.map((answers) => ({ answers })),
  example: null,
  unshown: 0,
});

const proof = <V>(value: V, ...columns: number[]) => ({ value, basis: "proof" as const, columns });
const told = (answers: EngineAnswers, read: EngineReading) =>
  rememberable(read, answers, new Set([2]), "f0000000-0000-4000-8000-000000000001")[0]?.confirmed.fields;

/** Memory as the module gives it back: the values with where their columns are now (from 1; null — gone). */
const memory = (
  held: Record<string, { value: unknown; columns: (number | null)[] }>,
  changed: number[] = [],
  more: Partial<FoundFormat> = {},
): FoundFormat => ({
  formatId: "format-1",
  version: 1,
  number: 1,
  similarity: 1,
  changed: changed.map((column) => ({ column, saved: column, name: "same" })),
  recall: {},
  held: held as never,
  ...more,
});

const filled = (found: FoundFormat | null, read: EngineReading, more: { person?: EngineAnswers } = {}) =>
  fillFromMemory({
    reads: 4,
    find: async () => found,
    read: async () => read,
    person: more.person ?? {},
    reading: read,
  });
const marks = async (...args: Parameters<typeof filled>) =>
  (await filled(...args)).flatMap((t) => t.fields.map((f) => [f.field, f.mark, f.contradicts ?? false]));

describe("ENG-09 requirement FR-1: the looks the engine tells", () => {
  it("go to the file table; a reading stored without them has unknown ones", () => {
    const columns = [{ column: 0, header: "h0", role: "date", look: LOOK }];
    expect(fileTableOf(table({}, { columns })).columns).toEqual([{ header: "h0", look: LOOK }]);
    expect(fileTableOf(table()).columns[0]!.look.dateOrder).toBeNull();
  });
});

describe("ENG-09 requirement FR-2: memory is searched with the looks of the file, not of the answers", () => {
  const columns = [
    { column: 0, header: "h0", role: "date", look: LOOK },
    {
      column: 2,
      header: "h2",
      role: "amount",
      look: { ...LOOK, type: "number", dateOrder: null, decimalMark: "." },
    },
  ] as EngineTable["columns"];
  const searched = async (basis: "person" | "proof") => {
    const facts: Facts = {
      dateOrder: { value: "dmy", basis, columns: [0] },
      number: { value: ".", basis, columns: [2] },
    };
    const find = vi.fn(async () => null);
    const read = reading({}, { tables: [table(facts, { columns })], open: [open("balance")] });
    await fillFromMemory({ reads: 1, find, read: async () => read, person: {}, reading: read });
    const [shape] = find.mock.calls[0] as unknown as [ReturnType<typeof fileTableOf>];
    return shape.columns.map(({ look }) => [look.type, look.dateOrder, look.decimalMark]);
  };

  it("an order and a mark the person chose are no look; proven ones are", async () => {
    expect(await searched("person")).toEqual([
      ["date", null, null],
      ["number", null, null],
    ]);
    expect(await searched("proof")).toEqual([
      ["date", "dmy", null],
      ["number", null, "."],
    ]);
  });
});

describe("ENG-09 requirement FR-12: what the file proves is remembered", () => {
  const facts: Facts = {
    dateOrder: proof("mdy" as const, 0),
    number: proof("." as const, 2, 3, 4),
    direction: proof({ rule: "reversed" as const }, 2),
    fee: proof("included" as const, 8),
  };

  it("with its ground and the columns a person's answer would name", () => {
    expect(told({}, reading(facts))).toEqual({
      dateOrder: { ground: "proof", value: "mdy", columns: [1] },
      number: { ground: "proof", value: ".", columns: [3] },
      direction: { ground: "proof", value: { rule: "reversed" }, columns: [3] },
      fee: { ground: "proof", value: "included", columns: [9] },
    });
  });

  it("the person's answer wins over the fact", () => {
    const answers = own({
      dateOrder: "dmy",
      roles: { amount: 2, balance: 4 },
      number: ",",
      direction: [{ field: "row", row: 2, value: "out" }],
      feeIncluded: false,
    });
    const fields = told(answers, reading(facts))!;
    expect(fields.dateOrder).toMatchObject({ ground: "person", value: "dmy" });
    expect(fields.number).toMatchObject({ ground: "person", value: "," });
    // An answer about one row is not one about the rule.
    expect(fields.direction).toMatchObject({ ground: "proof" });
    const whole = own({
      roles: { amount: 2, balance: 4 },
      direction: [{ field: "table", value: "as-marked" }],
    });
    expect(told(whole, reading(facts))!.direction).toMatchObject({ ground: "person" });
  });

  it("columns the file cannot tell apart are remembered so, unless the person chose", () => {
    const read = reading({ primaryDate: { undistinguished: true } });
    expect(told({}, read)).toEqual({ primaryDate: { undistinguished: true } });
    expect(told(own({ primaryDate: 1 }), read)!.primaryDate).toMatchObject({ ground: "person" });
  });

  it("a balance the person typed is no proof of what stands on the chain", () => {
    const fields = told({}, reading(facts, { entered: true } as never))!;
    expect(Object.keys(fields).sort()).toEqual(["dateOrder", "number"]);
  });
});

describe("ENG-09 requirement AC-9: two date columns no file told apart", () => {
  it("are asked again and have no hint", async () => {
    const found = memory({}, [], { recall: { primaryDate: { empty: "undistinguished" } } });
    const read = vi.fn(async () => reading());
    const got = await fillFromMemory({
      reads: 4,
      find: async () => found,
      read,
      person: {},
      reading: reading({}, { open: [open("primary-date", [own({ primaryDate: 0 })])] }),
    });
    expect(got).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("ENG-09 requirement FR-3 and FR-4: the file proves another value than memory holds", () => {
  const mdy = reading({ dateOrder: proof("mdy" as const, 0) });
  const dmy = { dateOrder: { value: "dmy", columns: [1] } };

  it("the proof stays and the field is marked, with no open field and no other reading", async () => {
    const read = vi.fn(async () => mdy);
    const find = vi.fn(async () => memory(dmy));
    const got = await fillFromMemory({ reads: 4, find, read, person: {}, reading: mdy });
    expect(got).toMatchObject([
      { table: 1, fields: [{ field: "date-order", answers: {}, mark: "conflict", contradicts: true }] },
    ]);
    expect(got[0]).not.toHaveProperty("checked");
    expect(find).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it("ENG-09 requirement EC-4: month/day where day/month is saved, the column's look changed with it", async () => {
    expect(await marks(memory(dmy, [1]), mdy)).toEqual([["date-order", "format-changed", true]]);
  });

  it("debit and credit swapped are another value; in the same order they are not", async () => {
    const read = reading({ amount: proof("debit-credit" as const, 3, 2) });
    const held = (columns: number[]) => memory({ amount: { value: "debit-credit", columns } });
    expect(await marks(held([3, 4]), read)).toEqual([["amount", "conflict", true]]);
    expect(await marks(held([4, 3]), read)).toEqual([]);
  });

  it("a saved value whose column is gone says the format changed", async () => {
    const held = memory({ number: { value: ",", columns: [null] } }, [3]);
    expect(await marks(held, reading({ number: proof("." as const, 2) }))).toEqual([
      ["number", "format-changed", true],
    ]);
  });

  const quiet: [string, Parameters<typeof memory>[0], Facts][] = [
    ["the same value", dmy, { dateOrder: proof("dmy" as const, 0) }],
    ["memory with no value", {}, { dateOrder: proof("mdy" as const, 0) }],
    ["a person's fact", dmy, { dateOrder: { value: "mdy", basis: "person", columns: [0] } }],
    [
      "a mark of another column",
      { number: { value: ",", columns: [6] } },
      { number: proof("." as const, 2) },
    ],
    [
      "words of a type column",
      { direction: { value: { rule: "type" }, columns: [6] } },
      { direction: proof({ rule: "reversed" as const }, 2) },
    ],
    [
      "a sign rule of another column",
      { direction: { value: { rule: "as-marked" }, columns: [4] } },
      { direction: proof({ rule: "reversed" as const }, 2) },
    ],
    [
      "no balance both times",
      { balance: { value: "none", columns: [] } },
      { balance: { value: "none" as const, basis: "proof", columns: [] } },
    ],
  ];
  it.each(quiet)("%s: no mark", async (_, held, facts) => {
    expect(await filled(memory(held), reading(facts))).toEqual([]);
  });

  it("an open or answered field is not marked, nor one resting on a typed balance", async () => {
    const asked = reading(mdy.tables[0]!.facts, { open: [open("date-order")] });
    expect(await filled(memory(dmy), asked)).toEqual([]);
    // The engine tells an answered field as the person's, not as proven.
    const answered = reading({ dateOrder: { value: "mdy", basis: "person", columns: [0] } });
    expect(await filled(memory(dmy), answered, { person: own({ dateOrder: "mdy" }) })).toEqual([]);
    const sign = { direction: { value: { rule: "as-marked" }, columns: [3] } };
    const typed = reading({ direction: proof({ rule: "reversed" as const }, 2) }, { entered: true } as never);
    expect(await filled(memory(sign), typed)).toEqual([]);
  });

  it("a table of another account is not searched", async () => {
    const foreign = reading(mdy.tables[0]!.facts, {
      tables: [
        table(mdy.tables[0]!.facts, {
          operations: [{ row: 2, block: 1, marks: [] } as unknown as EngineTable["operations"][number]],
        }),
      ],
      blocks: [{ id: 1, sheets: [], marks: [], owner: { value: "theirs", basis: "proof" } }] as never,
    });
    const find = vi.fn(async () => memory(dmy));
    const got = await fillFromMemory({
      accountId: "mine",
      reads: 4,
      find,
      read: vi.fn(),
      person: {},
      reading: foreign,
    });
    expect(got).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });

  it("is kept when the hints refuse the file or cannot be read, and when the memory moved on (FR-5)", async () => {
    const read = reading(mdy.tables[0]!.facts, {
      open: [open("number", [own({ number: "," })])],
    });
    const found = memory(dmy, [], { recall: { number: { ground: "person", value: ",", columns: [3] } } });
    const expected = [["date-order", "conflict", true]];
    const failed = vi.fn();
    for (const next of [
      async () => reading({}, { refused: "no-transactions" }),
      async () => Promise.reject(new Error("worker")),
    ]) {
      const got = await fillFromMemory({
        reads: 4,
        find: async () => found,
        read: next,
        person: {},
        reading: read,
        failed,
      });
      expect(got.flatMap((t) => t.fields.map((f) => [f.field, f.mark, f.contradicts]))).toEqual(expected);
    }
    expect(failed).toHaveBeenCalledTimes(1);
    const prior = await filled(memory(dmy), mdy);
    const later = await fillFromMemory({
      reads: 1,
      find: async () => memory({}, [], { version: 2 }),
      read: vi.fn(),
      person: {},
      reading: mdy,
      prior,
    });
    expect(later).toEqual(prior);
  });
});

describe("ENG-09 requirement FR-3: a file that contradicts memory is looked at before it is applied", () => {
  const made = reading(
    { dateOrder: proof("mdy" as const, 0) },
    { blocks: [], status: { status: "verified", groups: [], outOfMovement: [] } as never },
  );
  const marked = { row: 12, marks: ["row-year"] } as unknown as EngineTable["operations"][number];
  const parse = async (find: () => Promise<FoundFormat | null>, prior?: RememberedTable[], read = made) => {
    const answer = await readAnew(
      { decisions: async () => [], previousStatement: async () => null },
      { newEngine: async () => true, readEngine: async () => read, accountMemory: { find } },
      {
        householdId: "h",
        batchId: "b",
        fileId: "f",
        bytes: new Uint8Array(),
        uploadedAt: new Date("2026-04-10T00:00:00Z"),
        accountId: "a",
        account: { currencies: ["EUR"] },
        debt: false,
        old: { events: { events: [], country: null }, checks: { flags: [] } } as never,
        ...(prior && { remembered: prior }),
      },
      async () => ({}),
    );
    if (!answer || !("made" in answer) || !answer.made) throw new Error("not read");
    return { ...answer, made: answer.made };
  };
  const dmy = memory({ dateOrder: { value: "dmy", columns: [1] } });

  it("the rows of the table are asked for, and the engine's own review is as it was", async () => {
    const same = await parse(async () => null);
    const got = await parse(async () => dmy);
    expect(got.made.parsed.checks.engine!.review).toEqual({ reason: "memory-conflict", rows: [2, 3] });
    expect(got.made.review).toBe(true);
    expect(got.made.engine.review).toEqual(same.made.engine.review);
    expect(same.made.parsed.checks.engine!.review?.reason).not.toBe("memory-conflict");
  });

  it("the rows are asked for beside those of the engine's own reason", async () => {
    const own = reading(
      { dateOrder: proof("mdy" as const, 0) },
      {
        tables: [
          table({ dateOrder: proof("mdy" as const, 0) }),
          { ...table(), firstRecord: 9, operations: [marked] },
        ],
      },
    );
    const same = (await parse(async () => null, undefined, own)).made.parsed.checks.engine!.review!;
    expect(same.rows).toEqual([12]);
    const got = (await parse(async () => dmy, undefined, own)).made.parsed.checks.engine!.review!;
    expect(got).toEqual({ reason: same.reason, rows: [2, 3, 12] });
  });

  it("also when the memory cannot be read at a later reading of the batch", async () => {
    const first = await parse(async () => dmy);
    const got = await parse(async () => {
      throw new Error("no key");
    }, [...first.remembered!]);
    expect(got.made.parsed.checks.engine!.review?.reason).toBe("memory-conflict");
    expect(got.remembered).toEqual(first.remembered);
  });

  it("the card is told the field though it is not open; an older entry without the flag is read as before", () => {
    const entry: RememberedTable = {
      table: 1,
      format: { id: "format-1", version: 1 },
      number: 1,
      similarity: 1,
      changedColumns: [],
      fields: [{ field: "date-order", answers: {}, mark: "conflict", contradicts: true }],
    };
    expect(shownRemembered([], [entry])[0]!.fields).toEqual([
      { field: "date-order", answers: {}, mark: "conflict" },
    ]);
    const older = {
      ...entry,
      fields: [{ field: "date-order", answers: {}, mark: "format-changed" as const }],
    };
    expect(shownRemembered([], [older])).toEqual([]);
  });
});
