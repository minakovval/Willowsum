// The joint search over the readings of a statement table (ENG-06 FR 3 – FR 7, FR 11; IMP-06 FR 2). Synthetic rows only.
import { describe, expect, it } from "vitest";

import { DirectionError } from "../direction/decide.ts";
import { findTables } from "../table/find.ts";
import {
  AMOUNTS,
  day,
  input,
  lines,
  money,
  openFields,
  search,
  signed,
  statement,
  uncovered,
} from "./fixtures.test-helper.ts";
import { searchTable, SearchError, type TableAnswers } from "./search.ts";

const roleOf = (result: ReturnType<typeof search>) => result.columns.map((rule) => rule.value);
const basisOf = (result: ReturnType<typeof search>) => result.columns.map((rule) => rule.basis);
const printed = (amounts: readonly number[]) => amounts.map((amount) => (amount / 100).toFixed(2));

describe("the joint search over readings", () => {
  it("ENG-06@engine AC1: a headerless file of 20 rows gets every role and no question about roles", () => {
    const result = search(statement(AMOUNTS));
    expect(roleOf(result)).toEqual(["date", "description", "amount", "balance"]);
    expect(basisOf(result)).toEqual(["proof", "strong", "proof", "proof"]);
    expect(result.amount).toBe(2);
    expect(result.balance).toBe(3);
    expect(result.open).toEqual([]);
    expect(result.breaks).toBeNull();
    expect(signed(result)).toEqual(printed(AMOUNTS));
  });

  it("ENG-06@engine AC2: with 3 rows and two columns that fit, the amount is an open field", () => {
    const cells = lines(
      "13.01.2026; Cafe; -5,00; -5,00; 95,00",
      "14.01.2026; Book; -7,00; -7,50; 88,00",
      "15.01.2026; Taxi; -8,00; -9,00; 80,00",
    );
    const result = search(cells);
    expect(result.amount).toBeNull();
    expect(result.reading).toBeNull();
    const field = result.open.find((open) => open.field === "amount");
    expect(field).toMatchObject({ field: "amount" });
    expect(field?.field === "amount" && field.variants.slice(0, 3)).toEqual(expect.arrayContaining([2, 3]));
    expect(result.columns[2]).toMatchObject({ value: null, basis: "open" });
  });

  it("ENG-06@engine AC3: newest first, the chain holds and the order of one day is the true one", () => {
    // Two operations on each day: only the balance tells their order.
    const rows = statement(AMOUNTS, (i) => Math.floor(i / 2)).reverse();
    const result = search(rows);
    expect(result.amount).toBe(2);
    expect(result.open).toEqual([]);
    expect(result.reading!.chronological).toEqual([...rows.keys()].reverse());
    expect(signed(result)).toEqual(printed([...AMOUNTS].reverse()));
  });

  it("ENG-06@engine FR 6: without a balance the order of one day is the file's", () => {
    const rows = statement(AMOUNTS, (i) => Math.floor(i / 2)).map((row) => row.slice(0, 3));
    const answers: TableAnswers = { table: 0, roles: { amount: 2, balance: null } };
    expect(search(rows, { answers }).reading!.chronological).toEqual([...rows.keys()]);
    const back = search([...rows].reverse(), { answers });
    expect(back.reading!.chronological).toEqual([...rows.keys()].reverse());
  });

  it("ENG-06@engine FR 11: the only candidate without a proof stays an open field until a person answers", () => {
    const rows = statement(AMOUNTS).map((row) => row.slice(0, 3));
    const result = search(rows);
    expect(result.open).toContainEqual({ field: "amount", variants: [2] });
    expect(result.columns[2]).toMatchObject({ value: null, basis: "open", alive: ["amount", "unused"] });
    expect(result.reading).toBeNull();
    const answered = search(rows, { answers: { table: 0, roles: { amount: 2, balance: null } } });
    expect(answered.columns[2]).toMatchObject({ value: "amount", basis: "person" });
    expect(answered.reading!.operations).toHaveLength(rows.length);
  });

  it("ENG-06@engine FR 7: every column keeps its role, basis and rejected roles", () => {
    const rows = statement(AMOUNTS).map((row, i) => [
      ...row,
      String(7000 + ((i * 37) % 11)),
      "EUR",
      "",
      row[2]!.startsWith("-") ? "DR" : "CR",
    ]);
    const result = search(rows);
    expect(roleOf(result)).toEqual([
      "date",
      "description",
      "amount",
      "balance",
      "unused",
      "currency",
      "unused",
      "direction",
    ]);
    expect(result.columns[4]!.rejected.map((v) => v.value)).toContain("amount");
  });

  it("ENG-06@engine edge case 3: a row counter and a constant quantity are neither amount nor balance", () => {
    const rows = lines("№; Дата; Опис; Кількість; Разом").concat(
      AMOUNTS.slice(0, 8).map((amount, i) => [String(i + 1), day(i), "Товар", "1", money(amount)]),
    );
    const result = search(rows);
    const field = result.open.find((open) => open.field === "amount");
    expect(field).toEqual({ field: "amount", variants: [4] });
    expect(result.columns[0]).toMatchObject({ value: "row-number", because: "row-counter" });
    expect(result.columns[3]!.value).toBe("quantity");
  });

  it("ENG-06@engine edge case 3: a constant whole amount that moves the balance keeps its role", () => {
    const rows = Array.from({ length: 8 }, (_, i) => [day(i), "Club", "5", String(100 - 5 * (i + 1))]);
    const result = search(rows);
    expect(result.open).toContainEqual(expect.objectContaining({ field: "amount" }));
    const variants = result.open.flatMap((open) => (open.field === "amount" ? open.variants : []));
    expect(variants[0]).toBe(2);
    expect(result.columns[2]!.value).toBeNull();
  });

  it("ENG-06@engine FR 3: an amount that is not read rules no set out and proves none", () => {
    const rows = statement(AMOUNTS);
    rows[7]![2] = "12,5x0";
    const result = search(rows);
    expect(result.amount).toBeNull();
    const variants = result.open.flatMap((open) => (open.field === "amount" ? open.variants : []));
    expect(variants).toContain(2);
    expect(
      result.columns.every(
        (rule) => (rule.value !== "unused" && rule.basis !== "proof") || rule.value === "date",
      ),
    ).toBe(true);
  });

  it("ENG-06@engine edge case 4: one day, two readings of the chain: the direction is asked, none is chosen", () => {
    const result = search(statement(AMOUNTS, () => 0));
    expect(result.amount).toBe(2);
    expect(result.balance).toBe(3);
    expect(openFields(result)).toEqual(["direction"]);
    expect(result.direction!.rule).toMatchObject({ value: null, alive: ["as-marked", "reversed"] });
    expect(signed(result).every((amount) => amount === null)).toBe(true);
    expect(result.reading!.chronological).toBeNull();
  });

  const EDGE_6 = lines(
    "05.03.2026; 30,00; 880,00",
    "04.03.2026; 15,00; 910,00",
    "03.03.2026; 25,00; 925,00",
    "02.03.2026; 100,00; 950,00",
    "01.03.2026; 10,00; 850,00",
    "28.02.2026; 40,00; 860,00",
    "27.02.2026; 60,00; 900,00",
    "26.02.2026; 500,00; 960,00",
  );

  it("ENG-06@engine edge case 6: unsigned, newest first: 100 comes in, the oldest row is asked", () => {
    const result = search(EDGE_6);
    expect(result.amount).toBe(1);
    expect(result.balance).toBe(2);
    expect(signed(result)).toEqual([
      "-30.00",
      "-15.00",
      "-25.00",
      "100.00",
      "-10.00",
      "-40.00",
      "-60.00",
      null,
    ]);
    expect(result.open).toEqual([{ field: "direction", variants: null }]);
    expect(result.direction!.rows[7]!.rule.basis).toBe("open");
    const answers: TableAnswers = { table: 0, direction: [{ field: "row", row: 7, value: "out" }] };
    const answered = search(EDGE_6, { answers });
    expect(answered.open).toEqual([]);
    expect(signed(answered)[7]).toBe("-500.00");
  });

  it("ENG-06@engine edge case 9: the direction is one open field and its answer settles the order", () => {
    // Dates that run both ways prove no order of the rows.
    const rows = statement(AMOUNTS, (i) => (i * 7) % 20).reverse();
    const result = search(rows);
    expect(openFields(result)).toEqual(["direction"]);
    const answered = search(rows, {
      answers: { table: 0, direction: [{ field: "table", value: "as-marked" }] },
    });
    expect(answered.open).toEqual([]);
    expect(answered.reading!.chronological).toEqual([...rows.keys()].reverse());
    expect(signed(answered)).toEqual(printed([...AMOUNTS].reverse()));
  });

  it("ENG-06@engine edge case 10: one missing row: the balance does not add up, at its place", () => {
    const rows = statement(AMOUNTS);
    rows.splice(9, 1);
    const result = search(rows);
    expect(result.breaks).toEqual({ from: 8, to: 9 });
    expect(result.amount).toBeNull();
    expect(openFields(result)).toContain("amount");
    expect(result.reading).toBeNull();
    const answered = search(rows, { answers: { table: 0, roles: { amount: 2, balance: 3 } } });
    expect(answered.breaks).toEqual({ from: 8, to: 9 });
    expect(answered.reading!.operations).toHaveLength(19);
    expect(answered.direction!.rule!.basis).toBe("open");
  });

  it("ENG-06@engine edge case 11: a spent bound leaves the fields open and says so", () => {
    // 200 columns that all fit: each is the balance shifted by a constant.
    const rows = statement(AMOUNTS).map((row, i) => [
      ...row,
      ...Array.from({ length: 200 }, (_, k) =>
        money(100_000 + AMOUNTS.slice(0, i + 1).reduce((a, b) => a + b) + k),
      ),
    ]);
    const result = search(rows);
    expect(result.exhausted).toBe(true);
    expect(result.amount).toBeNull();
    expect(openFields(result)).toContain("amount");
    expect(result.reading).toBeNull();
    expect(search(rows)).toEqual(result);
  });

  it("ENG-06@engine edge case 14: day and month both ways: order not proven, date order and direction open", () => {
    const dates = ["01/07", "02/06", "03/05", "04/04", "05/03", "06/02", "07/01"];
    const rows = statement(AMOUNTS.slice(0, 7)).map((row, i) => [`${dates[i]}/2026`, ...row.slice(1)]);
    const result = search(rows);
    expect(result.amount).toBe(2);
    expect(result.balance).toBe(3);
    expect(openFields(result)).toEqual(["date-order", "direction"]);
    expect(result.reading).toBeNull();
  });

  it("IMP-06@engine FR 2 AC2: days and months of 12 or less: the order is not assumed", () => {
    const rows = statement(AMOUNTS.slice(0, 8)).map((row, i) => [`0${i + 1}/05/2026`, ...row.slice(1)]);
    const result = search(rows);
    const field = result.open.find((open) => open.field === "date-order");
    expect(field).toMatchObject({ variants: ["dmy", "mdy"] });
    expect(result.reading).toBeNull();
    expect(result.mainDates).toBeNull();
    const answered = search(rows, { answers: { table: 0, dateOrder: "dmy" } });
    expect(answered.reading!.operations[1]!.date).toBe("2026-05-02");
  });

  it("ENG-06@engine FR 3: without the meaning of the balance the chain proves no direction", () => {
    const result = search(statement(AMOUNTS), { balanceMeans: null });
    expect(result.amount).toBe(2);
    expect(openFields(result)).toEqual(["direction"]);
  });
});

