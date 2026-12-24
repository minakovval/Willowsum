import { beforeAll, describe, expect, it } from "vitest";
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

// Every parse starts a real isolated worker thread (production behaviour, not mocked): measured 0.5-1.1 s of
// CPU each on 4 cores under load (load average 13-21), and AC1 makes four of them in a row (3.7-4.6 s), so
// vitest's default 5 s limit left no margin. 30 s is ~6x the measured worst case; the parse's own bound is 60 s.
describe("IMP-06@poc: a recipe applied through the parse worker", { timeout: 30_000 }, () => {
  it("IMP-06@poc AC1: a recipe made of the automatic result, applied again, gives the identical result", async () => {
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

  describe("IMP-06@poc AC11: each aspect of the recipe changes the result as the rule says", () => {
    type Parse = Awaited<ReturnType<typeof run>>;
    let base: Parse;
    beforeAll(async () => {
      base = await run(FILE);
    });
    const amounts = (p: Parse) => p.events.events.map((e) => e.legs[0]?.amount);
    const aspect = (name: string, recipe: unknown, check: (p: Parse) => void) =>
      it(`IMP-06@poc AC11: ${name}`, async () => {
        expect(amounts(base)).toEqual(["120.50", "5.00", "300.00"]);
        check(await run(FILE, recipe));
      });

    aspect("encoding", { file: { encoding: "windows-1252" } }, (p) => {
      expect(p.reading.encoding.chosen).toMatchObject({ encoding: "windows-1252", reason: "recipe" });
      expect(base.reading.encoding.chosen.encoding).not.toBe("windows-1252");
    });
    aspect("delimiter", { file: { delimiter: "," } }, (p) =>
      expect(p.reading.delimiter.chosen).toMatchObject({ delimiter: ",", reason: "recipe" }),
    );
    aspect("header row and skipped rows", { file: { skipRows: 1, headerRow: 2 } }, (p) => {
      expect(p.analysis.table.headerRow).toBe(2);
      expect(p.recipe!.notes).toContainEqual({ row: 1, note: "skipped-by-recipe" });
      expect(p.recipe!.changed).toContain("file");
    });
    aspect("footer rows", { file: { footerRows: 1 } }, (p) => {
      expect(p.events.events.map((e) => e.row)).toEqual([3, 4, 5]);
      expect(p.recipe!.notes).toEqual([{ row: 6, note: "skipped-by-recipe" }]);
    });
    aspect("column roles", { columns: [{ column: 4, role: "counterparty" }] }, (p) => {
      expect(p.events.events.map((e) => e.counterparty)).toEqual(["Кава", "Хліб, чек №77", "Зарплата"]);
      expect(p.recipe!.changed).toEqual(["columns"]);
    });
    aspect("date order", { dates: { order: "mdy" } }, (p) => {
      expect(p.events.events.map((e) => e.date)).toEqual([null, null, null]);
      expect(p.recipe!.changed).toEqual(["dates"]);
    });
    aspect("number format", { numbers: { decimalSeparator: ".", thousandsSeparator: "," } }, (p) => {
      expect(amounts(p)).not.toEqual(amounts(base));
      expect(p.recipe!.changed).toEqual(["numbers"]);
    });
    aspect(
      "sign by an indicator column",
      { sign: { mode: "indicator", column: 5, outValues: ["вихід"], inValues: ["вхід"] } },
      (p) => {
        expect(amounts(p)).toEqual(["-120.50", "-5.00", "300.00"]);
        expect(p.recipe!.changed).toEqual(["sign"]);
      },
    );
    aspect("fixed currency", { currency: { mode: "fixed", code: "PLN" } }, (p) => {
      expect(p.events.events.map((e) => e.currency)).toEqual(["PLN", "PLN", "PLN"]);
      expect(p.recipe!.changed).toEqual(["currency"]);
    });
    aspect("filters", { filters: { ignoreRows: ["^Разом", "^Зарплата"] } }, (p) => {
      expect(p.events.events.map((e) => e.row)).toEqual([3, 4]);
      expect(p.recipe!.notes.map((n) => n.row)).toEqual([5, 6]);
    });
    aspect(
      "field extraction",
      { extract: [{ column: 4, pattern: "чек №(\\d+)", group: 1, target: "reference" }] },
      (p) => {
        expect(p.events.events.map((e) => e.reference)).toEqual([null, "77", null]);
        expect(p.recipe!.changed).toEqual(["extract"]);
      },
    );
  });

  it("IMP-06@poc EC2: the sheet and the time zone are kept in the recipe but not applied", async () => {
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

describe(
  "IMP-06@poc FR 4, IMP-05@poc FR 7: amounts with their own decimal mark (#2278)",
  { timeout: 30_000 },
  () => {
    it("IMP-06@poc AC1: a recipe made of the automatic result names no one number format and gives the same amounts again", async () => {
      const file = [
        "Date;Description;Amount;Balance",
        "2026-11-13;Synthetic 0;-1,234;5598.766",
        "2026-11-14;Synthetic 1;-203,343;5395.423",
      ];
      const auto = await run(file);
      const recipe = valid(recipeFromAnalysis(auto.analysis, auto.reading));
      expect(recipe.numbers).toBeUndefined();
      const again = await run(file, recipe);
      expect(again.events.events.map((e) => e.legs[0]?.amount)).toEqual(["-1.234", "-203.343"]);
    });
  },
);
