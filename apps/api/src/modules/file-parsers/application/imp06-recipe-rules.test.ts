import { describe, expect, it } from "vitest";
import type { ParseRules } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const parse = (lines: readonly string[], rules?: ParseRules, statement = {}) =>
  parseStatement(bytes(lines), {}, { ...statement, ...(rules ? { rules } : {}) });

// Days over 12 settle the date order; the amounts are printed with a comma.
const FILE = [
  "Дата;Сума;Валюта;Опис;Статус",
  "13.03.2026;-120,50;EUR;Кава;проведено",
  "14.03.2026;-5,00;EUR;Хліб;проведено",
  "15.03.2026;0,00;EUR;Перевірка;проведено",
  "16.03.2026;300,00;EUR;Зарплата;скасовано",
  "Разом;;;;",
];
// No day over 12: the engine only assumes day-month (FR 12).
const AMBIGUOUS = ["Дата;Сума", "01.02.2026;-1,50", "03.04.2026;-2,50", "05.06.2026;-3,50"];

describe("IMP-06@PoC: the recipe's overrides over the engine's decisions", () => {
  it("IMP-06@PoC FR 4: an override applies only where it differs, and a rule equal to an uncertain guess clears its flags", () => {
    const auto = parse(AMBIGUOUS);
    expect(auto.analysis.dates!.flags).toEqual(["date-order-assumed"]);
    const same = parse(AMBIGUOUS, { dates: { order: "dmy" } });
    expect(same.analysis.dates!.chosen).toEqual(auto.analysis.dates!.chosen);
    expect(same.analysis.dates!.flags).toEqual([]);
    expect(same.recipe!.changed).toEqual([]);
    expect(same.events.events.map((e) => e.date)).toEqual(auto.events.events.map((e) => e.date));
    const other = parse(AMBIGUOUS, { dates: { order: "mdy" } });
    expect(other.events.events.map((e) => e.date)).toEqual(["2026-01-02", "2026-03-04", "2026-05-06"]);
    expect(other.recipe!.changed).toEqual(["dates"]);
    // Numbers: the same rule for «1,200»-style integers.
    const ints = [
      "Дата;Сума",
      "13.03.2026;1,200",
      "14.03.2026;2,500",
      "15.03.2026;3,100",
      "16.03.2026;4,300",
    ];
    expect(parse(ints).analysis.numbers!.flags).toEqual(["ambiguous-integer"]);
    const decimals = parse(ints, { numbers: { ambiguousIntegers: "decimals" } });
    expect(decimals.analysis.numbers!.flags).toEqual([]);
    expect(decimals.events.events[0]!.legs[0]!.amount).toBe("1.200");
    expect(
      parse(ints, { numbers: { ambiguousIntegers: "thousands" } }).events.events[0]!.legs[0]!.amount,
    ).toBe("1200");
  });

  it("IMP-06@PoC AC5: column 2 as the amount with the sign «invert» flips the amounts and the result names the group «sign»", () => {
    const auto = parse(FILE);
    const flipped = parse(FILE, { columns: [{ column: 2, role: "amount" }], sign: { mode: "invert" } });
    expect(auto.events.events.map((e) => e.legs[0]!.amount)).toEqual(["-120.50", "-5.00", "0.00", "300.00"]);
    expect(flipped.events.events.map((e) => e.legs[0]!.amount)).toEqual([
      "120.50",
      "5.00",
      "0.00",
      "-300.00",
    ]);
    expect(flipped.recipe!.changed).toContain("sign");
    expect(flipped.recipe!.changed).not.toContain("columns");
    expect(auto.recipe).toBeNull();
  });

  it("IMP-06@PoC AC6: the filter «ignore rows starting with Разом» keeps them in the result as notes «filtered by the recipe»", () => {
    const parsed = parse(FILE, { filters: { ignoreRows: ["^Разом"] } });
    expect(parsed.recipe!.notes).toEqual([{ row: 6, note: "filtered-by-recipe" }]);
    expect(parsed.events.events.some((e) => e.row === 6)).toBe(false);
    expect(parsed.recipe!.changed).toEqual(["filters"]);
  });

  it("IMP-06@PoC FR 5: skipped rows, footer rows, statuses and zero amounts stay as notes, nothing vanishes", () => {
    const text = ["Банк «Тест»", ...FILE];
    const parsed = parseStatement(
      bytes(text),
      { skipRows: 1 },
      {
        rules: {
          file: { footerPattern: "^Разом" },
          filters: { statusColumn: 5, skipStatuses: ["Скасовано"], skipZeroAmounts: true },
        },
      },
    );
    expect(parsed.recipe!.notes).toEqual([
      { row: 1, note: "skipped-by-recipe" },
      { row: 5, note: "filtered-by-recipe" },
      { row: 6, note: "filtered-by-recipe" },
      { row: 7, note: "skipped-by-recipe" },
    ]);
    expect(parsed.events.events.map((e) => e.row)).toEqual([3, 4]);
    expect(parsed.recipe!.changed).toEqual(["file", "filters"]);
  });

  it("IMP-06@PoC FR 6: the result tells whether the format fingerprint matched, the groups that changed and the unusable rules", () => {
    const fp = parse(FILE).reading.format!.fingerprint;
    expect(parse(FILE, { expectedFingerprint: fp }).recipe!.format).toBe("match");
    expect(parse(FILE, { expectedFingerprint: "fp1:other" }).recipe!.format).toBe("changed");
    expect(parse(FILE, {}).recipe!.format).toBe("unknown");
    const warned = parse(FILE, {
      columns: [
        { column: 2, role: "amount", header: "Сума" },
        { column: 4, role: "description", header: "Контрагент" },
        { column: 40, role: "reference" },
      ],
      filters: { ignoreRows: ["(Разом"] },
      sign: { mode: "indicator", column: 5 },
    });
    expect(warned.recipe!.warnings).toEqual([
      { code: "pattern-unusable", path: "filters.ignoreRows[0]" },
      { code: "header-mismatch", path: "columns[1].header" },
      { code: "column-out-of-range", path: "columns[2].column" },
      { code: "indicator-unrecognized", path: "sign.column" },
    ]);
    const headerless = parse(["01.03.2026;-1,50", "02.03.2026;-2,50"], {
      columns: [{ column: 1, role: "date", header: "Дата" }],
    });
    expect(headerless.recipe!.warnings).toContainEqual({
      code: "header-row-not-found",
      path: "file.headerRow",
    });
  });

  it("IMP-06@PoC AC10: the year 2031 at the current 2026 is flagged «implausible year» with confidence at most 0.5", () => {
    const lines = ["Дата;Сума", "13.03.2031;-1,50", "14.03.2028;-2,50"];
    const parsed = parse(lines, undefined, { today: "2026-11-29" });
    const [far, near] = parsed.events.events;
    expect(far!.flags).toContain("year-implausible");
    expect(far!.dateConfidence).toBeLessThanOrEqual(0.5);
    expect(near!.flags).not.toContain("year-implausible");
    expect(near!.dateConfidence).toBeUndefined();
    // The engine reads no clock: without the server's date nothing is judged.
    expect(parse(lines).events.events[0]!.flags).not.toContain("year-implausible");
  });

  it("IMP-06@PoC FR 10: a two-digit year is read in a window ending 2 years after the base year", () => {
    const lines = ["Дата;Сума", "13.03.26;-1,50", "14.03.28;-2,50", "15.03.29;-3,50"];
    const dates = (statement: object, rules?: ParseRules) =>
      parse(lines, rules, statement).events.events.map((e) => e.date);
    expect(dates({ today: "2026-11-29" })).toEqual(["2026-03-13", "2028-03-14", "1929-03-15"]);
    expect(dates({ today: "2026-11-29" }, { dates: { baseYear: 2040 } })).toEqual([
      "2026-03-13",
      "2028-03-14",
      "2029-03-15",
    ]);
  });

  it("IMP-06@PoC AC9: the same file twice gives the same result, byte for byte, with a recipe and the server's date", () => {
    const rules: ParseRules = {
      sign: { mode: "invert" },
      filters: { ignoreRows: ["^Разом"] },
      expectedFingerprint: null,
    };
    const run = () => JSON.stringify(parse(FILE, rules, { today: "2026-11-29" }));
    expect(run()).toBe(run());
  });

  it("IMP-06@PoC FR 13: a broker's trade log is read as an ordinary table in the PoC, with no «not a statement» verdict (v2)", () => {
    const parsed = parse([
      "Дата;Тікер;Кількість;Ціна",
      "13.03.2026;AAPL;10;190,50",
      "14.03.2026;MSFT;5;410,00",
    ]);
    expect(Object.keys(parsed.analysis).sort()).toEqual([
      "columns",
      "currency",
      "dates",
      "numbers",
      "sign",
      "table",
    ]);
    expect(parsed.checks.flags.map((f) => f.code as string)).not.toContain("not-a-statement");
    expect(parsed.events.events).toHaveLength(2);
  });

  it("IMP-06@PoC FR 1: extraction, fixed currency and a currency from a row of the header apply to the rows", () => {
    const parsed = parse(
      [
        "Валюта звіту: PLN",
        "Дата;Сума;Опис",
        "13.03.2026;-1,50;Оплата, чек №4521",
        "14.03.2026;-2,50;Оплата",
      ],
      {
        currency: { mode: "row", pattern: "Валюта звіту: ([A-Z]{3})" },
        extract: [{ column: 3, pattern: "чек №(\\d+)", group: 1, target: "reference" }],
      },
    );
    expect(parsed.events.events.map((e) => e.reference)).toEqual(["4521", null]);
    expect(parsed.events.events.map((e) => e.currency)).toEqual(["PLN", "PLN"]);
    expect(parsed.recipe!.changed).toEqual(["currency", "extract"]);
  });

  it("IMP-06@PoC AC11: the account rule binds the statement to the account its value names, and only to that one", () => {
    const iban = ["UA", "00", "000000", "0000000", "123456", "987654"].join("");
    const text = bytes([`IBAN ${iban}`, "Дата;Сума", "13.03.2026;-1,50"]);
    const match = parseStatement(text, {}, {}, { by: "iban", value: iban });
    const other = parseStatement(
      text,
      {},
      {},
      { by: "iban", value: ["UA", "00", "000000", "0000000", "654321", "123456"].join("") },
    );
    expect(match.account).toEqual({ by: "iban", status: "match" });
    expect(other.account!.status).not.toBe("match");
  });
});