/** Two date columns: the first is the booking date, a day later than the operation. */
const twoDates = () => statement(AMOUNTS).map(([, ...rest], i) => [day(i + 1), day(i), ...rest]);

describe("answers run the search again", () => {
  it("ENG-06@engine FR 3: with two date columns the file is not read until the main date is named", () => {
    const rows = twoDates();
    const open = search(rows);
    expect(openFields(open)).toEqual(["primary-date"]);
    expect(open.reading).toBeNull();
    expect(open.mainDates).toBeNull();
    const second = search(rows, { answers: { table: 0, primaryDate: 1 } });
    expect(second.reading!.operations.map((o) => o.date)).toEqual(
      AMOUNTS.map((_, i) => new Date(Date.UTC(2026, 0, 13 + i)).toISOString().slice(0, 10)),
    );
    expect(second.columns.slice(0, 2).map((rule) => rule.value)).toEqual(["posting-date", "date"]);
    for (const answers of [
      { table: 0, primaryDate: 1, roles: { amount: 3, balance: 4 } },
      { table: 0, primaryDate: 1, direction: [{ field: "table", value: "as-marked" }] },
      { table: 0, primaryDate: 1, dateOrder: "dmy" },
    ] satisfies TableAnswers[]) {
      expect(search(rows, { answers }).reading!.operations).toEqual(second.reading!.operations);
    }
  });

  it("ENG-06@engine FR 3: every kind of answer survives the re-read", () => {
    // Two date columns of 12 or less, numbers that read both ways, no year in the second column and no proof at all.
    const rows = [1, 2, 3, 4, 5].map((n) => [
      `0${n}/05/2026`,
      `0${n}.06.`,
      "Cafe",
      `${n}.000`,
      `${n + 5},00`,
    ]);
    const answers: TableAnswers = {
      table: 0,
      roles: { amount: 3, balance: null },
      dateOrder: "dmy",
      year: 2026,
      primaryDate: 1,
      number: "dot",
      direction: [{ field: "table", value: "reversed" }],
    };
    const result = search(rows, { answers });
    expect(result.open).toEqual([]);
    expect(result.reading!.operations.map((o) => o.date)).toEqual(
      [1, 2, 3, 4, 5].map((n) => `2026-06-0${n}`),
    );
    expect(signed(result)).toEqual(["-1.00", "-2.00", "-3.00", "-4.00", "-5.00"]);
    expect(result.columns[3]).toMatchObject({ value: "amount", basis: "person" });
  });

  it("ENG-06@engine FR 3: answers of one table are refused for another with the same header", () => {
    const header = ["Date", "Text", "Amount", "Balance"];
    const block = [header, ...statement(AMOUNTS.slice(0, 8))];
    const cells = [...block, ...block];
    const [first] = findTables(block);
    const at = block.length;
    const second = {
      ...first!,
      headerRecords: first!.headerRecords.map((record) => record + at),
      firstRecord: first!.firstRecord + at,
      lastRecord: first!.lastRecord + at,
    };
    const answers: TableAnswers = { table: first!.firstRecord, roles: { amount: 2, balance: 3 } };
    expect(searchTable(input(cells, { table: first!, answers })).amount).toBe(2);
    const refused = () => searchTable(input(cells, { table: second!, answers }));
    expect(refused).toThrow(SearchError);
    expect(refused).toThrow(expect.objectContaining({ code: "ANSWERS_OF_ANOTHER_TABLE" }));
  });

  it.each([
    { amount: 9, balance: null },
    { amount: 2, balance: 2 },
    { amount: { out: 2, in: 2 }, balance: null },
    { amount: 1, balance: null },
  ])("ENG-06@engine FR 7: an answer that names no figure column is refused (%o)", (roles) => {
    const answers: TableAnswers = { table: 0, roles };
    expect(() => search(statement(AMOUNTS), { answers })).toThrow(
      expect.objectContaining({ code: "ANSWER_INVALID" }),
    );
  });
});

