// Security review of #2911: a pair of rows shows no sum, row or number that the file does not prove. Synthetic data.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";

const CENTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800, -1200, 4400, -90, -610, -35, -1845];
const money = (cents: number) => (cents / 100).toFixed(2);
const shop = (i: number) => `Shop ${String.fromCharCode(65 + i)}`;

interface Made {
  readonly cents?: readonly number[];
  /** The operation whose printed balance goes off by 7.00, and every later one with it. */
  readonly broken?: number;
  /** The operation of the same second as the one before it. */
  readonly twin?: number;
  /** The two of one second are listed the other way round. */
  readonly swapped?: boolean;
  readonly newest?: boolean;
  /** The balance is printed before its operation. */
  readonly earlier?: boolean;
  readonly sameDay?: boolean;
  /** The operation printed without a readable amount. */
  readonly unread?: number;
  readonly text?: (i: number) => string;
}

function rowsOf(made: Made): string[] {
  let balance = 100000;
  let day = 0;
  const rows = (made.cents ?? CENTS).map((amount, i) => {
    const was = balance;
    balance += amount + (made.broken === i ? 700 : 0);
    if (made.twin !== i) day++;
    const date = `${made.sameDay ? 25 : 10 + day}.05.2026 10:${10 + day}:07`;
    const sum = made.unread === i ? "??" : money(amount);
    return [date, (made.text ?? shop)(i), sum, money(made.earlier ? was : balance)].join(";");
  });
  const at = made.twin!;
  if (made.swapped) [rows[at - 1], rows[at]] = [rows[at]!, rows[at - 1]!];
  return made.newest ? rows.reverse() : rows;
}

const CHOSEN = [
  ["with the balance column chosen", 3],
  ["without a balance column", null],
] as const;

function read(made: Made, balance: number | null) {
  const text = ["Date and time;Description;Amount;Balance", ...rowsOf(made)].join("\n");
  return readEngineFile(
    new TextEncoder().encode(text),
    { uploadedOn: "2026-07-01", account: { id: "acc-1", currency: null, holds: "money" } },
    {
      tables: {
        "1": { roles: { amount: 2, balance }, direction: [{ field: "table", value: "as-marked" }] },
      },
    },
    zlibUnzip,
  );
}

function pairsOf(made: Made, balance: number | null) {
  const [group] = read(made, balance).status.groups;
  expect(group!.status).toBe("mismatch");
  const { count, pairs } = group!.breaks!;
  return [
    count,
    ...pairs.map((p) => [p.before.date, p.after.date, p.expected, p.after.balance, p.difference]),
  ];
}

const AFTER_H = [1, ["2026-05-17", "2026-05-18", "1062", "1069", "7"]];

describe.each(CHOSEN)("IMP-17@engine: the pairs of a file %s", (_, balance) => {
  it("IMP-17@engine AC3, AC5: one break is told as its two rows, whichever way the file runs", () => {
    expect(pairsOf({ broken: 7 }, balance)).toEqual(AFTER_H);
    expect(pairsOf({ broken: 7, newest: true }, balance)).toEqual(AFTER_H);
  });

  it("IMP-17@engine AC6: two operations of one second listed the other way round are no break", () => {
    const only = [1, ["2026-05-18", "2026-05-19", "1094", "1101", "7"]];
    expect(pairsOf({ broken: 9, twin: 4, swapped: true }, balance)).toEqual(only);
    expect(pairsOf({ broken: 9, twin: 4, swapped: true, newest: true }, balance)).toEqual(only);
  });

  it("IMP-17@engine AC6: a break among operations of one second shows no pair, their order is not known", () => {
    expect(pairsOf({ broken: 4, twin: 4 }, balance)).toEqual([0]);
    expect(pairsOf({ broken: 4, twin: 4, swapped: true }, balance)).toEqual([0]);
    // One of the two is unread, so the other one may stand on either side of it.
    expect(pairsOf({ unread: 4, twin: 4, swapped: true, broken: 9 }, balance)).toEqual([0]);
  });

  it("IMP-17@engine AC6: balances printed before their operations give no pair of another row", () => {
    const cents = CENTS.map((_cents, i) => (i === 3 ? -2000 : -1000));
    expect(pairsOf({ broken: 7, earlier: true, cents }, balance)).toEqual([0]);
  });

  it("IMP-17@engine, hard rule of privacy: a pair shows no account number that the list of operations hides", () => {
    // Made here, so that no number stands in the repository.
    const number = Array.from({ length: 10 }, (_digit, i) => (i * 7 + 3) % 10).join("");
    const reading = read({ broken: 7, text: (i) => `Payment ${number} ${shop(i)}` }, balance);
    const [pair] = reading.status.groups[0]!.breaks!.pairs;
    expect(pair!.after.text).toContain(`…${number.slice(-4)} Shop H`);
    expect(JSON.stringify(reading)).not.toContain(number);
  });
});

it("IMP-17@engine AC6: where the dates do not tell the order of the rows, no pair is shown", () => {
  expect(pairsOf({ broken: 7 }, null)[0]).toBe(1);
  expect(pairsOf({ broken: 7, sameDay: true }, null)).toEqual([0]);
});

it("ENG-06@engine FR 9: a sum calculated at a rate makes no pair", () => {
  let balance = 100000;
  const foreign = [5, 8];
  const rows = CENTS.map((cents, i) => {
    balance += cents;
    const away = foreign.includes(i);
    const own = money(away ? cents / 40 : cents);
    return `${10 + i}.05.2026;${shop(i)};${away ? "" : own};${own};${away ? "USD" : "UAH"};${money(balance)}`;
  });
  const header = "Date;Description;Amount in account currency;Operation amount;Operation currency;Balance";
  const breaksOf = (rated: object) =>
    readEngineFile(
      new TextEncoder().encode([header, ...rows].join("\n")),
      { uploadedOn: "2026-07-01", account: { id: "acc-1", currency: "UAH", holds: "money" } },
      {
        tables: {
          "1": {
            roles: { amount: 2, balance: 5 },
            direction: [{ field: "table", value: "as-marked" }],
            currency: { kind: "one", code: "UAH" },
            debited: [
              { record: 6, value: "15.37", ...rated },
              { record: 9, value: "-12.31", ...rated },
            ],
          },
        },
      },
      zlibUnzip,
    ).status.groups[0]!.breaks!.count;
  // The same sums typed by the person are what the person says: there the file does not follow them.
  expect([breaksOf({}), breaksOf({ rateDate: "2026-05-15" })]).toEqual([2, 0]);
});
