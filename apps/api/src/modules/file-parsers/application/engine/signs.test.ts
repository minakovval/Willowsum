// Signs that only the marks or the number formats show, read through the whole engine (ENG-06@engine FR 3, ENG-05@engine
// FR 7, ENG-13@engine FR 7). Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { num, oneSheet, row, text } from "../../domain/engine/excel/testing.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineReading } from "./types.ts";

const input = (holds: "money" | "debt" = "money"): EngineInput => ({
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "EUR", holds },
});
const read = (file: Uint8Array, answers: EngineAnswers = {}, of = input()): EngineReading =>
  readEngineFile(file, of, answers, zlibUnzip);

/** In cents; the account starts 2000.00 below zero and never gets above it, or 1000.00 above. */
const AMOUNTS = [-1000, -500, 10_000, -2000, -700, 1500, -300, -800];
const RED = -200_000;
const BLACK = 100_000;
const DATES = AMOUNTS.map((_, at) => `2026-05-${13 + at}`);
const day = (at: number) => `${13 + at}.05.2026`;
const money = (cents: number) => (cents / 100).toFixed(2);
/** `[amount, balance]` of every row, in cents, both signed. */
const moves = (start: number) => {
  let balance = start;
  return AMOUNTS.map((amount) => [amount, (balance += amount)] as const);
};
const signed = (sign: 1 | -1 = 1) => AMOUNTS.map((cents, at) => [DATES[at], String((sign * cents) / 100)]);
const balances = (start: number, sign: 1 | -1 = 1) =>
  moves(start).map(([, balance]) => String((sign * balance) / 100));
const operations = (reading: EngineReading) => reading.tables.flatMap((table) => table.operations);
const amounts = (reading: EngineReading) => operations(reading).map(({ date, amount }) => [date, amount]);
const printed = (reading: EngineReading) => operations(reading).map(({ balance }) => balance);
const asked = (reading: EngineReading) =>
  reading.open.filter(({ blocks }) => blocks).map(({ field }) => field);
const nothing = AMOUNTS.map((_, at) => [DATES[at], null]);
const rule = (value: "as-marked" | "reversed", table = 1): EngineAnswers => ({
  tables: { [table]: { direction: [{ field: "table", value }] } },
});

/** Unsigned amounts beside a column of marks, unsigned balances. */
const marked = (start: number, out: string, into: string, header = "D/C", before: string[] = []) =>
  new TextEncoder().encode(
    [
      ...before,
      `Date;Description;Amount;${header};Balance`,
      ...moves(start).map(
        ([amount, balance], at) =>
          `${day(at)};Shop ${at};${money(Math.abs(amount))};${amount < 0 ? out : into};${money(Math.abs(balance))}`,
      ),
    ].join("\n"),
  );

