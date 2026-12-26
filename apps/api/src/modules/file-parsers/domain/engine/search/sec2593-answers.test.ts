// Guards of PR #2593 no other test fails without: answers that cannot act and refusals in doubt. Synthetic data.
import { describe, expect, it } from "vitest";

import { input, lines } from "./fixtures.test-helper.ts";
import { searchTable, type TableAnswers } from "./search.ts";
import { readingsToShow } from "./variants.ts";

const read = (cells: string[][], answers: object) => {
  const own = input(cells);
  return searchTable({ ...own, answers: { table: own.table.firstRecord, ...answers } as TableAnswers });
};
const PLAIN = lines(
  "Date; Text; Amount",
  "13.01.2026; A; 12,40",
  "14.01.2026; B; 8,10",
  "15.01.2026; C; 3,00",
);
const ROLES = { roles: { amount: 2, balance: null } };

describe("answers that cannot act", () => {
  it("ENG-06@engine FR 5: a row answer that is neither in nor out is refused, no amount is turned", () => {
    const table = { field: "table", value: "as-marked" };
    for (const value of ["reversed", "as-marked", "other"]) {
      const direction = [table, { field: "row", row: 1, value }];
      expect(() => read(PLAIN, { ...ROLES, direction })).toThrow(
        expect.objectContaining({ code: "DIRECTION_NO_FIELD" }),
      );
    }
  });

  it("ENG-06@engine FR 11: columns that read balances only and no operation leave the amount open", () => {
    const cells = lines(
      "Date; Text; Amount; Other",
      "13.01.2026; Opening balance; ; 100,00",
      "14.01.2026; A; 5,00; ",
      "15.01.2026; B; 6,00; ",
      "16.01.2026; Closing balance; ; 111,00",
    );
    const result = read(cells, { roles: { amount: 3, balance: null } });
    expect(result.amount).toBeNull();
    expect(result.open.map((field) => field.field)).toContain("amount");
  });
});

describe("a refusal is not given in doubt", () => {
  it("ENG-06@engine FR 10: a column that counts money keeps the statement", () => {
    const cells = lines(
      "Date; Name; Units; Position value",
      "13.01.2026; Acme; 3; 30,00",
      "14.01.2026; Borealis; 2; 23,00",
    );
    expect(readingsToShow(input(cells)).kind).not.toBe("refused");
  });

  it("ENG-06@engine FR 10: a column that may be unread money keeps the statement", () => {
    const cells = lines("Date; Name; Units; Net", "13.01.2026; Acme; 3; ###", "14.01.2026; Borealis; 2; ###");
    expect(readingsToShow(input(cells)).kind).not.toBe("refused");
  });
});
