import type { XlsxCell } from "../../../../../../tools/synthetic/src/family/xlsx.ts";
import { workbook } from "../../../../../../tools/synthetic/src/main-flows/workbook.ts";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";
import type { StatementOptions } from "../domain/index.ts";
import { originalPage } from "./original-rows.ts";
import { parseHistory } from "./parse-history.ts";

/** IMP-15@main-flows FR 8 (defect #2294): the only table of a workbook is read from the sheet it is on. Invented rows. */
const T = (value: string): XlsxCell => ({ kind: "text", value });
const D = (value: string): XlsxCell => ({ kind: "date", value });
const N = (value: string): XlsxCell => ({ kind: "number", value });

const summary = { name: "Resumen", rows: [[T("Saldo final"), N("974.5")]] };
const operations = {
  name: "Movimientos",
  rows: [
    [T("Date"), T("Description"), T("Amount"), T("Currency"), T("Balance")],
    [D("2026-10-01"), T("SAMPLE SHOP"), N("-10.00"), T("EUR"), N("990.00")],
    [D("2026-10-02"), T("SAMPLE CAFE"), N("-5.50"), T("EUR"), N("984.50")],
    [D("2026-10-13"), T("SAMPLE BOOKS"), N("-10.00"), T("EUR"), N("974.50")],
  ],
};
const read = (...sheets: { name: string; rows: XlsxCell[][] }[]) =>
  parseStatement(new Uint8Array(workbook(sheets)));
const amounts = (out: ReturnType<typeof read>) => out.events.events.map((e) => [e.date, e.legs[0]?.amount]);
const three = [
  ["2026-10-01", "-10"],
  ["2026-10-02", "-5.5"],
  ["2026-10-13", "-10"],
];

