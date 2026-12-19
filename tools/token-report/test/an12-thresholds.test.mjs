// АН-12 (A10, docs/plans/release-dev-analytics.md): one thresholds file for the daily check and the dashboard.
// Each test is named by the criterion it closes. No clock, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { checkCompleteness, completenessThresholds, RULE_IDS, THRESHOLDS_PATH } from "../completeness.mjs";
import { loadThresholds, loadWeekThresholds, sourceAges, weekQualityBlocks } from "../../progress-dashboard/levels-lib.mjs";

const ROOT = new URL("../../../", import.meta.url).pathname;
const read = (rel) => fs.readFileSync(`${ROOT}${rel}`, "utf8");
const FILE = read(THRESHOLDS_PATH);
const copy = (edit) => {
  const t = JSON.parse(FILE);
  edit(t);
  return t;
};
const getPath = (obj, path) => path.split(".").reduce((o, k) => o?.[k], obj);

test("АН-12: every entry of the register has the indicator, the value, the action, the owner and the due term", () => {
  const { register } = JSON.parse(FILE);
  assert.ok(register.length >= 9);
  const seen = new Set();
  for (const e of register) {
    const v = getPath(JSON.parse(FILE), e.path);
    assert.ok(typeof v === "number" && v > 0, `${e.path}: the value is read from the file`);
    for (const f of ["indicator", "action", "owner", "due"]) assert.ok(typeof e[f] === "string" && e[f].trim(), `${e.path}: ${f}`);
    assert.ok(!seen.has(e.path), `${e.path} twice`);
    seen.add(e.path);
  }
});

test("АН-12: the keys the dashboard reads are all still in the file (add, never rename)", () => {
  const t = JSON.parse(FILE);
  for (const p of ["sourceMaxAgeMin.github", "sourceMaxAgeMin.limit", "pageMaxAgeMin", "publishBudgetMin", "week.periodDays", "week.topN", "week.reworkShareMax", "week.secondRoundShareMax", "resources.processSharePctMax", "resources.minPrsPerDirection", "resources.weekDays", "resources.leadTopPrs", "resources.microReleasePlans"]) {
    assert.ok(getPath(t, p) !== undefined, p);
  }
  loadThresholds(FILE);
  loadWeekThresholds(FILE);
});

test("АН-12: the daily check takes its thresholds from the file: a changed value in a fixture copy changes the result", () => {
  const prices = { version: "2026-12-10", models: {} };
  const run = (t) =>
    checkCompleteness({
      today: "2026-12-23",
      config: { schema: 1, ...completenessThresholds(t), microReleaseTitle: "^x", processGroup: "g", rules: Object.fromEntries(RULE_IDS.map((id) => [id, { pr: 2000 }])) },
      records: [],
      merged: [{ number: 2000, epoch: Date.parse("2026-12-18T12:00:00Z") / 1000, title: "PRC-02: A7 (#2000)" }],
      registerText: "Відкритих: 0\n",
      prices,
      rulesChars: 50000,
    });
  const kinds = (r) => r.violations.map((v) => v.check);
  assert.ok(!kinds(run(JSON.parse(FILE))).includes("price-age")); // 13 days old
  assert.ok(kinds(run(copy((t) => (t.completeness.priceMaxAgeDays = 5)))).includes("price-age"));
  assert.ok(!kinds(run(JSON.parse(FILE))).includes("rules-volume"));
  const low = run(copy((t) => (t.completeness.rulesLimit = 49999)));
  assert.match(low.violations.find((v) => v.check === "rules-volume").message, /49999/);
  assert.match(run(copy((t) => (t.resources.processSharePctMax = 7))).rows.join("\n"), /7 %/);
});

test("АН-12: the dashboard takes its thresholds from the file: a changed value in a fixture copy changes the result", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  const at = { github: new Date(now - 90 * 6e4).toISOString(), limit: new Date(now - 90 * 6e4).toISOString() };
  const stale = (t) => sourceAges(at, now, loadThresholds(t)).find((s) => s.id === "github").stale;
  assert.equal(stale(JSON.parse(FILE)), false);
  assert.equal(stale(copy((t) => (t.sourceMaxAgeMin.github = 30))), true);
  const journal = [{ kind: "pr", pr: 1, at: "2026-12-16T10:00:00Z", tokens: [{ role: "a", input: 70 }, { role: "f", input: 30 }] }];
  const blocks = (t) => weekQualityBlocks({ now, journal, facts: [], th: loadWeekThresholds(t) }).find((b) => b.id === "d25-rework");
  assert.equal(blocks(JSON.parse(FILE)).state, "у нормі"); // 30 % is not above the 30 % limit
  const low = blocks(copy((t) => (t.week.reworkShareMax = 0.1)));
  assert.equal(low.state, "вище порога");
  assert.equal(low.threshold, 10);
});

test("АН-12: neither the check nor the dashboard has a threshold number in code", () => {
  const values = new Set();
  const t = JSON.parse(FILE);
  for (const e of t.register) values.add(getPath(t, e.path));
  for (const p of ["completeness.lagDays", "completeness.shareWindowDays", "week.periodDays", "week.topN", "resources.weekDays", "resources.minPrsPerDirection", "resources.leadTopPrs"]) values.add(getPath(t, p));
  values.add(t.resources.processSharePctMax / 100);
  for (const file of ["tools/token-report/completeness.mjs", "tools/progress-dashboard/levels-lib.mjs"]) {
    const code = read(file)
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
    code.forEach((line, i) => {
      // a comparison with a number other than 0 or 1
      assert.doesNotMatch(line, /[<>]=?\s*(?!0\b|1\b)\d/, `${file}: comparison with a literal (line ${i}): ${line.trim()}`);
      if (/MAX_TEXT|SP_SCALE|actualSp|\*\* 0\.72/.test(line)) return; // a text limit and the SP formula are not thresholds
      for (const m of line.replace(/(["'`]).*?\1/g, "").matchAll(/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g)) {
        const n = Number(m[0]);
        if (Number.isInteger(n) && n < 100) continue; // a small whole number is caught by the comparison rule above or is unit arithmetic
        assert.ok(!values.has(n), `${file}: the threshold value ${m[0]} is a literal in code (line ${i}): ${line.trim()}`);
      }
    });
  }
});

test("АН-12: a missing or non-positive threshold is an error, never a default in code", () => {
  assert.throws(() => completenessThresholds(copy((t) => delete t.completeness)), /completeness\.lagDays/);
  assert.throws(() => completenessThresholds(copy((t) => (t.completeness.rulesLimit = 0))), /rulesLimit/);
  assert.throws(() => completenessThresholds(copy((t) => delete t.resources.processSharePctMax)), /processSharePctMax/);
});
