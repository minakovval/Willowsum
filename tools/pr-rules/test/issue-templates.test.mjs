// PRC-02, рішення власника (2026-12-12): форми issues не ставлять міток (репозиторій публічний) і мають рядки, які читає дашборд.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FIELD_RES, fieldOf } from "../../token-report/dashboard-blocks.mjs";

const dir = new URL("../../../.github/ISSUE_TEMPLATE/", import.meta.url);
const read = (f) => readFileSync(new URL(f, dir), "utf8");
const body = (f) => read(f).replace(/^ {8}/gm, "");

test("config keeps blank issues enabled", () => {
  assert.match(read("config.yml"), /^blank_issues_enabled: true$/m);
});

// Security review #1673: the repository is public and GitHub applies a form's `labels:` to issues of any author,
// non-collaborators included; the dashboard («Дефекти», «Техборг») and tools/followups trust those labels without an
// author check. The forms therefore set no label: the lead labels the issue after triage (§1 of defects-and-debt.md).
for (const file of ["bug.yml", "tech-debt.yml", "follow-up.yml"]) {
  test(`${file} sets no label (public repo: form labels apply to any author)`, () => {
    assert.doesNotMatch(read(file), /^\s*labels\s*:/m);
    assert.doesNotMatch(read(file), /^\s*assignees\s*:/m);
  });
}

test("unedited bug form reads as «не вказано» for every dashboard field", () => {
  const b = body("bug.yml");
  for (const k of ["severity", "release", "missed", "source"]) assert.equal(fieldOf(b, FIELD_RES[k]), null, k);
});

test("unedited tech-debt form has no SP for the dashboard", () => {
  assert.equal(fieldOf(body("tech-debt.yml"), FIELD_RES.sp), null);
});

test("filled-in lines are read by the dashboard patterns", () => {
  const filled = "Серйозність: S2\nРеліз: poc-v2\nПропущено: тестами\nPR-джерело: #12\nSP: 3\n";
  assert.deepEqual(
    ["severity", "release", "missed", "source", "sp"].map((k) => fieldOf(filled, FIELD_RES[k])),
    ["S2", "poc-v2", "тестами", "12", "3"],
  );
});
