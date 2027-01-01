import { en } from "./messages/en.ts";
import { uk } from "./messages/uk.ts";

/** The owner's decision of 2026-12-31 («Замінити всі»): plain names instead of unclear and differing ones. */
const NAMES = [
  ["shell.nav.help", "Довідка і підтримка", "Help and support"],
  ["shell.profile.help", "Довідка і підтримка", "Help and support"],
  ["shell.build", "Версія {version} · номер збірки {commit}", "Version {version} · build number {commit}"],
  ["tx.search.placeholder", "Пошук за отримувачем, платником, описом", "Search by payee, payer, description"],
  [
    "planning.goals.spend.search.placeholder",
    "Пошук за отримувачем, платником, описом",
    "Search by payee, payer, description",
  ],
  ["rules.search", "Пошук за отримувачем, платником або категорією", "Search by payee, payer or category"],
  ["settings.row.build", "Номер збірки", "Build number"],
  ["settings.row.buildValue", "{commit}", "{commit}"],
  ["settings.action.import", "Додати дані з файлів", "Add data from files"],
  ["settings.nav.general", "Усі налаштування", "All settings"],
  ["recurring.form.anchorDate", "Рахувати списання від", "Count charges from"],
] as const;

describe("plain names of 2026-12-31", () => {
  it.each(NAMES)("%s", (key, ukText, enText) => {
    expect([uk[key], en[key]]).toEqual([ukText, enText]);
  });

  it("categories.subtitle says neither «дерево» nor «службові»", () => {
    expect(uk["categories.subtitle"]).not.toMatch(/дерев|службов/i);
    expect(en["categories.subtitle"]).not.toMatch(/\btree\b|service/i);
  });
});
