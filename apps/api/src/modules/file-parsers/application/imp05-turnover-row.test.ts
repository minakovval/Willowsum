import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * #1124 (acceptance pass #1122, S2): a Raiffeisen Україна statement read without its library template ended with the
 * summary row «Обороти;;;<debits>;<credits>;» read as an operation — «1 відхилено» with a foreign amount, 110 rows
 * against the file's 109. IMP-05@PoC FR 1: the debit and credit totals come from a «Разом» row or from the debit and
 * credit columns of the summary row, and a row that holds a figure is not an operation. «Обороти» (turnover) is that
 * summary row in Ukrainian bank statements. Every row and number below is synthetic.
 */
const csv = (rows: readonly (readonly string[])[]) =>
  new TextEncoder().encode(rows.map((r) => r.join(";")).join("\r\n") + "\r\n");
const UAH: StatementOptions = { account: { currencies: ["UAH"], multiCurrency: false } };

const PREAMBLE = [
  ["Виписка по рахунку", "UA000000000000000000000000001"],
  ["Період", "01.03.2026 - 31.03.2026"],
  ["Валюта", "UAH"],
  ["Вхідний залишок", "1 000,00"],
];
const HEADER = ["Дата операції", "Дата проведення", "Опис операції", "Дебет", "Кредит", "Залишок"];
const OPERATIONS = [
  ["02.03.2026", "02.03.2026", "Вигаданий супермаркет 001", "120,50", "", "879,50"],
  ["05.03.2026", "05.03.2026", "Заробітна плата ТОВ «Синтетика»", "", "2 500,00", "3 379,50"],
  ["09.03.2026", "10.03.2026", "Синтетична аптека 002", "79,50", "", "3 300,00"],
  // Eight more small payments: 3 290,00 down to 3 220,00.
  ...Array.from({ length: 8 }, (_, i) => {
    const day = `${11 + i}.03.2026`;
    return [day, day, `Тестова кав'ярня ${i + 1}`, "10,00", "", `${3290 - i * 10},00`];
  }),
];
const ROWS = Array.from({ length: 11 }, (_, i) => 6 + i);
const parse = (footer: readonly (readonly string[])[]) =>
  parseStatement(csv([...PREAMBLE, HEADER, ...OPERATIONS, ...footer]), {}, UAH);
const control = (p: ReturnType<typeof parse>, kind: string) =>
  p.checks.controls.find((c) => c.kind === kind)!;

describe("IMP-05@PoC FR 1: the summary row «Обороти» is a figure, not an operation (#1124)", () => {
  it("IMP-05@PoC FR 1: «Обороти» and «Вихідний залишок» after the table — 11 operations read, the totals and the closing balance verified", () => {
    const p = parse([
      ["Обороти", "", "", "280,00", "2 500,00", ""],
      ["Вихідний залишок", "", "", "", "", "3 220,00"],
    ]);
    expect(p.events.events.map((e) => e.row)).toEqual(ROWS);
    expect(p.checks.figures.debitTotal).toBe("280.00");
    expect(p.checks.figures.creditTotal).toBe("2500.00");
    expect(p.checks.figures.closing).toBe("3220.00");
    expect(p.checks.figures.rows).toEqual([2, 4, 17, 18]);
    for (const kind of ["debit-total", "credit-total", "closing-balance", "balance-equation"])
      expect(control(p, kind).status, kind).toBe("verified");
    expect(p.checks.flags.map((f) => f.code)).not.toContain("checksum-mismatch");
  });

  it("IMP-05@PoC FR 1: «Оборот» and «Обороти за період» are read the same way; a total that disagrees is a mismatch, never an operation", () => {
    for (const label of ["Оборот", "Обороти за період", "ОБОРОТИ:"]) {
      const p = parse([[label, "", "", "280,00", "2 500,00", ""]]);
      expect(
        p.events.events.map((e) => e.row),
        label,
      ).toEqual(ROWS);
      expect(control(p, "debit-total").status, label).toBe("verified");
    }
    const wrong = parse([["Обороти", "", "", "290,00", "2 500,00", ""]]);
    expect(wrong.events.events.map((e) => e.row)).toEqual(ROWS);
    expect(control(wrong, "debit-total")).toMatchObject({
      status: "mismatch",
      declared: "290.00",
      computed: "280.00",
    });
  });

  it("IMP-05@PoC FR 1: an operation whose description starts with «Оборот» stays an operation (it has a date)", () => {
    const p = parseStatement(
      csv([
        ...PREAMBLE,
        HEADER,
        ...OPERATIONS,
        ["20.03.2026", "20.03.2026", "Оборотні кошти ФОП Тест", "", "100,00", "3 320,00"],
      ]),
      {},
      UAH,
    );
    expect(p.events.events.map((e) => e.row)).toEqual([...ROWS, 17]);
  });
  it("IMP-05@PoC FR 1: an undated row whose text only starts with «Оборот» («Оборотні кошти…») is no figure: it stays a row of the statement, never a silently dropped total", () => {
    const p = parse([
      ["Оборотні кошти ФОП Тест", "", "", "", "100,00", ""],
      ["Обороти", "", "", "280,00", "2 500,00", ""],
    ]);
    expect(p.events.events.map((e) => e.row)).toEqual([...ROWS, 17]);
    expect(p.checks.figures.rows).not.toContain(17);
    expect(p.checks.figures.creditTotal).toBe("2500.00");
    expect(p.checks.figures.rows).toContain(18);
  });
});
