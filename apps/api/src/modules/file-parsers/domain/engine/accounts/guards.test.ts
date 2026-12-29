// The cautious side of each account rule (ENG-05@engine FR 5, 6, 8, 9, 11, 12): what must not be joined, named or taken.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import type { LedgerRecord } from "../ledger.ts";
import { book, HEADER, SPENT, statement, type Sheet } from "./book.fixture.ts";
import {
  accountQuestions,
  answerAccounts,
  decideAccounts,
  SKIP,
  type AccountsInput,
  type AccountsReading,
} from "./decide.ts";

const sizes = (reading: AccountsReading) => reading.blocks.map((block) => block.records.length);
const owners = (reading: AccountsReading) => reading.blocks.map((block) => block.owner.value);
const read = (sheets: readonly Sheet[], extra: Partial<AccountsInput> = {}) =>
  decideAccounts(book(sheets, extra));
const one = (...rows: (readonly string[])[]): Sheet[] => [{ rows }];
const PLAIN = [HEADER, ["2026-01-01", "x", "-5", ""]];
const ROW = ["2026-01-02", "x", "-6", ""];

/** A sheet of a statement, with a line above it if given. */
function sheet(opening: string, from: number, line?: string, amounts = SPENT) {
  const { rows, closing } = statement(opening, amounts, from);
  return { rows: [...(line ? [[line]] : []), HEADER, ...rows], closing };
}
const blankBalances = (rows: readonly (readonly string[])[], at: (i: number) => boolean) =>
  rows.map((row, i) => (at(i) ? [...row.slice(0, 3), ""] : row));
/** Whether the second sheet, opening with what the first closes with, joins it. */
const joined = (first: Sheet, second: Sheet, extra: Partial<AccountsInput> = {}) =>
  read([first, second], extra).blocks.length === 1;

function patch(input: AccountsInput, index: number, change: Partial<LedgerRecord>): AccountsInput {
  const records = [...input.ledger.records];
  records[index] = { ...records[index]!, ...change };
  return { ...input, ledger: { records } };
}

describe("ENG-05@engine FR 5, 8, 11: account lines and columns", () => {
  it("a card beside the account number names nothing more", () => {
    const reading = read(one(["Account: 00123456"], ["Card: 1234567890"], ...PLAIN));
    expect([reading.marks, reading.blocks[0]!.number]).toEqual([[], "00123456"]);
  });

  it("a card line after the rows changes nothing, a short card-labelled number is not kept", () => {
    expect(read(one(...PLAIN, ["Card: **** 1234"])).marks).toEqual([]);
    const [block] = read(one(["Card: 12345678"], ...PLAIN)).blocks;
    expect(block).toMatchObject({ number: null, last4: "5678" });
  });

  it("the column names are the header line above the rows, not a later one", () => {
    const input = book(one(["Date", "Account", "Amount"], ["2026-01-01", "00123456", "-5"], ["x"]));
    const tables = [{ ...input.tables[0]!, headerRecords: [0, 2] }];
    expect(decideAccounts({ ...input, tables }).blocks[0]!.number).toBe("00123456");
  });

  it("two account columns that differ part the rows", () => {
    const rows = [
      ["Date", "Account", "Account name", "Amount"],
      ["2026-01-01", "00123456", "Main", "-5"],
      ["2026-01-02", "00123456", "Travel", "-6"],
    ];
    expect(sizes(read(one(...rows)))).toEqual([1, 1]);
  });

  it("one value of a doubtful column asks nothing", () => {
    const rows = [
      ["Date", "IBAN", "Amount"],
      ["2026-01-01", "00123456", "-5"],
    ];
    expect(read(one(...rows)).marks).toEqual([]);
  });

  it("a row outside the tables takes no account from a column", () => {
    const rows = [
      ["2026-01-01", "00987654", "-5"],
      ["Date", "Account", "Amount"],
      ["2026-01-02", "00123456", "-5"],
    ];
    const input = patch(book(one(...rows)), 0, { amount: new Decimal("-5") });
    expect(decideAccounts(input).blocks.map((block) => block.number)).toEqual([null, "00123456"]);
  });

  it("wrapped text of a row is no account line", () => {
    const input = book(one(...PLAIN, ["", "Account: 00987654"], ROW));
    const reading = decideAccounts(patch(input, 2, { class: "continuation" }));
    expect([sizes(reading), reading.marks]).toEqual([[2], []]);
  });

  it("only a whole line of a label or a number names an account", () => {
    const lines = [
      ["Account holder John Smith"],
      ["Payment to **** 1234 fee"],
      [`Account: 00123456 ${"and more ".repeat(30)}`],
    ];
    for (const line of lines) {
      const [block] = read(one(line, ...PLAIN)).blocks;
      expect([line[0], block!.name, block!.last4]).toEqual([line[0], null, null]);
    }
  });

  it("FR 6: an IBAN with a currency, a long account number and a short one keep their digits", () => {
    const number = (line: string) => read(one([line], ...PLAIN)).blocks[0]!.number;
    expect(number("IBAN: GB82 WEST 1234 5698 7654 32 EUR")).toBe("GB82WEST12345698765432");
    expect(number("Account: 1234567890123456")).toBe("1234567890123456");
    expect(number("Account: 40000002")).toBe("40000002");
  });

  it("FR 6: the name of a skipped sheet shows only the last four", () => {
    const reading = read([{ name: "GB82WEST12345698765432", rows: [] }]);
    expect(reading.skipped[0]!.name).toBe("…5432");
  });

  it("FR 9: a skipped sheet says why, and unread rows ask for a look", () => {
    const input = book([{ rows: [] }, { rows: [["Total"]] }, { rows: [["?? 5"]] }]);
    const reading = decideAccounts(patch(input, 1, { class: "unrecognised" }));
    expect(reading.skipped.map((sheet) => sheet.reason)).toEqual([
      "sheet-empty",
      "no-operations",
      "rows-unread",
    ]);
    expect(reading.review).toBe(true);
    expect(decideAccounts(input).review).toBe(false);
  });
});