describe("pairs of columns and roles that change nothing", () => {
  const pair = () =>
    statement(AMOUNTS).map(([date, text, amount, balance]) => [
      date!,
      text!,
      amount!.startsWith("-") ? amount!.slice(1) : "",
      amount!.startsWith("-") ? "" : amount!,
      balance!,
    ]);

  it("ENG-06@engine FR 3: a debit and credit pair is proven by the chain", () => {
    const result = search(pair());
    expect(result.amount).toEqual({ out: 2, in: 3 });
    expect(roleOf(result)).toEqual(["date", "description", "debit", "credit", "balance"]);
    expect(signed(result)).toEqual(printed(AMOUNTS));
  });

  it("ENG-06@engine FR 5: two columns that give the same operations are not asked about", () => {
    const rows = statement(AMOUNTS).map((row) => [...row.slice(0, 3), row[2]!, row[3]!]);
    const result = search(rows);
    expect(result.open).toEqual([]);
    expect(result.amount).toBe(2);
    expect(roleOf(result)).toEqual(["date", "description", "amount", "unused", "balance"]);
  });
});

/** A debit and a credit column; the second of the four rows prints both. */
const bothSides = (dates: (i: number) => string = day): string[][] =>
  [
    ["5,00", "", "95,00"],
    ["7,00", "2,00", "90,00"],
    ["", "20,00", "110,00"],
    ["8,00", "", "102,00"],
  ].map((figures, i) => [dates(i), "Shop", ...figures]);
