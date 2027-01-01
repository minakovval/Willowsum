// The amount column proven by the printed rate, and the columns not offered as an amount (ENG-05 FR 2, FR 4).
// Synthetic data only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { input, lines } from "./fixtures.test-helper.ts";
import { searchTable, type SearchResult, type TableAnswers } from "./search.ts";

const HEADER =
  "Date; Description; MCC; Card currency amount (UAH); Operation amount; Operation currency; Exchange rate; Commission; Balance";

interface Row {
  readonly card: string;
  readonly spent: string;
  readonly currency?: string;
  readonly rate?: string;
  readonly fee?: string;
}
const HOME = (amount: string): Row => ({ card: amount, spent: amount });
const ABROAD: readonly Row[] = [
  { card: "-412.50", spent: "-10.00", currency: "EUR", rate: "41.2500" },
  { card: "-1031.66", spent: "-25.01", currency: "EUR", rate: "41.2500" },
  { card: "-310.43", spent: "-7.50", currency: "USD", rate: "41.3900" },
];
const ROWS: readonly Row[] = [HOME("-46.75"), ...ABROAD, HOME("-120.00"), HOME("500.00")];

/** The balances are invented and add up with no column, so only the rate can tell. */
const file = (rows: readonly Row[], header = HEADER) =>
  lines(
    header,
    ...rows.map(
      (row, i) =>
        `${13 + i}.11.2026; Shop ${i}; 54${10 + i}; ${row.card}; ${row.spent}; ${row.currency ?? "UAH"}; ` +
        `${row.rate ?? "—"}; ${row.fee ?? "0.00"}; ${(100_000 + i * 7919).toFixed(2)}`,
    ),
  );
/** The same with a balance that moves by the given column. */
const chained = (rows: readonly Row[], by: (row: Row) => string) => {
  const cells = file(rows);
  let balance = new Decimal(100_000);
  rows.forEach((row, i) => {
    balance = balance.plus(by(row));
    cells[i + 1]![8] = balance.toFixed(2);
  });
  return cells;
};

const read = (cells: string[][], answers?: Omit<TableAnswers, "table">): SearchResult => {
  const own = input(cells);
  return searchTable(answers ? { ...own, answers: { table: own.table.firstRecord, ...answers } } : own);
};
const amountField = (result: SearchResult) => result.open.find((field) => field.field === "amount");
const proof = (cells: string[][]) => {
  const own = input(cells);
  const found = searchTable(own);
  return { found, asked: !!amountField(found) };
};

