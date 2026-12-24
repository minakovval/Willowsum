import { describe, expect, it } from "vitest";
import { isTransferMark, readsYesMarks } from "../domain/index.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * Security review of #2449: a «Тип» column that becomes the transfer mark through one transfer word brings no other row
 * with it — «1», «+», «x» there are codes of an operation, not «yes» (BUD-21@PoC FR 31, IMP-03@main-flows FR 2). Every
 * value and amount is synthetic.
 */
const csv = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\r\n") + "\r\n");
const statement = (header: string, rows: number, value: (i: number) => string) =>
  csv([
    `Дата;Опис;Сума;Валюта;${header}`,
    ...Array.from(
      { length: rows },
      (_, i) => `0${1 + (i % 9)}.10.2026;Магазин ${i % 7};-${10 + (i % 80)},00;EUR;${value(i)}`,
    ),
  ]);
/** The rows the apply writes as marked by the table (import-sessions `apply.ts`: `isTransferMark(mark, true)`). */
const marked = (bytes: Uint8Array) =>
  parseStatement(bytes)
    .events.events.filter((e) => e.transferMark != null && isTransferMark(e.transferMark, true))
    .map((e) => e.row);

describe("sec2449: the codes of an operation-type column are no transfer marks", () => {
  it("BUD-21@poc FR 31: more than 12 codes and one «Transfer» — only the «Transfer» row is marked", () => {
    expect(marked(statement("Тип", 40, (i) => (i === 3 ? "Transfer" : String(1 + (i % 15)))))).toEqual([5]);
  });

  it("BUD-21@poc FR 31: codes and the first «Transfer» past the 1000th row — only the «Transfer» row is marked", () => {
    const value = (i: number) => (i === 1050 ? "Transfer" : ["x", "y", "z"][i % 3]!);
    expect(marked(statement("Type", 1100, value))).toEqual([1052]);
  });

  it("BUD-21@poc FR 31: up to 12 codes in the first rows — the same", () => {
    expect(marked(statement("Тип", 40, (i) => (i === 3 ? "Переказ" : String(1 + (i % 5)))))).toEqual([5]);
  });

  it("IMP-03@main-flows FR 2: a column named «Переказ» keeps its «yes» marks", () => {
    expect(marked(statement("Переказ", 6, (i) => (i === 2 ? "1" : i === 4 ? "так" : "")))).toEqual([4, 6]);
  });

  it("IMP-09@main-flows FR 2: a column the person chose keeps its «yes» marks, but not one named as a kind of operation", () => {
    expect(readsYesMarks("Внутрішній", true)).toBe(true);
    expect(readsYesMarks(null, true)).toBe(true);
    expect(readsYesMarks("Внутрішній", false)).toBe(false);
    expect(readsYesMarks("Тип", true)).toBe(false);
    expect(readsYesMarks("Переказ", false)).toBe(true);
  });

  it("BUD-21@poc FR 31: a transfer word past the characters a row's mark keeps does not take the column's role", () => {
    const value = (i: number) => (i === 3 ? `${"a ".repeat(110)}Transfer` : `Operation ${i % 20}`);
    const rows = Array.from(
      { length: 40 },
      (_, i) => `0${1 + (i % 9)}.03.2026;-${10 + i},00;Магазин ${i % 7};Продукти;${value(i)}`,
    );
    const p = parseHistory(csv(["Дата;Сума;Опис;Категорія;Тип", ...rows]));
    expect(p.columns[4]!.role.chosen.value).not.toBe("transfer-flag");
  });

  const history = (header: string, rows: number, value: (i: number) => string) =>
    parseHistory(
      csv([
        `Дата;Сума;Опис;Категорія;${header}`,
        ...Array.from(
          { length: rows },
          (_, i) => `0${1 + (i % 9)}.03.2026;-${10 + (i % 90)},00;Магазин ${i % 7};Продукти;${value(i)}`,
        ),
      ]),
    ).columns[4]!.role.chosen.value;

  it("BUD-21@poc FR 31: more than 12 codes and no transfer word — the column is no transfer mark", () => {
    expect(history("Тип", 40, (i) => (i % 15 === 0 ? "x" : `K${i % 15}`))).not.toBe("transfer-flag");
  });

  it("BUD-21@poc FR 31: a «Transfer» past the 1000th row does not take a stronger role (the currency) away", () => {
    const value = (i: number) => (i === 1050 ? "Transfer" : ["UAH", "USD", "EUR"][i % 3]!);
    expect(history("Тип валюти", 1100, value)).toBe("currency");
  });
});
