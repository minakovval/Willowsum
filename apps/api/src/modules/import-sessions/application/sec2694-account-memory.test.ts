// ENG-09: security review of PR 2694 — what one file may tell memory. Pure.
import { describe, expect, it, vi } from "vitest";
import type { EngineAnswers, EngineReading, EngineTable } from "../../file-parsers/index.ts";
import { fillFromMemory, rememberable } from "./account-memory.ts";
import { readBothAnew } from "./engine-read.ts";

const ROLES = ["date", "amount", "direction"];
const table = (firstRecord: number, name = "h"): EngineTable => ({
  firstRecord,
  columns: ROLES.map((role, column) => ({ column, header: `${name}${column}`, role })),
  roles: { amount: 1, balance: null, date: 0 },
  operations: [
    { row: firstRecord + 1, marks: [] as string[] } as unknown as EngineTable["operations"][number],
  ],
  chronological: null,
});
const reading = (tables: EngineTable[]): EngineReading =>
  ({
    tables,
    blocks: [],
    rejected: [],
    entered: false,
    status: { status: "unchecked", groups: [], outOfMovement: [] },
  }) as unknown as EngineReading;
const FILE = "f0000000-0000-4000-8000-000000000001";
const roles = { amount: 1, balance: null };

describe("ENG-09 requirement FR-1: security of what one file tells", () => {
  it("one file tells at most 20 tables, as many as it is searched for", () => {
    const letters = [..."abcdefghijklmnopqrstuvwxyz"];
    const names = letters.flatMap((a) => letters.slice(0, 4).map((b) => `${a}${b}`));
    const tables = names.map((name, i) => table(1 + 4 * i, name));
    const answers = {
      tables: Object.fromEntries(tables.map((t) => [String(t.firstRecord), { dateOrder: "dmy" }])),
    } as EngineAnswers;
    const rows = new Set(tables.map((t) => t.firstRecord + 1));
    const told = rememberable(reading(tables), answers, rows, FILE);
    expect(told.length).toBeGreaterThan(0);
    expect(told.length).toBeLessThanOrEqual(20);
  });

  it("a sign by type whose every word held a number is told without a word, so memory keeps no older rule", () => {
    const direction = [{ field: "type", type: `CARD ${"1234".repeat(4)}`, value: "out" }];
    const answers = { tables: { "1": { roles, direction } } } as unknown as EngineAnswers;
    const [told] = rememberable(reading([table(1)]), answers, new Set([2]), FILE);
    expect(told!.confirmed.fields.direction).toEqual({
      ground: "person",
      value: { rule: "type", types: [] },
      columns: [3],
    });
  });

  it("one file is searched for at most 20 different tables", async () => {
    const tables = Array.from({ length: 60 }, (_, i) =>
      table(1 + 4 * i, "abcdefgh"[i % 8]! + "klmnopqr"[i >> 3]!),
    );
    const open = tables.map((t) => ({
      field: "date-order",
      table: t.firstRecord,
      block: null,
      blocks: true,
      variants: [],
      example: null,
      unshown: 0,
    }));
    const find = vi.fn(async () => null);
    const read = { ...reading(tables), refused: null, open } as unknown as EngineReading;
    await fillFromMemory({ find, read: async () => read, person: {}, reading: read, reads: 4 });
    expect(find).toHaveBeenCalledTimes(20);
  });

  it("with the flag off an answered file is read by no engine and searched for in no memory", async () => {
    const readBoth = vi.fn();
    const find = vi.fn();
    const ports = { newEngine: async () => false, readBoth, readEngine: vi.fn(), accountMemory: { find } };
    const call = readBothAnew as unknown as (...args: unknown[]) => Promise<unknown>;
    expect(await call({}, ports, { householdId: "space", bytes: new Uint8Array() }, {}, {})).toBeNull();
    expect([readBoth.mock.calls, find.mock.calls]).toEqual([[], []]);
  });
});

describe("ENG-09 requirement FR-1, FR-4 and EC-9: a hint stays with the column it was given for", () => {
  const NAMES = ["Date", "Net", "Gross", "Kind", "Status", "Status 2"];
  const own = (answers: unknown) => ({ tables: { "1": answers } }) as EngineAnswers;
  const shaped = (roles: (string | null)[], amount: number | null = 1): EngineTable => ({
    ...table(1),
    columns: NAMES.map((header, column) => ({ column, header, role: roles[column] ?? null })),
    roles: { amount, balance: null, date: 0 },
  });
  const field = (name: string, variants: EngineAnswers[] = []) => ({
    field: name,
    table: 1,
    block: null,
    blocks: true,
    variants: variants.map((answers) => ({ answers })),
    example: null,
    unshown: 0,
  });
  const asked = (t: EngineTable, open: ReturnType<typeof field>[]) =>
    ({ ...reading([t]), refused: null, open }) as unknown as EngineReading;
  const fill = (recall: unknown, shown: EngineReading, more = {}) =>
    fillFromMemory({
      find: async () =>
        ({ formatId: "f", version: 1, number: 1, similarity: 1, changed: [], recall }) as never,
      read: async () => shown,
      person: {},
      reading: shown,
      reads: 4,
      ...more,
    });
  const held = (value: unknown, columns: number[]) => ({ ground: "person", value, columns });

  it("a hidden hint of a sign goes when the person picks another sum, while another field is open", async () => {
    const shown = asked(shaped(["date", null, "amount"], 2), [field("date-order")]);
    const hint = {
      field: "direction",
      answers: own({ direction: [{ field: "table", value: "reversed" }] }),
      mark: "as-previous" as const,
      columns: [2],
      underHints: true as const,
    };
    const prior = (columns: number[]) => [
      {
        table: 1,
        format: { id: "f", version: 1 },
        number: 1,
        similarity: 1,
        changedColumns: [],
        fields: [{ ...hint, columns }],
      },
    ];
    const person = own({ roles: { amount: 2, balance: null } });
    expect(await fill({}, shown, { person, prior: prior([3]) })).toHaveLength(1);
    expect(await fill({}, shown, { person, prior: prior([2]) })).toEqual([]);
  });

  it("state words and a sign by type are not offered for another column", async () => {
    const states = own({ states: [{ value: "Zetta", meaning: "void" }] });
    const recall = {
      states: held([{ value: "Zetta", meaning: "void" }], [5]),
      direction: held({ rule: "type", types: [{ value: "Foo", side: "out" }] }, [4]),
    };
    const open = [field("state", [states]), field("direction")];
    const fields = async (roles: (string | null)[]) =>
      (await fill(recall, asked(shaped(roles), open))).flatMap((t) => t.fields.map((f) => f.field));
    expect(await fields(["date", "amount", null, "direction", "state", null])).toEqual([
      "state",
      "direction",
    ]);
    expect(await fields(["date", "amount", null, null, "direction", "state"])).toEqual([]);
  });

  it("a changed sum column is not filled by the answer about the balance", async () => {
    const roles = own({ roles: { amount: 1, balance: 2 } });
    const shown = asked(shaped(["date"], null), [field("balance", [roles])]);
    const balance = held("printed", [3]);
    expect(await fill({ amount: held("single", [2]), balance }, shown)).toHaveLength(1);
    expect(await fill({ amount: { empty: "format-changed" }, balance }, shown)).toEqual([]);
  });
});
