// ===== FILE: apps/api/test/sec2754-memory-contradictions.test.ts =====
// ENG-09: what a file proves against account memory is told whatever else happened to that memory. The real engine reads
// synthetic files; memory is given as its module returns it.
import { describe, expect, it, vi } from "vitest";
import { zlibUnzip } from "../src/modules/file-parsers/adapters/excel/unzip.ts";
import { readEngineFile } from "../src/modules/file-parsers/application/engine/read-engine-file.ts";
import type { EngineAnswers } from "../src/modules/file-parsers/index.ts";
import type { FoundFormat } from "../src/modules/import-recipes/index.ts";
import {
  fillFromMemory,
  rememberable,
  type FillInput,
} from "../src/modules/import-sessions/application/account-memory.ts";

const INPUT = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "EUR", holds: "money" },
} as const;
const read = async (lines: string[], answers: EngineAnswers = {}) =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), INPUT, answers, zlibUnzip);

const CENTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const money = (cents: number) => (cents / 100).toFixed(2);
/** Eight rows whose printed balances agree; the state words are given by the row. */
const statement = (state: (row: number) => string, name = "Description") => {
  let balance = 100000;
  const rows = CENTS.map((cents, i) => {
    balance += cents;
    return `${13 + i}.05.2026;Shop ${i};${money(cents)};${state(i)};${money(balance)}`;
  });
  return ["Opening balance;;;;1000.00", `Date;${name};Amount;State;Balance`, ...rows];
};
const words = (i: number) => (i % 2 ? "Foo" : "Bar");
const PASSED = [
  { value: "Foo", meaning: "passed" },
  { value: "Bar", meaning: "passed" },
] as const;

const found = (version: number, more: Partial<FoundFormat> = {}): FoundFormat => ({
  formatId: "format-1",
  version,
  number: 1,
  similarity: 1,
  changed: [],
  recall: { states: { ground: "person", value: PASSED, columns: [4] } } as never,
  // Memory holds the sum in the balance column: another value than the file proves.
  held: { amount: { value: "single", columns: [5] } } as never,
  ...more,
});
const fill = async (lines: string[], person: EngineAnswers, more: Partial<FillInput>) =>
  fillFromMemory({
    accountId: INPUT.account.id,
    find: async () => found(1),
    read: (answers) => read(lines, answers),
    person,
    reading: await read(lines, person),
    reads: 4,
    ...more,
  });
const contradicted = (got: Awaited<ReturnType<typeof fillFromMemory>>) =>
  got.flatMap((t) => t.fields.filter((f) => f.contradicts).map((f) => [t.table, f.field]));

describe("ENG-09 requirement FR-3 and FR-5: a contradiction proven only after an answer", () => {
  const lines = statement(words);
  const answered: EngineAnswers = { tables: { "2": { states: [...PASSED] } } };

  it("is marked with the batch's version of the memory", async () => {
    const prior = await fill(lines, {}, {});
    expect(prior[0]!.fields.length).toBeGreaterThan(0);
    expect(contradicted(prior)).toEqual([]);
    expect(contradicted(await fill(lines, answered, { prior, reads: 1 }))).toEqual([[2, "amount"]]);
  });

  it("is marked also when another import gave the memory a new version; the batch keeps its own", async () => {
    const prior = await fill(lines, {}, {});
    const got = await fill(lines, answered, { prior, reads: 1, find: async () => found(2) });
    expect(contradicted(got)).toEqual([[2, "amount"]]);
    expect(got[0]!.format).toEqual({ id: "format-1", version: 1 });
  });

  it("is told once when both versions hold the other value", async () => {
    const prior = await fill(lines, answered, {});
    expect(contradicted(prior)).toEqual([[2, "amount"]]);
    const got = await fill(lines, answered, { prior, reads: 1, find: async () => found(2) });
    expect(contradicted(got)).toEqual([[2, "amount"]]);
  });

  it("offers no hint of the new version", async () => {
    const prior = await fill(lines, {}, {});
    const get = async (version: number) =>
      fill(lines, {}, { prior, reads: 1, find: async () => found(version) });
    expect((await get(2)).flatMap((t) => t.fields.filter((f) => !f.contradicts))).toEqual(
      (await get(1)).flatMap((t) => t.fields.filter((f) => !f.contradicts)),
    );
  });
});

