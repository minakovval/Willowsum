import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * BUD-01@PoC FR 4, AC1 (import part): a statement's merchant category code and the bank's own category are columns with
 * roles of their own, read into each row's event (`mcc`, `bankCategory`), so module categorization can use them when
 * the transaction is created. Synthetic rows only.
 */
const UAH_ACCOUNT = { account: { currencies: ["UAH"], multiCurrency: false } } as const;
const csv = (rows: readonly (readonly string[])[]) =>
  Buffer.from(rows.map((r) => r.join(";")).join("\r\n") + "\r\n", "utf8");
const HEADER = ["Дата", "Контрагент", "MCC", "Категорія банку", "Сума в валюті картки (UAH)"];
const ROWS = [
  ["13.03.2026", "Магазин Тест", "5411", "Супермаркети", "-85,00"],
  ["14.03.2026", "Аптека Тест", "0742", "", "-20,00"],
  ["15.03.2026", "Без коду", "", "Кафе і ресторани", "-30,00"],
];
const parse = (rows: readonly (readonly string[])[]) => parseStatement(csv(rows), {}, UAH_ACCOUNT);

describe("BUD-01@PoC AC1: the bank's category and the MCC of a statement are read", () => {
  it("BUD-01@PoC AC1: a column «MCC» takes the role mcc and «Категорія банку» the role bank-category, each with its header word as evidence", () => {
    const { analysis } = parse([HEADER, ...ROWS]);
    const by = (n: number) => analysis.columns.find((c) => c.column === n)!.role;
    expect(by(3).chosen.value).toBe("mcc");
    expect(by(4).chosen.value).toBe("bank-category");
    expect(by(3).evidence).toContainEqual(expect.objectContaining({ code: "header-word", word: "mcc" }));
    // The code is no money, whatever it looks like (#694): no money role among its alternatives.
    expect([by(3).chosen, ...by(3).alternatives].map((h) => h.value)).not.toContain("amount");
    expect(analysis.columns.find((c) => c.column === 5)!.role.chosen.value).toBe("amount");
  });

  it("BUD-01@PoC AC1: each row's event carries its MCC (four digits, a leading zero kept) and its bank category as printed, null where the row has none", () => {
    const { events } = parse([HEADER, ...ROWS]).events;
    expect(events.map((e) => [e.mcc, e.bankCategory])).toEqual([
      ["5411", "Супермаркети"],
      ["0742", null],
      [null, "Кафе і ресторани"],
    ]);
  });

  it("BUD-01@PoC AC1: a bare «Категорія» column is not the bank's category (it is the user's own in a history file); a file with neither column reads null", () => {
    const bare = parse([
      ["Дата", "Контрагент", "Категорія", "Сума в валюті картки (UAH)"],
      ["13.03.2026", "Магазин Тест", "Супермаркети", "-85,00"],
    ]);
    expect(bare.analysis.columns.some((c) => c.role.chosen.value === "bank-category")).toBe(false);
    const none = parse([
      ["Дата", "Контрагент", "Сума в валюті картки (UAH)"],
      ["13.03.2026", "Магазин Тест", "-85,00"],
    ]);
    expect(none.events.events.map((e) => [e.mcc, e.bankCategory])).toEqual([[null, null]]);
  });
});
