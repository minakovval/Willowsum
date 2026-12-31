// @vitest-environment node
// The sources and the stylesheets are read from disk.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { translate, type MessageKey } from "../../../packages/i18n/src/index.ts";

/** UX-09 (ux-guide 7.1–7.6, CMP-01@ds FR 2): a button names its action and looks the same. */
const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");

describe("UX-09 ux-guide 7.5: «Відмінити» returns what was done", () => {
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

describe("UX-09 ux-guide 7.4: a deletion says what goes, what stays and that it cannot be undone", () => {
  it.each<MessageKey>([
    "rules.deleteText",
    "datalist.views.deleteText",
    "planning.goals.delete.text",
    "categories.delete.irreversible",
  ])("%s ends with the warning", (key) => {
    expect(translate("uk", key)).toMatch(/Відмінити це не можна\.$/);
    expect(translate("en", key)).toMatch(/This cannot be undone\.$/);
  });

  it("the goal deletion says what happens to the money, not to the envelope or the audit log", () => {
    expect(translate("uk", "planning.goals.delete.text")).toMatch(/Гроші лишаться на своїх рахунках/);
    expect(translate("en", "planning.goals.delete.text")).toMatch(/money stays in your accounts/i);
    expect(translate("uk", "planning.goals.delete.text")).not.toMatch(/Конверт|аудит/);
  });

  it("the deletion of all data names what goes for good and what stays before asking for the word", () => {
    const items = { items: "X" };
    expect(translate("uk", "clearData.dialog.goes", items)).toBe("Буде видалено назавжди: X.");
    expect(translate("uk", "clearData.dialog.stays", items)).toBe("Лишиться: X.");
    expect(translate("en", "clearData.dialog.goes", items)).toMatch(/for good|permanently|forever/i);
    expect(translate("en", "clearData.dialog.stays", items)).toMatch(/: X\.$/);
    const dialog = read("settings/ClearData.tsx");
    const at = (key: string) => dialog.indexOf(`t("clearData.dialog.${key}"`);
    expect(at("goes")).toBeGreaterThan(0);
    expect(at("stays")).toBeGreaterThan(at("goes"));
    expect(at("text")).toBeGreaterThan(at("stays"));
  });
});
