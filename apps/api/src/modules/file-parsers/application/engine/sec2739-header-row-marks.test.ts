// ENG-04@engine FR 3, ENG-07@engine FR 9: a row the table finder took for a header line keeps the marks of its date, and
// so do the rows that take its date. Synthetic data only.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { engineChecksOf } from "./review-rule.ts";
import type { EngineAnswers } from "./types.ts";

const answers: EngineAnswers = {
  tables: {
    "2": {
      roles: { amount: 2, balance: 3 },
      year: 2026,
      direction: [{ field: "table", value: "as-marked" }],
    },
  },
  accounts: { split: "one" },
};

/** The first row is written in words, so it is taken for a header line; `undated` rows under it take its date. */
function read(first: string, undated: number) {
  let balance = 9;
  const rows = [50, -20, 30, -5, 15, -30, 7, -3].map((amount, i) => {
    balance += amount;
    const date = i < undated ? "" : `2026-01-${10 + i}`;
    return `${date};Shop ${i};${amount > 0 ? "+" : ""}${amount}.00;${balance}.00`;
  });
  const lines = ["Period: 01.01.2026 - 28.02.2026", `${first};Shop;credit 5;`, ...rows];
  return readEngineFile(
    new TextEncoder().encode(lines.join("\n")),
    { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
    answers,
    zlibUnzip,
  );
}
const marksOf = (reading: ReturnType<typeof read>) =>
  reading.tables.flatMap((table) => table.operations.map(({ marks }) => marks));

describe("the date marks of a row taken for a header line", () => {
  it.each([0, 2])(
    "ENG-04@engine FR 3: outside the period it is marked, with %i rows under its date",
    (undated) => {
      const reading = read("Mar 5", undated);
      expect(reading.tables[0]!.operations[0]).toMatchObject({ date: "2026-03-05" });
      expect(marksOf(reading)).toEqual(
        Array.from({ length: 9 }, (_, i) => (i <= undated ? ["outside-period"] : [])),
      );
      expect(engineChecksOf(reading, true).review?.reason).toBe("marks");
    },
  );

  it("ENG-04@engine FR 3: inside the period it has no mark", () => {
    expect(marksOf(read("Jan 5", 2))).toEqual(Array(9).fill([]));
  });
});

describe("the date marks with two date columns", () => {
  const lines = ["Period: 01.06.2026 - 30.06.2026", "Booking date;Date;Description;Amount;Balance"];
  let balance = 1000;
  for (let day = 1; day <= 8; day++) {
    balance -= day;
    const booked = day === 8 ? "2062-06-05" : `2026-06-0${day}`;
    lines.push(`${booked};2026-06-0${day};Shop ${day};-${day}.00;${balance}.00`);
  }
  lines.splice(2, 0, ";;Opening balance;;1000.00");

  it.each([
    [0, ["outside-period", "after-upload"]],
    [1, []],
  ])("ENG-04@engine FR 3: only the chosen main column %i marks the operation", (primaryDate, marks) => {
    const reading = readEngineFile(
      new TextEncoder().encode(lines.join("\n")),
      { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
      { tables: { "2": { primaryDate } } },
      zlibUnzip,
    );
    expect(marksOf(reading)).toEqual([...Array(7).fill([]), marks]);
  });
});
