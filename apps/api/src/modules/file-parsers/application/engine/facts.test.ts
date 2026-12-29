// ENG-09: what the file proves of each table, told by the engine for account memory. Every file here is invented.
import { describe, expect, it } from "vitest";

import { num, oneSheet, row, text } from "../../domain/engine/excel/testing.ts";
import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineReading, EngineTable } from "./types.ts";

const INPUT: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: null, holds: "money" },
};
const readBytes = (bytes: Uint8Array, answers: EngineAnswers = {}): EngineReading =>
  readEngineFile(bytes, INPUT, answers, zlibUnzip);
const read = (lines: readonly string[], answers: EngineAnswers = {}) =>
  readBytes(new TextEncoder().encode(lines.join("\n")), answers);
const tableOf = (lines: readonly string[], answers: EngineAnswers = {}): EngineTable =>
  read(lines, answers).tables[0]!;

const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const plain = (cents: number) => (cents / 100).toFixed(2);
/** The running balance of one account from 1000.00; `line` writes each row. */
const ledger = (line: (at: number, cents: number, balance: string) => string, amounts = AMOUNTS) => {
  let balance = 100000;
  return amounts.map((cents, at) => line(at, cents, plain((balance += cents))));
};
const may = (at: number) => `${13 + at}.05.2026`;
const HEADER = "Date;Description;Amount;Balance";
/** One account with a proven balance; `amount` writes each sum and `date` each day. */
const statement = (amount: (cents: number, at: number) => string = plain, date = may) => [
  "Opening balance;;;1000.00",
  HEADER,
  ...ledger((at, cents, balance) => `${date(at)};Shop ${at};${amount(cents, at)};${balance}`),
];
const looks = (table: EngineTable) => table.columns.map((column) => column.look!);
const NOTHING = { type: null, dateOrder: null, decimalMark: null, signNotation: null };

