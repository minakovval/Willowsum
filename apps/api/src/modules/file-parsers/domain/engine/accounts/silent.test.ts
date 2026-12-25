// What a review found read silently (ENG-05@engine FR 5, 6, 8, 9, 11, 12): each case must ask or carry a mark.
import { describe, expect, it } from "vitest";

import { book, HEADER, SPENT, statement } from "./book.fixture.ts";
import { answerAccounts, decideAccounts } from "./decide.ts";

const COLUMNS = ["Date", "Description", "Amount"];
const op = (day: number, amount = "-5") => [`2026-01-0${day}`, "Shop", amount];
const OWN = ["Account: 00123456"];
const chosen = { id: "a", number: "00123456" };
const read = (...sheets: (readonly string[])[][]) =>
  decideAccounts(
    book(
      sheets.map((rows) => ({ rows })),
      { chosen },
    ),
  );
const owners = (reading: ReturnType<typeof read>) => reading.blocks.map((block) => block.owner.value);

describe("ENG-05@engine: nothing goes silently into another account", () => {
  it("FR 5, 12: a line about another account in a form not read asks, inside a table and above it", () => {
    const lines = [
      ["Savings account 00987654"],
      ["Account", "00987654", "EUR"],
      ["Account number:", "00987654", "Currency:", "EUR"],
      ["Sparkonto 00987654"],
      ["Account - 00987654"],
      ["Savings account ****7654"],
      ["Savings account GB82 WEST 1234 5698 7654 32"],
    ];
    for (const line of lines) {
      for (const reading of [read([OWN, COLUMNS, op(1), line, op(2)]), read([line, COLUMNS, op(1)])]) {
        expect([line, reading.marks, reading.split.basis]).toEqual([line, ["account-line-unread"], "open"]);
        expect(owners(reading)).toEqual([null]);
      }
    }
    const plain = read([["Account statement 2026-01-01 – 2026-01-31"], COLUMNS, op(1)]);
    expect([plain.marks, owners(plain)]).toEqual([[], ["a"]]);
  });

  it("FR 5, 9: a line of another currency between the rows asks, one after the last row does not", () => {
    const reading = read([["Account: 00123456 EUR"], COLUMNS, op(1), ["Currency: USD"], op(2)]);
    expect([reading.marks, owners(reading)]).toEqual([["currency-line-between-rows"], [null]]);
    for (const line of [["Currency: EUR"], ["Rate 20.00 USD"]])
      expect(read([["Account: 00123456 EUR"], COLUMNS, op(1), line, op(2)]).marks).toEqual([]);
    expect(read([OWN, COLUMNS, op(1), ["Currency: USD"]]).marks).toEqual([]);
    const own = read([["Account: 00123456 EUR"], COLUMNS, op(1), ["Account: 00987654 USD"], op(2)]);
    expect([own.marks, own.blocks.length]).toEqual([[], 2]);
  });

  it("FR 9: a summary with the same number and other columns is not added to the rows", () => {
    const rows = [OWN, COLUMNS, op(1), op(2)];
    const reading = read(rows, [OWN, ["Date", "Amount"], ["2026-01-31", "-10"]]);
    expect(reading.blocks.map((block) => block.records.length)).toEqual([2, 1]);
    expect([reading.split.basis, owners(reading)]).toEqual(["open", [null, null]]);
  });

  it("FR 5: one number in two blocks is never a proven split", () => {
    const table = (opening: string, title: string) => [
      OWN,
      ["Date", title, "Amount", "Balance"],
      ...statement(opening, SPENT).rows,
    ];
    expect(read(table("500", "Payee"), table("9000", "Text")).split.basis).toBe("open");
  });

  it("FR 5: a split with a block nobody names is not proven, though both balances hold", () => {
    const named = [OWN, HEADER, ...statement("500", SPENT).rows];
    expect(read(named, [HEADER, ...statement("9000", SPENT).rows]).split.basis).toBe("open");
  });

  it("FR 9: a copied sheet or an overlapping period is marked, rows alike in one table are not", () => {
    const first = [OWN, COLUMNS, op(1), op(2)];
    for (const second of [first, [OWN, COLUMNS, op(2), op(3)]]) {
      const reading = read(first, second);
      expect([reading.blocks[0]!.marks, reading.review]).toEqual([["rows-repeated"], true]);
    }
    expect(read(first, [OWN, COLUMNS, op(3)]).blocks[0]!.marks).toEqual([]);
    expect(read([OWN, COLUMNS, op(1), op(1)], [OWN, COLUMNS, op(3)]).blocks[0]!.marks).toEqual([]);
  });

  it("FR 9: tables joined by balances alone say so and need no review", () => {
    const first = statement("500", SPENT);
    const second = statement(first.closing, SPENT, 20);
    const reading = read([HEADER, ...first.rows], [HEADER, ...second.rows]);
    expect([reading.blocks[0]!.marks, reading.review]).toEqual([["joined-by-balances"], false]);
    const numbered = read([OWN, HEADER, ...first.rows], [OWN, HEADER, ...second.rows]);
    expect(numbered.blocks[0]!.marks).toEqual([]);
  });

  it("FR 5, 8: digits of a card's shape labelled «Account» are an account of their own", () => {
    const line = (number: string) => [`Account: ${number}`];
    const reading = read([line("4111 1111 1111 1111"), COLUMNS, op(1), line("5500 0000 0000 0004"), op(2)]);
    expect(reading.blocks.map(({ number, last4 }) => [number, last4])).toEqual([
      [null, "1111"],
      [null, "0004"],
    ]);
    expect(owners(reading)).toEqual([null, null]);
    const column = read([
      ["Date", "Account", "Amount"],
      ["2026-01-01", "4111111111111111", "-5"],
    ]);
    expect(owners(column)).toEqual([null]);
    expect(JSON.stringify([reading, column])).not.toMatch(/4111[ -]?1111[ -]?1111/);
  });

  it("FR 8, 11: a balance, a holder or the other party is never offered as accounts", () => {
    for (const title of ["Kontostand", "Saldo conto", "Kontoinhaber", "Account holder", "Gegenkonto"]) {
      const rows = [["Date", "Description", "Amount", title], ...statement("500", SPENT).rows];
      const reading = read(rows);
      expect([title, reading.marks, reading.split.basis]).toEqual([title, [], "proof"]);
    }
  });

  it("FR 6: words after an IBAN are not a part of it", () => {
    const [block] = read([["IBAN: GB82 WEST 1234 5698 7654 32 Savings"], COLUMNS, op(1)]).blocks;
    expect(block).toMatchObject({ number: "GB82WEST12345698765432", last4: "5432" });
  });

  it("FR 5: the person may still say «one account» about a marked file", () => {
    const input = book([{ rows: [OWN, COLUMNS, op(1), ["Savings account 00987654"], op(2)] }], { chosen });
    const one = answerAccounts(input, decideAccounts(input), { field: "split", value: "one" });
    expect([one.split.basis, one.blocks.length]).toEqual(["person", 1]);
  });
});