describe("marks on an overdrawn account", () => {
  it.each([
    ["D/C", "D", "C"],
    ["DR./CR.", "DR.", "CR."],
  ])(
    "ENG-06@engine FR 3: %s against unsigned balances is one question for the whole table",
    (header, out, into) => {
      const file = marked(RED, out, into, header);
      const before = read(file);
      expect(asked(before)).toEqual(["direction"]);
      expect(amounts(before)).toEqual(nothing);
      const [first, second] = before.open[0]!.variants;
      expect([first!.answers, second!.answers]).toEqual([rule("as-marked"), rule("reversed")]);
      expect(first!.reads).toMatchObject([{ record: 1, amount: "-10", balance: "-2010" }]);
      expect(second!.reads).toMatchObject([{ record: 1, amount: "10", balance: "2010" }]);

      const taken = read(file, first!.answers);
      expect(asked(taken)).toEqual([]);
      expect(taken.rejected).toEqual([]);
      expect(amounts(taken)).toEqual(signed());
      expect(printed(taken)).toEqual(balances(RED));
      const turned = read(file, second!.answers);
      expect(amounts(turned)).toEqual(signed(-1));
      expect(printed(turned)).toEqual(balances(RED, -1));
    },
  );

  it("ENG-06@engine FR 3: an answer on one row leaves no other row opposite: the question stays", () => {
    const file = marked(RED, "D", "C");
    const after = read(file, { tables: { 1: { direction: [{ field: "row", row: 2, value: "out" }] } } });
    expect(after.rejected).toMatchObject([{ code: "DIRECTION_NO_FIELD" }]);
    expect(asked(after)).toEqual(["direction"]);
    expect(amounts(after)).toEqual(nothing);
  });

  it.each(["2000.00", "-2000.00"])(
    "ENG-05@engine FR 7: with the opening balance %s printed, the taken marks add up",
    (opening) => {
      const file = marked(RED, "D", "C", "D/C", [`Opening balance;;;;${opening}`]);
      expect(asked(read(file))).toEqual(["direction"]);
      const taken = read(file, rule("as-marked", 2));
      expect(amounts(taken)).toEqual(signed());
      expect(printed(taken)).toEqual(balances(RED));
      expect(taken.status.status).toBe("verified");
    },
  );

  it("ENG-05@engine FR 7: words of debit and credit ask money or debt first, then keep the marks", () => {
    const file = marked(RED, "Debit", "Credit", "Type");
    expect(asked(read(file))).toEqual(["money-or-debt"]);
    const money: EngineAnswers = { tables: { 1: { moneyOrDebt: "money" } } };
    const next = read(file, money);
    expect(asked(next)).toEqual(["direction"]);
    expect(amounts(next)).toEqual(nothing);
    const taken = read(file, {
      tables: { 1: { moneyOrDebt: "money", direction: [{ field: "table", value: "as-marked" }] } },
    });
    expect(asked(taken)).toEqual([]);
    expect(amounts(taken)).toEqual(signed());
    expect(printed(taken)).toEqual(balances(RED));
  });

  it("ENG-05@engine FR 7: on a debt account the balance keeps the meaning the person gave it", () => {
    // The marks of the card are the other way round than its debt moves.
    const file = marked(RED, "C", "D");
    const debt: EngineAnswers = { tables: { 1: { moneyOrDebt: "debt" } } };
    const before = read(file, debt, input("debt"));
    expect(asked(before)).toEqual(["direction"]);
    expect(amounts(before)).toEqual(nothing);
    const taken = read(
      file,
      { tables: { 1: { moneyOrDebt: "debt", direction: [{ field: "table", value: "as-marked" }] } } },
      input("debt"),
    );
    expect(taken.rejected).toEqual([]);
    expect(amounts(taken)).toEqual(signed(-1));
    // A debt below zero: the card was paid over.
    expect(printed(taken)).toEqual(balances(RED));
  });

  it("ENG-06@engine FR 3: a positive account that agrees with its marks is not asked", () => {
    const reading = read(marked(BLACK, "D", "C"));
    expect(asked(reading)).toEqual([]);
    expect(amounts(reading)).toEqual(signed());
    expect(printed(reading)).toEqual(balances(BLACK));
  });

  it("ENG-06@engine FR 3: where only some rows contradict, those rows stay asked", () => {
    const lines = new TextDecoder().decode(marked(BLACK, "D", "C")).replace(";100.00;C;", ";100.00;D;");
    const reading = read(new TextEncoder().encode(lines));
    expect(asked(reading)).toEqual(["direction"]);
    // ENG-08@engine FR 2: the row is asked with ready variants of its own side.
    expect(reading.open[0]!.variants.map(({ answers }) => answers.tables![1]!.direction![0]!.field)).toEqual([
      "row",
      "row",
    ]);
  });
});

describe("a printed plus beside the marks", () => {
  it("ENG-06@engine FR 3: a plus on the money in does not let one row answer turn the other rows", () => {
    const lines = new TextDecoder().decode(marked(RED, "D", "C")).replace(/;([\d.]+);C;/g, ";+$1;C;");
    const file = new TextEncoder().encode(lines);
    const before = read(file);
    expect(asked(before)).toEqual(["direction"]);
    expect(before.open[0]!.variants.map(({ answers }) => answers)).toEqual([
      rule("as-marked"),
      rule("reversed"),
    ]);
    const after = read(file, { tables: { 1: { direction: [{ field: "row", row: 1, value: "out" }] } } });
    expect(amounts(after)).toEqual(nothing);
    expect(amounts(read(file, rule("as-marked")))).toEqual(signed());
  });
});

