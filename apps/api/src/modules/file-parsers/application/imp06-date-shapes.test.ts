import { describe, expect, it } from "vitest";
import { dateCell, isCompactDateColumn, readDate } from "../domain/values.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-06@main-flows FR 1: the shapes a date cell is printed in, and a date column with words. SYNTHETIC values. */
const read = (cell: string, order: "dmy" | "mdy" | "ymd" = "dmy") => {
  const d = dateCell(cell);
  return d ? readDate(d, order) : null;
};

const csv = (rows: readonly (readonly string[])[]): Uint8Array =>
  new TextEncoder().encode(rows.map((r) => r.map((c) => `"${c}"`).join(";")).join("\r\n"));
const parse = (header: string, dates: readonly string[]) =>
  parseStatement(
    csv([
      [header, "Сума", "Опис"],
      ...dates.map((d, i) => [d, `-${(i + 1) * 10},50`, `Покупка номер ${i + 1}`]),
    ]),
    {},
    { rules: {} },
  );
const datesOf = (p: ReturnType<typeof parse>) => p.events.events.map((e) => e.date);
const roleOf = (p: ReturnType<typeof parse>, column: number) =>
  p.analysis.columns[column - 1]!.role.chosen.value;

describe("IMP-06@main-flows FR 1: date cells with a time", () => {
  it.each([
    "2026-03-01T10:15:00Z",
    "2026-03-01T10:15:00.123Z",
    "2026-03-01T10:15:00+02:00",
    "2026-03-01T23:30:00.123-05:00",
    "2026-03-01 10:15:00+0200",
  ])("IMP-06@main-flows FR 1: the ISO date %s reads as the date written, not shifted by zone", (cell) => {
    expect(read(cell, "ymd")).toBe("2026-03-01");
  });

  it.each(["03/01/2026 10:15 PM", "03/01/2026 10:15:30 a.m.", "03/01/2026, 10:15pm"])(
    "IMP-06@main-flows FR 1: the 12-hour time of %s does not break the date",
    (cell) => expect(read(cell, "mdy")).toBe("2026-03-01"),
  );

  it.each(["01.03.2026 р.", "01.03.2026р.", "01.03.2026, 10:15", "01.03.2026 р., 10:15"])(
    "IMP-06@main-flows FR 1: %s reads as 1 March 2026",
    (cell) => expect(read(cell)).toBe("2026-03-01"),
  );
});

describe("IMP-06@main-flows FR 1: month names in English and Ukrainian", () => {
  it.each([
    "01 Mar 2026",
    "Mar 1, 2026",
    "1 March 2026",
    "March 1st, 2026",
    "01-Mar-2026",
    "01 березня 2026",
    "1 бер. 2026",
    "1 Березень 2026 р.",
    "1 бер. 2026 р., 10:15",
  ])("IMP-06@main-flows FR 1: %s reads as 1 March 2026 in any order of the column", (cell) => {
    for (const order of ["dmy", "mdy", "ymd"] as const) expect(read(cell, order)).toBe("2026-03-01");
  });

  it("IMP-06@main-flows AC1: the date «2 лист. 2025 р.» reads as 2025-11-02, a column of month names has no assumed order", () => {
    const p = parse("Дата", ["2 лист. 2025 р.", "3 лист. 2025 р.", "4 груд. 2025 р."]);
    expect(datesOf(p)).toEqual(["2025-11-02", "2025-11-03", "2025-12-04"]);
    expect(p.analysis.dates!.flags).not.toContain("date-order-assumed");
  });

  it("IMP-06@main-flows FR 1: every month of both languages is known, a made-up word is not", () => {
    const uk = "січня лютого березня квітня травня червня липня серпня вересня жовтня листопада грудня".split(
      " ",
    );
    const en = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
    uk.forEach((name, i) => expect(read(`5 ${name} 2026`)).toBe(`2026-${String(i + 1).padStart(2, "0")}-05`));
    en.forEach((name, i) => expect(read(`5 ${name} 2026`)).toBe(`2026-${String(i + 1).padStart(2, "0")}-05`));
    expect(dateCell("5 маркет 2026")).toBeNull();
    expect(read("31 квітня 2026")).toBeNull();
  });
});

