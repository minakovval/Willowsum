// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { decideDates, printedPeriod, readDateCell } from "../../domain/engine/index.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineInput } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "a", currency: "EUR", holds: "money" },
};
const read = (lines: readonly string[], more: Partial<EngineInput> = {}) =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), { ...input, ...more }, {}, zlibUnzip);

const HEADER = "Date;Description;Amount;Balance";
const OPENING = "Opening balance;;;1000.00";
const rows = (...dates: string[]) => {
  const amounts = [-10, -5, 100, -20, -7, 15, -3, -8];
  let balance = 1000;
  return dates.map(
    (date, i) => `${date};Shop ${i};${amounts[i]!.toFixed(2)};${(balance += amounts[i]!).toFixed(2)}`,
  );
};
const days = (from: number, month: string) =>
  Array.from({ length: 8 }, (_, i) => `${String(from + i).padStart(2, "0")}.${month}`);
const APRIL = rows(...days(3, "04.2026"));
const APRIL_READ = Array.from({ length: 8 }, (_, i) => `2026-04-${String(3 + i).padStart(2, "0")}`);
const datesOf = (reading: ReturnType<typeof read>) =>
  reading.tables.flatMap((table) => table.operations.map((operation) => operation.date));
const asked = (reading: ReturnType<typeof read>) => reading.open.map((field) => field.field);
describe("ENG-04@engine: the period printed beside a table is read", () => {
  it.each([
    ["above the table", ["Statement period: 01.04.2026 – 30.04.2026", OPENING, HEADER, ...APRIL]],
    ["below the table", [OPENING, HEADER, ...APRIL, "", "Period;01.04.2026 - 30.04.2026"]],
    ["in two rows", ["Start date;01.04.2026", "End date;30.04.2026", OPENING, HEADER, ...APRIL]],
  ])("ENG-04@engine AC 2: the period %s proves the order, nothing is asked", (_, lines) => {
    const reading = read(lines);
    expect(asked(reading)).not.toContain("date-order");
    expect(datesOf(reading)).toEqual(APRIL_READ);
  });

  it("ENG-04@engine edge case 1 (FR 5): dates without a year take it from a period over the new year", () => {
    const reading = read(
      [
        "Period: 15.12.2025–14.01.2026",
        OPENING,
        HEADER,
        ...rows("20/12", "22/12", "28/12", "31/12", "03/01", "05/01", "09/01", "13/01"),
      ],
      { uploadedOn: "2026-01-20" },
    );
    expect(datesOf(reading)).toEqual([
      "2025-12-20",
      "2025-12-22",
      "2025-12-28",
      "2025-12-31",
      "2026-01-03",
      "2026-01-05",
      "2026-01-09",
      "2026-01-13",
    ]);
    expect(asked(reading)).not.toContain("date-order");
  });

  // A period that was not read asks the order too, so the same file with a period that proves it stands beside.
  it("ENG-04@engine edge case 4 (FR 1, FR 2): a period that reads two ways proves nothing, the order is asked", () => {
    const table = [OPENING, HEADER, ...rows(...Array.from({ length: 8 }, (_, i) => `0${i + 1}/02/2026`))];
    const twoWays = "Period: 01/02/2026 – 12/02/2026";
    expect(printedPeriod([[twoWays]], [0])).toEqual(["01/02/2026", "12/02/2026"]);
    expect(asked(read([twoWays, ...table]))).toContain("date-order");
    expect(asked(read(["Period: 01/02/2026 – 13/02/2026", ...table]))).not.toContain("date-order");
  });

  // The reading carries no date marks yet, so the mark is asked of the date code with the period found in the lines.
  it("ENG-04@engine AC 3: a date outside the printed period is marked", () => {
    const cells = [["Period: 01.06.2026 - 30.06.2026"], ["2026-06-03"], ["2062-06-05"]];
    const column = decideDates({
      columns: [{ cells: ["2026-06-03", "2062-06-05"] }],
      uploadedOn: "2026-07-01",
      period: printedPeriod(cells, [0])!,
    }).columns[0]!;
    expect(readDateCell(column, "2026-06-03").marks).not.toContain("outside-period");
    expect(readDateCell(column, "2062-06-05").marks).toContain("outside-period");
  });

  it("ENG-04@engine FR 1: each table is read under its own period", () => {
    // The second table has its columns in another order, so it is a table of its own.
    const may = APRIL.map((row) => {
      const [date, text, amount, balance] = row.replace(".04.", ".05.").split(";");
      return `${text};${date};${amount};${balance}`;
    });
    const reading = read([
      "Period: 01.04.2026 - 30.04.2026",
      OPENING,
      HEADER,
      ...APRIL,
      "",
      "Period: 01.05.2026 - 31.05.2026",
      "Details;Booked;Sum;Balance",
      ...may,
    ]);
    expect(reading.tables).toHaveLength(2);
    expect(datesOf(reading)).toEqual([...APRIL_READ, ...APRIL_READ.map((d) => d.replace("-04-", "-05-"))]);
    expect(asked(reading)).not.toContain("date-order");
  });

  it("ENG-04@engine FR 1: two different periods prove nothing, the order is asked", () => {
    const reading = read([
      "Period: 01.04.2026 - 30.04.2026",
      "Period: 01.03.2026 - 31.03.2026",
      OPENING,
      HEADER,
      ...APRIL,
    ]);
    expect(asked(reading)).toContain("date-order");
  });

  it("ENG-04@engine FR 1: the caller's period wins over the printed one", () => {
    const reading = read(["Period: 01.03.2026 - 31.03.2026", OPENING, HEADER, ...APRIL], {
      period: ["01.04.2026", "30.04.2026"],
    });
    expect(datesOf(reading)).toEqual(APRIL_READ);
  });

  it("ENG-04@engine FR 1: without a period the order stays asked", () => {
    expect(asked(read([HEADER, ...APRIL]))).toContain("date-order");
  });
});
