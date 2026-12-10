import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { defaultZoneTodays } from "../src/modules/household/index.ts";

/**
 * ARC-03@PoC FR 7 and its criterion «Модуль, що обчислює «сьогодні» сам, а не через `today(space)`» — 0, checked in CI
 * on the modules' code (wave 2 plan row 178). No server module under src/modules computes «сьогодні» in the hard-coded
 * Kyiv zone: no `Europe/Kyiv` (or `Europe/Kiev`) literal in code and no call of the Kyiv date helpers (`kyivToday` of
 * platform/lists, `kyivDate` of fx-rates). The one place that turns a moment into a space's date is household's
 * `spaceToday` (domain/spaces.ts), behind `today(space)`. Comments may name the zone; test files and their helpers are
 * not server code; the web's e2e helpers (apps/web/e2e) are outside this check.
 */
const API = fileURLToPath(new URL("../src/", import.meta.url));
const MODULES = join(API, "modules");

/** The household helper the rule points to: the only allowed place. */
const HELPER = "modules/household/domain/spaces.ts";

/**
 * Files that still compute a Kyiv «сьогодні» — each a follow-up of row 178, to move to `today(space)` and drop from
 * this list (the test fails while a listed file is already clean, so the list only shrinks).
 */
const NOT_MOVED_YET: Readonly<Record<string, string>> = {
  "modules/import-recipes/index.ts": "follow-up: import-recipes → today(space)",
  // The NBU's own calendar day of a loaded rate (VAL-05) — the date of the source, not «сьогодні» of a space.
  "modules/fx-rates/application/refresh.ts": "the source's date (VAL-05), stays",
  "modules/fx-rates/domain/rates.ts": "the source's date (VAL-05), stays",
  "modules/fx-rates/domain/index.ts": "re-exports the source's date helper",
};

/**
 * Platform files outside src/modules that dates records for a space and so must not compute a Kyiv date either (#1342:
 * the list totals' old fallback `kyivToday` was not scanned). Scanned like a module's code; each must be clean.
 */
const PLATFORM_FILES = ["platform/lists/list-total.ts"] as const;

/** The modules that take «сьогодні» from `today(space)` only (#965; budget, accounts, cashflow, debt-payoff: #1014; transfer-matching: #1103; liabilities and fx-rates' reporting: #1101). */
const MOVED = [
  "transactions",
  "recurring",
  "goals",
  "budget",
  "accounts",
  "cashflow",
  "debt-payoff",
  "transfer-matching",
  "liabilities",
  "fx-rates/application/reporting.ts",
] as const;