describe("ENG-05@engine: round 1, what the lead decided", () => {
  it("FR 12: no owner is proven while the split is open", () => {
    const reading = read([
      ["Date", "Account number", "Amount"],
      ["2026-01-01", "00123456", "-5"],
      ["2026-01-02", "00987654", "-6"],
    ]);
    expect(reading.split.basis).toBe("open");
    expect(reading.blocks.map((block) => block.owner.basis)).toEqual(["open", "open"]);
  });

  it("FR 9, 12: a number on one of the tables joined by balances proposes the owner, it proves none", () => {
    const first = statement("500", SPENT);
    const second = statement(first.closing, SPENT, 20);
    for (const account of [chosen, { id: "a" }]) {
      const sheets = [{ rows: [OWN, HEADER, ...first.rows] }, { rows: [HEADER, ...second.rows] }];
      const reading = decideAccounts(book(sheets, { chosen: account }));
      expect(reading.blocks).toHaveLength(1);
      expect(reading.blocks[0]!.marks).toEqual(["joined-by-balances"]);
      expect(reading.blocks[0]!.owner).toMatchObject({ basis: "open", alive: ["skip", "a"] });
      expect(reading.review).toBe(true);
    }
    const both = read([OWN, HEADER, ...first.rows], [OWN, HEADER, ...second.rows]);
    expect(both.blocks[0]!.owner.basis).toBe("proof");
  });

  it("FR 5: a repeated line of column names with an account number is no account line", () => {
    const names = ["Date", "Amount", "Account 00987654"];
    const input = book([{ rows: [names, ["2026-01-01", "-5"], [...names], ["2026-01-02", "-6"]] }], {
      chosen,
    });
    const table = { ...input.tables[0]!, lastRecord: 3 };
    const records = input.ledger.records.map((record) =>
      record.index === 2 ? { ...record, class: "header" as const } : record,
    );
    const reading = decideAccounts({ ...input, tables: [table], ledger: { records } });
    expect([reading.marks, owners(reading)]).toEqual([[], ["a"]]);
  });

  it("FR 5, 12: a line without a colon, «A/C» and a sheet named by a bare number ask", () => {
    for (const line of [["Account Ricardo 00987654"], ["A/C: 00987654"], ["Checking account 00987654"]]) {
      const reading = read([line, COLUMNS, op(1)]);
      expect([line, reading.marks, owners(reading)]).toEqual([line, ["account-line-unread"], [null]]);
    }
    const sheet = (name: string) => decideAccounts(book([{ name, rows: [COLUMNS, op(1)] }], { chosen }));
    expect(owners(sheet("00987654"))).toEqual([null]);
    for (const name of ["00123456", "20260131", "31012026", "2026-01-01 - 2026-01-31", "2026"])
      expect([name, owners(sheet(name))]).toEqual([name, ["a"]]);
  });

  it("FR 12: ordinary lines above the rows ask nothing", () => {
    for (const line of [
      "Account statement 2026-01-01 – 2026-01-31",
      "Account statement 01.01.2026 - 31.01.2026",
      "Account balance 1234567",
      "Account reference: 1234567",
      "Contact us 0800 123456",
      "Розрахунок 1234567",
      "Statement for account 00123456",
    ]) {
      const reading = read([[line], COLUMNS, op(1)]);
      expect([line, reading.marks, owners(reading)]).toEqual([line, [], ["a"]]);
    }
  });

  it("FR 5: the chosen number in an unread line below another account's rows still asks", () => {
    const rows = [["Account: 00987654"], COLUMNS, op(1), ["Statement for account 00123456"], op(2)];
    expect(read(rows).marks).toEqual(["account-line-unread"]);
  });
});

