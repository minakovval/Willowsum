// ENG-09@engine FR 9: memory's hints against the account's operations. Pure, over fake ports; every value is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it, vi } from "vitest";
import type { EngineAnswers, EngineReading, EngineTable } from "../../file-parsers/index.ts";
import type { FoundFormat, Recall } from "../../import-recipes/index.ts";
import { fillFromMemory, rememberable, type RememberedTable } from "./account-memory.ts";
import { type AccountOperation, checkAgainstAccount, type CheckInput } from "./account-history.ts";
import { shownRemembered } from "./engine-reading.ts";

interface Line {
  readonly date: string | null;
  readonly amount: string | null;
  readonly text: string;
  readonly balance?: string;
}

const line = (date: string, amount: string, text: string, balance?: string): Line => ({
  date,
  amount,
  text,
  ...(balance !== undefined && { balance }),
});

const tableOf = (lines: readonly Line[], more: Partial<EngineTable> = {}) =>
  ({
    firstRecord: 1,
    columns: [],
    roles: { amount: 2, balance: null, date: 0 },
    operations: lines.map((l, i) => ({
      record: i + 2,
      row: i + 2,
      currency: null,
      balance: null,
      ...l,
    })),
    chronological: null,
    ...more,
  }) as unknown as EngineTable;

const openField = (field: string, variants: EngineAnswers[] = []) => ({
  field,
  table: 1,
  block: null,
  blocks: true,
  variants: variants.map((answers) => ({ answers })),
  example: null,
  unshown: 0,
});

const readingOf = (tables: EngineTable[], open: string[] = []) =>
  ({
    refused: null,
    tables,
    open: open.map((f) => openField(f)),
    rejected: [],
    blocks: [],
    status: { status: "unchecked", groups: [], outOfMovement: [] },
  }) as unknown as EngineReading;

const op = (date: string, amount: string, description: string): AccountOperation => ({
  date,
  amount: new Decimal(amount),
  currency: "EUR",
  description,
});

const THREE = [line("2026-04-03", "-10", "A"), line("2026-04-05", "-5", "B"), line("2026-04-07", "100", "C")];
const SAME = [op("2026-04-03", "-10", "A"), op("2026-04-05", "-5", "B"), op("2026-04-07", "100", "C")];
const flipped = (ops: readonly AccountOperation[]) => ops.map((o) => ({ ...o, amount: o.amount.negated() }));

async function check(
  lines: readonly Line[],
  operations: readonly AccountOperation[] | null,
  more: Partial<CheckInput> & { open?: string[]; table?: Partial<EngineTable>; end?: string } = {},
) {
  const { open = [], table, end = null, ...rest } = more;
  const current = readingOf([tableOf(lines, table)]);
  const got = await checkAgainstAccount({
    current,
    reading: { ...current, open: open.map((f) => openField(f)) },
    skip: new Set(),
    person: {},
    offers: [],
    descriptions: new Map(),
    currency: "EUR",
    debt: false,
    operations: async () => operations,
    previousEnd: async () => end,
    ...rest,
  });
  return { checked: got.checked, differs: [...got.differs].sort() };
}

