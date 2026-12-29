import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

/** CMP-75@ui-base FR 3, FR 4, AC7: the 15 button-like links moved onto `Link`; their baseline entries are gone. */
const REPO = join(fileURLToPath(import.meta.url), "../../..");
const baseline = JSON.parse(readFileSync(join(REPO, "tools/ui-guards/baseline.json"), "utf8")).violations;
const CLASSES = ["auth-link-button", "debts-link", "rules-link", "tx-link-button", "txd-add", "ws-card-filter-reset", "goal-spend-more", "app-quiet-link"];

test("CMP-75@ui-base AC7: no «button» entry of the eight link classes is left in baseline.json and the guard is green", () => {
  const left = Object.keys(baseline).filter(
    (k) => k.startsWith("button | ") && CLASSES.some((c) => k.split(" | ")[2].split(" ").includes(c)),
  );
  assert.deepEqual(left, []);
  const run = spawnSync("node", ["tools/ui-guards/index.mjs"], { cwd: REPO, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("CMP-75@ui-base FR 4: the pages render the migrated elements with Link, none as a raw <button> with those classes", () => {
  const sites = {
    "apps/web/src/auth/CheckEmailPage.tsx": ["auth-link-button"],
    "apps/web/src/auth/NotMePage.tsx": ["auth-link-button"],
    "apps/web/src/rules/RulesPage.tsx": ["rules-link"],
    "apps/web/src/rules/RuleDialog.tsx": ["rules-link", "rules-link"],
    "apps/web/src/rules/suggestions/SuggestionRows.tsx": ["rules-link"],
    "apps/web/src/transactions/SplitDialog.tsx": ["tx-link-button"],
    "apps/web/src/transactions/DetailAttributes.tsx": ["txd-add", "txd-add", "txd-add txd-add-muted"],
    "apps/web/src/planning/budget/CategoriesCard.tsx": ["ws-card-filter-reset"],
    "apps/web/src/planning/budget/LimitEditing.tsx": ["ws-card-filter-reset"],
    "apps/web/src/planning/goals/SpendDialog.tsx": ["goal-spend-more"],
    "apps/web/src/transactions/NewTransactionDialog.tsx": ["app-quiet-link"],
  };
  // The 15th, `debts-link` of «План погашення», became the «i» IconButton (DS-01 FR 35, BUD-19 FR 1).
  assert.doesNotMatch(readFileSync(join(REPO, "apps/web/src/debts/DebtsPlan.tsx"), "utf8"), /debts-link/);
  let count = 0;
  for (const [file, classes] of Object.entries(sites)) {
    const text = readFileSync(join(REPO, file), "utf8");
    for (const c of classes) {
      assert.match(text, new RegExp(`<Link[\\s\\S]{0,200}?className="${c}"`), `${file}: ${c}`);
      assert.doesNotMatch(text, new RegExp(`<button[\\s\\S]{0,200}?className="${c}"`), `${file}: raw button ${c}`);
      count += 1;
    }
  }
  assert.equal(count, 14);
});