/** The rows with the mark of some turned or blank, a row left out, or other amounts. */
const flawed = (
  start: number,
  flaw: { wrong?: number[]; blank?: number; skip?: number; amounts?: readonly number[] } = {},
) => {
  let balance = start;
  const rows = (flaw.amounts ?? AMOUNTS).map((amount, at) => {
    balance += amount;
    const out = amount < 0 !== !!flaw.wrong?.includes(at);
    const mark = flaw.blank === at ? "" : out ? "D" : "C";
    return `${day(at)};Shop ${at};${money(Math.abs(amount))};${mark};${money(Math.abs(balance))}`;
  });
  rows.splice(flaw.skip ?? rows.length, flaw.skip === undefined ? 0 : 1);
  return new TextEncoder().encode(["Date;Description;Amount;D/C;Balance", ...rows].join("\n"));
};
const taken = (value: "as-marked" | "reversed", row?: number): EngineAnswers => ({
  tables: {
    1: {
      roles: { amount: 2, balance: 4 },
      direction: [row ? { field: "row", row, value: "out" } : { field: "table", value }],
    },
  },
});
/** The amounts as their marks say, the marks of `wrong` rows turned. */
const byMarks = (wrong: number[] = [], amounts: readonly number[] = AMOUNTS) =>
  amounts.map((cents, at) => [DATES[at], String((wrong.includes(at) ? -cents : cents) / 100)]);
/** No row has a sign against its mark: each is as marked, or has no sign yet. */
const unturned = (reading: EngineReading, marks = byMarks()) => {
  const expected = new Map(marks.map(([date, amount]) => [date, amount]));
  for (const [date, amount] of amounts(reading))
    if (amount !== null) expect(amount).toBe(expected.get(date!));
};

describe("marks that only some rows contradict", () => {
  it("ENG-06@engine FR 3: one wrong mark on an overdrawn account leaves the table one question", () => {
    const file = flawed(RED, { wrong: [3] });
    const before = read(file);
    expect(asked(before)).toEqual(["direction"]);
    expect(amounts(before)).toEqual(nothing);
    expect(before.open[0]!.variants.map(({ answers }) => answers)).toEqual([
      rule("as-marked"),
      rule("reversed"),
    ]);
    const one = read(file, taken("as-marked", 2));
    expect(asked(one)).toEqual(["direction"]);
    expect(amounts(one)).toEqual(nothing);
    const whole = read(file, rule("as-marked"));
    expect(amounts(whole)).toEqual(byMarks([3]));
    expect(printed(whole)).toEqual(balances(RED));
    expect(whole.status.status).not.toBe("verified");
  });

  it("ENG-06@engine FR 3: one wrong mark on a positive account is asked on that row alone", () => {
    const file = flawed(BLACK, { wrong: [3] });
    const before = read(file);
    expect(asked(before)).toEqual(["direction"]);
    // The first row has no link to check it; the fourth is asked for its mark.
    const unsure = (rows: number[]) =>
      signed().map(([date, amount], at) => [date, rows.includes(at) ? null : amount]);
    expect(amounts(before)).toEqual(unsure([0, 3]));
    const answer = { field: "row", row: 4, value: "out" } as const;
    const kept = read(file, { tables: { 1: { direction: [answer] } } });
    expect(kept.rejected).toEqual([]);
    expect(amounts(kept)).toEqual(unsure([0]));
    expect(asked(kept)).toEqual(["direction"]);
  });

  it.each([
    ["from plus to minus", 1500, [-1000, -500, -1000, -2000, -700, -1500, -300, -800]],
    ["from minus to plus", -1500, [1000, 500, 1000, 2000, 700, 1500, 300, 800]],
    ["through zero itself", 2000, [-1000, -1000, -1000, -2000, -700, -1500, -300, -800]],
  ])("ENG-06@engine FR 3: a balance that crosses %s turns no mark silently", (_, start, moved) => {
    const file = flawed(start, { amounts: moved });
    const marks = byMarks([], moved);
    for (const answers of [{}, taken("as-marked")]) {
      const reading = read(file, answers);
      unturned(reading, marks);
      expect(reading.status.status).not.toBe("verified");
      if (amounts(reading).some(([, amount]) => amount === null))
        expect(asked(reading).length).toBeGreaterThan(0);
    }
  });

  it.each([
    ["overdrawn", RED],
    ["positive", BLACK],
  ])("ENG-06@engine FR 3: a row left out of an %s account turns no mark silently", (_, start) => {
    const file = flawed(start, { skip: 3 });
    const before = read(file, { tables: { 1: { roles: { amount: 2, balance: 4 } } } });
    expect(asked(before)).toEqual(["direction"]);
    expect(amounts(before).every(([, amount]) => amount === null)).toBe(true);
    // Most links refute the marks of the overdrawn one: the whole table can be told.
    // The whole table where it can be told, else the first such row (ENG-08@engine FR 2).
    expect(before.open[0]!.variants.map(({ answers }) => answers.tables![1]!.direction![0]!.field)).toEqual(
      start < 0 ? ["table", "table"] : ["row", "row"],
    );
    if (start > 0) return;
    const whole = read(file, taken("as-marked"));
    unturned(whole);
    expect(amounts(whole).every(([, amount]) => amount !== null)).toBe(true);
    expect(whole.status.status).not.toBe("verified");
  });

  it("ENG-06@engine FR 3: a row without a mark does not let the others turn theirs silently", () => {
    const reading = read(flawed(RED, { blank: 5 }));
    unturned(reading);
    expect(asked(reading)).toEqual(["direction"]);
  });

  it("ENG-06@engine FR 3: marks on one side only, the other left blank, still hold their rows", () => {
    // Only the money out is marked, and wrongly on one row that came in.
    const lines = new TextDecoder().decode(flawed(BLACK, { wrong: [5] })).replaceAll(";C;", ";;");
    const reading = read(new TextEncoder().encode(lines));
    unturned(reading, byMarks([5]));
    expect(asked(reading)).toEqual(["direction"]);
  });

  it("ENG-06@engine FR 3: one cell that is no mark does not let the others turn theirs silently", () => {
    const lines = new TextDecoder().decode(flawed(RED, { blank: 5 })).replace(";15.00;;", ";15.00;?;");
    const reading = read(new TextEncoder().encode(lines));
    unturned(reading);
    expect(asked(reading)).toEqual(["direction"]);
  });
});