describe("ENG-09 requirement FR-9: shared operations", () => {
  it("three that agree check the file and take nothing back", async () => {
    expect(await check(THREE, SAME)).toEqual({ checked: true, differs: [] });
  });

  it("under three prove nothing, neither way", async () => {
    expect(await check(THREE, flipped(SAME).slice(0, 2))).toEqual({ checked: false, differs: [] });
  });

  it.each([
    ["another description", { description: "Z" }],
    ["another sum", { amount: new Decimal("-11") }],
    ["another currency", { currency: "USD" }],
    ["another date", { date: "2026-04-04" }],
  ])("%s is not shared", async (_, other) => {
    const operations = [{ ...SAME[0]!, ...other }, SAME[1]!, SAME[2]!];
    expect((await check(THREE, operations)).checked).toBe(false);
  });

  it("the description is compared as the duplicate search does, and as an import keeps it", async () => {
    const lines = [line("2026-04-03", "-10", "  Shop   ONE "), THREE[1]!, line("2026-04-07", "100", "raw")];
    const operations = [op("2026-04-03", "-10", "shop one"), SAME[1]!, op("2026-04-07", "100", "kept")];
    const got = await check(lines, operations, { descriptions: new Map([[4, "Kept"]]) });
    expect(got.checked).toBe(true);
  });

  it("one operation of the account pairs with one row only", async () => {
    const lines = [THREE[0]!, THREE[0]!, THREE[0]!];
    expect((await check(lines, [SAME[0]!, SAME[0]!])).checked).toBe(false);
    expect((await check(lines, [SAME[0]!, SAME[0]!, SAME[0]!])).checked).toBe(true);
  });

  it("a table of another account is not compared", async () => {
    expect((await check(THREE, SAME, { skip: new Set([1]) })).checked).toBe(false);
  });

  it("more operations than are read: not checked", async () => {
    expect(await check(THREE, null)).toEqual({ checked: false, differs: [] });
  });
});

describe("ENG-09 requirement FR-9: what contradicts the stored reading", () => {
  it("AC-10: three of three with the opposite sign take the direction back", async () => {
    expect(await check(THREE, flipped(SAME))).toEqual({ checked: true, differs: ["direction"] });
  });

  it("one chance match contradicts nothing", async () => {
    const operations = [...flipped(SAME.slice(0, 1)), ...SAME.slice(1)];
    expect((await check(THREE, operations)).differs).toEqual([]);
  });

  it("two and more, over half of those compared, do", async () => {
    const operations = [...flipped(SAME.slice(0, 2)), SAME[2]!];
    expect((await check(THREE, operations)).differs).toEqual(["direction"]);
    const half = [...THREE, line("2026-04-09", "-1", "D")];
    const even = [...operations.slice(0, 2), SAME[2]!, op("2026-04-09", "-1", "D")];
    expect((await check(half, even)).differs).toEqual([]);
  });

  const lines = [
    line("2026-05-03", "-10", "A"),
    line("2026-05-04", "-5", "B"),
    line("2026-05-06", "100", "C"),
  ];

  it("another date for the shared operations takes the date order and the main date back", async () => {
    const operations = [
      op("2026-03-05", "-10", "A"),
      op("2026-04-05", "-5", "B"),
      op("2026-06-05", "100", "C"),
    ];
    expect(await check(lines, operations, { open: ["date-order"] })).toEqual({
      checked: true,
      differs: ["date-order", "primary-date"],
    });
  });

  it("day and month are swapped only where the file's order is open", async () => {
    const operations = [
      op("2026-03-05", "-10", "A"),
      op("2026-04-05", "-5", "B"),
      op("2026-06-05", "100", "C"),
    ];
    expect((await check(lines, operations)).checked).toBe(false);
  });

  it("the other date column counts where the main date is open", async () => {
    const current = readingOf([tableOf(THREE)]);
    const plain = readingOf(
      [tableOf(THREE.map((l, i) => ({ ...l, date: `2026-04-2${i}` })))],
      ["primary-date"],
    );
    const operations = SAME.map((o, i) => ({ ...o, date: `2026-04-2${i}` }));
    const got = await check(THREE, operations, { current, reading: plain });
    expect([got.checked, got.differs]).toEqual([true, ["date-order", "primary-date"]]);
  });

  const balanced = [
    line("2026-04-03", "-10", "A", "90"),
    line("2026-04-05", "-5", "B", "85"),
    line("2026-04-07", "100", "C", "185"),
    line("2026-04-09", "-1", "D", "184"),
  ];
  const table = { chronological: [2, 3, 4, 5] };
  const all = [...SAME, op("2026-04-09", "-1", "D")];

  it("a balance that moves against the account's takes the direction and the balance back", async () => {
    expect((await check(balanced, all, { table })).differs).toEqual([]);
    const rising = balanced.map((l) => ({ ...l, balance: String(1000 - Number(l.balance)) }));
    expect((await check(rising, all, { table })).differs).toEqual([
      "balance",
      "balance-meaning",
      "direction",
    ]);
  });

  it("a debt's balance grows with a spend, when that is told", async () => {
    const rising = balanced.map((l) => ({ ...l, balance: String(1000 - Number(l.balance)) }));
    const debt = { tables: { "1": { moneyOrDebt: "debt" as const } } };
    expect((await check(rising, all, { table, debt: true, person: debt })).differs).toEqual([]);
    expect((await check(rising, all, { table, debt: true })).differs).toEqual([]);
  });

  it.each([
    [
      "two columns give the sign",
      { amount: { out: 3, in: 2 }, balance: null },
      ["amount", "balance", "direction"],
    ],
    ["one column does", { amount: 2, balance: null }, ["direction"]],
  ])("the roles go with the sign when %s", async (_, roles, differs) => {
    const offers = [{ table: 1, field: "amount", answers: { tables: { "1": { roles } } } }];
    expect((await check(THREE, flipped(SAME), { offers })).differs).toEqual(differs);
  });
});