const byPerson: TableAnswers = {
  table: 0,
  roles: { amount: { out: 2, in: 3 }, balance: 4 },
  direction: [{ field: "table", value: "as-marked" }],
};
const rowAmount = (result: ReturnType<typeof search>) =>
  result.open.find((field) => field.field === "row-amount");

describe("an operation without an amount is never silent", () => {
  it("ENG-06@engine FR 3: a row with a debit and a credit is an open field of its own", () => {
    const result = search(bothSides(), { answers: byPerson });
    expect(result.reading!.operations[1]!.amount).toBeNull();
    expect(result.direction!.rows[1]!.marks).toContain("two-values");
    expect(rowAmount(result)).toEqual({ field: "row-amount", records: [1] });
    // Nothing else is asked: without its own field the row would have no amount in silence.
    expect(openFields(result)).toEqual(["row-amount"]);
    expect(uncovered(result)).toEqual([]);
    const row = { field: "row", row: 1, value: "out" } as const;
    const answers: TableAnswers = { ...byPerson, direction: [...byPerson.direction!, row] };
    expect(() => search(bothSides(), { answers })).toThrowError(DirectionError);
  });

  it("ENG-06@engine FR 3: the field stays when no reading is shown", () => {
    // Dates without a year: the year is asked before anything is read out.
    const result = search(
      bothSides((i) => `${13 + i}.01.`),
      { answers: byPerson },
    );
    expect(result.reading).toBeNull();
    expect(openFields(result)).toContain("year");
    expect(rowAmount(result)).toEqual({ field: "row-amount", records: [1] });
  });

  it("ENG-06@engine FR 3: an open direction is asked as before, and only it covers its rows", () => {
    const rows = statement(AMOUNTS).map((row) => [row[0]!, row[1]!, row[2]!.replace("-", "")]);
    const result = search(rows, { answers: { table: 0, roles: { amount: 2, balance: null } } });
    expect(result.reading!.operations.some((operation) => operation.amount === null)).toBe(true);
    expect(openFields(result)).toContain("direction");
    expect(rowAmount(result)).toBeUndefined();
    expect(uncovered(result)).toEqual([]);
  });
});

describe("what an open field leaves in the reading", () => {
  it("ENG-06@engine FR 3: an open balance is not shown in the operations", () => {
    let held = 80_000;
    const rows = statement(AMOUNTS).map((row, i) => [...row, money((held += AMOUNTS[i]!))]);
    const result = search([["Date", "Text", "Amount", "Balance", "Available balance"], ...rows]);
    expect(openFields(result)).toEqual(["balance"]);
    expect(result.reading!.operations.every((operation) => operation.balance === null)).toBe(true);
    expect(result.reading!.chronological).toBeNull();
  });

  it("ENG-06@engine FR 6: answers to every row of one day settle its order", () => {
    const rows = statement(AMOUNTS, () => 0).map((row) => [
      row[0]!,
      row[1]!,
      row[2]!.replace("-", ""),
      row[3]!,
    ]);
    const direction = AMOUNTS.map((cents, row) => ({
      field: "row" as const,
      row,
      value: cents < 0 ? ("out" as const) : ("in" as const),
    }));
    const result = search(rows, { answers: { table: 0, direction } });
    expect(result.open).toEqual([]);
    expect(result.reading!.chronological).toEqual([...rows.keys()]);
  });
});