describe("IMP-15@main-flows FR 8: the only table is read from its sheet (#2294)", () => {
  it("IMP-15@main-flows FR 8: summary then operations — three operations, the summary is the skipped sheet", () => {
    const out = read(summary, operations);
    expect(amounts(out)).toEqual(three);
    expect(out.checks.sheets).toEqual([{ sheet: "Resumen", reason: "no-transactions" }]);
    expect(out.checks.accounts).toBeUndefined();
  });

  it("IMP-15@main-flows FR 8: the original page shows the sheet that was read", () => {
    const page = originalPage(new Uint8Array(workbook([summary, operations])), {}, 1);
    expect(page.headerRow).toBe(1);
    expect(page.rows[1]!.cells).toContain("SAMPLE SHOP");
  });

  it("IMP-15@main-flows FR 8: operations then summary — read as before", () => {
    const out = read(operations, summary);
    expect(amounts(out)).toEqual(three);
    expect(out.checks.sheets).toEqual([{ sheet: "Resumen", reason: "no-transactions" }]);
  });

  it("IMP-15@main-flows FR 8: an empty first sheet is skipped too", () => {
    expect(amounts(read({ name: "Empty", rows: [] }, operations))).toEqual(three);
  });

  it("IMP-15@main-flows FR 8: a first sheet with day, month and year columns stays the table that is read", () => {
    const parts = {
      name: "Parts",
      rows: [
        [T("Day"), T("Month"), T("Year"), T("Description"), T("Amount")],
        [N("1"), N("10"), N("2026"), T("SAMPLE ONE"), N("-1.00")],
        [N("14"), N("10"), N("2026"), T("SAMPLE TWO"), N("-2.00")],
      ],
    };
    const out = read(parts, operations);
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-1", "-2"]);
  });

  it("IMP-15@main-flows FR 8: a first sheet with compact dates stays the table that is read", () => {
    const compact = {
      name: "Compact",
      rows: [
        [T("Date"), T("Description"), T("Amount")],
        [T("20261001"), T("SAMPLE ONE"), N("-1.00")],
        [T("20261014"), T("SAMPLE TWO"), N("-2.00")],
      ],
    };
    const out = read(compact, operations);
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-1", "-2"]);
  });

  it("IMP-15@main-flows FR 8: a summary with its period in one row is still a summary", () => {
    const period = {
      name: "Resumen",
      rows: [
        [T("Periodo"), D("2026-10-01"), D("2026-10-31")],
        [T("Saldo inicial"), N("1000")],
        [T("Saldo final"), N("974.5")],
      ],
    };
    expect(amounts(read(period, operations))).toEqual(three);
  });

  const header = [T("Date"), T("Description"), T("Amount")];
  // An amount the engine cannot read keeps the sheet out of the plan, so only the sheet choice decides.
  it("IMP-15@main-flows FR 8: a first sheet with one operation of an unreadable amount stays the sheet read", () => {
    const one = { name: "One", rows: [header, [D("2026-10-05"), T("SAMPLE SINGLE"), T("42.00 DR*")]] };
    expect(read(one, operations).events.events.map((e) => e.date)).toEqual(["2026-10-05"]);
  });

  it("IMP-15@main-flows FR 8: a summary with its period in two rows is still a summary", () => {
    const period = {
      name: "Resumen",
      rows: [
        [T("Desde"), D("2026-10-01")],
        [T("Hasta"), D("2026-10-31")],
        [T("Saldo final"), N("974.5")],
      ],
    };
    expect(amounts(read(period, operations))).toEqual(three);
  });

  it("IMP-15@main-flows FR 8: a print date above compact dates leaves the first sheet the one read", () => {
    const compact = {
      name: "Compact",
      rows: [
        [T("Printed"), D("2026-10-31")],
        [T("Date"), T("Description"), T("Amount")],
        [T("20261001"), T("SAMPLE ONE"), N("-1.00")],
        [T("20261014"), T("SAMPLE TWO"), N("-2.00")],
      ],
    };
    const out = read(compact, operations);
    expect(out.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-1", "-2"]);
  });

  it("IMP-15@main-flows FR 8: the only table has no header — it is read, not the summary", () => {
    const bare = { name: "Movimientos", rows: operations.rows.slice(1) };
    expect(amounts(read(summary, bare))).toEqual(three);
  });

  // Shapes the first sheet alone reads right: its figures, totals and empty marks do not make it a summary.
  const compactRows = [
    [T("20261001"), T("SAMPLE ONE"), N("-1.00")],
    [T("20261014"), T("SAMPLE TWO"), N("-2.00")],
  ];
  const partRows = [
    [N("1"), N("10"), N("2026"), T("SAMPLE ONE"), N("-1.00")],
    [N("14"), N("11"), N("2026"), T("SAMPLE TWO"), N("-2.00")],
  ];
  const opening = [T("Opening balance"), N("100")];
  it.each<[string, XlsxCell[][]]>([
    [
      "compact dates between an opening and a closing balance",
      [opening, header, ...compactRows, [T("Closing balance"), T(""), N("97")]],
    ],
    [
      "compact dates and a row with an empty mark for the date",
      [header, ...compactRows, [T("-"), T("SAMPLE THREE"), N("-3.00")]],
    ],
    [
      "date parts without a header between two balances",
      [opening, ...partRows, [T("Closing balance"), N("97")]],
    ],
  ])("IMP-15@main-flows FR 8: a first sheet with %s stays the sheet read", (_, rows) => {
    const out = read({ name: "First", rows }, operations);
    expect(amounts(out).slice(0, 2)).toEqual([
      ["2026-10-01", "-1"],
      [rows.includes(partRows[1]!) ? "2026-11-14" : "2026-10-14", "-2"],
    ]);
  });

  it("IMP-15@main-flows FR 8: a recipe's header row still reads the first sheet with compact dates", () => {
    const rows = [[T("Client"), T("Sample Person"), T("Branch")], header, ...compactRows];
    const bytes = new Uint8Array(workbook([{ name: "First", rows }, operations]));
    expect(amounts(parseStatement(bytes, { headerRow: 1 }))).toEqual([
      ["2026-10-01", "-1"],
      ["2026-10-14", "-2"],
    ]);
  });

  it("IMP-15@main-flows FR 8: a summary with a compact print date is still a summary", () => {
    const rows = [
      [T("Fecha"), N("20261031")],
      [T("Saldo final"), N("974.5")],
    ];
    expect(amounts(read({ name: "Resumen", rows }, operations))).toEqual(three);
  });

  it("IMP-15@main-flows FR 8: the original page shows a first sheet with compact dates, as the reading does", () => {
    const rows = [[T("Opening balance"), N("100")], header, ...compactRows];
    const page = originalPage(new Uint8Array(workbook([{ name: "First", rows }, operations])), {}, 1);
    expect(page.rows[2]!.cells).toContain("SAMPLE ONE");
  });

  // A recipe can leave out the rows that hide the dates from a reading without it: the choice does not depend on it.
  it.each<[string, XlsxCell[], StatementOptions]>([
    [
      "footer row",
      [T("End of statement"), T("Sample Bank"), T("page 1")],
      { rules: { file: { footerRows: 1 } } },
    ],
    [
      "ignored row",
      [T("pending"), T("SAMPLE THREE"), N("-9.10")],
      { rules: { filters: { ignoreRows: ["pending"] } } },
    ],
  ])(
    "IMP-15@main-flows FR 8: compact dates with a recipe's %s — the first sheet, for every reader",
    (_, extra, options) => {
      const rows = [
        [T("Date"), T("Description"), T("Amount")],
        [T("20261001"), T("SAMPLE ONE"), N("-1.25")],
        [T("20261014"), T("SAMPLE TWO"), N("-2.35")],
        extra,
      ];
      const bytes = new Uint8Array(workbook([{ name: "First", rows }, operations]));
      expect(amounts(parseStatement(bytes, {}, options))).toEqual([
        ["2026-10-01", "-1.25"],
        ["2026-10-14", "-2.35"],
      ]);
      expect(originalPage(bytes, {}, 1).rows[1]!.cells).toContain("SAMPLE ONE");
      expect(parseHistory(bytes).rows[0]!.texts).toContain("SAMPLE ONE");
    },
  );

  it("IMP-15@main-flows FR 8: reading with and without a recipe's header row takes the same sheet", () => {
    const rows = [
      [T("Client"), T("Sample Person"), T("Branch")],
      [T("Date"), T("Description"), T("Amount")],
      [T("20261001"), T("SAMPLE ONE"), N("-1.25")],
      [T("20261014"), T("SAMPLE TWO"), N("-2.35")],
    ];
    const bytes = new Uint8Array(workbook([{ name: "First", rows }, operations]));
    for (const options of [{}, { headerRow: 1 }])
      expect(originalPage(bytes, options, 1).rows[2]!.cells).toContain("SAMPLE ONE");
  });
});