/** Styles 1…6: a red stored minus, a minus, DR, CR, letters nobody knows and brackets. */
const FORMATS = ["0.00;[Red]-0.00", '"-"0.00', '0.00" DR"', '0.00" CR"', '0.00" XY"', "(0.00)"];
type Cell = readonly [cents: number, style: number];
/** A book of the same rows; `balance` null leaves the column out. */
const bookOf = (start: number, amount: (c: number) => Cell, balance: ((c: number) => Cell) | null) => {
  const column = (letter: string, line: number, [cents, style]: Cell) =>
    num(`${letter}${line}`, String(cents / 100), style);
  const header = ["Date", "Description", "Amount", ...(balance ? ["Balance"] : [])];
  const rows = moves(start).map(([own, after], at) => {
    const line = at + 2;
    return row(
      line,
      text(`A${line}`, day(at)),
      text(`B${line}`, `Shop ${at}`),
      column("C", line, amount(own)),
      balance ? column("D", line, balance(after)) : "",
    );
  });
  const head = row(1, ...header.map((name, i) => text(`${"ABCD"[i]}1`, name)));
  return oneSheet(head + rows.join(""), { formats: FORMATS });
};
const stored = (cents: number): Cell => [cents, 0];
const redStored = (cents: number): Cell => [cents, 1];
const minusShown = (cents: number): Cell => [Math.abs(cents), cents < 0 ? 2 : 0];
const bracketed = (cents: number): Cell => [Math.abs(cents), cents < 0 ? 6 : 0];
const lettered = (cents: number): Cell => [Math.abs(cents), cents < 0 ? 3 : 4];

