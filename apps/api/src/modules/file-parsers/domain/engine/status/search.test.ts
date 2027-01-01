// The status through the search: printed figures are read from the file itself (ENG-07, IMP-17). Invented data.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { day, lines, money, search, statement } from "../search/fixtures.test-helper.ts";
import type { SearchInput, SearchResult } from "../search/search.ts";
import type { PreviousStatement } from "./decide.ts";

const CENTS = [-1250, -300, 50000, -4210, -99, -15000, 2500, -760];
/** 1000,00 plus the amounts above. */
const END = money(100_000 + CENTS.reduce((a, b) => a + b, 0));
const only = (result: SearchResult) => {
  expect(result.status!.groups).toHaveLength(1);
  return result.status!.groups[0]!;
};
/** The lines above and below the rows are told to the search as speaking of the table. */
const withLines = (
  above: string[],
  rows: string[][],
  below: string[] = [],
  more: Partial<SearchInput> = {},
) => {
  const top = above.length > 0 ? lines(...above) : [];
  const bottom = below.length > 0 ? lines(...below) : [];
  const cells = [...top, ...rows, ...bottom];
  const around = [...top.keys(), ...bottom.map((_, i) => top.length + rows.length + i)];
  return search(cells, { around, ...more });
};
/** «date; text; amount», unsigned, the side told by a person. */
const unsigned = (cents: readonly number[]) =>
  cents.map((amount, i) => [day(i), `Shop ${"ABCDEFGHIJ"[i % 10]}`, money(Math.abs(amount))]);
/** Without a balance the chain names no columns: the person does. */
const columns = { table: 0, roles: { amount: 2, balance: null } } as const;
const signed = (cents: readonly number[]) =>
  cents.map((amount, i) => [day(i), `Shop ${"ABCDEFGHIJ"[i % 10]}`, money(amount)]);
const at = (table: number) => ({ answers: { ...columns, table } });
const sum = (cents: readonly number[], sign: 1 | -1) =>
  cents.filter((c) => Math.sign(c) === sign).reduce((a, b) => a + Math.abs(b), 0);
const count = (cents: readonly number[], sign: 1 | -1) => cents.filter((c) => Math.sign(c) === sign).length;
const turnovers = (into: string, out: string) => [`Оборот за кредитом; ${into}`, `Оборот за дебетом; ${out}`];

