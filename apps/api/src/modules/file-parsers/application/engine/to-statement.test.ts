// ENG-08@engine FR 16: the new engine's reading in the shape the import takes. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { book, oneSheet, row, text, num } from "../../domain/engine/excel/testing.ts";
import { wideRow } from "../../domain/file-accounts.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";
import type { EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "EUR", holds: "money" },
};
const encode = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const both = (bytes: Uint8Array, input: EngineInput = INPUT) => {
  const old = parseStatement(bytes);
  const reading = readEngineFile(bytes, input, {}, zlibUnzip);
  const made = statementOfEngine(old, reading, input.account?.holds ?? null);
  return { old, reading, made: made! };
};

const HEADER = "Date;Description;Amount;Balance";
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const rows = (say: (at: number) => string = (at) => `Shop ${at}`): string[] => {
  let balance = 100000;
  return AMOUNTS.map((amount, at) => {
    balance += amount;
    return `${13 + at}.05.2026;${say(at)};${(amount / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
  });
};
const PROVEN = ["Opening balance;;;1000.00", HEADER, ...rows()];
/** The amounts of the events by their description: a description beside a wrong amount is the failure looked for. */
const pairs = (events: readonly { description: string | null; legs: readonly { amount: string }[] }[]) =>
  events.map((e) => [e.description, e.legs[0]?.amount]);
const EXPECTED = AMOUNTS.map((amount, at) => [`Shop ${at}`, String(amount / 100)]);

describe("ENG-08@engine FR 16: the new reading as a statement", () => {
  it("ENG-08@engine FR 16: money, date, currency and balance come from the new reading", () => {
    const { made, reading } = both(encode(PROVEN));
    expect(reading.status.status).toBe("verified");
    const events = made.parsed.events.events;
    expect(pairs(events)).toEqual(EXPECTED);
    expect(events[0]).toMatchObject({
      row: 3,
      date: "2026-05-13",
      // The file names no currency: the account lends it at the apply, as for the old reading.
      currency: null,
      balance: "990",
      fee: null,
      original: null,
      flags: [],
    });
    expect(events[0]!.currencyAbsent).toBeUndefined();
    expect(made.parsed.events.currencies).toEqual([]);
    expect(made.parsed.checks).toMatchObject({
      currency: null,
      controls: [],
      clarifications: [],
      signs: { rows: [], unconfirmed: [], card: null },
      cardDebt: null,
      flags: [],
      bounds: {
        start: "2026-05-13",
        end: "2026-05-20",
        opening: null,
        closing: "1062",
        currency: null,
      },
      figures: { opening: null, closing: null, debitTotal: null, creditTotal: null },
    });
  });

  it("ENG-08@engine FR 16: nothing of the old reading's money is kept", () => {
    const bytes = encode(PROVEN);
    const old = parseStatement(bytes);
    // The old reading says other sums, dates and a balance: none of them may come through.
    const lying = {
      ...old,
      events: {
        ...old.events,
        events: old.events.events.map((e) => ({
          ...e,
          date: "1999-01-01",
          balance: "7",
          legs: [{ amount: "555", currency: "XXX" }],
          fee: { amount: "9", currency: "XXX" },
        })),
      },
    };
    const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
    const made = statementOfEngine(lying, reading, "money")!;
    expect(made.parsed.events.events).toEqual(statementOfEngine(old, reading, "money")!.parsed.events.events);
  });

  it("ENG-08@engine FR 16: without a proof no closing balance is given and the person is asked to look", () => {
    const { made } = both(
      encode([HEADER.replace(";Balance", ""), ...rows().map((r) => r.replace(/;[^;]*$/, ""))]),
    );
    expect(made.parsed.checks.bounds.closing).toBeNull();
    expect(made.parsed.checks.flags).toContainEqual({ code: "balance-not-checked", severity: "review" });
    expect(made.review).toBe(true);
    expect(made.parsed.checks.engine!.review).not.toBeNull();
  });

  it("ENG-08@engine FR 16: a debt account gets no closing balance", () => {
    const bytes = encode(PROVEN);
    const made = statementOfEngine(
      parseStatement(bytes),
      readEngineFile(bytes, INPUT, {}, zlibUnzip),
      "debt",
    )!;
    expect(made.parsed.checks.bounds.closing).toBeNull();
  });

  it("ENG-08@engine FR 16: a row whose amount, date or currency is open stays as an unread row", () => {
    const bytes = encode([HEADER, "01/05/2026;Shop 0;-10.00;990.00", "02/05/2026;Shop 1;-5.00;985.00"]);
    const { made, reading } = both(bytes, { ...INPUT, account: null });
    expect(reading.open.length).toBeGreaterThan(0);
    const events = made.parsed.events.events;
    expect(events.map((e) => e.row)).toEqual([2, 3]);
    for (const e of events) {
      expect(e.date === null || e.legs.length === 0 || e.legs[0]!.currency === null).toBe(true);
      expect(e.flags.length).toBeGreaterThan(0);
      expect(e.currencyAbsent).toBe(true);
    }
    expect(made.review).toBe(true);
  });

  it("ENG-08@engine FR 16: a pending operation is told as such and is not in the balance", () => {
    const bytes = encode([
      "Date;Description;Amount;Balance;Status",
      ...rows().map((r) => `${r};Completed`),
      "21.05.2026;Taxi;-4.00;;Pending",
    ]);
    const { made } = both(bytes);
    const last = made.parsed.events.events.at(-1)!;
    expect(last).toMatchObject({ bankStatus: "processing", description: "Taxi" });
    if (made.parsed.checks.bounds.closing !== null) expect(made.parsed.checks.bounds.closing).toBe("1062");
  });

  describe("the number of a record and the row of the old reading", () => {
    it("ENG-08@engine FR 16: a CSV with empty lines keeps each description beside its amount", () => {
      const lines = rows();
      const { made } = both(encode(["", HEADER, "", ...lines.slice(0, 3), "", ...lines.slice(3), ""]));
      expect(pairs(made.parsed.events.events)).toEqual(EXPECTED);
    });

    it("ENG-08@engine FR 16: a quoted field over several lines keeps each description beside its amount", () => {
      const { made } = both(encode([HEADER, ...rows((at) => (at === 2 ? `"Shop\n2"` : `Shop ${at}`))]));
      const events = made.parsed.events.events;
      expect(events.map((e) => e.legs[0]!.amount)).toEqual(AMOUNTS.map((a) => String(a / 100)));
      for (const [at, e] of events.entries()) expect(e.description?.replace(/\s/g, " ")).toBe(`Shop ${at}`);
    });

    it("ENG-08@engine FR 16: a row number that points at another row gives none of its texts", () => {
      const bytes = encode(PROVEN);
      const old = parseStatement(bytes);
      const shifted = {
        ...old,
        events: {
          ...old.events,
          events: old.events.events.map((e) => ({ ...e, row: e.row + 1, counterparty: "Other side" })),
        },
      };
      const made = statementOfEngine(shifted, readEngineFile(bytes, INPUT, {}, zlibUnzip), "money")!;
      expect(pairs(made.parsed.events.events)).toEqual(EXPECTED);
      expect(made.parsed.events.events.map((e) => e.counterparty)).toEqual(AMOUNTS.map(() => null));
    });

    it("ENG-08@engine FR 16: a neighbour with the same description lends neither its marks nor its number", () => {
      const bytes = encode(["Opening balance;;;1000.00", HEADER, ...rows(() => "Coffee")]);
      const old = parseStatement(bytes);
      for (const mark of [{ operationId: "OP-1" }, { transferMark: "Transfer" }, { tags: "Trip" }]) {
        const events = old.events.events.map((e) => ({ ...e, ...mark }));
        const made = statementOfEngine(
          { ...old, events: { ...old.events, events } },
          readEngineFile(bytes, INPUT, {}, zlibUnzip),
          "money",
        )!;
        for (const e of made.parsed.events.events) {
          expect(e.description).toBe("Coffee");
          expect(e).not.toHaveProperty(Object.keys(mark)[0]!);
        }
      }
    });

    /** A sheet with the running balance that proves the columns and signs; `lines` are its row numbers. */
    const sheetRows = (
      label: string,
      amounts: readonly number[],
      opening: number,
      lines: readonly number[],
      month = "05",
    ): string => {
      let balance = opening;
      const head = row(
        1,
        text("A1", "Date"),
        text("B1", "Description"),
        text("C1", "Amount"),
        text("D1", "Balance"),
      );
      return [
        head,
        ...amounts.map((amount, at) => {
          balance += amount;
          const line = lines[at]!;
          return row(
            line,
            text(`A${line}`, `${13 + at}.${month}.2026`),
            text(`B${line}`, `${label} ${at}`),
            num(`C${line}`, (amount / 100).toFixed(2)),
            num(`D${line}`, (balance / 100).toFixed(2)),
          );
        }),
      ].join("");
    };
    const LATER = [-1100, -600, 12000, -2100, -800, 1600, -400, -900];
    const lines = AMOUNTS.map((_, at) => at + 2);
    const expected = (label: string, amounts: readonly number[]) =>
      amounts.map((amount, at) => [`${label} ${at}`, String(amount / 100)]);

    it("ENG-08@engine FR 16: a workbook with several sheets keeps each description beside its amount", () => {
      const bytes = book({
        sheets: [
          { name: "May", rows: sheetRows("First", AMOUNTS, 100000, lines) },
          { name: "June", rows: sheetRows("Second", LATER, 106200, lines, "06") },
        ],
      });
      const { made } = both(bytes);
      const found = pairs(made.parsed.events.events);
      expect(found.toSorted()).toEqual(
        [...expected("First", AMOUNTS), ...expected("Second", LATER)].toSorted(),
      );
      expect(new Set(made.parsed.events.events.map((e) => e.row)).size).toBe(16);
    });

    it("ENG-08@engine FR 16: a one-sheet workbook with gaps names the rows as the old reading does", () => {
      const gaps = [3, 6, 7, 8, 9, 12, 13, 14];
      const { made, old } = both(oneSheet(sheetRows("Shop", AMOUNTS, 100000, gaps)));
      expect(made.parsed.events.events.map((e) => e.row)).toEqual(old.events.events.map((e) => e.row));
      expect(pairs(made.parsed.events.events)).toEqual(EXPECTED);
    });
  });

  it("ENG-08@engine FR 16: a row the old reading lacks takes its text from the cells of no number, masked", () => {
    const digits = Array.from({ length: 16 }, (_, at) => (at * 7 + 4) % 10).join("");
    const bytes = encode([HEADER, ...rows((at) => (at === 1 ? `Card ${digits}` : `Shop ${at}`))]);
    const old = parseStatement(bytes);
    const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
    const made = statementOfEngine({ ...old, events: { ...old.events, events: [] } }, reading, "money")!;
    const said = made.parsed.events.events.map((e) => e.description);
    expect(said[0]).toBe("Shop 0");
    expect(said[1]).toContain(digits.slice(-4));
    expect(said[1]).not.toContain(digits);
  });

  it("ENG-08@engine FR 16: the reading kept for later holds no digest of a cell and no whole number", () => {
    const { made, reading } = both(encode(PROVEN));
    expect(reading.tables[0]!.operations[0]!.cells).toBeDefined();
    expect(made.engine.tables[0]!.operations[0]!.cells).toBeUndefined();
    expect(made.engine.engineVersion).toBe(reading.engineVersion);
  });

  it("ENG-08@engine FR 16: a file of several accounts is left to the old reading", () => {
    const bytes = encode(PROVEN);
    const old = parseStatement(bytes);
    const account = { key: "a0", name: "…1111", source: "column", currency: "EUR", period: null, rows: 1 };
    const several = {
      ...old,
      checks: {
        ...old.checks,
        accounts: {
          source: "column" as const,
          accounts: [account, { ...account, key: "a1" }],
          unassigned: 0,
        },
      },
    } as unknown as typeof old;
    const reading: EngineReading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
    expect(statementOfEngine(several, reading, "money")).toBeNull();
  });
});

describe("ENG-08@engine FR 16: a second account of the old reading that is the balance column", () => {
  const bytes = encode(PROVEN);
  const old = parseStatement(bytes);
  const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
  type Event = (typeof old.events.events)[number];
  /** As the old reading of a wide table: each row once for the amounts and once for `second`, numbered so. */
  const wide = (second: (event: Event, at: number) => Partial<Event>): typeof old => {
    const account = { name: "Sum", source: "wide" as const, currency: null, period: null, rowCount: 8 };
    const events = old.events.events.flatMap((event, at) => [
      { ...event, row: wideRow(event.row - 1, 2, 0), balance: null, account: "a0" },
      {
        ...event,
        row: wideRow(event.row - 1, 2, 1),
        balance: null,
        description: "wrong",
        account: "a1",
        ...second(event, at),
      },
    ]);
    return {
      ...old,
      events: { ...old.events, events },
      checks: {
        ...old.checks,
        ...(old.checks.card && { card: { ...old.checks.card, kind: "table" as const } }),
        accounts: {
          source: "wide" as const,
          accounts: [
            { key: "a0", ...account },
            { key: "a1", ...account, name: "Rest" },
          ],
          unassigned: 0,
        },
      },
    };
  };
  const sum = (amount: string) => ({ legs: [{ amount, currency: null }] });
  /** The balance as the old reading may write it: more decimals, and here the other sign. */
  const balanceOf = (event: Event) => sum(`-${event.balance}0`);

  it("ENG-08@engine FR 16: every sum of it is the balance of its row — the new statement stands alone", () => {
    const made = statementOfEngine(wide(balanceOf), reading, "money")!;
    expect(made).not.toBeNull();
    expect(pairs(made.parsed.events.events)).toEqual(EXPECTED);
    expect(made.parsed.checks.accounts).toBeUndefined();
    expect(made.parsed.events.events.every((e) => e.account === undefined)).toBe(true);
    // The card says what the file is without the second account.
    expect(made.parsed.checks.card!.kind).toBe("statement");
  });

  it.each([
    ["one sum is another figure", (e: Event, at: number) => (at === 3 ? sum("5.00") : balanceOf(e))],
    [
      "one row is no operation",
      (e: Event, at: number) => ({ ...balanceOf(e), ...(at === 3 && { row: wideRow(98, 2, 1) }) }),
    ],
    ["one event has no sum", (e: Event, at: number) => (at === 3 ? { legs: [] } : balanceOf(e))],
    ["its sums are the amounts, not the balances", (e: Event) => sum(e.legs[0]!.amount)],
  ])("ENG-08@engine FR 16: %s — the old reading stands", (_, second) => {
    const two = wide(second);
    // The first account holds the amounts, so it is never taken for the balance column.
    expect(statementOfEngine(two, reading, "money")).toBeNull();
  });

  it("ENG-08@engine FR 16: accounts named by a cell or a head line are never the balance column", () => {
    const table = wide(balanceOf);
    const named = (source: "column" | "block"): typeof old => ({
      ...table,
      events: {
        ...table.events,
        events: old.events.events.map((e) => ({ ...e, ...balanceOf(e), account: "a1" })),
      },
      checks: { ...table.checks, accounts: { ...table.checks.accounts!, source } },
    });
    expect(statementOfEngine(named("column"), reading, "money")).toBeNull();
    expect(statementOfEngine(named("block"), reading, "money")).toBeNull();
  });

  it("ENG-08@engine FR 16: a sum of it on a row without a printed balance — the old reading stands", () => {
    const without = {
      ...reading,
      tables: reading.tables.map((table) => ({
        ...table,
        operations: table.operations.map((operation, at) =>
          at === 4 ? { ...operation, balance: null } : operation,
        ),
      })),
    };
    // Every other sum is its row's balance; the running balance has no proof here either.
    const off = wide((event, at) => (at === 4 ? sum("77.00") : balanceOf(event)));
    expect(statementOfEngine(off, without, "money")).toBeNull();
  });

  it("ENG-08@engine FR 16: while the balance column is asked, nothing is explained by it", () => {
    const open = [
      { field: "balance", table: 0, blocks: false, variants: [] },
    ] as unknown as EngineReading["open"];
    expect(statementOfEngine(wide(balanceOf), { ...reading, open }, "money")).toBeNull();
  });
});

describe("ENG-08@engine FR 16: a real account whose sums meet the balance", () => {
  const MOVES = [50000, -1250, -3000, 20000, -4525, -800, 6000, -1900];
  const file = (header: string, opening: number, line: (at: number, sum: string, rest: string) => string) => {
    let balance = opening;
    return encode([
      header,
      ...MOVES.map((move, at) => {
        balance += move;
        return `${10 + at}.05.2026;Shop ${at};${line(at, (move / 100).toFixed(2), (balance / 100).toFixed(2))}`;
      }),
    ]);
  };

  it.each(["Wallet", "Card", "Картка"])(
    "ENG-08@engine FR 16: one operation of an account named in the column %s — the old reading stands",
    (name) => {
      // One running balance for both, from zero: the first operation is its row's balance.
      const { old, reading, made } = both(
        file(`Date;Text;${name};Amount;Balance`, 0, (at, sum, rest) =>
          [at === 0 ? "Savings" : "Main", sum, rest].join(";"),
        ),
      );
      expect(old.checks.accounts).toMatchObject({ source: "column", accounts: [{}, {}] });
      expect(reading.blocks).toHaveLength(1);
      expect(made).toBeNull();
    },
  );

  it("ENG-08@engine FR 16: a column with one sum, equal to the balance of its row — the old reading stands", () => {
    const { old, reading, made } = both(
      file("Date;Text;Cash;Reserve;Rest", 10000, (at, sum, rest) =>
        [sum, at === 4 ? rest : "", rest].join(";"),
      ),
    );
    expect(old.checks.accounts).toMatchObject({ source: "wide", accounts: [{}, {}, {}] });
    expect(reading.open).toEqual([]);
    expect(made).toBeNull();
  });

  it("ENG-08@engine FR 16: the same table without that account — the new statement stands", () => {
    const { old, made } = both(file("Date;Text;Cash;Rest", 10000, (_, sum, rest) => [sum, rest].join(";")));
    expect(old.checks.accounts).toMatchObject({ source: "wide", accounts: [{}, {}] });
    expect(made).not.toBeNull();
  });
});

describe("ENG-08@engine FR 16: a running balance the old events alone prove, while the engine still asks", () => {
  const MOVES = [-1204, 35000, -2750, -4100, 12300];
  /** «1.234» is a thousand here, so the engine asks how numbers are written and reads no operation yet. */
  const dotted = (value: number) => String(value).replace(/\B(?=(\d{3})+$)/g, ".");
  const balances = (moves: readonly number[], opening: number) => {
    let balance = opening;
    return moves.map((move) => (balance += move));
  };
  /** Two amount columns under headings no list knows, oldest row first. */
  const table = (first: readonly number[], second: readonly number[]) =>
    first.map((move, at) => `${10 + at}.03.2026;Kauf ${at};${dotted(move)};${dotted(second[at]!)}`);
  const read = (lines: readonly string[]) => {
    const bytes = encode(["Zz;Qq;Uu;Vv", ...lines]);
    const input: EngineInput = { ...INPUT, account: { id: "acc-1", currency: "ISK", holds: "money" } };
    return { old: parseStatement(bytes), reading: readEngineFile(bytes, input, {}, zlibUnzip) };
  };
  const made = ({ old, reading }: ReturnType<typeof read>) => statementOfEngine(old, reading, "money");
  const proven = table(MOVES, balances(MOVES, 90000));
  type Old = ReturnType<typeof read>["old"];
  type Event = Old["events"]["events"][number];
  const changed = (old: Old, change: (event: Event) => Event): Old => ({
    ...old,
    events: { ...old.events, events: old.events.events.map(change) },
  });

  it.each([
    ["oldest first", proven],
    ["newest first", proven.toReversed()],
  ])("ENG-08@engine FR 16: %s — the new statement stands with its questions", (_, lines) => {
    const file = read(lines);
    // The fixture: the old reading took the balance for a second account, the engine has nothing to compare it with.
    expect(file.old.checks.accounts).toMatchObject({ source: "wide", accounts: [{}, {}] });
    expect(file.reading.tables.flatMap((t) => t.operations)).toEqual([]);
    expect(file.reading.open.map((o) => o.field)).toContain("balance");
    const { parsed, review } = made(file)!;
    expect(review).toBe(true);
    expect(parsed.checks.engine!.open.map((o) => o.field)).toEqual(
      expect.arrayContaining(["number", "amount"]),
    );
    expect(parsed.checks.accounts).toBeUndefined();
    expect(parsed.events.events).toHaveLength(MOVES.length);
    for (const event of parsed.events.events) {
      expect(event.legs).toEqual([]);
      expect(event.account).toBeUndefined();
    }
  });

  it("ENG-08@engine FR 16: one broken link — the old reading stands", () => {
    const off = balances(MOVES, 90000).map((balance, at) => (at === 3 ? balance + 1 : balance));
    expect(made(read(table(MOVES, off)))).toBeNull();
  });

  it("ENG-08@engine FR 16: two real accounts of a wide table — the old reading stands", () => {
    expect(made(read(table(MOVES, [500, -200, 7100, -300, 900])))).toBeNull();
  });

  it.each([
    ["a fixed transfer beside sums that grow by it", [100, 200, 300, 400], [100, 100, 100, 100]],
    ["two values only", [100, 200, 500, 600], [100, 100, 300, 100]],
    ["zeros and one sum", [-20, -20, 30, 30], [0, 0, 50, 0]],
    ["zeros and two sums", [-20, 30, 130, 130], [0, 50, 100, 0]],
  ])("ENG-08@engine FR 16: %s — two accounts, the old reading stands", (_, first, second) => {
    expect(made(read(table(first, second)))).toBeNull();
  });

  it("ENG-08@engine FR 16: fewer than 3 rows prove nothing", () => {
    expect(made(read(proven.slice(0, 2)))).toBeNull();
  });

  it("ENG-08@engine FR 16: a column that never changes proves nothing", () => {
    expect(made(read(table([0, 0, 0, 0], [700, 700, 700, 700])))).toBeNull();
  });

  it("ENG-08@engine FR 16: columns of different currencies prove nothing", () => {
    const { old, reading } = read(proven);
    const other = changed(old, (e) =>
      e.account === "a1" ? { ...e, legs: [{ ...e.legs[0]!, currency: "EUR" }] } : e,
    );
    expect(made({ old: other, reading })).toBeNull();
  });

  it("ENG-08@engine FR 16: a column of two currencies proves nothing", () => {
    const { old, reading } = read(proven);
    const last = old.events.events.findLast((e) => e.account === "a1")!;
    const mixed = changed(old, (e) =>
      e === last ? { ...e, legs: [{ ...e.legs[0]!, currency: "EUR" }] } : e,
    );
    expect(made({ old: mixed, reading })).toBeNull();
  });

  it("ENG-08@engine FR 16: sums on other rows prove nothing", () => {
    const { old, reading } = read(proven);
    const last = old.events.events.findLast((e) => e.account === "a0")!;
    const short = { ...old, events: { ...old.events, events: old.events.events.filter((e) => e !== last) } };
    expect(made({ old: short, reading })).toBeNull();
  });

  it("ENG-08@engine FR 16: two columns that prove each other prove nothing", () => {
    // Each change of one is the other's sum of the later row: which is the balance cannot be told.
    const values = { a0: [16, 8, 4, 2, 5], a1: [-16, -8, -4, -2, 3] };
    const { old, reading } = read(proven);
    const at = { a0: 0, a1: 0 };
    const mutual = changed(old, (e) => {
      const key = e.account as "a0" | "a1";
      return { ...e, legs: [{ amount: String(values[key][at[key]++]), currency: null }] };
    });
    expect(made({ old: mutual, reading })).toBeNull();
  });
});

describe("ENG-05@engine AC 14: the lines of a skipped account", () => {
  const OWNER_OPEN = { field: "owner", table: null, blocks: true };
  const bytes = encode(PROVEN);
  const old = parseStatement(bytes);
  const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
  const block = reading.blocks[0]!;
  const line = (record: number, of: number | null) => ({
    record,
    row: record + 1,
    block: of,
    class: "unrecognised",
    reason: "no-amount",
    marks: ["date-unclear"],
    text: `Line ${record}`,
    cells: [],
  });
  const two: EngineReading = {
    ...reading,
    blocks: [block, { ...block, id: 1, owner: { value: "skip", basis: "person" } }],
    report: [line(20, 1), line(21, null)],
  };

  it("ENG-05@engine AC 14, FR 9: they are in no event and ask for no look, a line of no told account stays", () => {
    const made = statementOfEngine(old, two, "money")!;
    expect(made.parsed.events.events.filter((e) => e.date === null).map((e) => e.row)).toEqual([22]);
    expect(made.parsed.checks.engine!.review!.rows).toEqual([22]);
    expect(made.parsed.checks.accounts).toBeUndefined();
  });

  it("ENG-05@engine FR 12: the one printed closing balance is given to none of several accounts", () => {
    expect(statementOfEngine(old, reading, "money")!.parsed.checks.bounds.closing).toBe("1062");
    const several = { ...reading, blocks: [block, { ...block, id: 1 }] };
    const made = statementOfEngine(old, several, "money")!;
    expect(made.parsed.checks.accounts!.accounts).toHaveLength(2);
    expect(made.parsed.checks.bounds.closing).toBeNull();
  });

  it("IMP-15@engine FR 2: whose a single account is stays asked, «Рахунки» asks it of several only", () => {
    const open = [OWNER_OPEN] as unknown as EngineReading["open"];
    const fields = (blocks: EngineReading["blocks"]) =>
      statementOfEngine(old, { ...reading, open, blocks }, "money")!.parsed.checks.engine!.open;
    expect(fields([block])).toMatchObject([{ field: "owner" }]);
    expect(fields([block, { ...block, id: 1 }])).toEqual([]);
  });

  it("IMP-15@engine FR 2: more accounts in the old reading than the new one sees — the old one stands", () => {
    const account = { name: "Card", source: "wide" as const, currency: null, period: null, rowCount: 8 };
    const wide = {
      ...old,
      checks: {
        ...old.checks,
        accounts: {
          source: "wide" as const,
          accounts: [
            { key: "a0", ...account },
            { key: "a1", ...account },
          ],
          unassigned: 0,
        },
      },
    };
    expect(statementOfEngine(wide, reading, "money")).toBeNull();
  });
});

describe("ENG-06@engine FR 9: a calculated sum in the variants", () => {
  it("ENG-06@engine FR 9: an open field's ready answers give no calculated sum back", () => {
    const bytes = encode([
      "Date;Description;Original amount;Original currency;Billing amount",
      "13.04.2026;a;-12,00;EUR;-12,00",
      "14.04.2026;b;-12,00;GBP;",
    ]);
    const own = {
      currency: { kind: "one" as const, code: "EUR" },
      direction: [{ field: "table" as const, value: "as-marked" as const }],
      debited: [{ record: 2, value: "-14.04", rateDate: "2026-04-14" }],
    };
    const reading = readEngineFile(bytes, INPUT, { tables: { "1": own } }, zlibUnzip);
    const given = reading.open.flatMap((field) =>
      field.variants.map((variant) => variant.answers.tables?.["1"]),
    );
    expect(given.length).toBeGreaterThan(0);
    expect(given.flatMap((answers) => answers?.debited ?? [])).toEqual([]);
  });
});
