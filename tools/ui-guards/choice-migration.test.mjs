import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

/** CMP-78@ui-base FR 3, FR 4, AC8: `goal-template` and the two `imp-orig-pick` moved onto `ChoiceCard`; their baseline entries are gone. */
const REPO = join(fileURLToPath(import.meta.url), "../../..");
const baseline = JSON.parse(readFileSync(join(REPO, "tools/ui-guards/baseline.json"), "utf8")).violations;
const read = (f) => readFileSync(join(REPO, f), "utf8");

test("CMP-78@ui-base AC8: no entry for goal-template or imp-orig-pick is left in baseline.json and the guard is green", () => {
  const left = Object.keys(baseline).filter((k) => /goal-template\b(?!s)|imp-orig-pick/.test(k) && !k.includes(".goal-template .goal-row-icon"));
  assert.deepEqual(left, []);
  const run = spawnSync("node", ["tools/ui-guards/index.mjs"], { cwd: REPO, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("CMP-78@ui-base FR 4: the three elements are ChoiceCard in a ChoiceGroup of the right mode, no raw <button> with those classes", () => {
  const sites = {
    "apps/web/src/planning/GoalsPage.tsx": ['mode="action"', "goal-template"],
    "apps/web/src/import/OriginalPane.tsx": ['mode="select"', 'kind="number"'],
    "apps/web/src/importRules/RulesGrid.tsx": ['mode="select"', 'kind="number"'],
  };
  for (const [file, marks] of Object.entries(sites)) {
    const text = read(file);
    for (const m of marks) assert.ok(text.includes(m), `${file}: ${m}`);
    assert.match(text, /<ChoiceCard/, file);
    assert.doesNotMatch(text, /<button[\s\S]{0,200}?className="(goal-template|imp-orig-pick)"/, file);
  }
});
