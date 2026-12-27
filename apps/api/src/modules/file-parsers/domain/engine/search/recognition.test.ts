// Sound files that must not be «Не сходиться», each beside one that must. Synthetic rows only.
import { describe, expect, it } from "vitest";

import { parseDate } from "../dates/parse.ts";
import { cellShape } from "../table/shape.ts";
import { AMOUNTS, day, money, openFields, search, signed } from "./fixtures.test-helper.ts";

const AMOUNT = AMOUNTS.slice(0, 10);
const printed = AMOUNT.map((cents) => money(cents).replace(",", "."));
const balances = AMOUNT.map((_, i) => AMOUNT.slice(0, i + 1).reduce((all, cents) => all + cents, 100_000));

describe("ENG-07@engine, FR 1: the amount and its mark in one cell", () => {
  const rows = (mark: (cents: number) => string, dates = (i: number) => day(i)) => [
    ["Date", "Text", "Reference", "Amount", "Balance"],
    ...AMOUNT.map((cents, i) => [
      dates(i),
      `Shop ${i}`,
      String(880_100 + i * 37),
      `${money(Math.abs(cents))} ${mark(cents)}`,
      `${money(balances[i]!)} CR`,
    ]),
  ];
  const marked = rows((cents) => (cents < 0 ? "DB" : "CR"));

  it("ENG-07@engine, FR 1: DB and CR beside the figure give the amount and the direction", () => {
    const result = search(marked);
    expect(result.amount).toBe(3);
    expect(result.balance).toBe(4);
    expect(result.status!.status).toBe("unverified");
    expect(signed(result)).toEqual(printed);
  });

  it("ENG-07@engine, FR 4: a changed figure among such cells stays a mismatch", () => {
    const changed = marked.map((row) => [...row]);
    changed[5]![3] = "1,23 DB";
    expect(search(changed).status!.status).toBe("mismatch");
  });

  it("ENG-07@engine, FR 1: dates with a leading mark of text are read, the year asked", () => {
    const result = search(
      rows(
        (cents) => (cents < 0 ? "DB" : "CR"),
        (i) => `'${day(i).slice(0, 5).replace(".", "/")}`,
      ),
    );
    expect(openFields(result)).toContain("year");
    expect(result.amount).toBe(3);
    expect(result.status?.status).not.toBe("mismatch");
  });
});

describe("ENG-07@engine, FR 1: a mark of text before something else", () => {
  it("ENG-07@engine, FR 1: a sort code so written is no date", () => {
    expect(cellShape("'00-00-00")).toBe("text");
    expect(parseDate("'00-00-00")).toBeNull();
    expect(cellShape("'28/10/2026")).toBe("date");
  });
});

describe("ENG-07@engine, FR 2: a balance printed in one row", () => {
  const roles = { table: 1, roles: { amount: 2, balance: 3 } } as const;
  const rows = (at: number) => [
    ["Date", "Text", "Amount", "Balance"],
    ...AMOUNT.map((cents, i) => [day(i), `Shop ${i}`, money(cents), i === at ? money(balances[i]!) : ""]),
  ];

  it.each([0, 4, 9])("ENG-07@engine, FR 4: with the columns named, row %i alone breaks nothing", (at) => {
    expect(search(rows(at), { answers: roles }).status!.status).toBe("unverified");
  });

  it("ENG-07@engine, FR 4: two balances the rows between them do not give stay a mismatch", () => {
    const file = rows(2).map((row) => [...row]);
    file[8]![3] = "5,00";
    const result = search(file, { answers: roles });
    expect(result.status!.status).toBe("mismatch");
    expect(result.status!.groups[0]!.difference).not.toBeNull();
    expect(result.status!.groups[0]!.review).toContain(8);
  });
});

describe("ENG-03@engine, FR 8: a column whose name only holds a fee word", () => {
  const roles = { table: 1, roles: { amount: 2, balance: 3 } } as const;
  /** Every third row has a fee of 1,50: taken off the balance beside the amount, or only told. */
  const rows = (name: string, separate: boolean) => {
    let balance = 100_000;
    return [
      ["Date", "Text", "Amount", "Balance", name],
      ...AMOUNT.map((cents, i) => {
        const fee = i % 3 === 1 ? 150 : 0;
        balance += cents - (separate ? fee : 0);
        return [day(i), `Shop ${i}`, money(cents), money(balance), fee ? money(fee) : ""];
      }),
    ];
  };
  const names = ["Comisión aplicada", "Overdraft fee info"];

  describe.each(names)("%s", (name) => {
    it.each([true, false])(
      "ENG-03@engine, FR 8: the chain proves whether the fee is taken off (separate: %s)",
      (separate) => {
        for (const answers of [undefined, roles]) {
          const result = search(rows(name, separate), answers ? { answers } : {});
          expect(openFields(result)).toEqual([]);
          expect(result.status!.status).toBe("unverified");
          // Only a fee taken off is proven: a chain that holds without the column says nothing of it.
          expect(result.feeIncluded).toBe(separate ? false : null);
          expect(result.reading!.operations.flatMap((o) => o.marks)).toEqual(
            separate ? [] : ["fee-unchecked", "fee-unchecked", "fee-unchecked"],
          );
        }
      },
    );

    it("ENG-07@engine, FR 4: a missing row stays a mismatch, told at its own place", () => {
      const file = rows(name, true);
      file.splice(9, 1);
      const group = search(file, { answers: roles }).status!.groups[0]!;
      expect(group.status).toBe("mismatch");
      expect(group.difference!.value).toBe("-33");
      expect(group.review).toContain(9);
    });
  });
});

describe("ENG-07@engine, FR 1: a column of types that says «Refund»", () => {
  const roles = { table: 1, roles: { amount: 3, balance: null } } as const;
  const kind = (i: number) => (i % 4 === 1 ? "Refund" : i % 4 === 2 ? "Transfer" : "Purchase");
  const rows = [
    ["Date", "Text", "Type", "Amount"],
    ...AMOUNT.map((cents, i) => [day(i), `Shop ${i}`, kind(i), money(Math.abs(cents))]),
  ];

  it("ENG-07@engine, FR 1: unsigned amounts are asked per type, never turned all at once", () => {
    const result = search(rows, { answers: roles });
    expect(openFields(result)).toContain("direction");
    expect(result.direction!.types.map((type) => type.value)).toEqual(["Purchase", "Refund", "Transfer"]);
    expect(() =>
      search(rows, { answers: { ...roles, direction: [{ field: "table", value: "reversed" }] } }),
    ).toThrow();
  });

  it("ENG-07@engine, FR 1: the answers give the refund its own side", () => {
    const sides = { Purchase: "out", Refund: "in", Transfer: "out" } as const;
    const direction = Object.entries(sides).map(([type, value]) => ({ field: "type" as const, type, value }));
    const result = search(rows, { answers: { ...roles, direction } });
    expect(result.reading!.operations.map((o) => o.amount!.isNegative())).toEqual(
      rows.slice(1).map((row) => row[2] !== "Refund"),
    );
  });
});
