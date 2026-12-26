// The answers about records (ENG-08 FR 8): bounded work, only what is asked, the right record. Synthetic data only.
import { describe, expect, it } from "vitest";

import { findTables } from "../table/find.ts";
import { input, lines, search } from "./fixtures.test-helper.ts";
import { SearchError, searchTable, type RecordClassAnswer, type SearchResult } from "./search.ts";

const HEADER = "Date; Text; Amount; Balance";
const asked = (result: SearchResult) =>
  result.open.flatMap((open) => (open.field === "record-class" ? [open.record] : []));

describe("answers about records", () => {
  it("IMP-19@poc FR 2: a long chain of answers is refused after a bounded number of readings", () => {
    // Every amount is its own balance, so each answer «balance» opens the question of the next row.
    const cells = lines(
      HEADER,
      ...Array.from({ length: 100 }, (_, i) => {
        const date = new Date(Date.UTC(2020, 0, 13 + i)).toISOString().slice(0, 10);
        const size = `${100 + ((i * 37) % 101)},50`;
        return `${date}; Zzz; ${size}; ${size}`;
      }),
    );
    const [table] = findTables(cells);
    const reads = (count: number) => {
      let read = 0;
      const watched = cells.map(
        (row) =>
          new Proxy(row, {
            get(target, key, self) {
              if (key === "2") read++;
              return Reflect.get(target, key, self) as unknown;
            },
          }),
      );
      const recordClasses = Array.from({ length: count }, (_, i): RecordClassAnswer => ({
        record: i + 1,
        value: "balance",
      }));
      const answers = { table: 1, roles: { amount: 2, balance: 3 }, recordClasses };
      let refused = false;
      try {
        searchTable(input(watched, { table: table!, answers }));
      } catch (error) {
        if (!(error instanceof SearchError)) throw error;
        refused = true;
      }
      return { read, refused };
    };
    expect(reads(3).refused).toBe(false);
    const many = reads(90);
    expect(many.refused).toBe(true);
    expect(many.read).toBeLessThan(reads(0).read * 12);
  });

  it("ENG-08@engine FR 8: a question of one live set that is not shown takes no answer", () => {
    const cells = lines(
      "Date; Text; Amount; Balance; Amount 2; Balance 2",
      "2026-01-13; Zzz; 425,00; 425,00; 28,00; 425,00",
      "2026-01-14; Shop; -54,00; 371,00; -54,00; 371,00",
      "2026-01-15; Shop; -20,00; 351,00; -20,00; 351,00",
      "2026-01-16; Shop; 17,00; 368,00; 17,00; -57,00",
      "2026-01-17; Shop; 9,00; 377,00; 9,00; 377,00",
      "2026-01-18; Cafe; -8,00; 369,00; -8,00; 369,00",
      "2026-01-19; Shop; -26,00; 343,00; -26,00; -82,00",
      "2026-01-20; Shop; 42,00; 385,00; 42,00; -40,00",
    );
    expect(search(cells).open.map((open) => open.field)).toEqual(["amount", "balance"]);
    const answers = { table: 1, recordClasses: [{ record: 1, value: "balance" as const }] };
    expect(() => search(cells, { answers })).toThrow(SearchError);
  });

  it("ENG-08@engine FR 8: below lines of an intro the answer goes to the record it names", () => {
    const cells = [
      ["My bank"],
      ["Client"],
      ["Period"],
      ...lines(
        HEADER,
        "13.03.2026; Zzz yyy; 100; 100",
        "14.03.2026; Cafe; -10; 90",
        "15.03.2026; Book; -5; 85",
        "16.03.2026; Refund; 20; 105",
        "17.03.2026; Taxi; -7; 98",
        "18.03.2026; Bakery; -3; 95",
        "19.03.2026; Gift; 30; 125",
        "20.03.2026; Metro; -2; 123",
      ),
    ];
    expect(asked(search(cells))).toEqual([4]);
    for (const [value, left] of [
      ["balance", [5, 6, 7, 8, 9, 10, 11]],
      ["operation", [4, 5, 6, 7, 8, 9, 10, 11]],
    ] as const) {
      const after = search(cells, { answers: { table: 4, recordClasses: [{ record: 4, value }] } });
      expect(after.open).toEqual([]);
      expect(after.reading!.operations.map((operation) => operation.record)).toEqual(left);
    }
  });
});