describe("ENG-05@engine FR 12: whose a row of money not read is", () => {
  const [MAIN, OTHER] = [["Account: 00123456"], ["Account: GB82WEST12345698765432"]];
  /** The rows without an amount wait; every block as its end digits, and the rows waiting in it. */
  const unreadRows = (...rows: (readonly string[])[]) => {
    const input = book(one(HEADER, ...rows));
    const unread = rows.flatMap((row, i) => (["wait", "line"].includes(row[1]!) ? [i + 1] : []));
    const records = input.ledger.records.map((record, i) =>
      unread.includes(i) ? { ...record, class: "unrecognised" as const, amount: null } : record,
    );
    return decideAccounts({ ...input, ledger: { records }, waiting: new Set(unread) });
  };
  const waiting = (...rows: (readonly string[])[]) =>
    unreadRows(...rows).blocks.map((block) => [block.last4, block.waiting]);
  const WAIT = ["2026-01-01", "wait", "", ""];

  it("a row above the line of an account is not that account's", () => {
    expect(waiting(MAIN, WAIT, OTHER, ROW)).toEqual([["5432", []]]);
    expect(waiting(WAIT, OTHER, ROW)).toEqual([["5432", []]]);
    expect(waiting(MAIN, ROW, ["Account: Savings"], WAIT, OTHER, ROW)).toEqual([
      ["3456", []],
      ["5432", []],
    ]);
  });

  it("a row below it is, and a line that names no other account takes it from none", () => {
    expect(waiting(OTHER, WAIT, ROW)).toEqual([["5432", [2]]]);
    expect(waiting(MAIN, WAIT, MAIN, ROW)).toEqual([["3456", [2]]]);
    // The line itself goes with the account it names.
    expect(waiting(MAIN, WAIT, [OTHER[0]!, "line"], ROW)).toEqual([["5432", [3]]]);
    expect(waiting(MAIN, WAIT, ["Card: **** 1234"], ROW)).toEqual([["3456", [2]]]);
    expect(waiting(MAIN, ROW, WAIT, OTHER, ROW)).toEqual([
      ["3456", [3]],
      ["5432", []],
    ]);
  });

  it("an account named last, with only money not read below it, has its own block", () => {
    expect(waiting(MAIN, ROW, OTHER, WAIT)).toEqual([
      ["3456", []],
      ["5432", [4]],
    ]);
  });

  it("the owner of a block with no operation read is asked with its row not read as the example", () => {
    const reading = unreadRows(MAIN, ROW, OTHER, WAIT);
    const block = reading.blocks.find(({ last4 }) => last4 === "5432")!;
    expect(accountQuestions(reading)).toContainEqual(
      expect.objectContaining({ field: "owner", block: block.id, example: 4 }),
    );
  });
});

