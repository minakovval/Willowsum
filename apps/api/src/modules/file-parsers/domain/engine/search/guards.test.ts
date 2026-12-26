// Answers that stay with their record, roles that stay in the variants, bounds and guards of a proof. Synthetic data only.
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, lines, money, openFields, search, signed, statement } from "./fixtures.test-helper.ts";
import type { TableAnswers } from "./search.ts";

const MARKS = ["DR", "CR", "DR", "Neutral", "Neutral", "CR", "DR", "DR"];
/** Two dates, an amount and a mark; the second date of the first row is blank. */
const marked = () =>
  MARKS.map((mark, i) => [day(i), i === 0 ? "" : day(i + 1), "Shop", money(1000 + i * 111), mark]);
const roles = { amount: 3, balance: null };

describe("a row answer names a record", () => {
  it("ENG-06@engine FR 3: a row answer stays with its record when the main date changes the operations", () => {
    const result = search(marked(), {
      answers: { table: 0, roles, primaryDate: 1, direction: [{ field: "row", row: 3, value: "in" }] },
    });
    const amounts = new Map(result.reading!.operations.map((o) => [o.record, o.amount?.toFixed(2) ?? null]));
    expect(amounts.get(3)).toBe("13.33");
    expect(amounts.get(4)).toBeNull();
    expect(result.directionRecords).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("ENG-06@engine FR 3: a row answer for a record that is no operation is refused", () => {
    const answers: TableAnswers = {
      table: 0,
      roles,
      primaryDate: 1,
      direction: [{ field: "row", row: 0, value: "out" }],
    };
    expect(() => search(marked(), { answers })).toThrow(expect.objectContaining({ code: "ANSWER_INVALID" }));
  });

  it("ENG-06@engine FR 3: the record of every open row is told while the main date is open", () => {
    const rows = [["Date", "Booked", "Text", "Amount", "Type"], ...marked()];
    const result = search(rows, { answers: { table: 1, roles } });
    expect(openFields(result)).toContain("primary-date");
    expect(result.reading).toBeNull();
    const open = result.direction!.rows.flatMap((row, i) =>
      row.amount === null ? [result.directionRecords[i]] : [],
    );
    expect(open).toEqual(expect.arrayContaining([4, 5]));
  });

  it("ENG-06@engine edge case 14: a row answer given with the date order is held against the new proof", () => {
    const dates = ["01/07", "02/06", "03/05", "04/04", "05/03", "06/02", "07/01"];
    const rows = statement(AMOUNTS.slice(0, 7)).map((row, i) => [`${dates[i]}/2026`, ...row.slice(1)]);
    const answer = (value: "in" | "out") =>
      search(rows, {
        answers: { table: 0, dateOrder: "dmy", direction: [{ field: "row", row: 0, value }] },
      });
    expect(signed(answer("in"))[0]).toBe("12.50");
    expect(() => answer("out")).toThrow(expect.objectContaining({ code: "DIRECTION_PROVEN" }));
  });
});

describe("a constant amount is a quantity only by its header", () => {
  it.each([[[]], [[["Date", "Text", "Debit", "Credit", "Balance"]]]])(
    "ENG-06@engine edge case 3: a debit column of one constant fee stays in the variants (%j)",
    (header) => {
      let balance = 1000;
      const rows = [10, 10, 250, 10, 310, 10, 420, 10, 77, 10].map((size, i) => {
        const fee = size === 10;
        balance += fee ? -size : size;
        return [day(i), "Club", fee ? "10" : "", fee ? "" : String(size), String(balance)];
      });
      const result = search([...header, ...rows]);
      expect(result.breaks).toBeNull();
      const variants = result.open.flatMap((open) => (open.field === "amount" ? open.variants : []));
      expect(result.amount ? [result.amount] : variants).toContainEqual({ out: 2, in: 3 });
    },
  );

  it("ENG-06@engine edge case 3: a constant amount beside a reference number stays in the variants", () => {
    const rows = Array.from({ length: 8 }, (_, i) => [day(i), "Club", "5", String(4711 + i * 7)]);
    const [field] = search(rows).open.filter((open) => open.field === "amount");
    expect(field).toMatchObject({ variants: expect.arrayContaining([2]) });
  });
});

const EUR = [-10, -20, -35, 50, -15, -25, -40, 30, -12, -18];
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ".");

/** «date; text; amount HUF; balance HUF; amount EUR; balance EUR»: both chains hold in the file. */
function twoCurrencies(notation: "plain" | "ambiguous" | "conflicting"): string[][] {
  let eur = 1000;
  let huf = 400_000;
  return EUR.map((amount, i) => {
    const own = amount * 400 + (i + 1);
    eur += amount;
    huf += own;
    const cells = notation === "plain" ? [`${own},00`, `${huf},00`] : [grouped(own), grouped(huf)];
    if (notation === "conflicting" && i === 0) cells.splice(0, 2, `${own},00`, `${huf},00`);
    if (notation === "conflicting" && i === 1) cells[0] = `${own}.00`;
    if (notation === "conflicting" && i === 2) cells[1] = `${huf}.00`;
    return [`${13 + i}.01.2026`, "Shop", ...cells, `${amount},00`, `${eur},00`];
  });
}

describe("a chain that cannot be read is not ruled out", () => {
  it.each(["plain", "ambiguous", "conflicting"] as const)(
    "ENG-06@engine FR 3: two currencies, the first one %s: the amount stays open",
    (notation) => {
      const result = search(twoCurrencies(notation));
      expect(openFields(result)).toContain("amount");
      expect(result.amount).toBeNull();
      expect(result.reading).toBeNull();
    },
  );
});

describe("bounds", () => {
  it("ENG-06@engine edge case 11: a link of many equal amounts costs bounded work", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => [
      day(i),
      "Club",
      "1,00",
      i === 0 ? "5000,00" : i === 999 ? "4001,00" : "",
    ]);
    const original = Set.prototype.add;
    let work = 0;
    Set.prototype.add = function <T>(this: Set<T>, value: T) {
      work++;
      return original.call(this, value) as Set<T>;
    };
    try {
      search(rows);
    } finally {
      Set.prototype.add = original;
    }
    // Without the bound the one link costs about a million additions.
    expect(work).toBeLessThan(100_000);
  });

  it("ENG-06@engine edge case 11: with sets left unseen no break is claimed", () => {
    const rows = statement(AMOUNTS).map((row, i) => [
      ...row,
      ...Array.from({ length: 110 }, (_, k) => money((k + 1) * 10_000_019 + i * i * (k + 7919))),
    ]);
    rows.splice(9, 1);
    const result = search([["Date", "Text", "Amount", "Balance"], ...rows]);
    expect(result.exhausted).toBe(true);
    expect(result.breaks).toBeNull();
  });
});

