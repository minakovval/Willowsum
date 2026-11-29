import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { FULL_RECIPE } from "../domain/recipe.test-helper.ts";
import { readOptionsOf, recipeFromAnalysis, rulesOf, validateRecipe } from "./index.ts";

const parser = isolatedStatementParser();
const valid = (input: unknown) => {
  const checked = validateRecipe(input);
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  return checked.recipe;
};
const run = (lines: readonly string[], recipe?: unknown, statement: object = {}) => {
  const r = recipe === undefined ? null : valid({ schemaVersion: 1, ...(recipe as object) });
  return parser.parse(new TextEncoder().encode(lines.join("\n")), r ? readOptionsOf(r) : {}, {
    ...statement,
    ...(r ? { rules: rulesOf(r) } : {}),
  });
};

const FILE = [
  "Банк «Тест»",
  "Дата;Сума;Валюта;Опис;Напрям",
  "13.03.2026;120,50;EUR;Кава;вихід",
  "14.03.2026;5,00;EUR;Хліб, чек №77;вихід",
  "15.03.2026;300,00;EUR;Зарплата;вхід",
  "Разом;;;;",
];

describe("IMP-06@PoC: a recipe applied through the parse worker", () => {
  it("IMP-06@PoC AC1: a recipe made of the automatic result, applied again, gives the identical result", async () => {
    const auto = await run(FILE);
    const recipe = valid(recipeFromAnalysis(auto.analysis, auto.reading));
    const again = await run(FILE, recipe);
    expect(again.analysis).toEqual(auto.analysis);
    expect(again.events).toEqual(auto.events);
    expect(again.checks).toEqual(auto.checks);
    expect(again.recipe!.changed).toEqual([]);
    // A file with debit and credit columns and an indicator column: the same.
    const debit = ["Дата;Дебет;Кредит;Валюта", "13.03.2026;120,50;;EUR", "14.03.2026;;300,00;EUR"];
    const a = await run(debit);
    const b = await run(debit, valid(recipeFromAnalysis(a.analysis, a.reading)));
    expect({ analysis: b.analysis, events: b.events }).toEqual({ analysis: a.analysis, events: a.events });
  });

  it("IMP-06@PoC AC11: each aspect of the recipe — encoding, delimiter, header row, skipped rows, footer, roles, dates, numbers, sign, currency, filters, extraction — changes the result as the rule says", async () => {
    const base = await run(FILE);
    const amounts = (p: typeof base) => p.events.events.map((e) => e.legs[0]?.amount);
    expect(amounts(base)).toEqual(["120.50", "5.00", "300.00"]);

    const encoding = await run(FILE, { file: { encoding: "windows-1252" } });
    expect(encoding.reading.encoding.chosen).toMatchObject({ encoding: "windows-1252", reason: "recipe" });
    expect(base.reading.encoding.chosen.encoding).not.toBe("windows-1252");

    const delimiter = await run(FILE, { file: { delimiter: "," } });
    expect(delimiter.reading.delimiter.chosen).toMatchObject({ delimiter: ",", reason: "recipe" });

    const header = await run(FILE, { file: { skipRows: 1, headerRow: 2 } });
    expect(header.analysis.table.headerRow).toBe(2);
    expect(header.recipe!.notes).toContainEqual({ row: 1, note: "skipped-by-recipe" });
    expect(header.recipe!.changed).toContain("file");

    const footer = await run(FILE, { file: { footerRows: 1 } });
    expect(footer.events.events.map((e) => e.row)).toEqual([3, 4, 5]);
    expect(footer.recipe!.notes).toEqual([{ row: 6, note: "skipped-by-recipe" }]);

    const roles = await run(FILE, { columns: [{ column: 4, role: "counterparty" }] });
    expect(roles.events.events.map((e) => e.counterparty)).toEqual(["Кава", "Хліб, чек №77", "Зарплата"]);
    expect(roles.recipe!.changed).toEqual(["columns"]);

    const dates = await run(FILE, { dates: { order: "mdy" } });
    expect(dates.events.events.map((e) => e.date)).toEqual([null, null, null]);
    expect(dates.recipe!.changed).toEqual(["dates"]);

    const numbers = await run(FILE, { numbers: { decimalSeparator: ".", thousandsSeparator: "," } });
    expect(amounts(numbers)).not.toEqual(amounts(base));
    expect(numbers.recipe!.changed).toEqual(["numbers"]);

    const sign = await run(FILE, {
      sign: { mode: "indicator", column: 5, outValues: ["вихід"], inValues: ["вхід"] },
    });
    expect(amounts(sign)).toEqual(["-120.50", "-5.00", "300.00"]);
    expect(sign.recipe!.changed).toEqual(["sign"]);

    const currency = await run(FILE, { currency: { mode: "fixed", code: "PLN" } });
    expect(currency.events.events.map((e) => e.currency)).toEqual(["PLN", "PLN", "PLN"]);
    expect(currency.recipe!.changed).toEqual(["currency"]);

    const filters = await run(FILE, { filters: { ignoreRows: ["^Разом", "^Зарплата"] } });
    expect(filters.events.events.map((e) => e.row)).toEqual([3, 4]);
    expect(filters.recipe!.notes.map((n) => n.row)).toEqual([5, 6]);

    const extract = await run(FILE, {
      extract: [{ column: 4, pattern: "чек №(\\d+)", group: 1, target: "reference" }],
    });
    expect(extract.events.events.map((e) => e.reference)).toEqual([null, "77", null]);
    expect(extract.recipe!.changed).toEqual(["extract"]);
  });

  it("IMP-06@PoC EC2: the sheet and the time zone are kept in the recipe but not applied", async () => {
    const recipe = valid(FULL_RECIPE);
    expect(recipe.file!.sheet).toBe("Виписка");
    expect(recipe.dates!.timeZone).toBe("Europe/Kyiv");
    expect(Object.keys(readOptionsOf(recipe))).not.toContain("sheet");
    expect(JSON.stringify(rulesOf(recipe))).not.toMatch(/sheet|timeZone|Kyiv|Виписка/);
    const plain = await run(FILE);
    const withZone = await run(FILE, { file: { sheet: "Лист2" }, dates: { timeZone: "Pacific/Auckland" } });
    expect(withZone.events).toEqual(plain.events);
    expect(withZone.recipe!.changed).toEqual([]);
  });
});
