// Several accounts and sheets in one file (ENG-05@engine, IMP-06@engine FR 4). Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { buildLedger } from "../ledger.ts";
import { findSheetTables, layoutOf } from "../table/find.ts";
import { rowOrder } from "../direction/chain.ts";
import { book, HEADER, SPENT, statement } from "./book.fixture.ts";
import {
  accountQuestions,
  AccountsError,
  answerAccounts,
  decideAccounts,
  SKIP,
  type AccountsInput,
  type AccountsReading,
} from "./decide.ts";

const sizes = (reading: AccountsReading) => reading.blocks.map((block) => block.records.length);
const owners = (reading: AccountsReading) => reading.blocks.map((block) => block.owner.value);
const states = (reading: AccountsReading) =>
  reading.blocks.map((block) => block.checks.map((check) => check.state).join());

const ACCOUNT = ["Date", "Account", "Amount", "Balance"];
/** Two or three accounts in one column, each with its own running balance, rows mixed. */
function byColumn(names: readonly string[], balances = true) {
  const parts = names.map((name, k) =>
    statement(String(1000 * (k + 1)), SPENT).rows.map(([date, , amount, balance]) => [
      date!,
      name,
      amount!,
      balances ? balance! : "",
    ]),
  );
  return [ACCOUNT, ...parts[0]!.flatMap((_, i) => parts.map((rows) => rows[i]!))];
}

/** A sheet of one account: a line that names it, if given, the header and its statement. */
function sheet(name: string, opening: string, from: number, line?: string, amounts = SPENT) {
  const { rows, closing } = statement(opening, amounts, from);
  return { name, rows: [...(line ? [[line]] : []), HEADER, ...rows], closing };
}

const years = () => {
  const first = sheet("2023", "500", 1);
  const second = sheet("2024", first.closing, 20);
  const third = sheet("2025", second.closing, 40);
  return [first, second, third];
};

