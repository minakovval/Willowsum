// Security review of #2588: a true set is never dropped without a sign of it. Synthetic data only.
import { describe, expect, it } from "vitest";

import { findTables } from "../table/find.ts";
import { enumerate, strangeBalances, uncheckedMoney } from "./enumerate.ts";
import { day, lines, money, statement } from "./fixtures.test-helper.ts";
import { readTable } from "./roles.ts";

const tableOf = (cells: readonly (readonly string[])[]) =>
  readTable(cells, findTables(cells)[0]!, new Set(), undefined);
const some = (row: number, k: number) => 1000 + ((row * 7919 * k + row * row * 31) % 90_007);

/** The rows with «amount; balance» of another money at their end; its chain holds too. */
function withEuro(rows: readonly (readonly string[])[]): string[][] {
  let balance = 500_000;
  return rows.map((row, i) => {
    const amount = (i % 4 ? -1 : 1) * some(i, 3);
    balance += amount;
    return [...row, money(amount), money(balance)];
  });
}

describe("a true set is not dropped in silence", () => {
  it("ENG-06@engine FR 3: three debits that grow by one are no row numbers", () => {
    let balance = 1_000_000;
    const rows = Array.from({ length: 14 }, (_, i) => {
      const debit = [4, 7, 10].indexOf(i);
      const amount = debit >= 0 ? -(1000 + 100 * debit) : some(i, 1);
      balance += amount;
      return [
        day(i),
        "Shop",
        debit >= 0 ? money(-amount) : "",
        debit >= 0 ? "" : money(amount),
        money(balance),
      ];
    });
    expect(enumerate(tableOf(withEuro(rows))).survivors).toContainEqual({
      amount: { out: 2, in: 3 },
      balance: 4,
    });
    expect(enumerate(tableOf(rows)).broken).toBeNull();
  });

  it("ENG-06@engine FR 3: a balance printed every 13 rows: a credit beside a debit keeps the pair", () => {
    let balance = 90_000_000;
    const rows = Array.from({ length: 53 }, (_, i) => {
      const debit = some(i, 1);
      const credit = i === 20 ? 77_700 : 0;
      balance += credit - debit;
      return [day(i), "Shop", money(debit), credit ? money(credit) : "", i % 13 === 0 ? money(balance) : ""];
    });
    expect(enumerate(tableOf(withEuro(rows))).survivors).toContainEqual({
      amount: { out: 2, in: 3 },
      balance: 4,
    });
  });

  it("ENG-06@engine FR 3: an amount equal to an excluded quantity stays a variant", () => {
    const rows = Array.from({ length: 10 }, (_, i) => [
      day(i),
      "Club",
      "5",
      "5",
      i % 2 ? money(9000 - i) : "",
    ]);
    const seen = enumerate(tableOf([...lines("Date; Text; Units; Amount; Stand"), ...rows]));
    expect(seen.amounts).toContain(3);
  });

  it.each([" Ft", " kr", " Kč", "Ft"])(
    "ENG-06@engine FR 3: whole amounts with «%s» are told as money that is not read",
    (unit) => {
      let balance = 400_000;
      const rows = Array.from({ length: 14 }, (_, i) => {
        const amount = (i % 3 ? -1 : 1) * some(i, 1);
        balance += amount;
        return [day(i), "Shop", `${amount}${unit}`, `${balance}${unit}`];
      });
      expect(uncheckedMoney(tableOf(withEuro(rows)), { amount: 4, balance: 5 })).toEqual([2, 3]);
    },
  );

  it.each([1, 6, 12, 16])("ENG-06@engine FR 3: another money printed every %i rows is strange", (every) => {
    const amounts = Array.from({ length: 48 }, (_, i) => (i % 3 ? -1 : 1) * some(i, 1));
    let other = 500_000;
    const rows = statement(amounts).map((row, i) => {
      other += (i % 2 ? -1 : 1) * (some(i, 11) % 5000);
      return [...row, (i + 1) % every === 0 ? money(other) : ""];
    });
    const table = tableOf([...lines("Date; Text; Amount; Balance; Balance EUR"), ...rows]);
    expect(strangeBalances(table, { amount: 2, balance: 3 })).toEqual([4]);
  });
});

it("ENG-06@engine FR 3: links of 13 rows in many columns cost a bounded number of sums", () => {
  const big = (row: number, k: number) =>
    100_000_000 + ((row * 7919 * (k + 3) + row * row * 31 * (k + 1)) % 99_999_989);
  const rows = Array.from({ length: 960 }, (_, i) => [
    day(i % 900),
    "Shop",
    ...Array.from({ length: 8 }, (_, k) => money(big(i, k))),
    ...Array.from({ length: 8 }, (_, k) => (i % 13 === 0 ? money(1000 + k * 7 + ((i * (k + 1)) % 977)) : "")),
  ]);
  const start = performance.now();
  expect(enumerate(tableOf(rows)).exhausted).toBe(true);
  // About 5 s without the bound of sums, 0.5 s with it.
  expect(performance.now() - start).toBeLessThan(2_500);
});

