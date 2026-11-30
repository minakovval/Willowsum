import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";

/**
 * BUD-21@PoC FR 4, FR 6, FR 27: the roles of the columns as the step «Перевірка розпізнавання» shows them in «Як прочитано
 * файл», on a bank's history file of many columns — the date in separate day, month and year columns and in a column of
 * dates and times (a time only in some rows), an operation number, amounts in two currencies, a rate, a fee, a balance,
 * an MCC and a column empty in every row. Every header, name and amount is synthetic.
 */
const csv = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\r\n") + "\r\n");
const two = (n: number) => String(n).padStart(2, "0");
const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 86_400_000);
const dmy = (i: number) =>
  `${two(day(i).getUTCDate())}.${two(day(i).getUTCMonth() + 1)}.${day(i).getUTCFullYear()}`;

const HEADERS = [
  "Номер операції",
  "День",
  "Місяць",
  "Рік",
  "Дата і час операції",
  "Примітка",
  "Опис операції",
  "Тип",
  "Категорія",
  "Деталі",
  "Сума",
  "Мерчант",
  "MCC",
  "Сума у валюті операції",
  "Курс",
  "Сума у валюті картки",
  "Комісія (грн)",
  "Кешбек (грн)",
  "Залишок після операції",
  "Валюта операції",
  "Коментар",
];

/**
 * 1 200 rows; «Дата і час операції» holds only a time in every fourth row; «Коментар» is empty in every row, or (`late`)
 * only in the first 1 000 rows the engine samples.
 */
function bankHistory(late = false): Uint8Array {
  const lines = [HEADERS.join(";")];
  for (let i = 0; i < 1200; i++) {
    const kind = i % 10 === 0 ? "Income" : i % 10 === 1 ? "Transfer" : "Expence";
    const amount = kind === "Income" ? `${900 + (i % 5)},00` : `-${40 + (i % 30)},50`;
    lines.push(
      [
        `op-${100000 + i}`,
        day(i).getUTCDate(),
        day(i).getUTCMonth() + 1,
        day(i).getUTCFullYear(),
        i % 4 === 3 ? "12:30:00" : `${dmy(i)} 12:30:00`,
        i % 3 === 0 ? "—" : i % 3 === 1 ? "н/д" : "Примітка банку",
        `Синтетична крамниця ${i % 9}`,
        kind,
        ["Продукти", "Кафе", "Транспорт"][i % 3],
        i % 4 === 0 ? "Деталі платежу" : "—",
        amount,
        `Вигаданий мерчант ${i % 7}`,
        i % 2 === 0 ? "5411" : "—",
        i % 5 === 0 ? `-${3 + (i % 4)},10` : "—",
        i % 5 === 0 ? "41,2000" : "—",
        amount,
        i % 50 === 0 ? "5,00" : "—",
        i % 20 === 0 ? "1,20" : "—",
        `${10000 + i},00`,
        i % 5 === 0 ? "EUR" : "UAH",
        late && i >= 1000 ? "примітка" : "",
      ].join(";"),
    );
  }
  return csv(lines);
}

const roleOf = (p: ReturnType<typeof parseHistory>, header: string) =>
  p.columns.find((c) => c.header === header)!.role;

describe("BUD-21@PoC FR 27: the columns of the chosen source of the date show the role «дата»", () => {
  it("BUD-21@PoC FR 27: the date made of «День», «Місяць», «Рік» — each of the three columns has the role «дата» with the part it gives, not «не використовувати»", () => {
    const p = parseHistory(bankHistory());
    expect(p.dateSource).toMatchObject({ chosen: [2, 3, 4], user: false });
    expect(p.rows.every((r) => r.date !== null)).toBe(true);
    const parts = ["День", "Місяць", "Рік"].map((h) => roleOf(p, h));
    expect(parts.map((r) => r.chosen.value)).toEqual(["date", "date", "date"]);
    expect(parts.map((r) => r.evidence.find((e) => e.code === "date-part"))).toEqual([
      { code: "date-part", column: 2, word: "day", count: 1200, of: 1200 },
      { code: "date-part", column: 3, word: "month", count: 1200, of: 1200 },
      { code: "date-part", column: 4, word: "year", count: 1200, of: 1200 },
    ]);
    // The source not chosen is no date: the question offers it.
    expect(roleOf(p, "Дата і час операції").chosen.value).toBe("ignore");
  });

  it("BUD-21@PoC FR 27: one column chosen as the source of the date — that column has the role «дата», no part", () => {
    const p = parseHistory(bankHistory(), {}, { dateSource: [5] });
    expect(roleOf(p, "Дата і час операції").chosen.value).toBe("date");
    expect(roleOf(p, "День").chosen.value).toBe("ignore");
    expect(p.columns.flatMap((c) => c.role.evidence).some((e) => e.code === "date-part")).toBe(false);
  });

  it("BUD-21@PoC FR 6: the user gives a column of the date's parts another role — that source is gone, the date comes from the other one", () => {
    const p = parseHistory(bankHistory(), {}, { columns: [{ column: 2, role: "ignore" }] });
    expect(p.dateSource!.chosen).toEqual([5]);
    expect(roleOf(p, "День").chosen.value).toBe("ignore");
    expect(roleOf(p, "Дата і час операції").chosen.value).toBe("date");
  });

  it("BUD-21@PoC FR 6: the user gives the only date column «не використовувати» — it stays so, and the date is missing", () => {
    const lines = ["Дата;Сума;Опис;Категорія", "01.03.2026;-5,00;Кава;Кафе", "02.03.2026;-6,00;Кава;Кафе"];
    const p = parseHistory(csv(lines), {}, { columns: [{ column: 1, role: "ignore" }] });
    expect(p.columns[0]!.role.chosen.value).toBe("ignore");
    expect(p.missing).toContain("date");
  });
});

describe("BUD-21@PoC FR 4: the evidence of a column with nothing in it", () => {
  it("BUD-21@PoC FR 4: a column empty in every data row has the evidence «порожня колонка» with the rows it was read in", () => {
    const p = parseHistory(bankHistory());
    const comment = roleOf(p, "Коментар");
    expect(comment.chosen.value).toBe("ignore");
    expect(comment.evidence.find((e) => e.code === "empty-column")).toEqual({
      code: "empty-column",
      column: 21,
      count: 0,
      of: 1200,
    });
    expect(p.columns.filter((c) => c.role.evidence.some((e) => e.code === "empty-column"))).toHaveLength(1);
  });

  it("BUD-21@PoC FR 4: a column empty only in the rows the engine samples is not called empty", () => {
    const p = parseHistory(bankHistory(true));
    expect(roleOf(p, "Коментар").evidence.some((e) => e.code === "empty-column")).toBe(false);
  });
});