describe("ENG-05@engine FR 9: what balances join", () => {
  const first = sheet("500", 1);
  const next = sheet(first.closing, 20);

  it("rows newest first link as oldest first", () => {
    const turned = (rows: readonly (readonly string[])[]) => [rows[0]!, ...rows.slice(1).reverse()];
    expect(joined({ rows: turned(first.rows) }, { rows: turned(next.rows) })).toBe(true);
  });

  it("the ends count the rows without a balance before the first and after the last one", () => {
    expect(joined({ rows: blankBalances(first.rows, (i) => i > 5) }, next)).toBe(true);
    expect(joined(first, { rows: blankBalances(next.rows, (i) => i === 1 || i === 2) })).toBe(true);
  });

  it("ENG-06@engine FR 9: a sum calculated at the app's rate joins nothing, and breaks nothing", () => {
    expect(joined(first, next, { calculated: new Set([4]) })).toBe(false);
    const rows = first.rows.map((row, i) => (i === 3 ? [...row.slice(0, 3), "1"] : row));
    const marks = (extra: Partial<AccountsInput>) => read([{ rows }], extra).blocks[0]!.marks;
    expect([marks({}), marks({ calculated: new Set([3]) })]).toEqual([["balance-breaks"], []]);
  });

  it("a chain that breaks links nothing", () => {
    const rows = first.rows.map((row, i) => (i === 3 ? [...row.slice(0, 3), "1"] : row));
    expect(joined({ rows }, next)).toBe(false);
  });

  it("printed ends link rows without balances, and only when they agree with the rows", () => {
    const bare = [first, next].map((s) => ({ rows: blankBalances(s.rows, (i) => i > 0) }));
    const printed = (opening: string, closing: string, sheets: Sheet[] = bare) => {
      const input = book(sheets);
      const given = [
        { opening: new Decimal(opening), closing: new Decimal(closing) },
        { opening: new Decimal(first.closing), closing: new Decimal(next.closing) },
      ];
      const tables = input.tables.map((table, i) => ({ ...table, ...given[i] }));
      return decideAccounts({ ...input, tables }).blocks.length;
    };
    expect(printed("500", first.closing)).toBe(1);
    expect(printed("499", first.closing)).toBe(2);
    expect(printed("500", first.closing, [first, next])).toBe(1);
    expect(printed("499", first.closing, [first, next])).toBe(2);
  });

  it("figures printed for a table of two accounts are of neither", () => {
    const named = (rows: readonly (readonly string[])[], name: (i: number) => string) =>
      rows.map(([date, , amount, balance], i) => [date!, i ? name(i) : "Account", amount!, balance!]);
    const other = sheet("9000", 1);
    const rows = [...named(first.rows, () => "A"), ...named(other.rows, () => "B").slice(1)];
    const input = book([{ rows }, { rows: named(next.rows, () => "A") }]);
    const tables = input.tables.map((table, i) =>
      i === 0 ? { ...table, opening: new Decimal("1"), closing: new Decimal("2") } : table,
    );
    expect(sizes(decideAccounts({ ...input, tables }))).toEqual([16, 8]);
  });

  it("two sheets that close with one figure are not chosen between", () => {
    const short = sheet(new Decimal(first.closing).plus("5").toFixed(), 1, undefined, ["-2", "-3"]);
    expect(short.closing).toBe(first.closing);
    expect(sizes(read([first, short, next]))).toEqual([8, 2, 8]);
  });

  it("two parts of one same day follow in no order", () => {
    const a = sheet("500", 1, undefined, ["-5"]);
    const input = book([a, sheet(a.closing, 1, undefined, ["-6"])]);
    const tables = input.tables.map((table) => ({ ...table, order: "oldest-first" as const }));
    expect(decideAccounts({ ...input, tables }).blocks).toHaveLength(2);
  });

  it("sheets with other columns are not one table", () => {
    const rows = next.rows.map((row, i) => (i ? row : ["Date", "Payee", "Amount", "Balance"]));
    expect(joined(first, { rows })).toBe(false);
  });

  it("a part of two currencies joins nothing and leaves the others joined", () => {
    const third = sheet(next.closing, 40);
    const input = book([first, next, third]);
    const currencies = new Map([
      [19, "EUR"],
      [20, "USD"],
    ]);
    const reading = decideAccounts({ ...input, currencies });
    expect(sizes(reading)).toEqual([16, 8]);
    expect(reading.blocks[1]).toMatchObject({
      currency: null,
      marks: ["no-account-named", "several-currencies"],
    });
    expect(reading.review).toBe(true);
  });

  it("a sign of another currency keeps sheets apart", () => {
    const signed = (s: { rows: string[][] }, line: string) => ({ rows: [[line], ...s.rows] });
    expect(joined(signed(first, "Amounts in EUR"), signed(next, "Amounts in $"))).toBe(false);
    expect(joined(signed(first, "Amounts in £"), signed(next, "Amounts in $"))).toBe(false);
    expect(joined(signed(first, "Amounts in $"), signed(next, "Amounts in $"))).toBe(true);
  });

  it("the same name or short number joins no sheets", () => {
    for (const line of ["Account: Savings", "Account: 2024"]) {
      const same = { rows: [[line], ...PLAIN] };
      expect([line, joined(same, same)]).toEqual([line, false]);
    }
  });

  it("under one number of two currencies a sheet of no currency joins neither", () => {
    const of = (code: string) => ({ rows: [[`Account: 00123456 ${code}`], ...PLAIN] });
    expect(sizes(read([of("EUR"), of("USD"), of(""), of("")]))).toEqual([1, 1, 1, 1]);
  });

  it("a part of one day is checked in the order of its table", () => {
    const rows = [
      ["Date", "Account", "Amount", "Balance"],
      ["2026-01-01", "00123456", "-5", "95"],
      ["2026-01-01", "00123456", "-6", "89"],
      ["2026-01-02", "00987654", "-1", "7"],
    ];
    expect(read(one(...rows)).blocks[0]!.checks).toMatchObject([{ state: "passed" }]);
  });
});

