// PRC-02, рішення власника (2026-12-12): форми issues ставлять лише існуючі мітки і мають рядки, які читає дашборд.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dir = new URL("../../../.github/ISSUE_TEMPLATE/", import.meta.url);
const read = (f) => readFileSync(new URL(f, dir), "utf8");

test("config keeps blank issues enabled", () => {
  assert.match(read("config.yml"), /^blank_issues_enabled: true$/m);
});

for (const [file, label] of [["bug.yml", "bug"], ["tech-debt.yml", "tech-debt"], ["follow-up.yml", "follow-up"]]) {
  test(`${file} sets only label ${label}`, () => {
    assert.match(read(file), new RegExp(`^labels: \\["${label}"\\]$`, "m"));
  });
}

test("bug form prefill matches the dashboard line patterns", () => {
  const b = read("bug.yml").replace(/^ {8}/gm, "");
  for (const re of [/^Серйозність: (S[123])[ \t]*$/m, /^Пропущено: (тестами і рецензією|тестами|рецензією)[ \t]*$/m, /^PR-джерело: #(\d+)[ \t]*$/m]) assert.match(b, re);
});

test("tech-debt form prefill has the SP line", () => {
  assert.match(read("tech-debt.yml").replace(/^ {8}/gm, ""), /^SP: (\d{1,2})(?=[ \t]|$)/m);
});