describe("IMP-06@main-flows FR 1: compact dates «20260301»", () => {
  it("IMP-06@main-flows FR 1: a whole column of 8-digit dates is the date column", () => {
    const p = parse("Дата", ["20260301", "20260302", "20260315"]);
    expect(roleOf(p, 1)).toBe("date");
    expect(datesOf(p)).toEqual(["2026-03-01", "2026-03-02", "2026-03-15"]);
    expect(p.analysis.dates!.chosen.value).toEqual({ order: "ymd", format: "YYYYMMDD" });
  });

  it("IMP-06@main-flows FR 1: the history review offers the compact column as the source of the date", () => {
    const file = csv([
      ["Дата", "Сума", "Опис", "Категорія"],
      ["20260301", "-10,50", "Демо крамниця", "Продукти"],
      ["20260302", "-20,50", "Демо таксі", "Транспорт"],
    ]);
    const h = parseHistory(file, {}, {});
    expect(h.dateSource!.chosen).toEqual([1]);
    expect(h.rows.map((r) => r.date)).toEqual(["2026-03-01", "2026-03-02"]);
  });

  it("IMP-06@main-flows FR 1: one cell that is no date in a plausible range keeps the column from being dates", () => {
    expect(isCompactDateColumn(["20260301", "20260302"])).toBe(true);
    expect(isCompactDateColumn(["20260301", "20261399"])).toBe(false);
    expect(isCompactDateColumn(["20260301", "12345678"])).toBe(false);
    expect(isCompactDateColumn(["18990101"])).toBe(false);
    expect(isCompactDateColumn(["", " "])).toBe(false);
    expect(dateCell("20260301")).toBeNull();
  });

  it("IMP-06@main-flows FR 1: a compact value date does not hide that the order of the operation date is assumed", () => {
    const p = parseStatement(
      csv([
        ["Дата операції", "Дата валютування", "Сума", "Опис"],
        ["03.05.2026", "20260305", "-10,50", "Демо кава"],
        ["04.05.2026", "20260405", "-11,50", "Демо таксі"],
      ]),
      {},
      { rules: {} },
    );
    expect(p.analysis.dates!.chosen.value.order).toBe("dmy");
    expect(p.analysis.dates!.flags).toContain("date-order-assumed");
  });

  it("IMP-06@main-flows FR 1: 8-digit amounts without a header beside a date column stay the amount", () => {
    const p = parseStatement(
      csv([
        ["Дата", "", "Опис"],
        ["01.03.2026", "20250101", "Демо кава"],
        ["02.03.2026", "20250102", "Демо таксі"],
        ["03.03.2026", "20250103", "Демо крамниця"],
      ]),
      {},
      { rules: {} },
    );
    expect(p.analysis.columns.map((c) => c.role.chosen.value)).toEqual(["date", "amount", "description"]);
    expect(p.events.events.map((e) => e.date)).toEqual(["2026-03-01", "2026-03-02", "2026-03-03"]);
  });

  it("IMP-06@main-flows FR 1: 8-digit amounts and ids are not taken for dates", () => {
    const amounts = parseStatement(
      csv([
        ["Дата", "Сума", "Номер документа"],
        ["01.03.2026", "20260301", "20260401"],
        ["02.03.2026", "20260302", "20260402"],
      ]),
      {},
      { rules: {} },
    );
    expect(amounts.analysis.columns.map((c) => c.role.chosen.value)).toEqual(["date", "amount", "reference"]);
    expect(amounts.events.events.map((e) => e.date)).toEqual(["2026-03-01", "2026-03-02"]);
  });
});

describe("IMP-06@main-flows FR 1: a date column where many cells are words", () => {
  it("IMP-06@main-flows FR 1: with 3 of 7 cells words the column is still the date, the word rows have no date", () => {
    const p = parse("Дата", [
      "01.03.2026",
      "pending",
      "03.03.2026",
      "в обробці",
      "05.03.2026",
      "N/A",
      "07.03.2026",
    ]);
    expect(roleOf(p, 1)).toBe("date");
    expect(datesOf(p)).toEqual(["2026-03-01", null, "2026-03-03", null, "2026-03-05", null, "2026-03-07"]);
    expect(p.events.events[1]!.flags).toContain("date-unreadable");
  });

  it("IMP-06@main-flows FR 1: a column that is mostly words stays a text column", () => {
    const p = parse("Нотатки", ["01.03.2026", "pending", "обід", "таксі", "кава"]);
    expect(roleOf(p, 1)).not.toBe("date");
  });
});