describe("ENG-09 requirement FR-3: memory that cannot be read for a later table", () => {
  // Two tables with their own headers: memory answers for the first and fails for the second.
  const both = async () => {
    const answers: EngineAnswers = { tables: { "2": { states: [...PASSED] } } };
    const one = await read(statement(words, "Text"), answers);
    const two = await read(statement(words, "Note"), answers);
    const second = { ...two.tables[0]!, firstRecord: 40 };
    return { ...one, open: [], tables: [one.tables[0]!, second] };
  };

  it("the contradiction already found stays told, the failure is logged once and memory is not asked again", async () => {
    const reading = await both();
    reading.tables.push({
      ...reading.tables[1]!,
      firstRecord: 80,
      columns: reading.tables[1]!.columns.map((c) => ({ ...c, header: `${c.header} 3` })),
    });
    const find = vi.fn(async () => {
      if (find.mock.calls.length > 1) throw new Error("no key");
      return found(1);
    });
    const failed = vi.fn();
    const got = await fillFromMemory({
      accountId: INPUT.account.id,
      find,
      read: vi.fn(),
      person: {},
      reading,
      reads: 1,
      failed,
    });
    expect(contradicted(got)).toEqual([[2, "amount"]]);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledTimes(2);
  });
});

describe("ENG-09 requirement FR-3 and FR-12: the guards of the memory facts", () => {
  type Reading = FillInput["reading"];
  type Fact = { value: unknown; basis: "proof" | "person"; columns: number[] };
  const proof = (value: unknown, ...columns: number[]): Fact => ({ value, basis: "proof", columns });
  const person = (value: unknown, ...columns: number[]): Fact => ({ value, basis: "person", columns });
  const ORDER = proof("dmy", 0);
  /** The engine's own reading of the file with these facts in place of its own. */
  const withFacts = async (facts: Record<string, Fact>, open: string[] = []): Promise<Reading> => {
    const made = await read(statement(words), { tables: { "2": { states: [...PASSED] } } });
    const field = (name: string) => ({ field: name, table: 2, block: null, blocks: true, variants: [] });
    return {
      ...made,
      tables: [{ ...made.tables[0]!, facts }],
      open: open.map(field),
    } as unknown as Reading;
  };
  const marks = async (held: Record<string, unknown>, reading: Reading, more: Partial<FillInput> = {}) =>
    contradicted(
      await fillFromMemory({
        accountId: INPUT.account.id,
        find: async () => found(1, { recall: {}, held: held as never }),
        read: async () => reading,
        person: {},
        reading,
        reads: 1,
        ...more,
      }),
    );

  it("a fact resting on a person's answer is remembered as the person's, never as proof", async () => {
    const reading = await withFacts({ dateOrder: person("dmy", 0), number: proof(".", 2) });
    const rows = new Set(reading.tables[0]!.operations.map(({ row }) => row));
    const { fields } = rememberable(reading, {}, rows, "f0000000-0000-4000-8000-000000000001")[0]!.confirmed;
    expect(fields.dateOrder).toMatchObject({ ground: "person", value: "dmy" });
    expect(fields.number).toMatchObject({ ground: "proof", value: "." });
  });

  it("a person's fact beside a proven one is no contradiction", async () => {
    const held = { dateOrder: { value: "dmy", columns: [1] }, number: { value: ",", columns: [3] } };
    expect(await marks(held, await withFacts({ dateOrder: ORDER, number: person(".", 2) }))).toEqual([]);
  });

  it.each([
    [
      "the sign of money",
      "direction",
      proof({ rule: "reversed" }, 2),
      { value: { rule: "as-marked" }, columns: [3] },
    ],
    ["one sum for two", "amount", proof("single", 2), { value: "debit-credit", columns: [3] }],
    ["a balance in another column", "balance", proof("printed", 4), { value: "printed", columns: [3] }],
    ["a balance where there was none", "balance", proof("printed", 4), { value: "none", columns: [] }],
  ])("%s is marked", async (_, name, fact, held) => {
    expect(await marks({ [name]: held }, await withFacts({ [name]: fact }))).toEqual([[2, name]]);
  });

  it("an earlier mark goes when its field is open again, and is no hint of the open field", async () => {
    const held = { direction: { value: { rule: "as-marked" }, columns: [3] } };
    const facts = { dateOrder: ORDER, direction: proof({ rule: "reversed" }, 2) };
    const prior = await fillFromMemory({
      accountId: INPUT.account.id,
      find: async () => found(1, { recall: {}, held: held as never }),
      read: vi.fn(),
      person: {},
      reading: await withFacts(facts),
      reads: 1,
    });
    expect(contradicted(prior)).toEqual([[2, "direction"]]);
    for (const version of [1, 2]) {
      const reading = await withFacts({ dateOrder: ORDER }, ["direction"]);
      const got = await fillFromMemory({
        accountId: INPUT.account.id,
        find: async () => found(version, { recall: {}, held: {} as never }),
        read: async () => reading,
        person: {},
        reading,
        reads: 1,
        prior,
      });
      expect(got).toEqual([]);
    }
  });
});