describe("guards of the candidate sets", () => {
  const AMOUNTS = [-1250, -300, 50000, -4210, -99, -15000, 2500, -760, -3300, -45];
  const beside = (header: string, cell: (row: number) => string) =>
    tableOf([
      ...lines(`Date; Text; Amount; Balance; ${header}`),
      ...statement(AMOUNTS).map((row, i) => [...row, cell(i)]),
    ]);
  const own = { amount: 2, balance: 3 };

  it("ENG-06@engine FR 3: a balance with one read cell and unread ones is not ruled out", () => {
    const rows = statement(AMOUNTS).map((row, i) => [...row.slice(0, 3), i === 4 ? row[3]! : "?"]);
    const table = tableOf([...lines("Date; Text; Amount; Balance"), ...rows]);
    const figure = table.figures.get(2)!;
    const unread = { ...figure, column: 3, sameAs: 3, unread: rows.map((_, i) => i !== 4) };
    const values = figure.values.map((value, i) => (i === 4 ? value : null));
    const figures = new Map([...table.figures, [3, { ...unread, values }] as const]);
    expect(enumerate({ ...table, figures }).survivors).toContainEqual(own);
  });

  it("ENG-06@engine edge case 11: the spent bound of sets is told, and no break is", () => {
    const rows = Array.from({ length: 12 }, (_, i) => [
      day(i),
      "Shop",
      ...Array.from({ length: 60 }, (_, k) => (i % 9 === k % 9 ? "?" : money(1 + ((i * k * 37) % 9973)))),
    ]);
    rows.unshift(["Date", "Text", ...Array.from({ length: 60 }, () => "Balance")]);
    const seen = enumerate(tableOf(rows));
    expect(seen).toMatchObject({ exhausted: true, broken: null });
  });

  it.each([
    ["without a date", ["", "Shop", "7,77"]],
    ["of a balance", [day(5), "Opening balance", "7,77"]],
  ])("ENG-06@engine FR 3: a row %s may move nothing", (_, row) => {
    const rows = statement(AMOUNTS);
    rows.splice(5, 0, [...row, rows[4]![3]!]);
    expect(enumerate(tableOf(rows)).survivors).toContainEqual(own);
  });

  it("ENG-06@engine FR 3: four places after the point are kept", () => {
    let balance = 1_000_000;
    const rows = [-1255, -3015, 50005, -4215, -9005, 2505, -7605].map((amount, i) => {
      balance += amount;
      return [day(i), "Shop", (amount / 10_000).toFixed(4), (balance / 10_000).toFixed(4)];
    });
    expect(enumerate(tableOf(rows)).survivors).toContainEqual(own);
    // Four ten-thousandths are missing in one balance.
    rows[4]![3] = ((Number(rows[4]![3]) * 10_000 + 4) / 10_000).toFixed(4);
    expect(enumerate(tableOf(rows)).survivors).toEqual([]);
  });

  it("ENG-06@engine FR 3: a fee after an unread oldest balance is told", () => {
    const rows = statement(AMOUNTS).map((row, i) => [
      ...row.slice(0, 3),
      i === 0 ? "?" : row[3]!,
      i === 1 ? "0,95" : "0,00",
    ]);
    const table = tableOf([...lines("Date; Text; Amount; Balance; Fee"), ...rows]);
    expect(uncheckedMoney(table, own)).toEqual([4]);
  });

  it("ENG-06@engine FR 3: a newest-first balance of the same money is not strange", () => {
    let held = 100_000;
    const rows = AMOUNTS.map((amount, i) => {
      held += amount;
      return [day(i), "Shop", money(amount), money(held), money(held - 20_000)];
    }).reverse();
    const table = tableOf([...lines("Date; Text; Amount; Balance; Available balance"), ...rows]);
    expect(strangeBalances(table, own)).toEqual([]);
  });

  it("ENG-06@engine FR 3: an unread balance text stays strange beside a figure one", () => {
    const rows = statement(AMOUNTS).map((row, i) => [...row, "1 a 2", money(i * i + 5)]);
    const table = tableOf([...lines("Date; Text; Amount; Balance; Balance USD; Balance EUR"), ...rows]);
    expect(strangeBalances(table, own)).toEqual([4, 5]);
  });

  it("ENG-06@engine FR 3: a fee of the newest row is told", () => {
    const last = AMOUNTS.length - 1;
    expect(
      uncheckedMoney(
        beside("Fee", (i) => (i === last ? "0,95" : "0,00")),
        own,
      ),
    ).toEqual([4]);
  });

  it("ENG-06@engine FR 3: an unread cell of the oldest row is told beside fees of checked rows", () => {
    expect(
      uncheckedMoney(
        beside("Fee", (i) => (i === 0 ? "?" : `0,${10 + i}`)),
        own,
      ),
    ).toEqual([4]);
  });

  it("ENG-06@engine FR 4: numbers with an unread cell are not excluded as row numbers", () => {
    const table = beside("Other", (i) => (i === 5 ? "?" : String(i + 1)));
    expect(table.figures.get(4)!.excluded).toBeNull();
  });
});
