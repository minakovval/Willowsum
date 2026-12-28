// ENG-09: security review of PR 2694 — what one file may tell memory. Pure.
import { describe, expect, it, vi } from "vitest";
import type { EngineAnswers, EngineReading, EngineTable } from "../../file-parsers/index.ts";
import { nextFormat } from "../../import-recipes/domain/account-format.ts";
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

  it("a sign by type whose every word held a number leaves no older sign rule in memory", () => {
    const tell = (direction: unknown) =>
      rememberable(
        reading([table(1)]),
        { tables: { "1": { roles, direction } } } as unknown as EngineAnswers,
        new Set([2]),
        FILE,
      )[0]!.confirmed;
    const first = nextFormat(null, tell([{ field: "table", value: "reversed" }]));
    const saved = (first as { content: Parameters<typeof nextFormat>[0] }).content;
    expect(saved!.fields.direction).toBeDefined();
    const digits = "1234".repeat(4);
    const next = nextFormat(saved, tell([{ field: "type", type: `CARD ${digits}`, value: "out" }]));
    const content = "content" in next ? next.content : saved;
    expect(content!.fields.direction).toBeUndefined();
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
