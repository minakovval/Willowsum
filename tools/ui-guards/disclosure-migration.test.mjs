import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

/** CMP-76@ui-base FR 3, FR 4, AC6: the 5 disclosure elements moved onto `Disclosure`; their baseline entries are gone. */
const REPO = join(fileURLToPath(import.meta.url), "../../..");
const baseline = JSON.parse(readFileSync(join(REPO, "tools/ui-guards/baseline.json"), "utf8")).violations;
const read = (f) => readFileSync(join(REPO, f), "utf8");
const CLASSES = ["cat-group-toggle", "imh-toggle", "plan-fold", "imp-r-line", "per-more"];

test("CMP-76@ui-base AC6: no «button» entry of the five disclosure classes is left in baseline.json and the guard is green", () => {
  const left = Object.keys(baseline).filter(
    (k) => k.startsWith("button | ") && CLASSES.some((c) => k.split(" | ")[2].split(" ").includes(c)),
  );
  assert.deepEqual(left, []);
  const run = spawnSync("node", ["tools/ui-guards/index.mjs"], { cwd: REPO, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("CMP-76@ui-base FR 4: the five pages render the elements with Disclosure, none as a raw <button> with those classes", () => {
  const sites = {
    "apps/web/src/categories/CategoriesPage.tsx": "cat-group-toggle",
    "apps/web/src/importHistory/HistoryTab.tsx": "imh-toggle",
    "apps/web/src/planning/plan/PlanTable.tsx": "plan-fold",
    "apps/web/src/import/ReviewStep.tsx": "imp-r-line",
    "apps/web/src/planning/period/PeriodSummary.tsx": "per-more",
  };
  for (const [file, cls] of Object.entries(sites)) {
    const text = read(file);
    assert.match(text, new RegExp(`<Disclosure[^>]*className="${cls}"`), file);
    assert.doesNotMatch(text, new RegExp(`<button[\\s\\S]{0,200}?className="[^"]*${cls}`), file);
  }
});
