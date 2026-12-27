// The work of one call on large files, counted and never timed, and what a spent bound of it says (ENG-06 FR 3).
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, input, money, statement } from "./fixtures.test-helper.ts";
import { readTable } from "./roles.ts";
import { MAX_SHARED_WALKED_ROWS, newWork, searchTable, type SearchInput } from "./search.ts";
import { readingsToShow } from "./variants.ts";

const amounts = (rows: number) => Array.from({ length: rows }, (_, i) => -100 - ((i * 37) % 9001));

/** «date; text; amount; balance» and columns filled in every other row. */
const halfEmpty = (rows: number) =>
  statement(amounts(rows), (i) => Math.floor(i / 20)).map((row, i) => [
    ...row,
    ...Array.from({ length: 6 }, (_, k) => (i % 2 === k % 2 ? money(1 + ((i * (k + 3)) % 997)) : "")),
  ]);

/** Dates that read both ways, and balance columns that all hold. */
const balances = (rows: number, columns: number) => [
  ["Date", "Payee", "Amount", ...Array.from({ length: columns }, (_, k) => `Balance ${k + 1}`)],
  ...statement(amounts(rows)).map(([, payee, amount, balance], i) => {
    const k = Math.floor((i * 144) / rows);
    const two = (value: number) => String(value).padStart(2, "0");
    return [
      `${two(1 + Math.floor(k / 12))}.${two(1 + (k % 12))}.2026`,
      payee!,
      amount!,
      ...Array.from({ length: columns }, (_, c) =>
        money(Math.round(Number(balance!.replace(",", ".")) * 100) + c * 100_000),
      ),
    ];
  }),
];

const withStates = (rows: number) => {
  let balance = 100_000;
  return [
    ["Date", "Payee", "Amount", "Status", "Balance"],
    ...Array.from({ length: rows }, (_, i) => {
      const state = i % 50 === 7 ? "Pending" : i % 50 === 13 ? "Declined" : "Booked";
      const cents = AMOUNTS[i % AMOUNTS.length]!;
      if (state === "Booked") balance += cents;
      return [day(Math.floor(i / 20)), "Shop", money(cents), state, money(balance)];
    }),
  ];
};

/** What one call spends: rows read through the ledger and rows walked by the search of the columns. */
function spent(cells: string[][], run: typeof searchTable | typeof readingsToShow = searchTable) {
  const unbounded = { rows: Number.MAX_SAFE_INTEGER, walked: Number.MAX_SAFE_INTEGER };
  const work = newWork(unbounded);
  if (run === readingsToShow) readingsToShow(input(cells), undefined, work);
  else searchTable(input(cells), work);
  return { rows: unbounded.rows - work.rows, walked: unbounded.walked - work.walked };
}

describe("work of one call", () => {
  it.each([
    ["half-empty columns", halfEmpty, searchTable],
    ["rows of states", withStates, searchTable],
    ["ambiguous dates and several balances", (rows: number) => balances(rows, 8), readingsToShow],
  ] as const)(
    "ENG-06@engine FR 3: %s, about linear in rows",
    (_, file, run) => {
      const [small, large] = [spent(file(500), run), spent(file(2000), run)];
      expect(large.rows).toBeLessThan(small.rows * 4.2);
      expect(large.walked).toBeLessThan(small.walked * 4.4);
      expect(large.walked).toBeLessThanOrEqual(MAX_SHARED_WALKED_ROWS);
    },
    60_000,
  );

  it("ENG-06@engine FR 3: currency columns, the cells read grow with the columns, not with their square", () => {
    const reads = (columns: number) => {
      let count = 0;
      const cells = statement(amounts(200)).map(
        (row) =>
          new Proxy([...row, ...Array.from({ length: columns }, () => "EUR")], {
            get(own, key) {
              if (typeof key === "string" && /^\d+$/.test(key)) count++;
              return Reflect.get(own, key) as unknown;
            },
          }),
      );
      const { table } = input(cells);
      count = 0;
      readTable(cells, table, new Set(), undefined);
      return count;
    };
    expect(reads(240)).toBeLessThan(reads(60) * 4.4);
  });
});

