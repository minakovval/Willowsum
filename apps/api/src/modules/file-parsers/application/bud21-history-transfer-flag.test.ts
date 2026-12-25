import { describe, expect, it } from "vitest";
import { analyzeHistoryColumns, analyzeTable, userAnalysisColumns } from "../domain/index.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * BUD-21@poc FR 31 (issue #2296): the operation-type column is read as the transfer mark wherever in the file the first
 * transfer stands and however many different values the column has. Every value and amount is synthetic.
 */
const csv = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\r\n") + "\r\n");

/** Values of a kind of operation that the engine reads as neither a transfer, an expense nor an income. */
const OTHER = Array.from({ length: 60 }, (_, i) => `Operation ${String.fromCharCode(65 + (i % 26))}${i}`);

interface Spec {
  readonly header: string;
  readonly rows: number;
  /** The value of data row `i` (from 0). */
  readonly value: (i: number) => string;
}

const table = ({ header, rows, value }: Spec): string[] => [
  `Дата;Сума;Опис;Категорія;${header}`,
  ...Array.from(
    { length: rows },
    (_, i) => `0${1 + (i % 9)}.03.2026;-${10 + (i % 90)},00;Магазин ${i % 7};Продукти;${value(i)}`,
  ),
];

const file = (spec: Spec) => csv(table(spec));

const TRANSFER = "Transfer";
/** The first transfer stands past the 1000th data row, and again at the end. */
const late = (i: number) => (i === 1100 || i === 1199 ? TRANSFER : "Operation A0");
/** 20 different values, a transfer among them. */
const many = (i: number) => (i === 3 ? TRANSFER : OTHER[i % 20]!);
/** Both at once. */
const both = (i: number) => (i === 1100 || i === 1199 ? TRANSFER : OTHER[i % 20]!);

const role = (p: ReturnType<typeof parseHistory>, column = 5) => p.columns[column - 1]!.role;
const marked = (p: ReturnType<typeof parseHistory>) =>
  p.rows.filter((r) => r.transferMark === TRANSFER).map((r) => r.row);

