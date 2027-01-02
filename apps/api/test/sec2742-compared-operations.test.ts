// Security review of #2742 (ENG-09@engine FR 9): which operations are compared, and guards no test held. Invented values.
import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it, vi } from "vitest";
import { zlibUnzip } from "../src/modules/file-parsers/adapters/excel/unzip.ts";
import { readEngineFile } from "../src/modules/file-parsers/application/engine/read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineReading } from "../src/modules/file-parsers/index.ts";
import type { FoundFormat } from "../src/modules/import-recipes/index.ts";
import type { ImportCandidate, ImportCandidatesQuery } from "../src/modules/transactions/index.ts";
import { checkAgainstAccount } from "../src/modules/import-sessions/application/account-history.ts";
import {
  fillFromMemory,
  type RememberedTable,
} from "../src/modules/import-sessions/application/account-memory.ts";
import { readAnew } from "../src/modules/import-sessions/application/engine-read.ts";

// One sign only: with both in the file the sign is not asked at all (ENG-05@engine FR 7).
const LINES = [
  "Date;Description;Amount",
  "03.04.2026;A;-10.00",
  "05.04.2026;B;-5.00",
  "07.04.2026;C;-100.00",
];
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

const stored = (id: number, date: string, amount: string, description: string, more = {}) =>
  ({
    transactionId: String(id).padStart(6, "0"),
    date,
    amount: Money.of(amount, "EUR"),
    description,
    source: "imported",
    hidden: false,
    merged: false,
    ...more,
  }) as unknown as ImportCandidate;
const SAME = [
  stored(1, "2026-04-03", "-10", "A"),
  stored(2, "2026-04-05", "-5", "B"),
  stored(3, "2026-04-07", "-100", "C"),
];

const file = {
  householdId: "h",
  batchId: "b",
  fileId: "f",
  bytes: Buffer.from(LINES.join("\r\n")),
  uploadedAt: new Date("2026-12-26T00:00:00Z"),
  accountId: "a",
  account: { currencies: ["EUR"] },
  debt: false,
  old: { events: { events: [], country: null }, checks: { flags: [] } } as never,
};

/** The hints of the file against these stored operations, given in pages as the database gives them. */
async function hints(all: readonly ImportCandidate[]) {
  const page = vi.fn(async (_household: string, query: ImportCandidatesQuery) => {
    const from = query.after ? all.findIndex((t) => t.transactionId === query.after!.id) + 1 : 0;
    return all.slice(from, from + query.limit);
  });
  const got = await readAnew(
    { decisions: async () => [], previousStatement: async () => null },
    {
      newEngine: async () => true,
      readEngine: async (bytes: Uint8Array, input: EngineInput, answers: EngineAnswers) =>
        readEngineFile(bytes, input, answers, zlibUnzip),
      accountMemory: { find: async () => found },
      accountOperations: { page },
    },
    file,
    async () => ({}),
  );
  const [table] = (got as { remembered?: readonly RememberedTable[] }).remembered ?? [];
  return {
    page,
    checked: table?.checked,
    direction: table?.fields.find((f) => f.field === "direction")?.mark,
  };
}

describe("sec2742: ENG-09 requirement FR-9, the operations compared", () => {
  it("only the file's household and account are asked, for the file's days", async () => {
    const { page, checked, direction } = await hints(SAME);
    expect([checked, direction]).toEqual([true, "as-previous"]);
    expect(page).toHaveBeenCalledTimes(1);
    const [household, query] = page.mock.calls[0]!;
    expect(household).toBe("h");
    expect(query.accountId).toBe("a");
  });

  it.each([
    ["typed by hand", { source: "manual" }],
    ["hidden", { hidden: true }],
    ["merged into another", { merged: true }],
    ["failed at the bank", { bankStatus: "failed" }],
  ])("one %s is not compared", async (_, more) => {
    expect((await hints([...SAME.slice(0, 2), { ...SAME[2]!, ...more } as ImportCandidate])).checked).toBe(
      false,
    );
  });

  it("the bank's sum is compared, not the one a person corrected", async () => {
    const corrected = SAME.map((t) => ({ ...t, amount: Money.of("1", "EUR"), bankAmount: t.amount }));
    expect((await hints(corrected)).checked).toBe(true);
  });

  it("every page is read, and over the ceiling nothing is compared", async () => {
    const other = (n: number) =>
      Array.from({ length: n }, (_, i) => stored(10 + i, "2026-04-03", "-1", `other ${i}`));
    const paged = await hints([...other(5_000), ...SAME]);
    expect(paged.page).toHaveBeenCalledTimes(2);
    expect(paged.checked).toBe(true);
    const over = await hints([...SAME, ...other(60_000)]);
    expect(over.checked).toBe(false);
    expect(over.page.mock.calls.length).toBeLessThanOrEqual(5);
  });
});