describe("ENG-05 the amount column proven by the printed rate", () => {
  it("ENG-05@engine AC16: the sum is proven by the rate, with no question about the column", () => {
    const result = read(file(ROWS));
    expect(amountField(result)).toBeUndefined();
    expect(result.amount).toBe(3);
    expect(result.money!.currency).toMatchObject({ value: "UAH", basis: "proof", because: "printed-rate" });
    expect(result.columns[3]).toMatchObject({ because: "printed-rate" });
  });

  it("ENG-05@engine FR 7: the proof of the column proves no direction", () => {
    const sizes = ROWS.map((row) => ({
      ...row,
      card: row.card.replace("-", ""),
      spent: row.spent.replace("-", ""),
    }));
    const result = read(file(sizes));
    expect(result.amount).toBe(3);
    expect(result.open.map((field) => field.field)).toContain("direction");
    expect(result.reading!.operations.every((own) => own.amount === null)).toBe(true);
  });

  it("ENG-05@engine AC17: a rate that divides, one way for the whole file, proves it too", () => {
    const inverse = ROWS.map((row) =>
      row.rate ? { ...row, rate: { "41.2500": "0.0242424", "41.3900": "0.0241604" }[row.rate]! } : row,
    );
    expect(read(file(inverse)).amount).toBe(3);
  });

  it("ENG-05@engine edge case 16: one row that does not agree with the rate leaves the question", () => {
    const off = ROWS.map((row, i) => (i === 2 ? { ...row, card: "-1031.99" } : row));
    expect(proof(file(off)).asked).toBe(true);
    // Also a row of one currency whose two sums differ.
    const home = ROWS.map((row, i) => (i === 4 ? { ...row, card: "-121.00" } : row));
    expect(proof(file(home)).asked).toBe(true);
    // And rows that agree only when one is multiplied and another divided.
    const both = [...ROWS, { card: "-10.00", spent: "-412.50", currency: "EUR", rate: "41.2500" }];
    expect(proof(file(both)).asked).toBe(true);
    // Another currency with no rate printed cannot be checked.
    const unrated = [...ROWS, { card: "-50.00", spent: "-50.00", currency: "EUR" }];
    expect(proof(file(unrated)).asked).toBe(true);
  });

  it("ENG-05@engine edge case 16: a dated shop with a word of a total in its name is checked like any row", () => {
    for (const name of ["Total Energies", "Total"]) {
      for (const currency of ["EUR", "UAH"]) {
        const cells = file([...ROWS, { card: "-999.00", spent: "-20.00", currency }]);
        cells.at(-1)![1] = name;
        expect(proof(cells).asked).toBe(true);
      }
    }
    // A total line without a date stays no row of a purchase.
    const cells = file([...ROWS, { card: "-1800.00", spent: "-100.00" }]);
    cells.at(-1)!.splice(0, 3, "", "Total", "");
    expect(proof(cells).asked).toBe(false);
  });

  it("ENG-05@engine edge case 17: a fee that could be the difference leaves the question", () => {
    const charged = ROWS.map((row, i) => (i === 1 ? { ...row, fee: "12.00" } : row));
    expect(proof(file(charged)).asked).toBe(true);
    // A third sum under another name may be what was debited.
    const third = file(ROWS).map((cells, i) => [...cells, i === 0 ? "Total" : `-${900 + i}.10`]);
    expect(proof(third).asked).toBe(true);
  });

  it("ENG-05@engine edge case 18: a balance chain that proves the other column is a contradiction, and it is asked", () => {
    const result = read(chained(ROWS, (row) => row.spent));
    expect(result.amount).toBeNull();
    expect(amountField(result)).toBeDefined();
    // A chain that proves the same column stands as before.
    expect(read(chained(ROWS, (row) => row.card)).amount).toBe(3);
    // The same where the chain alone would have chosen its column.
    const long = [...ROWS, ...ROWS, ...ROWS];
    const contradicted = read(chained(long, (row) => row.spent));
    expect(contradicted.amount).toBeNull();
    const field = amountField(contradicted)!;
    expect(field.field === "amount" && field.variants).toEqual(expect.arrayContaining([3, 4]));
  });

  it("ENG-05@engine edge case 19: fewer than three rows of different sums at a rate other than 1 prove nothing", () => {
    expect(proof(file([HOME("-46.75"), ...ABROAD.slice(0, 2), HOME("-120.00")])).asked).toBe(true);
    const same = [HOME("-46.75"), ABROAD[0]!, ABROAD[0]!, ABROAD[0]!];
    expect(proof(file(same)).asked).toBe(true);
    // A rate printed too coarsely to tell the sum from one with a markup.
    const coarse = [
      HOME("-46.75"),
      { card: "-9.20", spent: "-10.00", currency: "EUR", rate: "0.92" },
      { card: "-18.40", spent: "-20.00", currency: "EUR", rate: "0.92" },
      { card: "-27.60", spent: "-30.00", currency: "EUR", rate: "0.92" },
    ];
    expect(proof(file(coarse)).asked).toBe(true);
  });

  it("ENG-05@engine FR 4: a column not named as a rate, or two sums with no name of a side, prove nothing", () => {
    const rename = (from: string, to: string) => input(file(ROWS, HEADER.replace(from, to)));
    for (const own of [
      rename("Exchange rate", "Factor"),
      rename("Card currency amount (UAH); Operation amount", "Amount A; Amount B"),
      rename("Card currency amount (UAH)", "Amount in UAH"),
    ]) {
      expect(searchTable(own).amount).toBeNull();
    }
  });

  it.each([
    [
      "an equivalent at the official rate",
      "Transaction amount; Transaction currency; Exchange rate; Equivalent (UAH)",
    ],
    ["the same in Ukrainian", "Сума операції; Валюта операції; Курс НБУ; Гривневий еквівалент"],
    [
      "the sum of the purchase beside the local one",
      "Amount; Currency; Exchange rate; Amount in local currency",
    ],
  ])("ENG-05@engine FR 4: the name of the purchase alone proves no column: %s", (_, header) => {
    const cells = lines(
      `Date; Description; ${header}`,
      "13.11.2026; a; -10.00; USD; 41.2500; -412.50",
      "14.11.2026; b; -25.01; USD; 41.2500; -1031.66",
      "15.11.2026; c; -7.50; USD; 41.2500; -309.38",
      "16.11.2026; d; 200.00; USD; 41.2500; 8250.00",
    );
    const result = read(cells);
    expect(result.amount).toBeNull();
    const field = amountField(result)!;
    expect(field.field === "amount" && [...field.variants].sort()).toEqual([2, 5]);
  });

  it("ENG-05@engine edge case 20: a rate, a merchant code and a balance are not offered as the amount", () => {
    const off = ROWS.map((row, i) => (i === 2 ? { ...row, card: "-1031.99" } : row));
    const field = amountField(read(file(off)))!;
    expect(field.field === "amount" && [...field.variants].sort()).toEqual([3, 4, 7]);
  });

  it("ENG-05@engine edge case 21: where nothing else is left the columns are offered as before", () => {
    const cells = lines(
      "Date; Description; Balance; Account balance",
      "13.01.2026; a; 100.00; 7.00",
      "14.01.2026; b; 250.00; 9.00",
      "15.01.2026; c; 120.00; 4.00",
    );
    const field = amountField(read(cells))!;
    expect(field.field === "amount" && field.variants.length).toBeGreaterThan(0);
  });

  it("ENG-05@engine edge case 22: an answer that names a rate or a balance column still opens", () => {
    for (const amount of [6, 8]) {
      const result = read(file(ROWS), { roles: { amount, balance: null } });
      expect(result.amount).toBe(amount);
      expect(result.reading!.operations.length).toBeGreaterThan(0);
    }
  });
});