describe("signs that only a number format shows", () => {
  it.each([
    ["minus", minusShown],
    ["bracket", bracketed],
  ])("ENG-13@engine AC4: a shown %s signs each row and marks the column", (_, shown) => {
    const reading = read(bookOf(BLACK, shown, stored));
    expect(asked(reading)).toEqual([]);
    expect(amounts(reading)).toEqual(signed());
    expect(printed(reading)).toEqual(balances(BLACK));
    expect(reading.tables[0]!.columns[2]).toMatchObject({ role: "amount", formatSign: true });
    expect(reading.tables[0]!.columns[3]).not.toHaveProperty("formatSign");
  });

  it("ENG-13@engine FR 7: letters of DR and CR in the format sign each row", () => {
    const reading = read(bookOf(BLACK, lettered, stored));
    expect(asked(reading)).toEqual([]);
    expect(amounts(reading)).toEqual(signed());
    expect(reading.tables[0]!.columns[2]).toMatchObject({ formatSign: true });
  });

  it.each([
    ["minus", minusShown],
    ["DR and CR", lettered],
  ])(
    "ENG-13@engine FR 7: without a balance the %s signs of a card are still the person's to take",
    (_, shown) => {
      const file = bookOf(BLACK, shown, null);
      const before = read(file, {}, input("debt"));
      expect(asked(before)).toEqual(["amount"]);
      const [first, second] = before.open[0]!.variants;
      expect(amounts(read(file, first!.answers, input("debt")))).toEqual(signed());
      expect(amounts(read(file, second!.answers, input("debt")))).toEqual(signed(-1));
    },
  );

  it("ENG-03@engine FR 5: on a money account the minus of a format is an expense, one reading offered", () => {
    const file = bookOf(BLACK, minusShown, null);
    const before = read(file);
    expect(before.open[0]!.variants).toHaveLength(1);
    expect(amounts(read(file, before.open[0]!.variants[0]!.answers))).toEqual(signed());
  });

  it("ENG-13@engine FR 7: DR and CR formats on an overdrawn account are a question for the whole table", () => {
    const file = bookOf(RED, lettered, lettered);
    const before = read(file);
    expect(asked(before)).toEqual(["amount"]);
    expect(before.open.map(({ field }) => field)).toContain("balance");
    expect(operations(before)).toEqual([]);
    const roles = { amount: 2, balance: 3 };
    expect(asked(read(file, { tables: { 1: { roles } } }))).toEqual(["money-or-debt"]);
    const taken = read(file, {
      tables: { 1: { roles, moneyOrDebt: "money", direction: [{ field: "table", value: "as-marked" }] } },
    });
    expect(asked(taken)).toEqual([]);
    expect(amounts(taken)).toEqual(signed());
    expect(printed(taken)).toEqual(balances(RED));
  });

  it("ENG-13@engine edge case 7: a format that cannot be told leaves the direction open", () => {
    const reading = read(bookOf(BLACK, (cents) => [cents, 5], stored));
    expect(asked(reading)).toEqual(["direction"]);
    expect(amounts(reading)).toEqual(nothing);
  });

  it("ENG-13@engine edge case 7: so does such a format in the balance column", () => {
    const reading = read(bookOf(BLACK, stored, (cents) => [cents, 5]));
    expect(asked(reading)).toEqual(["direction"]);
    expect(amounts(reading)).toEqual(nothing);
  });

  it.each([
    ["General", stored],
    ["#,##0.00;[Red]-#,##0.00", redStored],
  ])("ENG-13@engine FR 7: a %s book with stored minus reads as before", (_, cell) => {
    const reading = read(bookOf(RED, cell, cell));
    expect(asked(reading)).toEqual([]);
    expect(amounts(reading)).toEqual(signed());
    expect(printed(reading)).toEqual(balances(RED));
    for (const column of reading.tables[0]!.columns) expect(column).not.toHaveProperty("formatSign");
  });
});

describe("signs: time", () => {
  /** Five thousand overdrawn rows: the marks and the formats are each passed over once. */
  const many = (line: (at: number, balance: number, cents: number) => string) => {
    let balance = RED;
    return Array.from({ length: 5000 }, (_, at) => {
      const cents = 100 + ((at * 37) % 900);
      return line(at, (balance -= cents), cents);
    });
  };
  const seconds = (run: () => EngineReading) => {
    const started = performance.now();
    const reading = run();
    return [reading, (performance.now() - started) / 1000] as const;
  };

  it("ENG-06@engine FR 3: 5000 overdrawn rows with marks are asked once, in linear time", () => {
    const file = new TextEncoder().encode(
      [
        "Date;Description;Amount;D/C;Balance",
        ...many((at, balance, cents) => `${day(at % 8)};Shop ${at};${money(cents)};D;${money(-balance)}`),
      ].join("\n"),
    );
    const [reading, took] = seconds(() => read(file));
    expect(reading.open.map(({ field }) => field)).toContain("direction");
    expect(took).toBeLessThan(20);
  }, 60_000);

  it("ENG-13@engine FR 7: 5000 rows with a shown minus are signed in linear time", () => {
    let balance = RED;
    // Money out, shown with a minus by the format, and every third row money in.
    const rows = Array.from({ length: 5000 }, (_, at) => {
      const line = at + 2;
      const cents = 100 + ((at * 37) % 900);
      const into = at % 3 === 2;
      balance += into ? cents : -cents;
      return row(
        line,
        // Dates that run one way, as a statement prints them.
        text(`A${line}`, day(Math.floor(at / 1000))),
        text(`B${line}`, `Shop ${at}`),
        num(`C${line}`, String(cents / 100), into ? 0 : 2),
        num(`D${line}`, String(balance / 100)),
      );
    });
    const header = ["Date", "Description", "Amount", "Balance"];
    const head = row(1, ...header.map((name, i) => text(`${"ABCD"[i]}1`, name)));
    const file = oneSheet(head + rows.join(""), { formats: FORMATS });
    const [reading, took] = seconds(() => read(file));
    expect(operations(reading)).toHaveLength(5000);
    expect(amounts(reading)[0]![1]).toBe("-1");
    expect(took).toBeLessThan(20);
  }, 60_000);
});
