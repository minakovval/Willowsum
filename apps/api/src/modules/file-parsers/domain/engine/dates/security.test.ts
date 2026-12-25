// ENG-04@engine: what a hostile or damaged file must not turn into a silent wrong date.
import { describe, expect, it } from "vitest";

import { rowOrder } from "../direction/chain.ts";
import { answerYear, dateReadings, decideDates, readDateCell, type DatesInput } from "./column.ts";

const decide = (cells: readonly string[], extra: Partial<DatesInput> = {}) =>
  decideDates({ columns: [{ cells }], uploadedOn: "2026-01-10", ...extra });

describe("no silent wrong date", () => {
  it("ENG-04@engine FR 5: a year from the person's one answer is marked in every row", () => {
    const answered = answerYear(decide(["20 Dec", "5 Jan"]), 2025).columns[0]!;
    // 5 January is of 2026: one answer cannot tell both years, so neither date is silent.
    for (const cell of ["20 Dec", "5 Jan"]) {
      expect(readDateCell(answered, cell).marks).toContain("year-answered");
    }
    const known = answerYear(decide(["20 Dec"], { period: ["2025-12-15", "2026-01-14"] }), 2025).columns[0]!;
    expect(readDateCell(known, "20 Dec").marks).toEqual([]);
  });

  it("ENG-04@engine FR 5: a year from one answer proves no order of the rows", () => {
    // The rows run from December 2025 to January 2026; under the one answer they would seem to run backwards, and the
    // balances would then give every amount the other sign.
    for (const cells of [
      ["31.12", "31.12", "02.01", "02.01"],
      ["31 Dec", "2 Jan"],
    ]) {
      const column = answerYear(decide(cells), 2025).columns[0]!;
      expect(rowOrder([dateReadings(column)]), cells[0]).toBeNull();
    }
    const period = ["2025-12-15", "2026-01-14"] as const;
    const known = answerYear(decide(["31.12", "02.01"], { period }), 2025).columns[0]!;
    expect(rowOrder([dateReadings(known)])).toBe("oldest-first");
  });

  it("ENG-04@engine FR 1: a year that may stand in front proves no order of the rows", () => {
    const uploadedOn = "2026-12-25";
    for (const cells of [
      ["26-Mar-09", "26-Apr-02"],
      ["26-Mar-30", "26-Apr-28"],
    ]) {
      const column = decide(cells, { uploadedOn }).columns[0]!;
      expect(readDateCell(column, cells[0]!).marks, cells[0]).toContain("year-place-doubtful");
      expect(dateReadings(column), cells[0]).toEqual([]);
    }
    const usual = decide(["25-Mar-26", "02-Apr-26"], { uploadedOn }).columns[0]!;
    expect(rowOrder([dateReadings(usual)])).toBe("oldest-first");
  });

  it("ENG-04@engine FR 1: a year the era never had is unreadable", () => {
    const column = decide(["R8.1.5"]).columns[0]!;
    for (const cell of ["S99.3.15", "S65.1.1", "T16.1.1", "R0.3.15", "昭和99年3月15日"]) {
      expect(readDateCell(column, cell).reading.kind, cell).toBe("unreadable");
    }
    expect(readDateCell(column, "S64.1.7").reading).toEqual({ kind: "value", value: "1989-01-07" });
  });

  it("ENG-04@engine FR 8: a stored calendar this engine does not read gives no Gregorian date", () => {
    for (const calendar of ["jalali", "hijri", "minguo"] as const) {
      const column = decide(["13/09/2025"], { calendar }).columns[0]!;
      expect(readDateCell(column, "13/09/2025").reading.kind, calendar).toBe("unreadable");
    }
  });

  it("ENG-04@engine FR 4: a row of very many date columns is decided", () => {
    const columns = Array.from({ length: 200_000 }, () => ({ cells: ["2026-01-05"] }));
    expect(decideDates({ columns, uploadedOn: "2026-01-10" }).primary!.basis).toBe("proof");
  }, 60_000);
});
