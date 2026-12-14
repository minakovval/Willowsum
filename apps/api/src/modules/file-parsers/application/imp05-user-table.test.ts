import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";
import type { StatementOptions } from "../domain/index.ts";

/** IMP-05@main-flows AC 3, EC 1: «залишок не перевірявся» is for a statement, never for a user's table. Synthetic rows. */
const enc = (s: string) => new TextEncoder().encode(s);
const parse = (lines: readonly string[], statement: StatementOptions = {}) =>
  parseStatement(enc(lines.join("\n")), { delimiter: ";" }, statement);
const codes = (p: ReturnType<typeof parse>) => p.checks.flags.map((f) => f.code);

const TABLE = [
  "Дата;Сума;Категорія;Опис",
  "13.03.2026;-1,00;Продукти;А",
  "14.03.2026;-2,00;Транспорт;Б",
  "15.03.2026;-3,00;Продукти;В",
];

describe("IMP-05@main-flows AC3: a user's table without any balance", () => {
  it("IMP-05@main-flows AC3: a table with the user's column of categories and no balance has no «залишок не перевірявся»", () => {
    expect(codes(parse(TABLE))).not.toContain("balance-not-checked");
  });

  it("IMP-05@main-flows EC1: a statement without its figures still has «залишок не перевірявся»", () => {
    const p = parse(["Дата;Сума;Опис", "13.03.2026;-1,00;А", "14.03.2026;-2,00;Б"]);
    expect(p.checks.flags).toEqual([{ code: "balance-not-checked", severity: "review" }]);
  });

  it("IMP-05@main-flows EC1: the same file imported as a statement (the user's columns ignored) is a statement again", () => {
    expect(codes(parse(TABLE, { userColumns: "ignore" }))).toContain("balance-not-checked");
  });
});
