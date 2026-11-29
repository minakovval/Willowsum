import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-01@PoC FR 16, AC8: a row the bank marks «в обробці» or «невдалий» is read with an informational bank status
 * (`bankStatus`: `processing` / `failed`); the status column is no reason to flag the row. Synthetic rows only.
 */
const UAH_ACCOUNT = { account: { currencies: ["UAH"], multiCurrency: false } } as const;
const csv = (rows: readonly (readonly string[])[]) =>
  Buffer.from(rows.map((r) => r.join(";")).join("\r\n") + "\r\n", "utf8");
const HEADER = ["Дата", "Контрагент", "Статус", "Сума в валюті картки (UAH)"];
const ROWS = [
  ["13.03.2026", "Магазин Тест", "Виконано", "-85,00"],
  ["14.03.2026", "Аптека Тест", "В обробці", "-20,00"],
  ["15.03.2026", "Кафе Тест", "Невдала", "-30,00"],
  ["16.03.2026", "Кіоск Тест", "", "-10,00"],
  ["17.03.2026", "Книги Тест", "PENDING", "-5,00"],
  ["18.03.2026", "Квіти Тест", "Declined", "-6,00"],
];
const parse = (rows: readonly (readonly string[])[]) => parseStatement(csv(rows), {}, UAH_ACCOUNT);

describe("IMP-01@PoC FR 16, AC8: the bank's status of a row", () => {
  it("IMP-01@PoC AC8 (marks only; the ledger behaviour of a failed row is an open owner question): a row the bank marks «в обробці» gets bankStatus processing and keeps its amount and no review flag", () => {
    const { events } = parse([HEADER, ...ROWS]).events;
    expect(events[1]!.bankStatus).toBe("processing");
    expect(events[1]!.legs[0]!.amount).toBe("-20.00");
    expect(events[1]!.flags).toEqual([]);
    expect(events[4]!.bankStatus).toBe("processing");
  });

  it("IMP-01@PoC FR 16 (marks only): a row the bank marks «невдалий» gets bankStatus failed; a done or empty status gives none; no row is flagged for its status", () => {
    const { events } = parse([HEADER, ...ROWS]).events;
    expect(events.map((e) => e.bankStatus ?? null)).toEqual([
      null,
      "processing",
      "failed",
      null,
      "processing",
      "failed",
    ]);
    expect(events.flatMap((e) => e.flags)).toEqual([]);
  });
});