/** Each case breaks one guard of the proof alone (security review of #2896). */
describe("ENG-05 the guards of the proof by the rate", () => {
  const extra = (name: string, cell: (i: number) => string) =>
    file(ROWS).map((cells, i) => [...cells, i === 0 ? name : cell(i)]);
  const at = (n: number, row: Row) => ROWS.map((own, i) => (i === n ? row : own));

  it.each<[string, string[][]]>([
    ["a second rate", extra("Bank rate", (i) => `42.1${i}00`)],
    ["other money that is not read", extra("Extra", (i) => `1${i}.50 per unit`)],
    ["a row where neither sum is read", file(at(4, { card: "-1.2.3,4", spent: "-1.2.3,4" }))],
    ["a rate that is not read", file(at(4, { card: "-120.00", spent: "-120.00", rate: "1.2.3,4" }))],
    ["a rate inside one currency", file(at(4, { card: "-412.50", spent: "-10.00", rate: "41.2500" }))],
    [
      "more digits than the currency has",
      file(at(3, { card: "-310.425", spent: "-7.50", currency: "USD", rate: "41.3900" })),
    ],
    ["sums of opposite signs", file(at(1, { ...ABROAD[0]!, spent: "10.00" }))],
    ["two currencies of the purchase", extra("Merchant currency", () => "EUR")],
    [
      "two rows at a rate and one at par",
      file([...ABROAD.slice(0, 2), { card: "-7.00", spent: "-7.00", currency: "USD", rate: "1.0000" }]),
    ],
    [
      "a rate that fits both ways",
      file(
        ["10.00", "11.00", "12.00"].map((sum) => ({
          card: sum,
          spent: sum,
          currency: "EUR",
          rate: "1.0001",
        })),
      ),
    ],
  ])("ENG-05@engine FR 4: %s leaves the question", (_, cells) => {
    expect(proof(cells).asked).toBe(true);
  });

  it("ENG-05@engine FR 4: a chain on the other column with an unread balance is asked about", () => {
    const cells = chained(ROWS, (row) => row.spent);
    cells[3]![8] = "1.2.3,4";
    expect(proof(cells).asked).toBe(true);
  });

  it("ENG-05@engine FR 4: a balance that does not add up is not taken as the balance", () => {
    expect(read(file(ROWS)).balance).toBeNull();
  });

  it("ENG-05@engine FR 1: the rounding is of the minor unit of the account's currency", () => {
    const yen = [
      { card: "-1607", spent: "-10.01", currency: "EUR", rate: "160.5000" },
      { card: "-3221", spent: "-20.07", currency: "EUR", rate: "160.5000" },
      { card: "-4959", spent: "-30.90", currency: "EUR", rate: "160.5000" },
    ];
    expect(read(file(yen, HEADER.replace("UAH", "JPY"))).amount).toBe(3);
  });

  it("ENG-05@engine FR 3: another currency beside the sums or in the name proves no code", () => {
    const beside = file(ROWS);
    beside[1]![3] = "-46.75 €";
    for (const cells of [beside, file(ROWS, HEADER.replace("(UAH)", "$ (UAH)"))]) {
      expect(read(cells).money?.currency.value ?? null).toBeNull();
    }
  });
});