describe("ENG-05@engine FR 5, 9: when a split is proven", () => {
  const COLUMN = ["Date", "Account", "Amount", "Balance"];
  const of = (name: string, opening: string, from: number, amounts = [...SPENT, "-3", "-4"]) =>
    statement(opening, amounts, from).rows.map(([date, , amount, balance]) => [
      date!,
      name,
      amount!,
      balance!,
    ]);
  const A = of("00123456", "500", 1);
  const B = of("00987654", "9000", 1);

  it("not when rows after the last balance are unchecked", () => {
    expect(read(one(COLUMN, ...A, ...B)).split.basis).toBe("proof");
    const short = blankBalances(A, (i) => i > 7);
    expect(read(one(COLUMN, ...short, ...B)).split.basis).toBe("open");
  });

  it("not when the whole table holds as one account", () => {
    const after = of("00987654", A.at(-1)![3]!, 20);
    expect(read(one(COLUMN, ...A, ...after)).split.basis).toBe("open");
  });

  it("not with a doubt about the file, and then no number proves an owner", () => {
    const chosen = { id: "a", number: "00123456" };
    const reading = read(one(COLUMN, ...A, ...B, ["Account: 00555555"]), { chosen });
    expect(reading.split.basis).toBe("open");
    expect(owners(reading)).toEqual([null, null]);
  });

  it("sheets named otherwise than by periods put «several» first", () => {
    const rows = [
      ["Date", "Amount"],
      ["2026-01-01", "-5"],
    ];
    const reading = read([
      { name: "Everyday", rows },
      { name: "Savings", rows },
    ]);
    expect(reading.split).toMatchObject({ alive: ["several", "one"] });
  });
});

