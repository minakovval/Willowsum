// Створено: 2026-12-04
// PRC-02, дашборд: plan files named poc-wave-N.md (waves 1–3) and wave-N.md (later) both work; the highest wave number wins.
// Synthetic fixtures only (in memory). Run: node --test tools/token-report
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { latestPlanName, parsePlan, planKey } from "../dashboard.mjs";
import { main } from "../lib.mjs";

const PRICES = { version: "t1", models: { "m-a": { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } };
const plan = (spCells) => [
  "| # | PR | Що входить | Пункти | Клас | P10/P50/P90 | SP | Моделі | Ч |",
  "| ---: | --- | --- | --- | --- | --- | ---: | --- | :---: |",
  ...spCells.map((sp, i) => `| ${i + 1} | Рядок | x | A | UI/потік | 1/2/3 | ${sp} | S | — |`),
].join("\n");

function cli(argv, files) {
  const out = [];
  const err = [];
  const code = main(argv, {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    list: (d) => Object.keys(files).filter((f) => f.startsWith(`${d}/`)).map((f) => f.slice(d.length + 1)),
    readFile: (p) => (p in files ? files[p] : (() => { throw Object.assign(new Error("x"), { code: "ENOENT" }); })()),
    gh: () => assert.fail("no gh"),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const run = (plans, extra = []) => cli(["dashboard", "--jsonl", "j.jsonl", "--prices", "p.json", "--events", "e.json", "--plans", "plans", ...extra], {
  "j.jsonl": "", "p.json": JSON.stringify(PRICES), "e.json": JSON.stringify({ events: [] }), ...Object.fromEntries(Object.entries(plans).map(([n, t]) => [`plans/${n}`, t])),
});

describe("PRC-02 дашборд: імена файлів плану", () => {
  it("planKey and parsePlan accept both name forms and reject others", () => {
    assert.equal(planKey("docs/plans/wave-4.md №3 (частина)"), "wave-4.md №3");
    assert.equal(planKey("poc-wave-3.md №32"), "poc-wave-3.md №32");
    assert.equal(planKey("wave-4.md.evil №1"), null);
    assert.equal(planKey("xwave-4.md №1"), null);
    assert.equal(parsePlan(plan([2]), "docs/plans/wave-4.md")[0].key, "wave-4.md №1");
  });
  it("only the old form present: it is read, by name and by «latest»", () => {
    const plans = { "poc-wave-3.md": plan([3, 5]) };
    assert.match(run(plans, ["--plan", "poc-wave-3.md"]).out, /- У SP: 8 /);
    assert.match(run(plans, ["--plan", "latest"]).out, /- У SP: 8 /);
  });
  it("both forms present: each is readable by name; the new form works by name", () => {
    const plans = { "poc-wave-3.md": plan([3, 5]), "wave-4.md": plan([2]) };
    assert.match(run(plans, ["--plan", "wave-4.md"]).out, /- У SP: 2 /);
    assert.match(run(plans, ["--plan", "poc-wave-3.md"]).out, /- У SP: 8 /);
  });
  it("the highest wave number wins across both forms (wave-4 > poc-wave-3, also by number not by form)", () => {
    assert.equal(latestPlanName(["poc-wave-3.md", "wave-4.md", "poc-wave-1.md"]), "wave-4.md");
    assert.equal(latestPlanName(["wave-4.md", "poc-wave-5.md"]), "poc-wave-5.md");
    assert.equal(latestPlanName(["wave-9.md", "wave-10.md"]), "wave-10.md", "numeric, not lexical");
    assert.equal(latestPlanName(["README.md", "releases.md"]), null);
    const plans = { "poc-wave-3.md": plan([3, 5]), "wave-4.md": plan([2]) };
    assert.match(run(plans, ["--plan", "latest"]).out, /- У SP: 2 /);
  });
  it("«latest» with no plan files is a usage error", () => {
    assert.equal(run({ "README.md": "x" }, ["--plan", "latest"]).code, 1);
  });
});
