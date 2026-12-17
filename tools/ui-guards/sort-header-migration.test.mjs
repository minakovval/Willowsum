import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

/** CMP-77@ui-base FR 3, FR 4, AC8: the two sorting headings moved onto `SortHeader`; their baseline entries are gone. */
const REPO = join(fileURLToPath(import.meta.url), "../../..");
const baseline = JSON.parse(readFileSync(join(REPO, "tools/ui-guards/baseline.json"), "utf8")).violations;

test("CMP-77@ui-base AC8: no baseline entry of ws-dtable-sort or bud-sort is left and the guard is green", () => {
  const left = Object.keys(baseline).filter((k) => /ws-dtable-sort|bud-sort/.test(k));
  assert.deepEqual(left, []);
  const run = spawnSync("node", ["tools/ui-guards/index.mjs"], { cwd: REPO, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("CMP-77@ui-base FR 4: the accounts table and the budget categories render their headings with SortHeader, not a raw <button>", () => {
  for (const file of ["apps/web/src/accounts/AccountGroup.tsx", "apps/web/src/planning/budget/CategoriesCard.tsx"]) {
    const text = readFileSync(join(REPO, file), "utf8");
    assert.match(text, /<SortHeader\b/, file);
    assert.doesNotMatch(text, /className="(ws-dtable-sort|bud-sort)"/, file);
  }
});