describe("a spent bound of work", () => {
  const cells = statement(AMOUNTS);

  it.each([
    ["rows read", { rows: 0 }],
    ["rows walked", { walked: 1 }],
  ])("ENG-06@engine edge case 11: the bound of %s spent leaves the amount open", (_, bound) => {
    const result = searchTable(input(cells), newWork(bound));
    expect(result.exhausted).toBe(true);
    expect(result.amount).toBeNull();
    expect(result.reading).toBeNull();
    expect(result.open.map((field) => field.field)).toContain("amount");
  });

  it("ENG-06@engine edge case 11: a set left unread proves none of the others", () => {
    // Four balance columns are four sets: the rows allow two.
    const result = searchTable(input(balances(300, 4)), newWork({ rows: 2 * 300 }));
    expect(result.exhausted).toBe(true);
    expect(result.reading).toBeNull();
  });

  it("ENG-06@engine edge case 11: a variant not tried is counted as not shown, none is chosen", () => {
    const file = input(balances(300, 4));
    const full = readingsToShow(file);
    const cut = readingsToShow(file, undefined, newWork({ rows: 6 * 300 }));
    expect(full.kind).not.toBe("settled");
    expect(cut.kind).toBe("fields");
    if (cut.kind === "refused" || full.kind === "refused") throw new Error("refused");
    expect(cut.result.open).toEqual(full.result.open);
    expect(cut.kind === "fields" && cut.fields.some((field) => field.unshown > 0)).toBe(true);
  });

  it("ENG-06@engine edge case 11: a person's columns are read whatever the bound", () => {
    const answers: SearchInput["answers"] = {
      table: input(cells).table.firstRecord,
      roles: { amount: 2, balance: 3 },
    };
    const result = searchTable(input(cells, { answers }), newWork({ rows: 0, walked: 1 }));
    expect(result.reading!.operations).toHaveLength(AMOUNTS.length);
  });

  it("ENG-06@engine edge case 11: beside a person's columns an answer the chain refutes stays refused", () => {
    let balance = 100_000;
    // The balance proves that the rows of the unknown state «Zzz» moved the account.
    const moved = [
      ["Date", "Payee", "Amount", "Status", "Balance"],
      ...AMOUNTS.map((cents, i) => {
        balance += cents;
        return [day(i), "Shop", money(cents), i % 4 === 1 ? "Zzz" : "Booked", money(balance)];
      }),
    ];
    const answers: SearchInput["answers"] = {
      table: input(moved).table.firstRecord,
      roles: { amount: 2, balance: 4 },
      states: [{ value: "Zzz", meaning: "void" }],
    };
    for (const work of [newWork(), newWork({ walked: 1 })]) {
      expect(() => searchTable(input(moved, { answers }), work)).toThrow("does not belong");
    }
  });

  it("ENG-06@engine edge case 11: beside a person's columns a refuted fee and a record not asked about stay refused", () => {
    let balance = 100_000;
    // The balance proves that the fee is beside the amount, and no row is asked about.
    const charged = [
      ["Date", "Payee", "Amount", "Fee", "Balance"],
      ...AMOUNTS.map((cents, i) => {
        const fee = i % 3 === 0 ? 50 + i : 0;
        balance += cents - fee;
        return [day(i), "Shop", money(cents), fee ? money(fee) : "", money(balance)];
      }),
    ];
    const roles = { amount: 2, balance: 4 };
    const run = (
      more: Partial<NonNullable<SearchInput["answers"]>>,
      bound: Parameters<typeof newWork>[0],
    ) => {
      const answers = { table: input(charged).table.firstRecord, roles, ...more };
      return searchTable(input(charged, { answers }), newWork(bound));
    };
    for (const bound of [{}, { walked: 1 }]) {
      expect(() => run({ feeIncluded: true }, bound)).toThrow("does not belong");
      expect(() => run({ recordClasses: [{ record: 1, value: "balance" }] }, bound)).toThrow(
        "does not belong",
      );
      expect(run({ feeIncluded: false }, bound).reading!.operations).toHaveLength(AMOUNTS.length);
    }
  });
});

describe("what a bound does not reach", () => {
  it.each([
    ["a statement", statement(AMOUNTS)],
    ["half-empty columns", halfEmpty(60)],
    ["rows of states", withStates(60)],
    ["several balances", balances(60, 3)],
  ])("ENG-06@engine FR 3: %s reads as without bounds, its rows held or read again", (_, cells) => {
    const work = () => newWork({ rows: Infinity, walked: Infinity, kept: Infinity });
    const file = input(cells);
    expect(searchTable(file)).toEqual(searchTable(file, work()));
    expect(searchTable(file, newWork({ kept: 0 }))).toEqual(searchTable(file, work()));
    expect(readingsToShow(file, undefined, newWork({ kept: 0 }))).toEqual(
      readingsToShow(file, undefined, work()),
    );
  });
});
