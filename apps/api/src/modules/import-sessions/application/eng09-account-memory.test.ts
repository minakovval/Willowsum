// ENG-09: what account memory is told after «Застосувати» and what it offers for open fields. Pure, over a fake port.
import type { EngineAnswers, EngineOpenField, EngineReading, EngineTable } from "../../file-parsers/index.ts";
import type { Confirmed, FoundFormat, Recall } from "../../import-recipes/index.ts";
import { describe, expect, it, vi } from "vitest";
import { fileTableOf, fillFromMemory, rememberable, type RememberedTable } from "./account-memory.ts";
import { readAnew } from "./engine-read.ts";
import { ParseRefused } from "./parse-budget.ts";
import { shownRemembered } from "./engine-reading.ts";

const ROLES = ["date", "description", "amount", "amount", "balance", "direction", "state", "currency", "fee"];

const table = (firstRecord = 1, more: Partial<EngineTable> = {}): EngineTable => ({
  firstRecord,
  columns: ROLES.map((role, column) => ({ column, header: `h${column}`, role })),
  roles: { amount: 2, balance: 4, date: 0 },
  operations: [
    { row: firstRecord + 1, marks: [] as string[] } as unknown as EngineTable["operations"][number],
  ],
  chronological: null,
  ...more,
});

const reading = (more: Partial<EngineReading> = {}): EngineReading =>
  ({
    refused: null,
    tables: [table()],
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
const open = (field: string, variants: EngineAnswers[] = [], at: number | null = 1): EngineOpenField => ({
  field,
  table: at,
  block: null,
  blocks: true,
  variants: variants.map((answers) => ({ answers })),
  example: null,
  unshown: 0,
});

const told = (answers: EngineAnswers, read = reading()) =>
  rememberable(read, answers, new Set([2]), "f0000000-0000-4000-8000-000000000001")[0]?.confirmed;

/** What memory gives back for the same table: every field as confirmed, in the same columns. */
const found = (confirmed: Confirmed, more: Partial<FoundFormat> = {}): FoundFormat => ({
  formatId: "format-1",
  version: 1,
  number: 1,
  similarity: 1,
  changed: [],
  recall: confirmed.fields as Recall,
  ...more,
});

/** Fills one open field from what was told of `answers`. */
async function offered(field: string, answers: EngineAnswers, variants: EngineAnswers[]) {
  const file = field === "encoding" || field === "delimiter";
  const confirmed = told(answers)!;
  const read = vi.fn(async () => reading());
  const got = await fillFromMemory({
    reads: 4,
    find: async () => found(confirmed),
    read,
    person: {},
    reading: reading({ open: [open(field, variants, file ? null : 1)] }),
  });
  return got[0]?.fields[0]?.answers;
}

describe("ENG-09 requirement FR-12: what is told of a confirmed file", () => {
  const roles = { amount: { out: 3, in: 2 }, balance: null } as const;
  const single = { amount: 2, balance: 4 } as const;
  const cases: [string, string, EngineAnswers, EngineAnswers[]?][] = [
    ["number", "number", own({ roles: single, number: "," })],
    ["date order", "date-order", own({ dateOrder: "dmy" })],
    ["primary date", "primary-date", own({ primaryDate: 1 })],
    ["debit and credit", "amount", own({ roles })],
    ["the balance", "balance", own({ roles: single })],
    [
      "the table's sign",
      "direction",
      own({ roles: single, direction: [{ field: "table", value: "reversed" }] }),
    ],
    ["money or debt", "balance-meaning", own({ moneyOrDebt: "debt" })],
    ["one currency", "currency", own({ currency: { kind: "one", code: "EUR" } })],
    ["currency by row", "currency", own({ currency: { kind: "by-row", rest: null } })],
    ["the fee", "fee", own({ feeIncluded: false })],
    ["a state", "state", own({ states: [{ value: "Reverted", meaning: "void" }] })],
    ["the encoding", "encoding", { encoding: "windows-1251" }],
    ["the delimiter", "delimiter", { delimiter: ";" }],
  ];
  it.each(cases)("%s comes back as the same answer", async (_, field, answers) => {
    const key = {
      number: "number",
      "date-order": "dateOrder",
      "primary-date": "primaryDate",
      amount: "roles",
      balance: "roles",
      direction: "direction",
      "balance-meaning": "moneyOrDebt",
      currency: "currency",
      fee: "feeIncluded",
      state: "states",
    }[field];
    const expected = key ? own({ [key]: (answers.tables!["1"] as Record<string, unknown>)[key] }) : answers;
    expect(await offered(field, answers, [expected])).toEqual(expected);
  });

  it("the type's sign comes back as the same answers", async () => {
    const direction = [{ field: "type", type: "CARD", value: "out" }] as const;
    expect(await offered("direction", own({ direction }), [])).toEqual(own({ direction }));
  });

  it("an answer about a row, the year, a typed sum or a record is never told", () => {
    const answers = own({
      year: 2025,
      direction: [{ field: "row", row: 2, value: "out" }],
      recordClasses: [{ record: 2, value: "operation" }],
      debited: [{ record: 2, value: "1.00" }],
      states: [{ value: "#2", meaning: "void" }],
    });
    expect(told({ ...answers, oldYear: 1999, balance: { closing: "5.00" } })).toBeUndefined();
  });

  it("an answer the engine rejected is not told", () => {
    const answers = own({ dateOrder: "dmy", moneyOrDebt: "debt" });
    const rejected = [{ code: "X", table: 1, field: "dateOrder" }];
    expect(Object.keys(told(answers, reading({ rejected }))!.fields)).toEqual(["balanceMeaning"]);
  });

  it("both a table's and a type's sign: neither is told", () => {
    const direction = [
      { field: "table", value: "as-marked" },
      { field: "type", type: "CARD", value: "out" },
    ];
    expect(told(own({ direction }))).toBeUndefined();
  });

  it("one bad state word loses that word, not the rest", () => {
    const states = [
      { value: "x".repeat(65), meaning: "void" },
      { value: "DE89 3704 0044 0532 0130 00", meaning: "void" },
      { value: "Reverted", meaning: "void" },
    ];
    const fields = told(own({ states, dateOrder: "dmy" }))!.fields;
    expect(fields.states).toMatchObject({ value: [{ value: "Reverted", meaning: "void" }], columns: [7] });
    expect(fields.dateOrder).toBeDefined();
  });

  it("amount and balance are proven by a verified file, and nothing else is", () => {
    const verified = reading({
      status: { status: "verified", groups: [{ status: "verified" }], outOfMovement: [] },
    } as unknown as Partial<EngineReading>);
    const fields = told({}, verified)!.fields;
    expect(Object.keys(fields).sort()).toEqual(["amount", "balance"]);
    expect(fields.amount).toEqual({ ground: "proof", value: "single", columns: [3] });
    expect(told({}, reading())).toBeUndefined();
  });

  it("tables of one look and content are told once; another content has its own source", () => {
    const answers = {
      tables: { "1": { dateOrder: "dmy" }, "9": { dateOrder: "dmy" }, "20": { dateOrder: "mdy" } },
    };
    const read = reading({ tables: [table(1), table(9), table(20), table(30)] });
    const rows = new Set([2, 10, 21, 31]);
    const out = rememberable(read, answers as EngineAnswers, rows, "f0000000-0000-4000-8000-000000000001");
    expect(out).toHaveLength(2);
    expect(out[0]!.source).toBe("f0000000-0000-4000-8000-000000000001");
    expect(out[1]!.source).not.toBe(out[0]!.source);
  });

  it("a table with no operation of the account is not told", () => {
    expect(rememberable(reading(), own({ dateOrder: "dmy" }), new Set([99]), "f")).toEqual([]);
  });

  it("the file table has the headers and no looks", () => {
    const of = fileTableOf(table());
    expect(of.headed).toBe(true);
    expect(of.columns[0]).toEqual({
      header: "h0",
      look: { type: null, dateOrder: null, decimalMark: null, signNotation: null },
    });
    const bare = table(1, { columns: [{ column: 0, header: null, role: null }] });
    expect(fileTableOf(bare).headed).toBe(false);
  });
});

describe("ENG-09 requirement FR-3: what memory offers for open fields", () => {
  const memory = told(
    own({ dateOrder: "dmy", number: ",", moneyOrDebt: "money", roles: { amount: 2, balance: 4 } }),
  )!;

  it("is not offered for a field the person answered", async () => {
    const find = vi.fn(async () => found(memory));
    const got = await fillFromMemory({
      reads: 4,
      find,
      read: async () => reading(),
      person: own({ dateOrder: "mdy" }),
      reading: reading({ open: [open("date-order", [own({ dateOrder: "dmy" })])] }),
    });
    expect(got).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });

  it("a changed column's field has no answer (FR-4)", async () => {
    const got = await fillFromMemory({
      reads: 4,
      find: async () =>
        found(memory, {
          changed: [{ column: 1, saved: null, name: "new" }],
          recall: { dateOrder: { empty: "format-changed" } },
        }),
      read: async () => reading(),
      person: {},
      reading: reading({ open: [open("date-order", [own({ dateOrder: "dmy" })])] }),
    });
    expect(got[0]).toMatchObject({
      changedColumns: [0],
      fields: [{ field: "date-order", answers: {}, mark: "format-changed" }],
    });
  });

  it("ENG-09 requirement FR-4: «no balance column» of a changed table does not hold back the amount", async () => {
    const single = told(own({ roles: { amount: 2, balance: null } }))!;
    const roles = (balance: number | null) => own({ roles: { amount: 2, balance } });
    const offered = async (held: string, variants: EngineAnswers[]) => {
      const got = await fillFromMemory({
        reads: 4,
        find: async () =>
          found(single, {
            changed: [{ column: 1, saved: null, name: "new" }],
            recall: { amount: single.fields.amount as never, balance: { empty: "format-changed" } },
            held: { balance: { value: held, columns: [] } },
          }),
        read: async () => reading(),
        person: {},
        reading: reading({ open: [open("amount", variants)] }),
      });
      return got[0]?.fields.map((f) => f.answers) ?? [];
    };
    expect(await offered("none", [roles(null)])).toEqual([roles(null)]);
    // The engine sees a column that may be the balance: the person says. A printed balance that changed: the same.
    expect(await offered("none", [roles(null), roles(4)])).toEqual([]);
    expect(await offered("none", [roles(4)])).toEqual([]);
    expect(await offered("printed", [roles(null)])).toEqual([]);
  });

  it("an answer the engine rejects is not offered", async () => {
    const got = await fillFromMemory({
      reads: 4,
      find: async () => found(memory),
      read: async () => reading({ rejected: [{ code: "X", table: 1, field: "dateOrder" }] }),
      person: {},
      reading: reading({ open: [open("date-order", [own({ dateOrder: "dmy" })])] }),
    });
    expect(got).toEqual([]);
  });

  it("nothing is offered when the hints refuse the file or lose operations", async () => {
    for (const next of [reading({ refused: "no-transactions" }), reading({ tables: [] })]) {
      const got = await fillFromMemory({
        reads: 4,
        find: async () => found(memory),
        read: async () => next,
        person: {},
        reading: reading({ open: [open("date-order", [own({ dateOrder: "dmy" })])] }),
      });
      expect(got).toEqual([]);
    }
  });

  it("reads the file at most four times, and searches one look once", async () => {
    const words = ["a", "b", "c", "d", "e", "f"];
    const states = words.map((value) => ({ value, meaning: "void" as const }));
    const all = told(own({ states }))!;
    let at = 0;
    // Every reading opens the next word.
    const next = () =>
      reading({
        tables: [table(1), table(9)],
        open: [open("state", [own({ states: [states[at++]!] })])],
      });
    const read = vi.fn(async () => next());
    const find = vi.fn(async () => found(all));
    const got = await fillFromMemory({ find, read, person: {}, reading: next(), reads: 4 });
    expect(read).toHaveBeenCalledTimes(4);
    expect(find).toHaveBeenCalledTimes(1);
    expect(got[0]!.fields).toHaveLength(4);
  });

  it("the batch keeps its version: a later or a deleted one changes nothing (FR-5)", async () => {
    const prior: RememberedTable[] = [
      {
        table: 1,
        format: { id: "format-1", version: 1 },
        number: 1,
        similarity: 1,
        changedColumns: [],
        fields: [{ field: "date-order", answers: own({ dateOrder: "dmy" }), mark: "as-previous" }],
      },
    ];
    for (const now of [
      null,
      found(memory, { version: 2, recall: { number: memory.fields.number as never } }),
    ]) {
      const read = vi.fn(async () => reading());
      const got = await fillFromMemory({
        reads: 1,
        find: async () => now,
        read,
        person: {},
        reading: reading({
          open: [open("date-order", [own({ dateOrder: "dmy" })]), open("number", [own({ number: "," })])],
        }),
        prior,
      });
      expect(got).toEqual(prior);
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("after an answer one more reading at most, and only for a new candidate (FR-5)", async () => {
    const words = ["a", "b", "c"].map((value) => ({ value, meaning: "void" as const }));
    const all = told(own({ states: words }))!;
    let at = 0;
    const next = () => reading({ open: [open("state", [own({ states: [words[at++]!] })])] });
    const read = vi.fn(async () => next());
    const got = await fillFromMemory({
      find: async () => found(all),
      read,
      person: {},
      reading: next(),
      reads: 1,
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(got[0]!.fields).toHaveLength(1);
  });

  it("an answer to another field leaves a hint as it was, one found under hints too (FR-5)", async () => {
    const all = told(
      own({ dateOrder: "dmy", number: ",", moneyOrDebt: "debt" }),
      reading({
        tables: [table(1, { roles: { amount: 2, balance: 4, date: 0 } })],
      }),
    )!;
    // The number's field opens only once the date order is answered.
    const date = open("date-order", [own({ dateOrder: "dmy" })]);
    const money = open("balance-meaning", [own({ moneyOrDebt: "debt" })]);
    const number = open("number", [own({ number: "," })]);
    const memory = {
      ...all,
      fields: { ...all.fields, number: { ground: "person", value: ",", columns: [3] } },
    };
    const find = async () => found(memory as Confirmed);
    const first = await fillFromMemory({
      find,
      read: async (held) =>
        reading({ open: held.tables?.["1"]?.dateOrder ? [date, money, number] : [date, money] }),
      person: {},
      reading: reading({ open: [date, money] }),
      reads: 4,
    });
    expect(first[0]!.fields.map((f) => f.field)).toEqual(["date-order", "balance-meaning", "number"]);
    const read = vi.fn(async () => reading());
    const got = await fillFromMemory({
      find,
      read,
      person: own({ moneyOrDebt: "money" }),
      reading: reading({ open: [date] }),
      prior: first,
      reads: 1,
    });
    expect(read).not.toHaveBeenCalled();
    expect(got).toEqual([{ ...first[0]!, fields: [first[0]!.fields[0], first[0]!.fields[2]] }]);
  });
});

describe("ENG-09 requirement FR-3: the port in the parse step", () => {
  const file = {
    householdId: "h",
    batchId: "b",
    fileId: "f",
    bytes: new Uint8Array(),
    uploadedAt: new Date("2026-04-10T00:00:00Z"),
    accountId: "a",
    account: { currencies: ["EUR"] },
    debt: false,
    old: { events: { events: [], country: null }, checks: { flags: [] } } as never,
  };
  const tx = { decisions: async () => [], previousStatement: async () => null };
  const ports = (on: boolean, find: () => Promise<FoundFormat | null>) => ({
    newEngine: async () => on,
    readEngine: async () => reading({ blocks: [], refused: "too-large" } as never),
    accountMemory: { find },
  });

  it("with the flag off nothing is read", async () => {
    const find = vi.fn(async () => null);
    expect(await readAnew(tx, ports(false, find), file, async () => ({}))).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it("an account of no space of the caller's is not searched, and a failing memory is only logged", async () => {
    const open_ = reading({ blocks: [], open: [open("date-order", [own({ dateOrder: "dmy" })])] } as never);
    const find = vi.fn(async (): Promise<FoundFormat | null> => {
      throw new Error("no key");
    });
    const memoryFailed = vi.fn();
    const given = { ...ports(true, find), readEngine: async () => open_, memoryFailed };
    await readAnew(tx, given, { ...file, accountId: null, account: null }, async () => ({}));
    await readAnew(tx, given, { ...file, account: null }, async () => ({}));
    expect(find).not.toHaveBeenCalled();
    expect(await readAnew(tx, given, file, async () => ({}))).not.toHaveProperty("remembered");
    expect(memoryFailed).toHaveBeenCalledTimes(1);
  });
});

describe("ARC-06@poc FR 4: no time left for the readings with memory's hints", () => {
  const file = {
    householdId: "h",
    batchId: "b",
    fileId: "f",
    bytes: new Uint8Array(),
    uploadedAt: new Date("2026-04-10T00:00:00Z"),
    accountId: "a",
    account: { currencies: ["EUR"] },
    debt: false,
    old: { events: { events: [], country: null }, checks: { flags: [] } } as never,
  };
  const tx = { decisions: async () => [], previousStatement: async () => null };

  it("ARC-06@poc FR 4: the first reading stands with no hint, and the timeout is only logged", async () => {
    const direction = [{ field: "table", value: "reversed" }] as const;
    const first = reading({ blocks: [], open: [open("direction", [own({ direction })])] } as never);
    let reads = 0;
    const memoryFailed = vi.fn();
    const ports = {
      newEngine: async () => true,
      readEngine: async () => {
        if (++reads > 1) throw new ParseRefused("BACKGROUND_PARSE_TIMEOUT");
        return first;
      },
      accountMemory: {
        find: async () => found(told(own({ roles: { amount: 2, balance: null }, direction }))!),
      },
      memoryFailed,
    };
    const got = await readAnew(tx, ports, file, async () => ({}));
    expect(reads).toBe(2);
    expect(got).toHaveProperty("made");
    expect(got).not.toHaveProperty("remembered");
    expect(memoryFailed).toHaveBeenCalledTimes(1);

    // What the file's own proof says against memory was found before that reading, and is still shown.
    reads = 0;
    const facts = { number: { basis: "proof", value: ",", columns: [2] } };
    const proving = reading({ blocks: [], tables: [table(1, { facts } as never)], open: first.open });
    const held = { number: { value: ".", columns: [3] } };
    const confirmed = told(own({ roles: { amount: 2, balance: null }, direction }))!;
    const got2 = await readAnew(
      tx,
      {
        ...ports,
        readEngine: async () => {
          if (++reads > 1) throw new ParseRefused("BACKGROUND_PARSE_TIMEOUT");
          return proving;
        },
        accountMemory: { find: async () => found(confirmed, { held } as never) },
      },
      file,
      async () => ({}),
    );
    expect(got2).toHaveProperty("remembered.0.fields", [
      expect.objectContaining({ field: "number", contradicts: true }),
    ]);
  });
});

describe("ENG-09 requirement FR-1 and EC-9: a sign rule stays with its column", () => {
  const direction = [{ field: "table", value: "reversed" }] as const;
  const net = told(own({ roles: { amount: 2, balance: null }, direction }))!;
  const gross = table(1, { roles: { amount: 3, balance: null, date: 0 } });
  const sign = open("direction", [own({ direction })]);

  it("is not offered for another sum column", async () => {
    const got = await fillFromMemory({
      reads: 4,
      find: async () => found(net),
      read: async () => reading({ tables: [gross] }),
      person: {},
      reading: reading({ tables: [gross], open: [sign] }),
    });
    expect(got).toEqual([]);
  });

  it("the batch's hint goes when the person picks another sum column", async () => {
    const first = await fillFromMemory({
      reads: 4,
      find: async () => found(net),
      read: async () => reading(),
      person: {},
      reading: reading({ open: [sign] }),
    });
    expect(first[0]!.fields.map((f) => f.field)).toEqual(["direction"]);
    for (const next of [[sign], []]) {
      const got = await fillFromMemory({
        reads: 1,
        find: async () => null,
        read: async () => reading({ tables: [gross] }),
        person: own({ roles: { amount: 3, balance: null } }),
        reading: reading({ tables: [gross], open: next }),
        prior: [{ ...first[0]!, fields: [{ ...first[0]!.fields[0]!, underHints: true }] }],
      });
      expect(got).toEqual([]);
    }
  });
});

describe("ENG-09 requirement FR-3: the offers the card is given", () => {
  const entry = (fields: RememberedTable["fields"], at = 1): RememberedTable => ({
    table: at,
    format: { id: "format-1", version: 2 },
    number: 1,
    similarity: 0.75,
    changedColumns: [1],
    fields,
  });
  const offer = (field: string, answers: EngineAnswers = {}) => ({
    field,
    answers,
    mark: "as-previous" as const,
  });
  const word = (value: string, meaning = "void") => own({ states: [{ value, meaning }] });
  const order = offer("date-order", own({ dateOrder: "dmy" }));
  const told = (fields: RememberedTable["fields"]) => ({
    table: 1,
    format: { id: "format-1", version: 2, number: 1 },
    similarity: 0.75,
    changedColumns: [1],
    fields,
  });

  it("only the fields open in the reading, without their columns", () => {
    const hidden = { ...offer("number"), underHints: true as const };
    const bound = { ...order, columns: [1], underHints: true as const };
    const got = shownRemembered([open("date-order")], [entry([bound, hidden])]);
    expect(got).toEqual([told([order])]);
    expect(shownRemembered([open("date-order", [], 9)], [entry([order])])).toEqual([]);
  });

  it("ENG-09 requirement AC-1: an offer of a field not open yet goes with those it stands on", () => {
    const sign = offer("direction", own({ direction: [{ field: "table", value: "reversed" }] }));
    const later = { ...sign, underHints: true as const };
    const fields = shownRemembered([open("date-order")], [entry([order, later])])[0]!.fields;
    expect(fields).toEqual([order, { ...sign, afterHints: true }]);
    // Open by now: an offer like any other.
    const both = [open("date-order"), open("direction")];
    expect(shownRemembered(both, [entry([order, later])])[0]!.fields).toEqual([order, sign]);
    // One it may stand on is not served, or there is none: it is dropped.
    const number = offer("number", own({ number: "," }));
    expect(shownRemembered([open("date-order")], [entry([order, number, later])])).toEqual([told([order])]);
    expect(shownRemembered([open("date-order")], [entry([later])])).toEqual([]);
  });

  it("ENG-09 requirement FR-4: a mark of a field that is not open is not served for being under hints", () => {
    for (const mark of ["format-changed", "differs-this-time"] as const) {
      const hidden = { field: "direction", answers: {}, mark, underHints: true as const };
      expect(shownRemembered([open("date-order")], [entry([order, hidden])])).toEqual([told([order])]);
    }
  });

  it("a field of the file is open for no table", () => {
    const encoding = offer("encoding", { encoding: "utf-8" });
    expect(shownRemembered([open("encoding", [], null)], [entry([encoding])])).toHaveLength(1);
    expect(shownRemembered([open("delimiter", [], null)], [entry([encoding])])).toEqual([]);
  });

  it("a state is offered for its own word; a changed column is marked once (FR-4)", () => {
    const state = open("state", [word("Zetta", "passed"), word("Zetta")]);
    expect(shownRemembered([state], [entry([offer("state", word("Zetta"))])])).toHaveLength(1);
    expect(shownRemembered([state], [entry([offer("state", word("Omega"))])])).toEqual([]);
    const mark = { field: "state", answers: {}, mark: "format-changed" as const };
    expect(shownRemembered([state], [entry([mark, mark])])[0]!.fields).toEqual([mark]);
  });
});

describe("ENG-09 requirement FR-3: memory is of the file's own account", () => {
  const memory = told(own({ dateOrder: "dmy" }))!;
  const block = (value: string | null, basis = "proof") => ({
    id: 1,
    sheets: [],
    marks: [],
    owner: { value, basis },
  });
  const ofBlock = (firstRecord: number, id: number | null) =>
    table(firstRecord, {
      operations: [{ row: 2, block: id, marks: [] } as unknown as EngineTable["operations"][number]],
    });
  const shown = (owner: ReturnType<typeof block>, id: number | null = 1) =>
    reading({
      tables: [ofBlock(1, id), ofBlock(9, null)],
      blocks: [owner] as never,
      open: [
        open("date-order", [own({ dateOrder: "dmy" })]),
        open("date-order", [{ tables: { "9": { dateOrder: "dmy" } } }], 9),
        open("encoding", [{ encoding: "utf-8" }], null),
      ],
    });
  const all = found(memory, { recall: { ...memory.fields, encoding: { value: "utf-8" } } as never });
  const fill = (read: EngineReading, more: { prior?: RememberedTable[] } = {}) =>
    fillFromMemory({
      accountId: "mine",
      find: async () => all,
      read: async () => read,
      person: {},
      reading: read,
      reads: 4,
      ...more,
    });

  it("a table of its own block or of none is offered, with the fields of the file on the first", async () => {
    for (const read of [shown(block("mine")), shown(block("theirs"), null)]) {
      const got = await fill(read);
      expect(got.map((t) => t.table)).toEqual([1, 9]);
      expect(got[0]!.fields.map((f) => f.field)).toEqual(["date-order", "encoding"]);
    }
  });

  it("a table of another, an open or a skipped account is offered nothing, also not from before", async () => {
    const prior = await fill(shown(block("mine")));
    for (const owner of [block("theirs"), block(null, "open"), block("skip", "person")]) {
      const got = await fill(shown(owner), { prior: [...prior] });
      expect(got.map((t) => t.table)).toEqual([9]);
      expect(got[0]!.fields.map((f) => f.field)).toEqual(["date-order"]);
    }
  });

  it("the parse step tells the file's account", async () => {
    const read = shown(block("a"));
    const got = await readAnew(
      { decisions: async () => [], previousStatement: async () => null },
      { newEngine: async () => true, readEngine: async () => read, accountMemory: { find: async () => all } },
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
      },
      async () => ({}),
    );
    expect(got).toHaveProperty("remembered.0.table", 1);
  });
});