/** The file's code without its comments: a comment may name the zone. */
function codeOf(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Whether a piece of server code computes a date in the hard-coded Kyiv zone. */
function computesKyivToday(text: string): boolean {
  const code = codeOf(text);
  return /["'`]Europe\/(?:Kyiv|Kiev)["'`]/.test(code) || /\bkyiv(?:Today|Date)\b/.test(code);
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.includes(".test-")
        ? [join(dir, e.name)]
        : [],
  );
}

const offenders = (): string[] =>
  [...sources(MODULES), ...PLATFORM_FILES.map((file) => join(API, file))]
    .map((file) => relative(API, file).split("\\").join("/"))
    .filter((file) => file !== HELPER && computesKyivToday(readFileSync(join(API, file), "utf8")))
    .sort();

describe("ARC-03@PoC FR 7: no module computes «сьогодні» in a hard-coded Kyiv zone", () => {
  it("ARC-03@PoC FR 7: the check flags a Kyiv formatter and the Kyiv helpers, and not a comment or a space's zone", () => {
    // The old code of transactions, recurring and goals, and the shapes a new module could take.
    expect(computesKyivToday(`today: () => kyivToday(options.clock.now()),`)).toBe(true);
    expect(computesKyivToday(`const t = kyivDate(deps.now());`)).toBe(true);
    expect(
      computesKyivToday(`new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(now)`),
    ).toBe(true);
    expect(computesKyivToday(`const zone = 'Europe/Kiev';`)).toBe(true);
    expect(computesKyivToday("toLocaleDateString('en-CA', { timeZone: `Europe/Kyiv` })")).toBe(true);
    expect(computesKyivToday(`// once the Kyiv date: kyivToday(now), "Europe/Kyiv"\nconst x = 1;`)).toBe(
      false,
    );
    expect(computesKyivToday(`/** was kyivToday */\ntoday: (h) => spaceToday.today(h),`)).toBe(false);
    expect(computesKyivToday(`spaceToday(settings.timeZone, new Date(now()))`)).toBe(false);
  });

  it("ARC-03@PoC FR 7: transactions, recurring, goals, budget, accounts, cashflow, debt-payoff, liabilities and the rates reporting take «сьогодні» from today(space); only the listed follow-ups are left", () => {
    const found = offenders();
    for (const module of MOVED)
      expect(
        found.filter((f) => f === `modules/${module}` || f.startsWith(`modules/${module}/`)),
        module,
      ).toEqual([]);
    expect(found).toEqual(Object.keys(NOT_MOVED_YET).sort());
  });

  it("ARC-03@PoC FR 7: the list totals (platform/lists/list-total.ts) are scanned, and name no Kyiv date helper or zone", () => {
    for (const file of PLATFORM_FILES) {
      expect(readFileSync(join(API, file), "utf8"), file).toBeTruthy();
      expect(offenders(), file).not.toContain(file);
    }
    // A planted fallback in that file is a finding: the same check on its text.
    const planted = `${readFileSync(join(API, PLATFORM_FILES[0]), "utf8")}\nconst t = kyivToday(deps.now());\n`;
    expect(computesKyivToday(planted)).toBe(true);
  });

  it("ARC-03@PoC FR 7: src/main.ts gives every moved module the one today(space) of module household", () => {
    const main = codeOf(readFileSync(join(API, "main.ts"), "utf8"));
    expect(main).toMatch(/const spaceTodays = createSpaceTodays\(databases\.for\("household"\), /);
    for (const factory of [
      "createTransactionsServices",
      "createRecurringServices",
      "createGoalsServices",
      "createBudgetServices",
      "createAccountsServices",
      "createCashflowServices",
      "createDebtPayoffServices",
    ]) {
      const start = main.indexOf(`${factory}({`);
      expect(start, factory).toBeGreaterThan(-1);
      // The factory's own options: up to its closing `})` at the indentation it opened with.
      const lineStart = main.lastIndexOf("\n", start) + 1;
      const indent = /^\s*/.exec(main.slice(lineStart))![0];
      const end = main.indexOf(`\n${indent}})`, start);
      const ownIndent = `${indent}  `;
      const options = main
        .slice(start, end)
        .split("\n")
        .filter((line) => line.startsWith(ownIndent) && !line.startsWith(`${ownIndent} `));
      expect(options, factory).toContain(`${ownIndent}spaceToday: spaceTodays,`);
    }
  });

  it("ARC-03@PoC FR 7: src/main.ts gives the one-sided transfer check today(space), and no Kyiv date", () => {
    const main = codeOf(readFileSync(join(API, "main.ts"), "utf8"));
    const start = main.indexOf("const oneSidedTransfers: OneSidedDeps = {");
    expect(start).toBeGreaterThan(-1);
    const body = main.slice(start, main.indexOf("\n};", start));
    expect(body).toContain("today: (householdId) => spaceTodays.today(householdId),");
    expect(main).not.toMatch(/\bkyiv(?:Today|Date)\b/);
  });

  it("ARC-03@PoC FR 7: a wiring without the household database (module tests) gets the default zone of a space, UTC — not Kyiv", async () => {
    // 2026-11-16 23:30 UTC: already 2026-11-17 in Kyiv.
    const todays = defaultZoneTodays(() => Date.parse("2026-11-16T23:30:00Z"));
    expect(await todays.today("any-space")).toBe("2026-11-16");
  });
});