describe("ENG-05@engine FR 12: the owner of a block", () => {
  const lines = (...numbers: string[]) =>
    numbers.map((line, i) => ({ name: `s${i}`, rows: [[line], ...PLAIN] }));

  it("a plain file of one account has no mark", () => {
    expect(read(one(...PLAIN)).blocks[0]!.marks).toEqual([]);
  });

  it("two accounts the person calls one have no number", () => {
    for (const names of [
      ["00123456", "00987654"],
      ["Everyday", "Savings"],
    ]) {
      const input = book(lines(...names.map((name) => `Account: ${name}`)));
      const reading = answerAccounts(input, decideAccounts(input), { field: "split", value: "one" });
      expect(reading.blocks[0]).toMatchObject({ number: null, last4: null, name: null });
    }
  });

  it("a masked number or two currencies that differ keep the choice open", () => {
    const masked = read(lines("Account: ****9999"), { chosen: { id: "a", number: "00123456" } });
    expect(owners(masked)).toEqual([null]);
    const two = read(one(["EUR"], ["USD"], ...PLAIN), { chosen: { id: "a" } });
    expect(owners(two)).toEqual([null]);
    expect(two.blocks[0]!.marks).toContain("several-currencies");
  });

  it("a number proves the owner only when it is full, alone and of the chosen currency", () => {
    const chosen = { id: "a", number: "1234" };
    expect(owners(read(lines("Account: 1234", "Account: 4567"), { chosen }))).toEqual([null, null]);
    const both = lines("Account: 00123456 EUR", "Account: 00123456 USD");
    expect(owners(read(both, { chosen: { id: "a", number: "00123456" } }))).toEqual([null, null]);
    const other = { id: "a", number: "00123456", currency: "USD" };
    expect(owners(read(lines("Account: 00123456 EUR", "Account: 00987654"), { chosen: other }))).toEqual([
      null,
      null,
    ]);
  });

  it("an open field offers skipping first", () => {
    const rows = [
      ["Date", "IBAN", "Amount"],
      ["2026-01-01", "1111111", "-5"],
      ["2026-01-02", "2222222", "-6"],
    ];
    const reading = read(one(...rows), { chosen: { id: "a" } });
    expect(reading.blocks[0]!.owner.alive).toEqual([SKIP, "a"]);
  });

  it("the proven owner answered again stays proven", () => {
    const input = book(lines("Account: 00123456"), { chosen: { id: "a", number: "00123456" } });
    const reading = answerAccounts(input, decideAccounts(input), { field: "owner", block: 0, value: "a" });
    expect(reading.blocks[0]!.owner.basis).toBe("proof");
  });

  it("balances that break, or rows in no order, ask for a look", () => {
    const rows = [HEADER, ["2026-01-01", "x", "-5", "95"], ["2026-01-02", "x", "-5", "1"]];
    const reading = read(one(...rows), { chosen: { id: "a" } });
    expect([reading.blocks[0]!.marks, reading.review]).toEqual([["balance-breaks"], true]);
    const mixed = [...rows, ["2026-01-01", "x", "-5", "90"]];
    expect(read(one(...mixed)).blocks[0]!.marks).toEqual(["order-unproven"]);
  });

  it("answers and inputs that do not fit are refused", () => {
    const input = book(lines("Account: 00123456"));
    const rows = [
      ["Date", "Amount 00123456", "Amount 00987654"],
      ["2026-01-01", "-5", ""],
    ];
    const marked = book(one(...rows));
    expect(() =>
      answerAccounts(marked, decideAccounts(marked), { field: "split", value: "several" }),
    ).toThrow(expect.objectContaining({ code: "ACCOUNTS_NO_FIELD" }));
    const two = book(lines("Account: 00123456", "Account: 00987654"));
    const bad: AccountsInput[] = [
      { ...input, chosen: { id: "" } },
      { ...input, chosen: { id: SKIP } },
      { ...input, ledger: { records: [] } },
      { ...input, sheets: [{ name: "", start: 1 }] },
      {
        ...input,
        sheets: [
          { name: "", start: 0 },
          { name: "", start: 9 },
        ],
      },
      {
        ...two,
        sheets: [
          { name: "", start: 0 },
          { name: "", start: 3 },
          { name: "", start: 1 },
        ],
      },
    ];
    for (const given of bad) {
      expect(() => decideAccounts(given)).toThrow(
        expect.objectContaining({ code: "ACCOUNTS_INPUT_INVALID" }),
      );
    }
    expect(accountQuestions(decideAccounts(input))).toHaveLength(1);
  });
});
