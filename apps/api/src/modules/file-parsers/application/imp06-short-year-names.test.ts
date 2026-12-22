import { describe, expect, it } from "vitest";
import { detectSheetAccounts, hasTransactions, inferHints, wideEntries } from "../domain/multi-account.ts";
import { dateCell, readDate } from "../domain/values.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-06@PoC FR 10: a month named beside a two-digit year («14-Oct-26»). SYNTHETIC values. */
const read = (cell: string, order: "dmy" | "mdy" | "ymd" = "dmy") => {
  const d = dateCell(cell);
  return d ? readDate(d, order) : null;
};
const csv = (rows: readonly (readonly string[])[]): Uint8Array =>
  new TextEncoder().encode(rows.map((r) => r.map((c) => `"${c}"`).join(",")).join("\r\n"));
const parse = (rows: readonly (readonly string[])[], today = "2026-12-22") =>
  parseStatement(csv(rows), {}, { rules: {}, today });
const HEADER = ["Date", "Description", "Amount", "Balance"];
const table = (dates: readonly string[], descriptions: readonly string[] = []) => [
  HEADER,
  ...dates.map((d, i) => [d, descriptions[i] ?? `Synthetic ${i}`, `-${i + 1}0.50`, `${900 - i}.00`]),
];
const datesOf = (p: ReturnType<typeof parse>) => p.events.events.map((e) => e.date);
const flagsOf = (p: ReturnType<typeof parse>) => p.events.events.flatMap((e) => e.flags);
const columnDates = (p: ReturnType<typeof parse>) =>
  p.analysis.columns.filter((c) => c.role.chosen.value === "date").map((c) => c.column);

