import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** ux-guide 11.8 (NFR-08 FR 4 readability): a running text on a full-width page is held to a readable line. */
const src = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(src, file), "utf8");

describe("line length of the running texts", () => {
  it("DS-08@ui-base FR 1: the pages that ran the whole width hold their texts with the shared class `ws-measure` (at most 75 characters)", () => {
    const base = read("../../../packages/ui/src/styles/base.css");
    expect(base).toMatch(/\.ws-measure:is\(p, span\) \{\s*max-inline-size: 54ch;\s*\}/);
    for (const [file, key] of [
      ["settings/ClearData.tsx", "clearData.intro"],
      ["categories/CategoriesPage.tsx", "categories.subtitle"],
      ["import/FilesStep.tsx", "import.files.text"],
      ["rules/RulesPage.tsx", "rules.subtitle"],
      ["planning/budget/WizardPage.tsx", "planning.budget.wizard.limits.outside"],
      ["planning/budget/WizardPage.tsx", "planning.budget.wizard.period.calendar"],
    ] as const) {
      const line = read(file)
        .split("\n")
        .find((l) => l.includes(`t("${key}"`))!;
      expect(line, `${file}: ${key}`).toContain("ws-measure");
    }
    expect(read("settings/ValueRow.tsx")).toContain("value-row-note ws-measure");
  });
});