describe("ENG-09 requirement FR-9: continuing the previous statement", () => {
  const april = [line("2026-01-04", "-1", "J"), line("2026-12-04", "-2", "K")];
  const open = ["date-order"];

  it("EC-5: only as the other order — the date order is not filled", async () => {
    const got = await check(april, [], { open, end: "2026-03-31" });
    expect(got).toEqual({ checked: false, differs: ["date-order"] });
  });

  it.each([
    ["three days before the last day", "2026-04-04", ["date-order"]],
    ["45 days after it", "2026-02-15", ["date-order"]],
    ["earlier than that", "2026-04-05", []],
    ["later than that", "2026-02-14", []],
  ])("the other order, starting %s", async (_, end, differs) => {
    // As stored the file starts on 4 January; the other way round on 1 April.
    expect((await check(april, [], { open, end })).differs).toEqual(differs);
  });

  it("only the stored order continues: still not checked", async () => {
    expect(await check(april, [], { open, end: "2026-01-01" })).toEqual({ checked: false, differs: [] });
  });

  it("only as the other order, with enough shared and no date against: still marked", async () => {
    const lines = [
      line("2026-01-04", "-10", "A"),
      line("2026-02-04", "-5", "B"),
      line("2026-03-04", "100", "C"),
      line("2026-05-04", "-1", "D"),
    ];
    const operations = [
      ...lines.slice(0, 3).map((l) => op(l.date!, l.amount!, l.text)),
      op("2026-04-05", "-1", "D"),
    ];
    expect(await check(lines, operations, { open, end: "2026-04-02" })).toEqual({
      checked: true,
      differs: ["date-order"],
    });
  });

  it("both orders continue: not checked, whatever is shared", async () => {
    const lines = [
      line("2026-04-05", "-10", "A"),
      line("2026-04-06", "-5", "B"),
      line("2026-04-07", "1", "C"),
    ];
    const operations = lines.map((l) => op(l.date!, l.amount!, l.text));
    expect(await check(lines, operations, { open, end: "2026-04-08" })).toEqual({
      checked: false,
      differs: [],
    });
  });
});