describe("BUD-21@poc FR 31: the transfer mark of an operation-type column anywhere in the file", () => {
  for (const [name, rows, value, expected] of [
    ["the first «Transfer» past the 1000th data row", 1200, late, [1102, 1201]],
    ["more than 12 different values, «Transfer» among them", 40, many, [5]],
    ["both at once", 1200, both, [1102, 1201]],
  ] as const)
    for (const header of ["Тип", "Type"])
      it(`BUD-21@poc FR 31: «${header}», ${name} — the column is the transfer mark, every transfer row carries it`, () => {
        const p = parseHistory(file({ header, rows, value }));
        expect(role(p).chosen.value).toBe("transfer-flag");
        expect(marked(p)).toEqual(expected);
        expect(p.transfers.values.filter((v) => v.transfer)).toEqual([
          { value: TRANSFER, count: expected.length, transfer: true },
        ]);
        expect(role(p).evidence.find((e) => e.code === "transfer-values")).toMatchObject({
          count: expected.length,
          of: rows,
        });
      });

  it("BUD-21@poc FR 31: more than 50 different values, a rare «Transfer» — it stays among the values shown and suggested", () => {
    const p = parseHistory(
      file({ header: "Тип", rows: 181, value: (i) => (i === 180 ? TRANSFER : OTHER[i % 60]!) }),
    );
    expect(p.transfers.more).toBe(true);
    expect(p.transfers.values).toHaveLength(50);
    expect(p.transfers.values.filter((v) => v.transfer).map((v) => v.value)).toEqual([TRANSFER]);
    expect(p.operationTypes!.values.map((v) => v.value)).toContain(TRANSFER);
  });

  it("BUD-21@poc FR 31: a column recognised from its first 1000 rows stays recognised when the whole file has more than 12 values", () => {
    const value = (i: number) => (i === 2 ? TRANSFER : i < 1000 ? "Operation A0" : OTHER[i % 30]!);
    const p = parseHistory(file({ header: "Тип", rows: 1100, value }));
    expect(role(p).chosen.value).toBe("transfer-flag");
    expect(marked(p)).toEqual([4]);
  });

  for (const header of ["Опис", "Категорія", "Колонка"])
    it(`BUD-21@poc FR 31: «${header}» with many different values and «переказ» does not become the transfer mark`, () => {
      for (const [rows, at] of [
        [40, 3],
        [1200, 1100],
      ] as const) {
        const p = parseHistory(file({ header, rows, value: (i) => (i === at ? "переказ" : OTHER[i % 20]!) }));
        expect(p.columns.map((c) => c.role.chosen.value)).not.toContain("transfer-flag");
      }
    });

  it("BUD-21@poc FR 31: a column read as the transfer mark before keeps it — a «Тип» read only by the whole file does not take it", () => {
    const lines = table({
      header: "Тип;Переказ",
      rows: 40,
      value: (i) => `${many(i)};${i === 7 ? "так" : ""}`,
    });
    const p = parseHistory(csv(lines));
    expect(role(p, 6).chosen.value).toBe("transfer-flag");
    expect(role(p, 5).chosen.value).not.toBe("transfer-flag");
  });

  it("BUD-21@poc FR 31: an unnamed column read as the transfer mark before keeps it beside such a «Тип»", () => {
    const lines = table({
      header: "Тип;Колонка",
      rows: 40,
      value: (i) => `${many(i)};${i === 7 ? "переказ" : "інше"}`,
    });
    const before = parseHistory(csv(lines.map((l, i) => (i === 0 ? l.replace(";Тип;", ";Щось;") : l))));
    const p = parseHistory(csv(lines));
    expect(p.columns.map((c) => c.role.chosen.value === "transfer-flag")).toEqual(
      before.columns.map((c) => c.role.chosen.value === "transfer-flag"),
    );
  });

  it("BUD-21@poc FR 31: a stronger role of the column is not taken away by a «Transfer» in it", () => {
    const value = (i: number) => (i === 3 ? TRANSFER : ["UAH", "USD", "EUR"][i % 3]!);
    const p = parseHistory(file({ header: "Тип валюти", rows: 40, value }));
    expect(role(p).chosen.value).toBe("currency");
  });

  it("BUD-21@poc FR 6: the user's role of a column wins over the engine's find", () => {
    const bytes = file({ header: "Тип", rows: 40, value: many });
    const ignored = parseHistory(bytes, {}, { columns: [{ column: 5, role: "ignore" }] });
    expect(role(ignored).chosen.value).toBe("ignore");
    expect(ignored.rows.every((r) => r.transferMark === null)).toBe(true);
    const moved = parseHistory(bytes, {}, { columns: [{ column: 4, role: "transfer-flag" }] });
    expect(role(moved, 4).chosen.value).toBe("transfer-flag");
    expect(role(moved).chosen.value).not.toBe("transfer-flag");
  });

  it("BUD-21@poc FR 31: the columns' analysis itself, also as the statement wizard asks it", () => {
    const rows = table({ header: "Тип", rows: 1200, value: both }).map((l) => l.split(";"));
    const analysis = analyzeTable(rows, 0, 0);
    expect(analyzeHistoryColumns(rows, 0, 0, analysis)[4]!.role.chosen.value).toBe("transfer-flag");
    expect(userAnalysisColumns(rows, 0, 0, analysis)).toContainEqual({ column: 5, role: "transfer-flag" });
  });

  for (const at of [999, 1000])
    it(`BUD-21@poc FR 31: the first «Transfer» in data row ${at + 1} — the row carries the mark`, () => {
      const p = parseHistory(
        file({ header: "Тип", rows: 1100, value: (i) => (i === at ? TRANSFER : "Operation A0") }),
      );
      expect(marked(p)).toEqual([at + 2]);
    });

  for (const distinct of [12, 13, 50, 51])
    it(`BUD-21@poc FR 31: ${distinct} different values, one of them «Transfer» — every such row carries the mark`, () => {
      const value = (i: number) => (i % distinct === distinct - 1 ? TRANSFER : OTHER[i % distinct]!);
      const p = parseHistory(file({ header: "Type", rows: distinct * 2, value }));
      expect(marked(p)).toEqual([distinct + 1, 2 * distinct + 1]);
      expect(p.transfers.values.filter((v) => v.transfer).map((v) => v.value)).toEqual([TRANSFER]);
    });

  for (const header of ["Type", "Вид операції"])
    for (const [name, rows, at] of [
      ["many values", 40, 3],
      ["a transfer past row 1000", 1200, 1100],
    ] as const)
      it(`BUD-21@poc FR 4, FR 31: «${header}», ${name}, is the file's only description — it stays the description`, () => {
        const bytes = csv([
          `Дата;Сума;Категорія;${header}`,
          ...Array.from(
            { length: rows },
            (_, i) =>
              `0${1 + (i % 9)}.03.2026;-${10 + (i % 90)},00;Продукти;${i === at ? "Transfer to Ivan" : OTHER[i % 20]}`,
          ),
        ]);
        const p = parseHistory(bytes);
        expect(p.missing).toEqual([]);
        expect(p.rows[at]!.description).toBe("Transfer to Ivan");
        expect(role(p, 4).alternatives.map((a) => a.value)).toContain("transfer-flag");
        const statement = parseStatement(bytes, {}, { userColumns: "ignore" });
        expect(statement.events.events[at]!.description).toBe("Transfer to Ivan");
      });
});