describe("IMP-06@PoC FR 10: a month name with a two-digit year", () => {
  it.each(["14-Oct-26", "14 Oct 26", "14 жов. 26", "14th Oct 26", "Oct 14, 26", "Oct 14,26"])(
    "IMP-06@PoC FR 10: %s reads as 14 October 2026 in every order",
    (cell) => {
      for (const order of ["dmy", "mdy", "ymd"] as const) expect(read(cell, order)).toBe("2026-10-14");
    },
  );

  it("IMP-06@PoC FR 10: month-first without the comma stays text", () => {
    expect(dateCell("May 5 10")).toBeNull();
    expect(dateCell("Oct 14 26")).toBeNull();
    // A four-digit year reads as before: the comma without a space was never a date.
    expect(dateCell("Oct 14,2026")).toBeNull();
  });

  it("IMP-06@PoC FR 10: an impossible date reads as nothing", () => {
    expect(read("31 Feb 26")).toBeNull();
    expect(read("Feb 30, 26")).toBeNull();
    const p = parse(table(["14-Oct-26", "31 Feb 26", "16-Oct-26", "17-Oct-26", "18-Oct-26"]));
    expect(datesOf(p)[1]).toBeNull();
    expect(p.events.events[1]!.flags).toContain("date-unreadable");
  });

  it("IMP-06@PoC FR 10: the CSV of issue #2279 reads all three dates with no date flag", () => {
    const p = parse([
      HEADER,
      ["14-Oct-26", "Synthetic 0", "-10.50", "989.50"],
      ["15-Oct-26", "Synthetic 1", "-20.25", "969.25"],
      ["20-Oct-26", "Synthetic 2", "100.00", "1069.25"],
    ]);
    expect(datesOf(p)).toEqual(["2026-10-14", "2026-10-15", "2026-10-20"]);
    expect(flagsOf(p).filter((f) => f.startsWith("date"))).toEqual([]);
    expect(columnDates(p)).toEqual([1]);
  });

  it.each([
    [
      ["14 жов. 26", "15 жов. 26"],
      ["2026-10-14", "2026-10-15"],
    ],
    [
      ["Oct 14, 26", "Oct 15, 26"],
      ["2026-10-14", "2026-10-15"],
    ],
    [
      ["14-Oct-2026", "15-Oct-2026"],
      ["2026-10-14", "2026-10-15"],
    ],
    [
      ["14-10-26", "15-10-26"],
      ["2026-10-14", "2026-10-15"],
    ],
  ])("IMP-06@PoC FR 10: the column %j reads its dates", (cells, expected) => {
    expect(datesOf(parse(table(cells)))).toEqual(expected);
  });

  it("IMP-06@PoC FR 10: the two-digit year is read in the window ending two years after today's", () => {
    const p = parse(table(["14-Oct-28", "14-Oct-29"]), "2026-12-22");
    expect(datesOf(p)).toEqual(["2028-10-14", "1929-10-14"]);
  });

  const SHOPS = ["5 May 10", "Synthetic shop", "6 May 10", "Synthetic cafe"];

  it("IMP-06@PoC FR 10: «5 May 10» in descriptions beside a date column stays a description", () => {
    const p = parse(table(["14-Oct-26", "15-Oct-26", "16-Oct-26", "17-Oct-26"], SHOPS));
    expect(columnDates(p)).toEqual([1]);
    expect(p.analysis.columns[1]!.role.chosen.value).toBe("description");
  });

  it("IMP-06@PoC FR 10: a description column half «5 May 10» is no date column in a file without one", () => {
    const rows = SHOPS.map((s, i) => [s, `-${i + 1}0.50`]);
    const p = parse([["Text", "Amount"], ...rows]);
    expect(columnDates(p)).toEqual([]);
    expect(datesOf(p)).toEqual([null, null, null, null]);
  });

  const NUMERIC = ["14.10.2026", "15.10.2026", "16.10.2026", "17.10.2026", "18.10.2026"];
  const NUMERIC_ISO = ["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"];
  const rareNote = (i: number) => (i === 2 ? "5 May 10" : "");

  it("IMP-06@PoC FR 10: one «5 May 10» in a rarely filled note stays in the description", () => {
    const rows = NUMERIC.map((d, i) => [d, `Synthetic ${i}`, rareNote(i), `-${i + 1}0.50`]);
    const p = parse([["Date", "Details", "Note", "Amount"], ...rows]);
    expect(p.analysis.columns[2]!.role.chosen.value).toBe("description");
    expect(p.events.events.map((e) => e.valueDate)).toEqual([null, null, null, null, null]);
    expect(datesOf(p)).toEqual(NUMERIC_ISO);
  });

  it("IMP-06@PoC FR 10: a rarely filled text before the dates takes no date from a file without a header", () => {
    const p = parse(NUMERIC.map((d, i) => [rareNote(i), d, `-${i + 1}0.50`]));
    expect(columnDates(p)).toEqual([2]);
    expect(datesOf(p)).toEqual(NUMERIC_ISO);
  });

  it("IMP-06@PoC FR 10: under a date's header a footer or status words do not hide the dates", () => {
    const dates = ["14-Oct-26", "15-Oct-26", "16-Oct-26"];
    const footer = parse([...table(dates), ["Available balance", "", "", "898.00"]]);
    expect(datesOf(footer).slice(0, 3)).toEqual(NUMERIC_ISO.slice(0, 3));
    expect(datesOf(parse(table([...dates, "pending", "pending"]))).slice(0, 3)).toEqual(
      NUMERIC_ISO.slice(0, 3),
    );
  });

  it("IMP-06@PoC FR 10: a sheet with summary rows around such dates holds transactions", () => {
    const rows = [
      ["Opening balance", "1000.00"],
      ["Date", "Amount"],
      ["14-Oct-26", "-10.50"],
      ["15-Oct-26", "-11.50"],
      ["Closing balance", "978.00"],
    ];
    expect(hasTransactions(rows, inferHints(rows, 0))).toBe(true);
  });

  it("IMP-06@PoC FR 10: status words beside two-digit dates keep the column a date column at 4/5", () => {
    const p = parse(table(["14-Oct-26", "15-Oct-26", "16-Oct-26", "17-Oct-26", "pending"]));
    expect(columnDates(p)).toEqual([1]);
    expect(datesOf(p).slice(0, 4)).toEqual(["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"]);
  });

  it("IMP-06@PoC FR 10: a history file's date source gives the same year", () => {
    const h = parseHistory(csv(table(["14-Oct-26", "15-Oct-26", "20-Oct-26"])), {});
    expect(h.dateSource!.chosen).toEqual([1]);
    expect(h.rows.map((r) => r.date)).toEqual(["2026-10-14", "2026-10-15", "2026-10-20"]);
    const none = parseHistory(csv([["Text", "Amount"], ...SHOPS.map((s, i) => [s, `-${i + 1}0.50`])]), {});
    expect(none.dateSource).toBeNull();
  });

  it("IMP-06@PoC FR 10: an account column's periods read the same year", () => {
    const rows = [
      ["Account", "Date", "Amount"],
      ["Card A", "14-Oct-26", "-10.50"],
      ["Card A", "15-Oct-26", "-11.50"],
      ["Card B", "16-Oct-26", "-12.50"],
      ["Card B", "20-Oct-26", "-13.50"],
    ];
    expect(detectSheetAccounts(rows).slices.map((s) => s.period)).toEqual([
      { from: "2026-10-14", to: "2026-10-15" },
      { from: "2026-10-16", to: "2026-10-20" },
    ]);
  });

  it("IMP-06@PoC FR 10: a sheet with such dates holds transactions, one with «5 May 10» notes does not", () => {
    const live = [
      ["Date", "Amount"],
      ["14-Oct-26", "-10.50"],
    ];
    expect(hasTransactions(live, inferHints(live, 0))).toBe(true);
    const notes = [
      ["5 May 10", "1.00"],
      ["Synthetic", "2.00"],
      ["Another", "3.00"],
    ];
    expect(hasTransactions(notes, inferHints(notes, 0))).toBe(false);
    expect(inferHints([["20 May 10"], ["01.02.2026"], ["02.13.2026"]], 0).dateOrder).toBe("mdy");
  });

  it("IMP-06@PoC FR 10: a figure's row with «5 May 10» in its text stays a figure", () => {
    const p = parse([...table(["14-Oct-26", "15-Oct-26"]), ["Closing balance", "5 May 10", "898.00", ""]]);
    expect(p.events.events).toHaveLength(2);
  });

  it("IMP-06@PoC FR 10: an operation whose text is a figure's label stays an operation", () => {
    const p = parse([
      ["Description", "Date", "Amount"],
      ["Opening balance fee", "14-Oct-26", "-10.50"],
      ["Synthetic", "15-Oct-26", "-11.50"],
    ]);
    expect(datesOf(p)).toEqual(["2026-10-14", "2026-10-15"]);
  });

  it("IMP-06@PoC FR 10: a year-first value date does not break the window of «14-Oct-26»", () => {
    const p = parse([
      ["Date", "Value date", "Description", "Amount"],
      ["14-Oct-26", "2026-10-14", "Synthetic a", "-1.50"],
      ["15-Oct-26", "2026-10-15", "Synthetic b", "-2.50"],
      ["16-Oct-26", "2026-10-16", "Synthetic c", "-3.50"],
    ]);
    expect(p.analysis.dates!.chosen.value.order).toBe("ymd");
    expect(datesOf(p)).toEqual(["2026-10-14", "2026-10-15", "2026-10-16"]);
  });

  it("IMP-06@PoC FR 10: the wide format dates its entries", () => {
    const rows = [
      ["Date", "Cash UAH", "Card EUR"],
      ["14-Oct-26", "10.50", "20.50"],
      ["15-Oct-26", "11.50", "21.50"],
      ["16-Oct-26", "12.50", "22.50"],
    ];
    const found = detectSheetAccounts(rows);
    expect(found.source).toBe("wide");
    const entries = wideEntries(rows, found.slices[0]!, 0, inferHints(rows, 1));
    expect(entries.map((e) => e.date)).toEqual(["2026-10-14", "2026-10-15", "2026-10-16"]);
  });
});