// Guards of the security review: they hold already and keep a proof from being loosened.
describe("guards of a proof", () => {
  it("ENG-06@engine FR 3: a record left unread keeps the amount open though the rest of the chain holds", () => {
    const rows = statement(AMOUNTS);
    rows.splice(9, 0, [rows[8]![0]!, "Shop", "hold", ""]);
    const result = search(rows);
    expect(result.amount).toBeNull();
    expect(openFields(result)).toContain("amount");
  });

  it("ENG-06@engine FR 3: two balances that read the signs in opposite ways leave the direction open", () => {
    let mirrored = 900_000;
    const rows = statement(AMOUNTS).map((row, i) => [...row, money((mirrored -= AMOUNTS[i]!))]);
    const result = search(rows);
    expect(openFields(result)).toContain("direction");
    expect(result.direction?.rows.every((row) => row.amount === null)).toBe(true);
  });

  it("ENG-06@engine edge case 11: more holding sets than may be verified spend the bound", () => {
    const rows = statement(AMOUNTS).map((row, i) => {
      const moved = AMOUNTS.slice(0, i + 1).reduce((sum, amount) => sum + amount, 0);
      return [...row, ...Array.from({ length: 25 }, (_, k) => money(200_000 + 100 * k + moved))];
    });
    const result = search(rows);
    expect(result.exhausted).toBe(true);
    expect(result.reading).toBeNull();
  });
});

describe("a row with both a debit and a credit that no link checks", () => {
  // The oldest row moves -5,00 and +900,00; the debit column alone fits every link after it.
  const debits = [1250, -310, 4210, 99, 1500, -760, 3300];
  const table = (sign: 1 | -1) => {
    let balance = 189_500;
    const rows = [
      [day(0), "Shop", money(sign * 500), "900,00", money(balance)],
      ...debits.map((debit, i) => [day(i + 1), "Shop", money(sign * debit), "", money((balance -= debit))]),
    ];
    return [["Date", "Text", "Debit", "Credit", "Balance"], ...rows];
  };

  it.each([
    ["signed debits with refunds", () => table(-1)],
    ["unsigned debits with refunds", () => table(1)],
    ["newest first", () => [table(-1)[0]!, ...table(-1).slice(1).reverse()]],
  ])("ENG-06@engine FR 3: %s: the debit alone is not proven", (_, cells) => {
    const result = search(cells());
    expect(result.amount).toBeNull();
    expect(result.reading).toBeNull();
    const variants = result.open.flatMap((open) => (open.field === "amount" ? open.variants : []));
    expect(variants).toEqual(expect.arrayContaining([2, { out: 2, in: 3 }]));
  });
});

it("ENG-06@engine FR 3: a credit of the oldest row is not lost when a credit of two fees looks like a fee", () => {
  const result = search(
    lines(
      "Date; Text; Debit; Credit; Fee; Balance",
      "13.01.2026; Shop; ; 69,67; 0,00; 5140,67",
      "14.01.2026; Shop; 92,80; ; 0,00; 5047,87",
      "15.01.2026; Shop; ; 1,00; 0,50; 5048,37",
      "16.01.2026; Shop; 2,50; ; 0,00; 5045,87",
      "17.01.2026; Shop; 1,00; ; 0,00; 5044,87",
      "18.01.2026; Shop; 50,00; ; 0,00; 4994,87",
      "19.01.2026; Shop; 3,75; ; 0,00; 4991,12",
    ),
  );
  expect(result.amount).toBeNull();
  const field = result.open.find((open) => open.field === "amount")!;
  expect(field.variants).toContainEqual({ out: 2, in: 3 });
});
