// Every number here is invented and built from parts, so no account-like literal sits in the source.
import { describe, expect, it } from "vitest";
import type { StatementAnalysis, TableWindow } from "../../file-parsers/index.ts";
import { maskedOriginal, maskedTable } from "./original.ts";
import { maskedAnalysis } from "./review-rows.ts";

const CARD = ["4111", "1111", "2222", "3334"];
const ACCOUNT = ["26001", "2334"].join("");

const column = (index: number, value: string, header: string, code = "header-word") => ({
  column: index,
  header,
  role: { chosen: { value }, evidence: [{ code }] },
});
/** Date, account, sum — the header is the second line of the file. */
const ANALYSIS = {
  table: { headerRow: 2, dataRows: 1, evidence: [] },
  columns: [column(1, "date", "Дата"), column(2, "account", "Рахунок"), column(3, "amount", "Сума")],
} as unknown as Pick<StatementAnalysis, "table" | "columns">;

const ROWS = [
  { row: 1, cells: ["Виписка", "15.03.2026", ""] },
  { row: 2, cells: ["Дата", "Рахунок", "Сума"] },
  { row: 3, cells: ["15.03.2026", ACCOUNT, "1 250 000.00"] },
];
const page = (rows: readonly { row: number; cells: readonly string[] }[], headerRow: number | null = 2) => ({
  page: 1,
  pages: 1,
  lines: rows.length,
  headerRow,
  columns: 3,
  width: 3,
  rows,
});
const window = (sheets: string[]): TableWindow => ({
  sheets,
  sheet: sheets[0]!,
  totalRows: ROWS.length,
  from: 1,
  columns: 3,
  width: 3,
  rows: ROWS,
});

describe("IMP-08@poc FR 4 (security): the original's pane masks an account's column and a split card number", () => {
  it("IMP-08@poc FR 4: a short account number in the account column shows its last 4, dates and sums stay", () => {
    const shown = maskedOriginal(page(ROWS), ANALYSIS).rows.map((r) => r.cells);
    expect(shown[2]).toEqual(["15.03.2026", "…2334", "1 250 000.00"]);
    // The lines up to the header are not data of the column.
    expect(shown[0]).toEqual(["Виписка", "15.03.2026", ""]);
    expect(shown[1]).toEqual(["Дата", "Рахунок", "Сума"]);
  });

  it("IMP-08@poc FR 4: a card number written over several cells shows its last 4 only", () => {
    const shown = maskedOriginal(page([{ row: 1, cells: CARD }], null)).rows[0]!.cells;
    expect(shown).toEqual(["…", "…", "…", CARD[3]]);
    const inTable = maskedTable({ ...window(["Аркуш"]), rows: [{ row: 1, cells: CARD }] }).rows[0]!.cells;
    expect(inTable).toEqual(["…", "…", "…", CARD[3]]);
  });

  it("IMP-08@poc FR 4: a card number with its groups parted by dots shows its last 4", () => {
    const shown = maskedTable({ ...window(["Аркуш"]), rows: [{ row: 1, cells: [CARD.join(".")] }] });
    expect(shown.rows[0]!.cells[0]).toBe(`…${CARD[3]}`);
  });

  it("IMP-08@poc FR 4: the window of a one-sheet workbook masks the account column", () => {
    expect(maskedTable(window(["Аркуш"]), ANALYSIS).rows[2]!.cells[1]).toBe("…2334");
  });

  it("IMP-08@poc FR 4: in a workbook of several sheets the columns of the parse are not applied", () => {
    const rows = [{ row: 3, cells: ["a", "12345", "b"] }];
    const shown = maskedTable({ ...window(["Один", "Два"]), rows }, ANALYSIS);
    expect(shown.rows[0]!.cells[1]).toBe("12345");
  });

  it("IMP-08@poc FR 4: a header and an example cell of the analysis mask a dotted card number", () => {
    const hypothesis = { value: "other", examples: [{ cell: CARD.join("."), reads: null }] };
    const analysis = {
      table: { headerRow: 1, dataRows: 0, evidence: [] },
      columns: [
        {
          column: 1,
          header: CARD.join("."),
          role: { chosen: hypothesis, alternatives: [], evidence: [] },
        },
      ],
      dates: null,
      numbers: null,
      sign: null,
      currency: { mode: "unknown", code: null, evidence: [] },
    } as unknown as StatementAnalysis;
    const shown = JSON.stringify(maskedAnalysis(analysis));
    expect(shown).toContain(`…${CARD[3]}`);
    expect(shown).not.toContain(CARD[1]);
  });
});