describe("ENG-09 the engine tells what the file proves of a table", () => {
  it("ENG-09@engine FR 2: each column has its role's basis and how its values look", () => {
    const table = tableOf(statement());
    expect(table.columns.map((column) => column.basis)).toEqual(["proof", "strong", "proof", "proof"]);
    expect(looks(table)).toEqual([
      { ...NOTHING, type: "date", dateOrder: "dmy" },
      { ...NOTHING, type: "text" },
      { ...NOTHING, type: "number", decimalMark: ".", signNotation: "minus" },
      { ...NOTHING, type: "number", decimalMark: "." },
    ]);
  });

  it("ENG-09@engine FR 12: a proven file tells its columns, order, mark and direction by codes and numbers", () => {
    expect(tableOf(statement()).facts).toEqual({
      amount: { value: "single", basis: "proof", columns: [2] },
      balance: { value: "printed", basis: "proof", columns: [3] },
      dateOrder: { value: "dmy", basis: "proof", columns: [0] },
      number: { value: ".", basis: "proof", columns: [2, 3] },
      direction: { value: { rule: "as-marked" }, basis: "proof", columns: [2] },
    });
  });

  it("ENG-09@engine FR 2: a proven month-first order is told as mdy", () => {
    const table = tableOf(statement(plain, (at) => `05/${13 + at}/2026`));
    expect(table.columns[0]!.look!.dateOrder).toBe("mdy");
    expect(table.facts!.dateOrder).toEqual({ value: "mdy", basis: "proof", columns: [0] });
  });

  it("ENG-09@engine FR 12: an order nothing decides is not told, and a person's answer makes it theirs", () => {
    const lines = statement(plain, (at) => `0${1 + at}/05/2026`);
    const open = tableOf(lines);
    expect(open.columns[0]!.look).toEqual({ ...NOTHING, type: "date" });
    expect(open.facts).not.toHaveProperty("dateOrder");
    const answered = tableOf(lines, { tables: { "2": { dateOrder: "dmy" } } });
    expect(answered.columns[0]!.look!.dateOrder).toBe("dmy");
    expect(answered.facts!.dateOrder).toEqual({ value: "dmy", basis: "person", columns: [0] });
  });

  it("ENG-09@engine FR 2: a date that names its month has no order to tell", () => {
    const table = tableOf(statement(plain, (at) => `${13 + at} May 2026`));
    expect(table.columns[0]!.look).toEqual({ ...NOTHING, type: "date" });
    expect(table.facts).not.toHaveProperty("dateOrder");
  });

  it("ENG-09@engine FR 2: a decimal comma is told, and whole numbers tell no mark", () => {
    const comma = (value: string) => value.replace(".", ",");
    const commas = tableOf([
      "Opening balance;;;1000,00",
      HEADER,
      ...ledger((at, cents, balance) => `${may(at)};Shop ${at};${comma(plain(cents))};${comma(balance)}`),
    ]);
    expect(commas.columns[2]!.look!.decimalMark).toBe(",");
    expect(commas.facts!.number).toEqual({ value: ",", basis: "proof", columns: [2, 3] });

    const whole = (value: string) => value.replace(/\.00$/, "");
    const wholes = tableOf([
      "Opening balance;;;1000",
      HEADER,
      ...ledger((at, cents, balance) => `${may(at)};Shop ${at};${whole(plain(cents))};${whole(balance)}`),
    ]);
    expect(wholes.columns[2]!.look).toEqual({ ...NOTHING, type: "number", signNotation: "minus" });
    expect(wholes.facts).not.toHaveProperty("number");
  });

  it.each([
    ["trailing-minus", (cents: number) => (cents < 0 ? `${plain(-cents)}-` : plain(cents))],
    ["parentheses", (cents: number) => (cents < 0 ? `(${plain(-cents)})` : plain(cents))],
    ["word", (cents: number) => `${plain(Math.abs(cents))} ${cents < 0 ? "DR" : "CR"}`],
    ["minus", (cents: number) => (cents < 0 ? plain(cents) : `+${plain(cents)}`)],
  ])("ENG-09@engine FR 2: the sign notation %s is told", (notation, amount) => {
    expect(tableOf(statement(amount)).columns[2]!.look!.signNotation).toBe(notation);
  });

  it("ENG-09@engine FR 2: the dash of a whole amount «5.-» is no sign behind the number", () => {
    const whole = AMOUNTS.map((cents) => cents * 100);
    const table = tableOf([
      "Opening balance;;;1000.00",
      HEADER,
      ...ledger(
        (at, cents, balance) => `${may(at)};Shop ${at};${cents / 100}.-;${balance}`,
        whole.map((cents) => cents / 100),
      ),
    ]);
    expect(table.columns[2]!.look!.signNotation).toBe("minus");
  });

  it("ENG-09@engine FR 12: a direction read from a column of words is tied to that column too", () => {
    const table = tableOf([
      "Opening balance;;;;1000.00",
      "Date;Description;Type;Amount;Balance",
      ...ledger((at, c, balance) => {
        const type = c < 0 ? "Debit" : "Credit";
        return `${may(at)};Shop ${at};${type};${plain(Math.abs(c))};${balance}`;
      }),
    ]);
    expect(table.facts!.direction!.columns).toEqual([3, 2]);
  });

  it("ENG-09@engine FR 12: a direction by marks of a column no role names is not told", () => {
    const table = tableOf([
      "Opening balance;;;;1000.00",
      "Date;Description;D/C;Amount;Balance",
      ...ledger((at, c, balance) => {
        const mark = c < 0 ? "D" : "C";
        return `${may(at)};Shop ${at};${mark};${plain(Math.abs(c))};${balance}`;
      }),
    ]);
    expect(table.facts).not.toHaveProperty("direction");
  });

  it("ENG-09@engine FR 12: a type column that is not read for the direction is not named by it", () => {
    const table = (head: string, line: (type: string, cents: number) => string) =>
      tableOf([
        "Opening balance;;;;1000.00",
        head,
        ...ledger(
          (at, c, balance) => `${may(at)};Shop ${at};${line(at % 2 ? "Refund" : "Purchase", c)};${balance}`,
        ),
      ]);
    // The words beside the amounts tell the side.
    const beside = table(
      "Date;Description;Type;Amount;Balance",
      (type, c) => `${type};${plain(Math.abs(c))} ${c < 0 ? "DR" : "CR"}`,
    );
    expect(beside.columns[2]!.role).toBe("direction");
    expect(beside.facts!.direction!.columns).toEqual([3]);
    // The letters of a column no role names tell it.
    const letters = table(
      "Date;Description;Type;Amount;D/C;Balance",
      (type, c) => `${type};${plain(Math.abs(c))};${c < 0 ? "D" : "C"}`,
    );
    expect(letters.columns[2]!.role).toBe("direction");
    expect(letters.facts!.amount!.columns).toEqual([3]);
    expect(letters.facts).not.toHaveProperty("direction");
  });

  it("ENG-09@engine FR 12: a type column is not named where the person took the marks of another one", () => {
    // An account in the red: the balances are printed as sizes, against the letters of «D/C».
    const lines = (type: (cents: number, at: number) => string) => {
      let owed = 500000;
      return [
        "Date;Description;Type;Amount;D/C;Balance",
        ...AMOUNTS.map((c, at) => {
          const cells = [type(c, at), plain(Math.abs(c)), c < 0 ? "D" : "C", plain((owed -= c))];
          return `${may(at)};Shop ${at};${cells.join(";")}`;
        }),
      ];
    };
    const answers: EngineAnswers = {
      tables: { "1": { direction: [{ field: "table", value: "as-marked" }] } },
    };
    // The words say the opposite of the letters taken: naming their column would turn every sign of the next file.
    const letters = tableOf(
      lines((c, at) => (at === 3 ? "Neutral" : c < 0 ? "Credit" : "Debit")),
      answers,
    );
    expect(letters.columns[2]!.role).toBe("direction");
    expect(letters.facts!.amount!.columns).toEqual([3]);
    expect(letters.facts).not.toHaveProperty("direction");
    // The words of the type column itself, taken by the same answer, are named, a neutral row among them too.
    for (const neutral of [-1, 3]) {
      const own = tableOf(
        lines((c, at) => (at === neutral ? "Neutral" : c < 0 ? "Debit" : "Credit")),
        answers,
      );
      expect(own.facts!.direction).toEqual({
        value: { rule: "as-marked" },
        basis: "person",
        columns: [3, 2],
      });
    }
  });

  it("ENG-09@engine FR 12: a row that moves money must be marked, a zero need not", () => {
    const unmarked = (unmarkedCents: (cents: number) => boolean, amounts = AMOUNTS) =>
      tableOf([
        "Opening balance;;;;1000.00",
        "Date;Description;Type;Amount;Balance",
        ...ledger((at, c, balance) => {
          const type = unmarkedCents(c) ? "" : c < 0 ? "Debit" : "Credit";
          return `${may(at)};Shop ${at};${type};${plain(Math.abs(c))};${balance}`;
        }, amounts),
      ]).facts!;
    const zero = unmarked((c) => c === 0, [...AMOUNTS.slice(0, 4), 0, ...AMOUNTS.slice(4)]);
    expect(zero.direction!.columns).toEqual([3, 2]);
    const credits = unmarked((c) => c > 0);
    expect(credits.amount!.columns).toEqual([3]);
    expect(credits).not.toHaveProperty("direction");
  });

  it("ENG-09@engine FR 2: two notations in one column tell none", () => {
    const table = tableOf(
      statement((cents, at) => (cents < 0 && at === 0 ? `(${plain(-cents)})` : plain(cents))),
    );
    expect(table.columns[2]!.look!.signNotation).toBeNull();
    expect(table.columns[2]!.look!.decimalMark).toBe(".");
  });

  it("ENG-09@engine FR 2: a month with no signed cell tells no notation, never «unsigned»", () => {
    const table = tableOf([
      "Opening balance;;;1000.00",
      HEADER,
      ...ledger(
        (at, cents, balance) => `${may(at)};Shop ${at};${plain(cents)};${balance}`,
        AMOUNTS.map(Math.abs),
      ),
    ]);
    expect(table.columns[2]!.look).toEqual({ ...NOTHING, type: "number", decimalMark: "." });
  });

  it("ENG-09@engine FR 12: debit and credit columns are one fact, the outgoing one first", () => {
    const table = tableOf([
      "Opening balance;;;;1000.00",
      "Date;Description;Credit;Debit;Balance",
      ...ledger((at, cents, balance) => {
        const sides = cents > 0 ? [plain(cents), ""] : ["", plain(-cents)];
        return `${may(at)};Shop ${at};${sides.join(";")};${balance}`;
      }),
    ]);
    expect(table.facts!.amount).toEqual({ value: "debit-credit", basis: "proof", columns: [3, 2] });
    expect(table.facts!.balance).toEqual({ value: "printed", basis: "proof", columns: [4] });
    expect(looks(table)[3]!.signNotation).toBeNull();
  });

  it("ENG-09@engine FR 12: two date columns equal in all rows are undistinguished, never a proof", () => {
    const table = tableOf([
      "Opening balance;;;;1000.00",
      "Date;Posting date;Description;Amount;Balance",
      ...ledger((at, cents, balance) => `${may(at)};${may(at)};Shop ${at};${plain(cents)};${balance}`),
    ]);
    expect(table.facts!.primaryDate).toEqual({ undistinguished: true });
    expect(table.facts!.dateOrder).toEqual({ value: "dmy", basis: "proof", columns: [0, 1] });
  });

  it("ENG-09@engine FR 12: two different date columns give no primary date until a person picks one", () => {
    const lines = [
      "Opening balance;;;;1000.00",
      "Date;Posting date;Description;Amount;Balance",
      ...ledger((at, cents, balance) => `${may(at)};${may(at + 1)};Shop ${at};${plain(cents)};${balance}`),
    ];
    const open = tableOf(lines);
    expect(open.facts).not.toHaveProperty("primaryDate");
    const answered = tableOf(lines, { tables: { "2": { primaryDate: 1 } } });
    expect(answered.facts!.primaryDate).toEqual({ value: null, basis: "person", columns: [1] });
  });

  it("ENG-09@engine FR 12: a column that is open or only likely gives no fact", () => {
    // Two columns of sums and nothing to check either against: the amount is asked.
    const lines = [
      "Date;Description;Total;Sum",
      ...ledger((at, c) => `${may(at)};Shop ${at};${plain(c)};1.${at}0`),
    ];
    const table = tableOf(lines);
    expect(table.columns.map((column) => column.basis)).toContain("open");
    expect(table.facts).not.toHaveProperty("amount");
    expect(table.facts).not.toHaveProperty("balance");
    expect(table.facts).not.toHaveProperty("direction");
    expect(table.columns[2]!.look).toEqual(NOTHING);
    const answered = tableOf(lines, { tables: { "1": { roles: { amount: 2, balance: null } } } });
    expect(answered.facts!.amount).toEqual({ value: "single", basis: "person", columns: [2] });
    expect(answered.facts!.balance).toEqual({ value: "none", basis: "person", columns: [] });
  });

  it("ENG-09@engine FR 12: a single column of sums that nothing checks is asked, so nothing is told of it", () => {
    const table = tableOf([
      "Date;Description;Amount",
      ...ledger((at, c) => `${may(at)};Shop ${at};${plain(c)}`),
    ]);
    expect(table.columns[2]).toMatchObject({ role: null, basis: "open", look: NOTHING });
    expect(Object.keys(table.facts!)).toEqual(["dateOrder"]);
  });

  it("ENG-09@engine FR 12: printed ends prove the columns only when they add up", () => {
    const rows = ledger((at, cents) => `${may(at)};Shop ${at};${plain(cents)}`);
    const printed = (closing: string) =>
      tableOf([
        "Opening balance;;1000.00",
        "Date;Description;Amount",
        ...rows,
        `Closing balance;;${closing}`,
      ]);
    const closing = plain(100000 + AMOUNTS.reduce((sum, cents) => sum + cents, 0));
    expect(printed(closing).facts!.amount).toEqual({ value: "single", basis: "proof", columns: [2] });
    expect(printed(closing).facts!.balance).toEqual({ value: "none", basis: "proof", columns: [] });
    const off = printed("1.00");
    expect(off.facts).not.toHaveProperty("amount");
    expect(off.facts).not.toHaveProperty("balance");
    expect(off.facts).not.toHaveProperty("direction");
  });

  it("ENG-09@engine FR 12: a fee beside the amounts is told as separate when the balances prove it", () => {
    let balance = 100000;
    const rows = AMOUNTS.map((cents, at) => {
      const fee = 100 + at * 10;
      balance += cents - fee;
      return `${may(at)};Shop ${at};${plain(cents)};${plain(fee)};${plain(balance)}`;
    });
    const table = tableOf(["Opening balance;;;;1000.00", "Date;Description;Amount;Fee;Balance", ...rows]);
    expect(table.facts!.fee).toEqual({ value: "separate", basis: "proof", columns: [3] });
    expect(table.facts!.amount).toEqual({ value: "single", basis: "proof", columns: [2] });
    expect(table.columns[3]!.look!.signNotation).toBeNull();
  });

  it("ENG-09@engine FR 2: an empty column has no look", () => {
    const table = tableOf([
      "Opening balance;;;;1000.00",
      "Date;Description;Note;Amount;Balance",
      ...ledger((at, cents, balance) => `${may(at)};Shop ${at};;${plain(cents)};${balance}`),
    ]);
    expect(table.columns[2]!.look).toEqual(NOTHING);
  });

  it("ENG-09@engine FR 2: a file without a header line tells the same by position", () => {
    const table = tableOf(ledger((at, cents, balance) => `${may(at)};Shop ${at};${plain(cents)};${balance}`));
    expect(table.columns.map((column) => column.header)).toEqual([null, null, null, null]);
    expect(looks(table).map((look) => look.type)).toEqual(["date", "text", "number", "number"]);
    expect(table.facts!.amount).toEqual({ value: "single", basis: "proof", columns: [2] });
  });

  it("ENG-09@engine FR 2: dates and numbers a book keeps as values have no written order, mark or sign", () => {
    const sheet = [
      row(1, text("A1", "Date"), text("B1", "Description"), text("C1", "Amount"), text("D1", "Balance")),
      ...ledger((at, cents, balance) =>
        row(
          at + 2,
          num(`A${at + 2}`, String(46155 + at), 1),
          text(`B${at + 2}`, `Shop ${at}`),
          num(`C${at + 2}`, plain(cents)),
          num(`D${at + 2}`, balance),
        ),
      ),
    ].join("");
    const table = readBytes(oneSheet(sheet, { formats: [14] })).tables[0]!;
    expect(looks(table)).toEqual([
      { ...NOTHING, type: "date" },
      { ...NOTHING, type: "text" },
      { ...NOTHING, type: "number" },
      { ...NOTHING, type: "number" },
    ]);
    expect(table.facts).not.toHaveProperty("dateOrder");
    expect(table.facts).not.toHaveProperty("number");
    expect(table.facts!.amount).toEqual({ value: "single", basis: "proof", columns: [2] });
  });

  it("ENG-09@engine FR 12: the facts are plain data that crosses a worker and holds no word of the file", () => {
    const reading = read(statement());
    expect(structuredClone(reading)).toEqual(reading);
    expect(JSON.parse(JSON.stringify(reading))).toEqual(reading);
    const { facts } = reading.tables[0]!;
    expect(JSON.stringify([facts, looks(reading.tables[0]!)])).not.toMatch(/Shop|1000|2026/);
  });

  it("ENG-09@engine FR 2: telling the facts adds keys and changes no other part of the output", () => {
    const reading = read(statement());
    const [table] = reading.tables;
    const keys = ["chronological", "columns", "facts", "firstRecord", "operations", "roles"];
    expect(Object.keys(table!).sort()).toEqual(keys);
    for (const column of table!.columns) {
      expect(Object.keys(column).sort()).toEqual(["basis", "because", "column", "header", "look", "role"]);
    }
    expect(table!.columns).toMatchObject([
      { column: 0, header: "Date", role: "date" },
      { column: 1, header: "Description", role: "description" },
      { column: 2, header: "Amount", role: "amount" },
      { column: 3, header: "Balance", role: "balance" },
    ]);
    expect(table!.roles).toEqual({ amount: 2, balance: 3, date: 0 });
    expect(reading.status.status).toBe("verified");
    expect(reading.open).toEqual([]);
    expect(reading).not.toHaveProperty("facts");
    expect(JSON.stringify(reading)).not.toMatch(/dateColumns|numberColumns|chosenBy/);
  });
});
