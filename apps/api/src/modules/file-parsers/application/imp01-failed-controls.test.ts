import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-01@PoC FR 16 «Невдала» part (owner decision 2026-11-29) with IMP-05@PoC FR 1, FR 2: a row the bank marked
 * «Невдала» moved no money, so the control sums of the statement leave it out. Synthetic statements only.
 */
const enc = (s: string) => new TextEncoder().encode(s);
const statement = (closing: string) =>
  parseStatement(
    enc(
      [
        "Вхідний залишок:;1000.00 EUR",
        "Дата;Сума;Опис;Статус",
        "15.03.2026;500.00;Зарплата ТОВ «Вигадка»;Виконано",
        "18.03.2026;-25.00;Кава синтетична;Невдала",
        "20.03.2026;-60.00;Синтетичний переказ;В обробці",
        `Кінцевий залишок:;${closing} EUR`,
      ].join("\n"),
    ),
    { delimiter: ";" },
    { account: { currencies: ["EUR"], multiCurrency: false, kind: "current" } },
  );
const status = (closing: string, kind: string) => {
  return statement(closing).checks.controls.find((c) => c.kind === kind)!;
};

describe("IMP-01@PoC FR 16 «Невдала» part: the control checks leave a failed row out", () => {
  it("IMP-01@PoC FR 16 «Невдала» part: a closing balance that excludes the failed row verifies «початковий + сума рядків = кінцевий»", () => {
    expect(statement("1440.00").events.events.map((e) => e.bankStatus ?? null)).toEqual([
      null,
      "failed",
      "processing",
    ]);
    expect(status("1440.00", "balance-equation").status).toBe("verified");
  });

  it("IMP-05@PoC FR 2, IMP-01@PoC FR 16 «Невдала» part: a closing balance that counts the failed row is still a mismatch, with the difference", () => {
    const check = status("1415.00", "balance-equation");
    expect(check.status).toBe("mismatch");
    expect(check.difference).toBe("-25.00");
  });
});
