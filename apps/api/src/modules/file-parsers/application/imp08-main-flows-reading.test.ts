import { describe, expect, it } from "vitest";
import { readingColumns, unreadRows } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";
import { USER_TABLE_DMY_LINES, USER_TABLE_DMY_ROWS, USER_TABLE_DMY_VALID } from "./user-table-dmy.fixture.ts";

/**
 * IMP-08@main-flows FR 3 (the rows that are not read, with the reason), IMP-06@main-flows FR 1 and IMP-09@main-flows
 * FR 2 (how each column is read, shown in the rules editor) over the SYNTHETIC table of the bank shape (Day/Month/Year,
 * Operation amount, Валюта операції, SUM in EUR, Source): invented rows only.
 */
const bytes = (extra: readonly string[] = []) =>
  new TextEncoder().encode("\uFEFF" + [...USER_TABLE_DMY_LINES, ...extra].join("\r\n") + "\r\n");
// A row with no date anywhere, a row whose date is no date and whose day/month/year are empty (the column is filled in
// more than half of the rows, so it stays the date), both with an amount of the operation.
const NO_DATE =
  "TX-0041,,,,,Card payment,Demo Shop,Expence,Food,Groceries,-2.00,Cash,5411,-90.00,42.80,-90.00,—,—,—,UAH,UAH";
const BAD_DATE =
  "TX-0042,,,,sometime,Card payment,Demo Shop,Expence,Food,Groceries,-2.00,Cash,5411,-90.00,42.80,-90.00,—,—,—,UAH,UAH";
const parse = (extra?: readonly string[]) => parseStatement(bytes(extra), {}, { rules: {} });
const shown = (h: string | null) => h;

describe("IMP-06@main-flows FR 1: the roles of the columns as the reading gives them", () => {
  it("IMP-06@main-flows FR 1: Day, Month and Year are named as parts of the date, the card's amount, the operation's amount and currency and the source account have their roles, «SUM in EUR» is left out", () => {
    const cols = readingColumns(parse().analysis, shown);
    const by = (h: string) => cols.find((c) => c.header === h)!;
    expect([by("Day").part, by("Month").part, by("Year").part]).toEqual(["day", "month", "year"]);
    expect(by("Day").role).toBe("ignore");
    expect(by("Сума в валюті картки").role).toBe("amount");
    expect(by("Operation amount").role).toBe("original-amount");
    expect(by("Валюта операції").role).toBe("original-currency");
    expect(by("Source").role).toBe("account");
    expect(by("SUM in EUR")).toMatchObject({ role: "ignore", part: null });
    expect(cols).toHaveLength(21);
    expect(cols.map((c) => c.column)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
  });
});

describe("IMP-09@main-flows FR 2: which column gives the date of a row", () => {
  const ROW = (ref: string, own: string) =>
    `${ref},9,3,2026,${own},Card payment,Demo Shop,Expence,Food,Groceries,-2.00,Cash,5411,-90.00,42.80,-90.00,—,—,—,UAH,UAH`;
  it("IMP-09@main-flows FR 2: the date column is read as «date» (no part), and its own date wins over the parts, which only fill the rows where it is empty or «N/A»", () => {
    const p = parse([ROW("TX-0051", "05.02.2026"), ROW("TX-0052", "N/A")]);
    const e = p.analysis.columns.find((c) => c.column === 5)!;
    expect(e.role.chosen.value).toBe("date");
    const cols = readingColumns(p.analysis, shown);
    expect(cols.find((c) => c.column === 5)).toMatchObject({ role: "date", part: null });
    const byRef = (ref: string) => p.events.events.find((x) => x.reference === ref)!;
    expect(byRef("TX-0051").date).toBe("2026-02-05");
    expect(byRef("TX-0052").date).toBe("2026-03-09");
  });
});

describe("IMP-08@main-flows FR 3: the rows that are not read", () => {
  it("IMP-08@main-flows FR 3: the count is the real number of the table's rows without a date or an amount, with the reason of the first ones", () => {
    const p = parse();
    const out = unreadRows(p.analysis, p.events.events);
    expect(out.count).toBe(USER_TABLE_DMY_ROWS - USER_TABLE_DMY_VALID);
    const { rows } = p.checks.card!;
    expect(out.count).toBe(rows.inTable - rows.parsed);
    expect(out.examples).toHaveLength(Math.min(out.count, 5));
    expect(out.examples.every((e) => e.reason === "no-amount")).toBe(true);
    expect(out.examples.map((e) => e.row)).toEqual([...out.examples.map((e) => e.row)].sort((a, b) => a - b));
  });

  it("IMP-08@main-flows FR 3: a row with no date and a row with a date the engine does not recognise have their own reasons; the examples are at most five", () => {
    const p = parse([NO_DATE, BAD_DATE]);
    const out = unreadRows(p.analysis, p.events.events);
    expect(out.count).toBe(USER_TABLE_DMY_ROWS - USER_TABLE_DMY_VALID + 2);
    expect(out.count).toBe(p.checks.card!.rows.inTable - p.checks.card!.rows.parsed);
    const reasons = out.examples.map((e) => e.reason);
    expect(reasons).toContain("no-amount");
    const byRef = (ref: string) => p.events.events.find((e) => e.reference === ref)!;
    expect(byRef("TX-0041").flags).toContain("date-empty");
    expect(byRef("TX-0042").flags).not.toContain("date-empty");
    const all = unreadRows(
      p.analysis,
      p.events.events.filter((e) => ["TX-0041", "TX-0042"].includes(e.reference ?? "")),
    );
    expect(all.examples.map((e) => e.reason)).toEqual(["no-date", "date-unrecognised"]);
    expect(out.examples.length).toBeLessThanOrEqual(5);
  });

  it("IMP-08@main-flows FR 3: a file that is read whole has no unread rows", () => {
    const unread = new Set(
      parse()
        .events.events.filter((e) => e.legs.length === 0)
        .map((e) => e.reference),
    );
    const lines = USER_TABLE_DMY_LINES.filter((l) => !unread.has(l.split(",")[0]!));
    const text = new TextEncoder().encode("\uFEFF" + lines.join("\r\n") + "\r\n");
    const p = parseStatement(text, {}, { rules: {} });
    expect(unreadRows(p.analysis, p.events.events)).toEqual({ count: 0, examples: [] });
  });
});