describe("status of what the search shows", () => {
  it("ENG-07@engine, AC 2: a removed row of 250,00 is a mismatch of that difference with its place", () => {
    const rows = statement([-1250, -300, 50000, -25000, -4210, -99, -15000, 2500]);
    const whole = search(rows);
    expect(whole.status!.status).toBe("unverified");
    rows.splice(3, 1);
    const result = search(rows);
    expect(result.status!.status).toBe("mismatch");
    const group = only(result);
    expect(group.difference).toEqual({ kind: "balance-chain", value: "-250" });
    expect(group.review).toEqual([2, 3]);
    expect(result.reading).toBeNull();
  });

  it("ENG-07@engine, AC 9: a chain and the previous closing balance make the file verified", () => {
    const previous: PreviousStatement = {
      account: "main",
      currency: "EUR",
      closing: new Decimal("1000.00"),
      lastDate: "2026-01-01",
      rows: [],
    };
    const result = search(statement(CENTS), {
      account: "main",
      previous,
      chosenCurrency: "EUR",
      lines: ["EUR"],
    });
    expect(result.status!.status).toBe("verified");
    // Two unknown accounts are not one account.
    const unknown = { previous: { ...previous, account: null }, chosenCurrency: "EUR", lines: ["EUR"] };
    expect(search(statement(CENTS), unknown).status!.status).toBe("unverified");
  });

  it("ENG-07@engine, FR 2: a chain with a printed opening balance above the table is verified", () => {
    const rows = statement(CENTS);
    expect(withLines(["Opening balance: 1 000,00"], rows).status!.status).toBe("verified");
    expect(withLines([], rows).status!.status).toBe("unverified");
    // Carried forward stands on every page: it says nothing.
    expect(withLines(["Balance brought forward: 1 000,00"], rows).status!.status).toBe("unverified");
    // Two different figures of one kind give none.
    const two = withLines(["Opening balance; 1 000,00", "Opening balance; 1 001,00"], rows);
    expect(only(two)).toMatchObject({ status: "unverified", reason: "figure-unreadable" });
    // A date for the number, and more numbers than one.
    for (const line of ["Opening balance; 12.01.2026", "Opening balance; 1 000,00; 2 000,00"]) {
      expect(only(withLines([line], rows))).toMatchObject({ reason: "figure-unreadable" });
    }
  });

  it("ENG-07@engine, FR 3: without a figure around the table nothing computed from the rows proves it", () => {
    const result = withLines(["Opening balance: 1 000,00"], statement(CENTS), [], { around: [] });
    expect(result.status!.status).toBe("unverified");
  });

  it("ENG-07@engine, FR 4: opening and closing lines prove the direction of unsigned amounts", () => {
    const rows = signed(CENTS);
    const above = ["Opening balance; 1 000,00", `Closing balance; ${END}`];
    const result = withLines(above, rows, [], at(2));
    expect(result.direction!.rule).toMatchObject({ because: "opening-closing-balance" });
    expect(result.status!.status).toBe("verified");
    expect(withLines([], rows, [], at(0)).status!.status).toBe("unverified");
  });

  it("ENG-07@engine, FR 5: ends in another currency than the operations prove no direction", () => {
    // Purchases of 10,00 in EUR, unsigned; the balance of the lines grew by 10,00 in its own currency.
    const rows = unsigned([-300, -500, -200]).map((row) => [...row, "EUR"]);
    const read = (from: string, to: string, own = rows, more = {}) =>
      withLines([`Opening balance; ${from}`, `Closing balance; ${to}`], own, [], {
        answers: { ...columns, table: 2, ...more },
      });
    for (const [from, to] of [
      ["1 000,00 USD", "1 010,00 USD"],
      ["$1000,00", "$1010,00"],
      ["$1000,00", "€1010,00"],
      ["1 000,00", "1 010,00 USD"],
    ] as const) {
      const result = read(from, to);
      expect(result.reading!.operations.map((o) => o.amount)).toEqual([null, null, null]);
      expect(result.open.map((o) => o.field)).toContain("direction");
      expect(result.status!.status).toBe("unverified");
    }
    // Nor do they say that the file does not add up, and neither do ends beside several currencies.
    expect(read("1 000,00 USD", "1 077,00 USD").status!.status).toBe("unverified");
    const two = rows.map((row, i) => [...row.slice(0, 3), i === 0 ? "EUR" : "USD"]);
    const byRow = { currency: { kind: "by-row", rest: null } };
    expect(read("1 000,00", "1 077,00", two, byRow).status!.status).toBe("unverified");
    for (const [from, to] of [
      ["1 000,00 EUR", "1 010,00 EUR"],
      ["€1000,00", "€1010,00"],
      ["1 000,00", "1 010,00"],
    ] as const) {
      expect(read(from, to).direction!.rule).toMatchObject({ because: "opening-closing-balance" });
    }
  });

  it("ENG-07@engine, FR 5: a matching total proves no direction, so the status stays open", () => {
    const result = withLines(
      [],
      unsigned(CENTS),
      turnovers(money(sum(CENTS, 1)), money(sum(CENTS, -1))),
      at(0),
    );
    expect(result.status!.status).toBe("unverified");
  });

  it("ENG-07@engine, FR 8: swapped turnovers are a mismatch with a difference and no added row", () => {
    const rows = statement(CENTS);
    const result = withLines([], rows, turnovers(money(sum(CENTS, -1)), money(sum(CENTS, 1))));
    expect(only(result).difference!.kind).toBe("turnover-in");
    expect(result.status!.status).toBe("mismatch");
    expect(result.reading!.operations).toHaveLength(CENTS.length);
  });

  it("ENG-07@engine, FR 13: an end row without a link is a note and asks for no review", () => {
    const group = only(search(statement(CENTS)));
    expect(group).toMatchObject({ status: "unverified", unreconciled: [0], review: [] });
  });

  it("ENG-07@engine, AC 12: turnovers and counts with a direction a person told are verified", () => {
    const rows = unsigned(CENTS).map((row, i) => [...row, CENTS[i]! < 0 ? "DR" : "CR"]);
    const below = [
      ...turnovers(money(sum(CENTS, 1)), money(sum(CENTS, -1))),
      `Кількість за кредитом; ${count(CENTS, 1)}`,
      `Кількість за дебетом; ${count(CENTS, -1)}`,
    ];
    const answers = {
      ...columns,
      direction: [{ field: "table", value: "as-marked" }],
    } as const;
    const result = withLines([], rows, below, { answers });
    expect(result.status!.status).toBe("verified");
    expect(
      only(result)
        .checks.filter((c) => c.state === "passed")
        .map((c) => c.kind),
    ).toEqual(["turnover-in", "count-in", "turnover-out", "count-out"]);
  });

  it("ENG-07@engine, AC 13: of two currencies each has its own status, the file the worse", () => {
    const rows = lines(
      ...["13; -10,00; EUR", "14; -20,00; EUR", "15; 5,00; CHF", "16; -7,00; CHF", "17; -1,00; EUR"].map(
        (row) => `${row.slice(0, 2)}.02.2026; Shop; ${row.slice(4)}`,
      ),
    );
    const below = turnovers("0,00 EUR", "31,00 EUR");
    const result = withLines([], rows, below, {
      answers: { ...columns, currency: { kind: "by-row", rest: null } },
    });
    expect(result.status!.status).toBe("unverified");
    expect(result.status!.groups.map((g) => [g.currency, g.status])).toEqual([
      ["EUR", "unverified"],
      ["CHF", "unverified"],
    ]);
    // With the direction answered the printed sums of EUR hold, and CHF has none.
    const answered = withLines([], rows, below, {
      answers: {
        ...columns,
        currency: { kind: "by-row", rest: null },
        direction: [{ field: "table", value: "as-marked" }],
      },
    });
    expect(answered.status!.status).toBe("unverified");
    expect(answered.status!.groups.map((g) => [g.currency, g.status])).toEqual([
      ["EUR", "verified"],
      ["CHF", "unverified"],
    ]);
    // A figure without a currency code belongs to neither.
    const bare = withLines([], rows, turnovers("1,00", "1,00"), at(0));
    expect(bare.status!.status).toBe("unverified");
  });

  it("ENG-07@engine, edge case 3: the first row without a link is noted, the status stays unverified", () => {
    const group = only(search(statement(CENTS)));
    expect(group.status).toBe("unverified");
    expect(group.unreconciled).toHaveLength(1);
  });

  it("ENG-07@engine, edge case 4: only a period and a count of operations verify nothing", () => {
    const below = [`Кількість операцій за дебетом; ${count(CENTS, -1)}`];
    const rows = statement(CENTS).map((row) => row.slice(0, 3));
    expect(withLines(["Period; 13.01.2026; 20.01.2026"], rows, below, at(0)).status!.status).toBe(
      "unverified",
    );
  });

  it("ENG-07@engine, edge case 7: an overlap without row balances leaves the previous balance unused", () => {
    const previous: PreviousStatement = {
      account: "main",
      currency: "EUR",
      closing: new Decimal("1000.00"),
      lastDate: "2026-01-16",
      rows: [],
    };
    const result = search(statement(CENTS), { account: "main", previous, lines: ["EUR"] });
    expect(only(result)).toMatchObject({ status: "unverified", reason: "periods-overlap" });
  });

  it("IMP-17@engine FR 1: a closing balance 0,01 off asks the blocking question, choosing neither", () => {
    const result = withLines(
      ["Opening balance; 1 000,00", "Closing balance; 649,99"],
      [
        [day(0), "Shop A", "-100,00"],
        [day(1), "Shop B", "-200,00"],
        [day(2), "Shop C", "-50,00"],
      ],
      [],
      at(2),
    );
    const group = only(result);
    expect(group.difference).toEqual({ kind: "closing-balance", value: "-0.01" });
    expect(group.question).toMatchObject({ key: "balance-mismatch", chosen: null });
  });

  it("IMP-17@engine FR 3: opening plus operations differing from closing, or a broken chain, is a mismatch", () => {
    const rows = statement(CENTS);
    const off = withLines(["Opening balance; 1 000,00", `Closing balance; ${money(1)}`], rows);
    expect(off.status!.status).toBe("mismatch");
    rows[4]![2] = "-1,99";
    const broken = search(rows);
    expect(broken.status!.status).toBe("mismatch");
    expect(only(broken).difference).toEqual({ kind: "balance-chain", value: "1" });
    expect(only(broken).review).toEqual([3, 4]);
  });

  /** The person's columns with no balance among them, and the signs as printed. */
  const told = { answers: { ...columns, direction: [{ field: "table", value: "as-marked" }] } } as const;

  it("IMP-17@engine AC3: a break of the chain is told as the two rows around it, with the balance expected", () => {
    const rows = statement(CENTS);
    rows[4]![2] = "-1,99";
    const [pair] = only(search(rows, told)).breaks!.pairs;
    expect(only(search(rows, told)).breaks!.count).toBe(1);
    expect(pair).toMatchObject({
      before: { date: "2026-01-16", text: "Shop D", amount: "-42.1", balance: "1442.4" },
      after: { date: "2026-01-17", text: "Shop E", amount: "-1.99", balance: "1441.41" },
      expected: "1440.41",
      difference: "1",
    });
    expect(only(search(rows)).review).toEqual([3, 4]);
  });

  /** The person's columns with the balance among them. */
  const toldBalance = {
    answers: {
      table: 0,
      roles: { amount: 2, balance: 3 },
      direction: [{ field: "table", value: "as-marked" }],
    },
  } as const;

  it.each([
    ["oldest first", false],
    ["newest first", true],
  ])("IMP-17@engine AC7: a row missing, %s — looks «missing», the last balance closes", (_, reversed) => {
    const rows = statement(CENTS);
    rows.splice(3, 1);
    if (reversed) rows.reverse();
    const group = only(search(rows, toldBalance));
    expect(group.status).toBe("mismatch");
    expect(group.looks).toBe("missing");
    expect(group.breaks!.count).toBe(1);
    expect(group.closing).toBe(new Decimal(END.replace(",", ".")).toFixed());
  });

  /** A row missing early in the file, and the last two rows of one day. */
  const lastDayTwice = (edit: (rows: string[][]) => void = () => undefined) => {
    const rows = statement(CENTS);
    rows.at(-1)![0] = rows.at(-2)![0]!;
    edit(rows);
    rows.splice(3, 1);
    return only(search(rows, toldBalance));
  };

  it("IMP-17@engine AC8: rows of the last day whose balances follow each other prove the closing balance", () => {
    expect(lastDayTwice().closing).toBe(new Decimal(END.replace(",", ".")).toFixed());
  });

  it("IMP-17@engine AC8: no closing balance where the last day returns to its start, either row may be last", () => {
    const group = lastDayTwice((rows) => {
      const [, , amount, balance] = rows.at(-2)!;
      const back = new Decimal(balance!.replace(",", ".")).minus(new Decimal(amount!.replace(",", ".")));
      rows.at(-1)![2] = amount!.startsWith("-") ? amount!.slice(1) : `-${amount}`;
      rows.at(-1)![3] = back.toFixed(2).replace(".", ",");
    });
    expect(group.status).toBe("mismatch");
    expect(group.closing).toBeNull();
  });

  /** A row missing early in the file, every row with a printed time, the last two at 09:00 and 18:00 of one day. */
  const timedLastDay = (swap: boolean) => {
    const rows = statement([...CENTS, ...CENTS, ...CENTS]);
    const end = rows.at(-1)![3]!.replace(",", ".");
    rows.at(-1)![0] = rows.at(-2)![0]!;
    rows.forEach((row, i) => (row[0] += ` 1${i % 10}:15`));
    rows.at(-2)![0] = rows.at(-2)![0]!.replace(/ .*/, " 09:00");
    rows.at(-1)![0] = rows.at(-1)![0]!.replace(/ .*/, " 18:00");
    if (swap) rows.push(...rows.splice(-2).reverse());
    rows.splice(3, 1);
    return { group: only(search(rows, toldBalance)), end: new Decimal(end).toFixed() };
  };

  it("IMP-17@engine AC8: printed times do not make the last written row the last one: the balances prove it", () => {
    const inOrder = timedLastDay(false);
    expect(inOrder.group.closing).toBe(inOrder.end);
    const { group } = timedLastDay(true);
    expect(group.looks).toBe("missing");
    expect(group.closing).toBeNull();
  });

  it.each([
    ["amount, the same day", 2, true],
    ["amount, the next day", 2, false],
    ["date", 0, false],
  ])("IMP-17@engine AC8: no closing balance where the last row is not read: its %s", (_, column, sameDay) => {
    for (const reversed of [false, true]) {
      const rows = statement(CENTS);
      if (sameDay) rows.at(-1)![0] = rows.at(-2)![0]!;
      rows.at(-1)![column] = "abc";
      rows.splice(3, 1);
      if (reversed) rows.reverse();
      const group = only(search(rows, toldBalance));
      expect(group.looks).toBe("missing");
      expect(group.closing).toBeNull();
    }
  });

  it("IMP-17@engine AC8: no closing balance where three rows of the last day do not follow each other", () => {
    const rows = statement([...CENTS, ...CENTS, ...CENTS]);
    for (const at of [-1, -2]) rows.at(at)![0] = rows.at(-3)![0]!;
    const [a, b, c] = rows.splice(-3);
    rows.push(b!, a!, c!);
    const group = only(search(rows, toldBalance));
    expect(group.looks).toBe("missing");
    expect(group.closing).toBeNull();
  });

  it("IMP-17@engine AC8: a balance that is a debt is never the closing balance", () => {
    const rows = statement(CENTS.map((cents) => -cents)).map(([date, text, amount, balance]) => [
      date!,
      text!,
      amount!.startsWith("-") ? amount!.slice(1) : `-${amount}`,
      balance!,
    ]);
    rows.splice(3, 1);
    const group = only(search(rows, { ...toldBalance, balanceMeans: "debt" }));
    expect(group.looks).toBe("missing");
    expect(group.closing).toBeNull();
  });

  it("IMP-17@engine AC7: a break of one day's rows alone tells no order, so no look and no closing", () => {
    const rows = statement(CENTS, () => 0);
    rows.splice(3, 1);
    const group = only(search(rows, toldBalance));
    expect(group.looks).toBeUndefined();
    expect(group.closing).toBeNull();
  });

  it("IMP-17@engine AC5: of a file written newest first the pair runs from the earlier operation to the later", () => {
    const rows = statement(CENTS);
    rows[4]![2] = "-1,99";
    rows.reverse();
    const [pair] = only(search(rows, told)).breaks!.pairs;
    expect([pair!.before.date, pair!.after.date, pair!.expected]).toEqual([
      "2026-01-16",
      "2026-01-17",
      "1440.41",
    ]);
  });

  it("IMP-17@engine AC3, IMP-17@engine AC5: with the balance column among the roles a broken chain still gives its pair", () => {
    const chosen = {
      answers: {
        table: 0,
        roles: { amount: 2, balance: 3 },
        direction: [{ field: "table", value: "as-marked" }],
      },
    } as const;
    const rows = statement(CENTS);
    rows[4]![2] = "-1,99";
    for (const file of [rows, [...rows].reverse()]) {
      const [pair] = only(search(file, chosen)).breaks!.pairs;
      expect([pair!.before.date, pair!.after.date, pair!.expected]).toEqual([
        "2026-01-16",
        "2026-01-17",
        "1440.41",
      ]);
    }
  });

  it("ENG-07@engine, FR 8: a printed total that no rows give is a mismatch, a grand total is not", () => {
    const rows = statement([-10000, -20000, -5000, -2500]);
    const total = (cents: number) => ["", "Total", money(cents), ""];
    const all = () => [rows[0]!, rows[1]!, total(-30000), rows[2]!, rows[3]!, total(-7500)];
    const roles = { answers: { table: 0, roles: { amount: 2, balance: 3 } } } as const;
    expect(search([...all(), total(-37500)], roles).status!.status).toBe("unverified");
    const wrong = search([...all(), total(-37600)], roles);
    expect(only(wrong).difference).toEqual({ kind: "printed-total", value: "-1" });
    expect(wrong.status!.status).toBe("mismatch");
  });
});