describe("ENG-09 requirement FR-9: the work grows with the rows, not their product", () => {
  const work = async (n: number) => {
    let reads = 0;
    const operations = Array.from({ length: n }, () => ({
      date: "2026-04-03",
      currency: "EUR",
      description: "A",
      get amount() {
        reads++;
        return new Decimal("-10");
      },
    }));
    const rows = Array.from({ length: n }, () => ({
      currency: null,
      balance: null,
      date: "2026-04-03",
      text: "A",
      get amount() {
        reads++;
        return "-10";
      },
    }));
    const table = tableOf([]);
    const full = { ...table, operations: rows as unknown as EngineTable["operations"] };
    const got = await checkAgainstAccount({
      current: readingOf([full]),
      reading: readingOf([full]),
      skip: new Set(),
      person: {},
      offers: [],
      descriptions: new Map(),
      currency: "EUR",
      debt: false,
      operations: async () => operations,
      previousEnd: async () => null,
    });
    expect(got.checked).toBe(true);
    return reads;
  };

  it("5000 rows that look alike take a tenth of the work of 500 times ten, no more", async () => {
    expect(await work(5000)).toBeLessThanOrEqual(10 * (await work(500)));
  });
});

describe("ENG-09 requirement FR-9: the hints after the comparison", () => {
  const dmy: EngineAnswers = { tables: { "1": { dateOrder: "dmy" } } };
  const marked: EngineAnswers = { tables: { "1": { direction: [{ field: "table", value: "as-marked" }] } } };
  const found: FoundFormat = {
    formatId: "format-1",
    version: 1,
    number: 1,
    similarity: 1,
    changed: [],
    recall: rememberable(
      readingOf([tableOf(THREE)]),
      {
        tables: { "1": { ...dmy.tables!["1"], ...marked.tables!["1"], roles: { amount: 2, balance: null } } },
      },
      new Set([2]),
      "f0000000-0000-4000-8000-000000000001",
    )[0]!.confirmed.fields as Recall,
  };
  // The date order is open at once; the direction only under its hint.
  const plain = { ...readingOf([tableOf(THREE)]), open: [openField("date-order", [dmy])] };
  const under = { ...readingOf([tableOf(THREE)]), open: [openField("direction", [marked])] };
  const fill = (operations: CheckInput["operations"], more = {}) => {
    const read = vi.fn(async (answers: EngineAnswers) =>
      answers.tables?.["1"]?.dateOrder ? under : (plain as EngineReading),
    );
    const failed = vi.fn();
    const run = (prior?: readonly RememberedTable[]) =>
      fillFromMemory({
        reads: 4,
        find: async () => found,
        read,
        person: {},
        reading: plain as EngineReading,
        ...(prior && { prior }),
        history: {
          descriptions: new Map(),
          currency: "EUR",
          debt: false,
          operations,
          previousEnd: async () => null,
          failed,
        },
        ...more,
      });
    return { run, read, failed };
  };

  it("a hint taken back is a mark with no answers, and takes those found under hints along", async () => {
    const { run } = fill(async () => flipped(SAME));
    const [table] = await run();
    expect(table!.checked).toBe(true);
    expect(table!.fields).toEqual([
      { field: "date-order", answers: dmy, mark: "as-previous" },
      { field: "direction", answers: {}, mark: "differs-this-time", underHints: true },
    ]);
  });

  it("a batch keeps the mark and what it was compared with, and reads no operations again", async () => {
    const operations = vi.fn(async () => flipped(SAME));
    const { run } = fill(operations);
    const first = await run();
    const again = await run(first);
    expect(again).toEqual(first);
    expect(operations).toHaveBeenCalledTimes(1);
  });

  it("an account that cannot be read leaves the hints, not checked, and says so", async () => {
    const error = new Error("down");
    const { run, failed } = fill(async () => {
      throw error;
    });
    const [table] = await run();
    expect(table!.checked).toBe(false);
    expect(table!.fields.map((f) => f.mark)).toEqual(["as-previous", "as-previous"]);
    expect(failed).toHaveBeenCalledWith(error);
  });

  it("nothing of the earlier operations is in what is kept or shown", async () => {
    const { run } = fill(async () => flipped(SAME));
    const kept = await run();
    const told = JSON.stringify([kept, shownRemembered(plain.open, kept)]);
    for (const value of ["2026-04-0", '"100"', '"C"']) expect(told).not.toContain(value);
  });
});
