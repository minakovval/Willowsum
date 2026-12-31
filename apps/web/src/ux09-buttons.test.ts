// @vitest-environment node
// The sources and the stylesheets are read from disk.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { translate, type MessageKey } from "../../../packages/i18n/src/index.ts";

/** UX-09 (ux-guide 7.1–7.6, DS-03@ds FR 16, CMP-01@ds FR 2): a button names its action and looks the same. */
const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");

describe("UX-09 ux-guide 7.5, DS-03@ds FR 16: «Відмінити» returns what was done", () => {
  it.each<[MessageKey, RegExp, RegExp]>([
    ["planning.budget.limit.undo", /^Відмінити$/, /^Undo$/],
    ["review.remember.undo", /^Відмінити$/, /^Undo$/],
    ["review.remember.undone", /^Відмінено: /, /^Undone: /],
    ["review.remember.undonePartial", /^Відмінено: /, /^Undone: /],
    ["suggestions.accept.undo", /^Відмінити застосування$/, /^Undo the application$/],
    ["suggestions.accept.undoUntil", /^Відмінити можна до /, /^You can undo until /],
    ["suggestions.accept.apply.text", /Зміну можна відмінити /, /undo/i],
    ["txDetail.category.applyAllHint", /можна відмінити /, /undo|undone/i],
    ["rules.run.undoing", /^Відмінюємо запуск/, /^Undoing /],
    ["clearData.warning", /не можна відмінити/, /undone/],
    ["planning.budget.settings.delete.text", /не можна відмінити/, /undone/],
    ["gallery.dialog.delete.text", /не можна відмінити/, /undone/],
    ["gallery.dialog.word.text", /відмінити це не можна/i, /undone/],
  ])("%s", (key, uk, en) => {
    expect(translate("uk", key)).toMatch(uk);
    expect(translate("en", key)).toMatch(en);
  });
});

describe("UX-09 ux-guide 7.1, CMP-21@ds: a confirming «Видалити» names its object", () => {
  it.each<[MessageKey, string, string]>([
    ["planning.goals.delete.confirm", "Видалити ціль", "Delete goal"],
    ["categories.delete.confirm", "Видалити категорію", "Delete category"],
    ["accountMemory.delete.confirm", "Видалити формат", "Delete format"],
    ["rules.deleteConfirm", "Видалити правило", "Delete rule"],
    ["datalist.views.deleteConfirm", "Видалити вигляд", "Delete view"],
  ])("%s", (key, uk, en) => {
    expect(translate("uk", key)).toBe(uk);
    expect(translate("en", key)).toBe(en);
  });

  it("the rule deletion dialog names the rule in its title and not again in the body", () => {
    expect(translate("uk", "rules.deleteTitle", { rule: "R" })).toBe("Видалити правило «R»?");
    expect(translate("en", "rules.deleteTitle", { rule: "R" })).toBe("Delete the rule “R”?");
    for (const locale of ["uk", "en"] as const)
      expect(translate(locale, "rules.deleteText")).not.toMatch(/\{rule\}/);
  });
});

describe("UX-09 ux-guide 7.2, CMP-01@ds FR 2: the create button at the top of a page is light", () => {
  it.each([
    ["categories/CategoriesPage.tsx", /variant=\{primary \? "tonal" : "secondary"\}/],
    ["accounts/AccountsPage.tsx", /variant=\{primary \? "tonal" : "secondary"\}/],
    ["planning/GoalsPage.tsx", /variant="tonal"[\s\S]{0,200}?label=\{t\("planning\.goals\.new\.open"\)\}/],
    ["rules/RulesPage.tsx", /variant="tonal"\s+label=\{t\("rules\.new"\)\}/],
    ["recurring/RecurringPage.tsx", /<AddLink header \/>/],
  ])("%s", (file, header) => {
    expect(read(file)).toMatch(header);
  });
});

describe("UX-09 ux-guide 7.x: header buttons stand on the title's line", () => {
  const css = read("app.css")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ");

  it("the three page heads align to the top and centre the actions on the title line", () => {
    expect(css).toMatch(/\.app-page-head, \.accounts-head, \.sug-head \{ align-items: flex-start; \}/);
    expect(css).toMatch(
      /\.app-page-head > \.app-page-actions, \.accounts-head > \.accounts-head-actions, \.sug-head > \.sug-head-actions \{ position: relative; inset-block-start: calc\(\(var\(--ws-text-heading-1-line\) - var\(--ws-control-md\)\) \/ 2\); align-items: center; \}/,
    );
  });

  it.each([
    ["app.css", ".rec-head"],
    ["accounts/accounts.css", ".accounts-head"],
  ])("%s %s does not move them back", (file, selector) => {
    const rules = [...read(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    for (const [, head, body] of rules)
      if (head!.trim().endsWith(selector)) expect(body).not.toMatch(/align-items: flex-end/);
  });
});