describe("cost of the status", () => {
  it("ENG-07@engine, FR 2: four times the rows ask for about four times the cells", () => {
    const reads = (rows: number) => {
      const cents = Array.from({ length: rows }, (_, i) => CENTS[i % CENTS.length]!);
      let count = 0;
      const cells = statement(cents).map(
        (row) =>
          new Proxy(row, {
            get: (target, key, receiver) => {
              count += 1;
              return Reflect.get(target, key, receiver) as unknown;
            },
          }),
      );
      expect(search(cells).status).not.toBeNull();
      return count;
    };
    expect(reads(800) / reads(200)).toBeLessThan(6);
  });
});

describe("ends of one currency beside operations of two", () => {
  it("ENG-07@engine, FR 5: rows of a currency not known yet that name another one leave the direction open", () => {
    const rows = (own: string[]) => unsigned([-300, -500, -200]).map((row, i) => [...row, own[i]!]);
    const read = (code: string, own: string[]) =>
      withLines([`Opening balance; 1 000,00${code}`, `Closing balance; 1 010,00${code}`], rows(own), [], {
        answers: { ...columns, table: 2 },
      });
    for (const [code, own] of [
      [" EUR", ["$", "$", "$"]],
      [" $", ["EUR", "CHF", "EUR"]],
      ["", ["EUR", "CHF", "EUR"]],
    ] as const) {
      const result = read(code, [...own]);
      expect(result.reading!.operations.map((o) => o.amount)).toEqual([null, null, null]);
      expect(result.open.map((o) => o.field)).toContain("direction");
      expect(result.status!.status).toBe("unverified");
    }
    for (const code of [" USD", " $", ""]) {
      expect(read(code, ["$", "$", "$"]).direction!.rule).toMatchObject({
        because: "opening-closing-balance",
      });
    }
  });

  it("ENG-07@engine, FR 2: true ends in EUR give no mismatch of a file with a second currency", () => {
    const rows = lines(
      "13.02.2026; Shop A; -10,00; EUR",
      "14.02.2026; Shop B; -20,00; EUR",
      "15.02.2026; Shop C; 5,00; CHF",
      "16.02.2026; Shop D; -7,00; CHF",
    );
    const above = ["Opening balance; 1 000,00 EUR", "Closing balance; 970,00 EUR"];
    const roles = { amount: 2, balance: null } as const;
    for (const answers of [
      { table: 2, roles, currency: { kind: "by-row", rest: null } as const },
      { table: 2, roles },
    ]) {
      expect(withLines(above, rows, [], { answers }).status!.status).toBe("unverified");
    }
  });
});