describe("accounts of one file", () => {
  it("ENG-05@engine AC2 (FR 5): three accounts one below another, each with its own balances", () => {
    const sheetCells = [1, 2, 3].flatMap((k) => [
      [`Account: 00000000${k}`],
      HEADER,
      ...statement(`${k}000`, SPENT, k).rows,
    ]);
    const found = findSheetTables([sheetCells]);
    const readDate = (cell: string) => ({ kind: "value" as const, value: cell });
    const roles = {
      dateColumn: 0,
      amountColumns: [2],
      balanceColumn: 3,
      stateColumn: null,
      descriptionColumns: [1],
      balanceRecords: new Set<number>(),
      totalRecords: new Set<number>(),
      readDate: (cell: string) => (/^\d{4}-/.test(cell) ? readDate(cell) : { kind: "unreadable" as const }),
      readFigure: (cell: string) =>
        /^-?[\d.]+$/.test(cell)
          ? { kind: "value" as const, value: new Decimal(cell) }
          : { kind: "unreadable" as const },
      readState: () => ({ pending: false, open: false }),
    };
    const ledger = buildLedger(
      found.cells,
      found.tables.map((table) => layoutOf(table, roles)),
    );
    const tables = found.tables.map((table) => ({
      ...table,
      order: rowOrder([
        [ledger.records.slice(table.firstRecord, table.lastRecord + 1).map((record) => record.date)],
      ]),
    }));
    const reading = decideAccounts({ cells: found.cells, ledger, tables, sheets: [{ name: "", start: 0 }] });
    expect(sizes(reading)).toEqual([8, 8, 8]);
    expect(reading.blocks.map((block) => block.last4)).toEqual(["0001", "0002", "0003"]);
    expect(states(reading)).toEqual(["passed", "passed", "passed"]);
    expect(reading.split).toMatchObject({ value: "several", basis: "proof", because: "balance-chain" });
    expect(owners(reading)).toEqual([null, null, null]);
    for (const [k, block] of reading.blocks.entries()) {
      const balances = statement(`${k + 1}000`, SPENT, k + 1).rows.map((row) => row[3]);
      expect(block.records.map((record) => found.cells[record]![3])).toEqual(balances);
    }
  });

  it("FR 5: accounts by a column are proven only when each balance chain holds and the whole one breaks", () => {
    const reading = decideAccounts(book([{ rows: byColumn(["00123456", "00987654"]) }]));
    expect(sizes(reading)).toEqual([8, 8]);
    expect(reading.split).toMatchObject({ value: "several", basis: "proof" });
    expect(states(reading)).toEqual(["passed", "passed"]);
    expect(accountQuestions(reading).map((question) => question.field)).toEqual(["owner", "owner"]);
  });

  it("FR 5: a short chain proves no split, the list is confirmed", () => {
    const rows = byColumn(["00123456", "00987654"]).slice(0, 9);
    const reading = decideAccounts(book([{ rows }]));
    expect(reading.split).toMatchObject({ basis: "open", alive: ["several", "one"] });
    expect(accountQuestions(reading)[0]).toMatchObject({ field: "list", variants: ["several", "one"] });
  });

  it("ENG-05@engine AC5 (FR 8): amount, fee and balance columns are one account", () => {
    const rows = [
      ["Date", "Amount", "Fee", "Balance"],
      ["2026-01-01", "-5", "1", "95"],
      ["2026-01-02", "-6", "1", "89"],
    ];
    const reading = decideAccounts(book([{ rows }]));
    expect(sizes(reading)).toEqual([2]);
    expect(reading.split).toMatchObject({ value: "one", basis: "proof" });
  });

  it("FR 8: amount columns that name two account numbers ask, never silently one account", () => {
    const rows = [
      ["Date", "Amount 00123456", "Amount 00987654"],
      ["2026-01-01", "-5", ""],
    ];
    const reading = decideAccounts(book([{ rows }], { chosen: { id: "a" } }));
    expect(reading.marks).toContain("columns-name-accounts");
    expect(reading.split.basis).toBe("open");
    expect(owners(reading)).toEqual([null]);
    expect(JSON.stringify(reading.marks)).not.toContain("00123456");
  });

  it("ENG-05@engine AC7 (FR 9), IMP-06@engine AC6 (FR 4): linked years are one table, a summary is skipped", () => {
    const summary = { name: "Зведення", rows: [["Total", "=SUM(A1:A9)"]] };
    const reading = decideAccounts(book([...years(), summary], { chosen: { id: "a" } }));
    expect(sizes(reading)).toEqual([24]);
    expect(reading.blocks[0]!.sheets).toEqual([0, 1, 2]);
    expect(reading.split).toMatchObject({ value: "one", basis: "proof" });
    expect(reading.skipped).toEqual([{ sheet: 3, name: "Зведення", reason: "no-operations" }]);
    expect(owners(reading)).toEqual(["a"]);
  });

  it("FR 9: sheets in the wrong order still link by their balances and dates", () => {
    const [first, second, third] = years();
    const reading = decideAccounts(book([third!, first!, second!]));
    expect(sizes(reading)).toEqual([24]);
  });

  it("FR 9: a missing year breaks the link and the card asks", () => {
    const [first, , third] = years();
    const reading = decideAccounts(book([first!, third!]));
    expect(sizes(reading)).toEqual([8, 8]);
    expect(reading.split).toMatchObject({ basis: "open", alive: ["one", "several"] });
  });

  it("FR 9: equal balances of one period, or of zero, link nothing", () => {
    const first = sheet("Everyday", "500", 1);
    const sameTime = sheet("Savings", first.closing, 1);
    expect(sizes(decideAccounts(book([first, sameTime])))).toEqual([8, 8]);
    const spent = sheet("2023", "134.15", 1);
    expect(spent.closing).toBe("10");
    const toZero = sheet("2023", "124.15", 1);
    const fromZero = sheet("2024", "0", 20);
    expect(toZero.closing).toBe("0");
    expect(sizes(decideAccounts(book([toZero, fromZero])))).toEqual([8, 8]);
  });

  it("FR 9: two sheets that could follow one are not chosen between", () => {
    const first = sheet("2023", "500", 1);
    const one = sheet("2024", first.closing, 20);
    const other = sheet("2025", first.closing, 40);
    expect(sizes(decideAccounts(book([first, one, other])))).toEqual([8, 8, 8]);
  });

  it("FR 9: another currency keeps linked and same-number sheets apart", () => {
    const first = sheet("EUR", "500", 1, "Account: 00123456");
    const second = sheet("USD", first.closing, 20, "Account: 00123456");
    const reading = decideAccounts(book([first, second]));
    expect(reading.blocks.map((block) => block.currency)).toEqual(["EUR", "USD"]);
  });

  it("FR 9: the same number joins sheets without balances", () => {
    const rows = [["Account: 00123456"], ["Date", "Amount"], ["2026-01-01", "-5"]];
    const reading = decideAccounts(
      book([
        { name: "a", rows },
        { name: "b", rows },
      ]),
    );
    expect(sizes(reading)).toEqual([2]);
    expect(reading.split).toMatchObject({ value: "one", basis: "proof" });
  });

  it("FR 9: different numbers never join, whatever the balances say", () => {
    const first = sheet("2023", "500", 1, "Account: 00123456");
    const second = sheet("2024", first.closing, 20, "Account: 00987654");
    expect(sizes(decideAccounts(book([first, second])))).toEqual([8, 8]);
    const unnamed = sheet("2024", first.closing, 20);
    const third = sheet("2025", unnamed.closing, 40, "Account: 00987654");
    expect(sizes(decideAccounts(book([first, unnamed, third])))).toEqual([8, 8, 8]);
  });

  it("IMP-06@engine AC7 (FR 4): years without balances or numbers ask, «one account» first and not chosen", () => {
    const rows = (year: string) => [
      ["Date", "Amount"],
      [`${year}-01-01`, "-5"],
    ];
    const input = book(
      [
        { name: "2023", rows: rows("2023") },
        { name: "2024", rows: rows("2024") },
      ],
      { chosen: { id: "a" } },
    );
    const reading = decideAccounts(input);
    expect(reading.split).toMatchObject({ value: null, alive: ["one", "several"] });
    expect(accountQuestions(reading)[0]!.field).toBe("one-or-several");
    expect(owners(reading)).toEqual([null, null]);
    const one = answerAccounts(input, reading, { field: "split", value: "one" });
    expect(sizes(one)).toEqual([2]);
    expect(one.split).toMatchObject({ value: "one", basis: "person" });
    expect(owners(one)).toEqual(["a"]);
  });

  it("ENG-05@engine edge case 9 (FR 5, 9): two sheets with two numbers are a list to confirm", () => {
    const rows = (number: string) => [[`Account: ${number}`], ["Date", "Amount"], ["2026-01-01", "-5"]];
    const input = book([
      { name: "Everyday", rows: rows("00123456") },
      { name: "Savings", rows: rows("00987654") },
    ]);
    const open = decideAccounts(input);
    expect(open.split).toMatchObject({ basis: "open", alive: ["several", "one"] });
    expect(accountQuestions(open).map((question) => question.field)).toEqual(["list", "owner", "owner"]);
    const confirmed = answerAccounts(input, open, { field: "split", value: "several" });
    expect(confirmed.split.basis).toBe("person");
    expect(sizes(confirmed)).toEqual([1, 1]);
  });

  it("ENG-05@engine edge case 10 (FR 8, 11): a receipt or operation number column is one account", () => {
    for (const header of ["Receipt number", "Transaction ID", "Counterparty account"]) {
      const rows = [
        ["Date", header, "Amount"],
        ["2026-01-01", "411111111111", "-5"],
        ["2026-01-02", "555555554444", "-6"],
      ];
      const reading = decideAccounts(book([{ rows }]));
      expect([header, sizes(reading), reading.split.basis]).toEqual([header, [2], "proof"]);
    }
  });

  it("ENG-05@engine edge case 10 (FR 11): two card numbers in a column ask, «one» first", () => {
    for (const header of ["Card number", "Номер картки"]) {
      const rows = [
        ["Date", header, "Amount"],
        ["2026-01-01", "411111111111", "-5"],
        ["2026-01-02", "555555554444", "-6"],
      ];
      const reading = decideAccounts(book([{ rows }]));
      expect([header, sizes(reading), reading.split.alive]).toEqual([header, [2], ["one", "several"]]);
    }
  });

  it("ENG-05@engine edge case 11 (FR 5, 9): two accounts by the «Account» column are confirmed", () => {
    const reading = decideAccounts(book([{ rows: byColumn(["Everyday", "Savings"], false) }]));
    expect(reading.blocks.map((block) => block.name)).toEqual(["Everyday", "Savings"]);
    expect(accountQuestions(reading)[0]).toMatchObject({ field: "list", variants: ["several", "one"] });
  });

  it("FR 8, 11: a column that only may name accounts asks «one or several»", () => {
    const rows = byColumn(["00123456", "00987654"], false).map((row, i) =>
      i === 0 ? ["Date", "IBAN", "Amount", "Balance"] : row,
    );
    const input = book([{ rows }], { chosen: { id: "a" } });
    const reading = decideAccounts(input);
    expect(sizes(reading)).toEqual([16]);
    expect(reading.marks).toContain("doubtful-account-column");
    expect(reading.split).toMatchObject({ basis: "open", alive: ["one", "several"] });
    expect(owners(reading)).toEqual([null]);
    const several = answerAccounts(input, reading, { field: "split", value: "several" });
    expect(sizes(several)).toEqual([8, 8]);
    const one = answerAccounts(input, reading, { field: "split", value: "one" });
    expect(owners(one)).toEqual(["a"]);
  });

  it("ENG-05@engine edge case 10 (FR 11): two cards in lines ask and differ from no account number", () => {
    const rows = [
      ["Card: **** 1234"],
      ["Date", "Amount"],
      ["2026-01-01", "-5"],
      ["Card: **** 9876"],
      ["2026-01-02", "-6"],
    ];
    const chosen = { id: "a", number: "00123456" };
    const input = book([{ rows }], { chosen });
    const reading = decideAccounts(input);
    expect([sizes(reading), reading.split.alive, owners(reading)]).toEqual([[2], ["one", "several"], [null]]);
    expect(sizes(answerAccounts(input, reading, { field: "split", value: "several" }))).toEqual([1, 1]);
    const one = decideAccounts(book([{ rows: rows.slice(0, 3) }], { chosen }));
    expect([one.blocks[0]!.last4, owners(one)]).toEqual(["1234", ["a"]]);
  });

  it("FR 9: an account line after the rows asks, never silently another account", () => {
    const rows = [["Date", "Amount"], ["2026-01-01", "-5"], ["Account: 00987654"]];
    const reading = decideAccounts(book([{ rows }], { chosen: { id: "a" } }));
    expect(reading.marks).toContain("account-line-after-rows");
    expect(owners(reading)).toEqual([null]);
  });

  it("FR 9: two accounts of one column are never joined by their balances", () => {
    const first = statement("500", SPENT).rows.map(([date, , amount, balance]) => [
      date!,
      "A",
      amount!,
      balance!,
    ]);
    const next = statement(first.at(-1)![3]!, SPENT, 20).rows.map(([date, , amount, balance]) => [
      date!,
      "",
      amount!,
      balance!,
    ]);
    const reading = decideAccounts(book([{ rows: [ACCOUNT, ...first, ...next] }], { chosen: { id: "a" } }));
    expect([sizes(reading), owners(reading)]).toEqual([
      [8, 8],
      [null, null],
    ]);
  });

  it("FR 8: a column of very many values is not split", () => {
    const rows = [
      ["Date", "Account", "Amount"],
      ...Array.from({ length: 60 }, (_, i) => ["2026-01-01", `00000${1000 + i}`, "-1"]),
    ];
    const reading = decideAccounts(book([{ rows }]));
    expect(sizes(reading)).toEqual([60]);
    expect(reading.marks).toContain("too-many-accounts");
    expect(reading.split).toMatchObject({ basis: "open", alive: ["one"] });
  });

  it("FR 5: an account line inside a table starts its own block", () => {
    const rows = [
      ["Account: 00123456"],
      ["Date", "Amount"],
      ["2026-01-01", "-5"],
      ["Account: 00987654"],
      ["2026-01-02", "-6"],
    ];
    const reading = decideAccounts(book([{ rows }]));
    expect(reading.blocks.map((block) => block.last4)).toEqual(["3456", "7654"]);
  });

  it("FR 5: a repeated line of one account is one account, two numbers in one head are asked", () => {
    const rows = [
      ["Account: 00123456"],
      ["Date", "Amount"],
      ["2026-01-01", "-5"],
      ["Account: 00123456"],
      ["2026-01-02", "-6"],
    ];
    expect(sizes(decideAccounts(book([{ rows }])))).toEqual([2]);
    const both = [["Account: 00123456"], ["Account: 00987654"], ["Date", "Amount"], ["2026-01-01", "-5"]];
    const reading = decideAccounts(book([{ rows: both }], { chosen: { id: "a" } }));
    expect(reading.marks).toContain("several-numbers-in-line");
    expect(reading.split.basis).toBe("open");
    expect(owners(reading)).toEqual([null]);
  });

  it("ENG-05@engine AC14, FR 12, edge case 15: a block the person did not choose is an open field", () => {
    const input = book([{ rows: byColumn(["00123456", "00987654"]) }], {
      chosen: { id: "a", number: "0012 3456" },
    });
    const reading = decideAccounts(input);
    expect(reading.blocks[0]!.owner).toMatchObject({ value: "a", basis: "proof", because: "same-number" });
    expect(reading.blocks[1]!.owner).toMatchObject({ basis: "open", alive: ["skip", "a"] });
    expect(accountQuestions(reading)).toEqual([
      { field: "owner", block: 1, variants: ["skip", "a"], example: reading.blocks[1]!.records[0] },
    ]);
    const skipped = answerAccounts(input, reading, { field: "owner", block: 1, value: SKIP });
    expect(owners(skipped)).toEqual(["a", SKIP]);
    expect(skipped.review).toBe(false);
  });

  it("FR 12: rows without an account name are their own block and never the chosen account", () => {
    const rows = byColumn(["00123456"]);
    rows.push(["2026-01-20", "", "-3", ""]);
    const reading = decideAccounts(book([{ rows }], { chosen: { id: "a" } }));
    expect(sizes(reading)).toEqual([8, 1]);
    expect(owners(reading)).toEqual([null, null]);
    expect(reading.blocks[1]!.marks).toContain("no-account-named");
  });

  it("FR 12: one account takes the chosen one unless its number or currency differs", () => {
    const rows = [["Account: 00123456 EUR"], ["Date", "Amount"], ["2026-01-01", "-5"]];
    const own = (chosen: NonNullable<AccountsInput["chosen"]> | null) =>
      owners(decideAccounts(book([{ rows }], { chosen })));
    expect(own({ id: "a" })).toEqual(["a"]);
    expect(own({ id: "a", number: "00123456", currency: "EUR" })).toEqual(["a"]);
    expect(own({ id: "a", number: "00999999" })).toEqual([null]);
    expect(own({ id: "a", currency: "USD" })).toEqual([null]);
    expect(own(null)).toEqual([null]);
  });

  it("ENG-05@engine edge case 2 (FR 6): the number keeps its leading zeros and shows the last four", () => {
    const rows = byColumn(["0012345678"]);
    const [block] = decideAccounts(book([{ rows }])).blocks;
    expect(block).toMatchObject({ number: "0012345678", last4: "5678", name: null });
  });

  it("ENG-05@engine AC15 (FR 6): of a full card number only the last four digits leave", () => {
    const card = "4111 1111 1111 1111";
    const line = decideAccounts(
      book([
        { name: `Card ${card}`, rows: [[`Card: ${card}`], ["Date", "Amount"], ["2026-01-01", "-5"]] },
        { name: card, rows: [] },
      ]),
    );
    expect(line.blocks[0]).toMatchObject({ number: null, last4: "1111" });
    const column = decideAccounts(
      book([{ rows: byColumn([`Visa ${card}`, "4111111111111111", "Main 4111-1111-1111-1111"]) }]),
    );
    for (const reading of [line, column]) {
      const out = JSON.stringify(reading);
      expect(out).not.toMatch(/4111[ -]?1111[ -]?1111/);
      expect(out).toContain("1111");
    }
  });

  it("FR 6: an IBAN is kept whole for storage and shown by its last four", () => {
    const rows = [["GB82 WEST 1234 5698 7654 32"], ["Date", "Amount"], ["2026-01-01", "-5"]];
    const [block] = decideAccounts(book([{ name: "GB82WEST12345698765432", rows }])).blocks;
    expect(block).toMatchObject({ number: "GB82WEST12345698765432", last4: "5432" });
  });

  it("answers: a proof is never overridden, a missing field is refused, no value in the error", () => {
    const input = book([{ rows: byColumn(["00123456", "00987654"]) }], {
      chosen: { id: "a", number: "00123456" },
    });
    const reading = decideAccounts(input);
    const fails = (run: () => unknown, code: string) => {
      expect(run).toThrow(AccountsError);
      expect(run).toThrow(expect.objectContaining({ code }));
    };
    fails(() => answerAccounts(input, reading, { field: "split", value: "one" }), "ACCOUNTS_PROVEN");
    fails(() => answerAccounts(input, reading, { field: "owner", block: 0, value: "b" }), "ACCOUNTS_PROVEN");
    fails(
      () => answerAccounts(input, reading, { field: "owner", block: 7, value: "b" }),
      "ACCOUNTS_NO_FIELD",
    );
    fails(() => answerAccounts(input, reading, { field: "owner", block: 1, value: "" }), "ACCOUNTS_NO_FIELD");
    fails(() => decideAccounts({ ...input, sheets: [] }), "ACCOUNTS_INPUT_INVALID");
    expect(owners(answerAccounts(input, reading, { field: "owner", block: 0, value: SKIP }))[0]).toBe(SKIP);
    expect(Object.isFrozen(reading)).toBe(true);
    expect(Object.isFrozen(reading.blocks[0]!.records)).toBe(true);
  });

  it("reads 100 000 rows in linear time", () => {
    const rows = [
      ACCOUNT,
      ...Array.from({ length: 100_000 }, (_, i) => ["2026-01-01", `0000000${i % 7}`, "-1", String(-i)]),
    ];
    const input = book([{ rows }]);
    const started = Date.now();
    expect(decideAccounts(input).blocks).toHaveLength(7);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 60_000);
});