describe("ENG-05@engine: round 2, the chosen number in an unread line and the answer «one account»", () => {
  const loose = (more = "") => [`Statement for account 00123456${more}`];

  it("FR 5, 12: rows above the line that nothing names as the chosen account's are not taken with it", () => {
    const heads = [[], [["Account: Savings"]], [["Account: ****3456"]], [["Statement for account 00987654"]]];
    for (const head of heads) {
      const reading = read([...head, COLUMNS, op(1), loose(), op(2)]);
      expect([head, reading.split.basis, reading.marks]).toEqual([head, "open", ["account-line-unread"]]);
      expect(reading.blocks.map((block) => block.records.length)).toEqual([1, 1]);
      expect(owners(reading)).toEqual([null, null]);
    }
  });

  it("FR 5: sub-accounts of one number stay apart in unread lines too", () => {
    for (const [one, other] of [
      [" Savings", " Checking"],
      ["/0100", "/0800"],
      [".01", ".02"],
    ]) {
      const reading = read([loose(one), COLUMNS, op(1), loose(other), op(2)]);
      expect([one, reading.split.basis, owners(reading)]).toEqual([one, "open", [null, null]]);
    }
    expect(read([OWN, COLUMNS, op(1), loose(" Savings"), op(2)]).split.basis).toBe("open");
  });

  it("FR 5, 9: the same number again with another currency is not one proven block", () => {
    for (const line of [
      (code: string) => loose(` ${code}`),
      (code: string) => [`Account: 00123456 ${code}`],
    ]) {
      const reading = read([line("EUR"), COLUMNS, op(1), line("USD"), op(2)]);
      expect([reading.blocks[0]!.marks, owners(reading)]).toEqual([["several-currencies"], [null]]);
    }
  });

  it("FR 9: a sheet of «Savings» does not join the sheet of the chosen number by balances", () => {
    const first = statement("500", SPENT);
    const second = statement(first.closing, SPENT, 20);
    const reading = read([["Account: Savings"], HEADER, ...first.rows], [loose(), HEADER, ...second.rows]);
    expect(owners(reading)).toEqual([null, null]);
  });

  it("FR 5, 12: the same line repeated on each page asks nothing", () => {
    for (const first of [OWN, loose(), loose(" EUR")]) {
      const reading = read([first, COLUMNS, op(1), first === OWN ? loose() : first, op(2)]);
      expect([first, reading.review, owners(reading)]).toEqual([first, false, ["a"]]);
    }
  });

  it("FR 12, edge case 15: «one account» does not say whose the other number is", () => {
    const column = [
      ["Date", "Kontonummer", "Amount"],
      ["2026-01-01", "00987654", "-5"],
    ];
    for (const rows of [
      [["Savings account 00987654"], COLUMNS, op(1)],
      [COLUMNS, op(1), ["Account: 00987654"]],
      column,
    ]) {
      const input = book([{ rows }], { chosen });
      const one = answerAccounts(input, decideAccounts(input), { field: "split", value: "one" });
      expect(one.blocks[0]!.owner).toMatchObject({ basis: "open", alive: ["skip", "a"] });
      expect(one.review).toBe(true);
      const taken = answerAccounts(input, one, { field: "owner", block: 0, value: "a" });
      expect(owners(taken)).toEqual(["a"]);
    }
  });
});