describe("sec2742: ENG-09 requirement FR-9, what a contradiction takes back", () => {
  const opened = (fields: readonly string[]) =>
    fields.map((field) => ({
      field,
      table: 1,
      block: null,
      blocks: true,
      variants: [
        {
          answers: {
            tables: {
              "1":
                field === "date-order"
                  ? { dateOrder: "dmy" }
                  : { direction: [{ field: "table", value: "as-marked" }] },
            },
          },
        },
      ],
      example: null,
      unshown: 0,
    }));
  const reading = (dates: readonly string[], amounts: readonly string[], fields: readonly string[]) =>
    ({
      refused: null,
      tables: [
        {
          firstRecord: 1,
          columns: [],
          roles: { amount: 2, balance: null, date: 0 },
          operations: dates.map((date, i) => ({
            record: i + 2,
            row: i + 2,
            date,
            amount: amounts[i],
            text: "ABC"[i],
            currency: null,
            balance: null,
          })),
          chronological: null,
        },
      ],
      open: opened(fields),
      rejected: [],
      blocks: [],
      status: { status: "unchecked", groups: [], outOfMovement: [] },
    }) as unknown as EngineReading;
  const dates = ["2026-04-03", "2026-04-05", "2026-04-07"];
  const history = (days: readonly string[]) => ({
    descriptions: new Map(),
    currency: "EUR",
    debt: false,
    operations: async () =>
      days.map((date, i) => ({ date, amount: new Decimal(i + 1), currency: "EUR", description: "ABC"[i]! })),
    previousEnd: async () => null,
  });
  const amounts = ["1", "2", "3"];
  const recall = {
    ...found,
    recall: {
      dateOrder: { value: "dmy", columns: [1] },
      direction: { value: { rule: "as-marked" }, columns: [3] },
    },
  } as unknown as FoundFormat;
  const swapped = ["2026-03-04", "2026-05-04", "2026-07-04"];
  const fill = (prior?: readonly RememberedTable[]) =>
    fillFromMemory({
      reads: 4,
      find: async () => recall,
      read: async (answers) => reading(dates, amounts, answers.tables?.["1"]?.dateOrder ? ["direction"] : []),
      person: {},
      reading: reading(dates, amounts, ["date-order"]),
      ...(prior && { prior }),
      history: history(swapped),
    });

  it("the hint itself is no longer offered, nor one found under it", async () => {
    const [table] = await fill();
    expect(table!.fields).toEqual([{ field: "date-order", answers: {}, mark: "differs-this-time" }]);
  });

  it("nor one an earlier reading found under it", async () => {
    const dmy = { tables: { "1": { dateOrder: "dmy" } } } as EngineAnswers;
    const direction = {
      tables: { "1": { direction: [{ field: "table", value: "as-marked" }] } },
    } as EngineAnswers;
    const before = { ...(await fill())[0]! };
    delete (before as { checked?: boolean }).checked;
    const [table] = await fill([
      {
        ...before,
        fields: [
          { field: "date-order", answers: dmy, mark: "as-previous" },
          { field: "direction", answers: direction, mark: "as-previous", underHints: true },
        ],
      },
    ]);
    expect(table!.fields).toEqual([{ field: "date-order", answers: {}, mark: "differs-this-time" }]);
  });

  const compare = (current: EngineReading, operations: readonly (readonly [string, string])[]) =>
    checkAgainstAccount({
      ...history([]),
      current,
      reading: current,
      skip: new Set(),
      person: {},
      offers: [],
      operations: async () =>
        operations.map(([date, amount], i) => ({
          date,
          amount: new Decimal(amount),
          currency: "EUR",
          description: "ABC"[i]!,
        })),
    });

  it("sums that differ by a cent, or past what a float holds, are not shared", async () => {
    const at = (sums: readonly string[]) => sums.map((s, i) => [dates[i]!, s] as const);
    const cents = reading(dates, ["1.01", "2.01", "3.01"], []);
    expect((await compare(cents, at(["1", "2", "3"]))).checked).toBe(false);
    const long = reading(dates, ["90071992547409.931", "90071992547409.932", "90071992547409.933"], []);
    const near = at(["90071992547409.9311", "90071992547409.9321", "90071992547409.9331"]);
    expect((await compare(long, near)).checked).toBe(false);
  });

  it("one balance that moves the other way contradicts nothing", async () => {
    const current = reading(dates, ["-10", "-5", "100"], []);
    const [table] = current.tables;
    const balances = ["90", "95", null];
    const told = {
      ...current,
      tables: [
        {
          ...table!,
          chronological: [2, 3, 4],
          operations: table!.operations.map((o, i) => ({ ...o, balance: balances[i] ?? null })),
        },
      ],
    } as EngineReading;
    const got = await compare(told, [
      [dates[0]!, "-10"],
      [dates[1]!, "-5"],
      [dates[2]!, "100"],
    ]);
    expect([got.checked, [...got.differs]]).toEqual([true, []]);
  });
});
