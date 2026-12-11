// Створено: 2026-12-03
// PRC-02, дашборд «В»: чек-лист умов завершення PoC 2–6 зі статусами (рішення власника 2026-12-03,
// docs/decisions/log/2026-12-03-owner-versioning-and-waves.md; умови — docs/plans/poc-wave-2.md, «Умова завершення PoC»).
// Synthetic fixtures only; no clock, no network. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EXIT_CONDITIONS, exitChecklist, renderExitChecklist } from "../exit-poc.mjs";
import { main } from "../lib.mjs";

const f = (id, covered, total) => ({ id, items: { covered, total } });
const cov = (features) => ({ schema: 1, version: 2, sha: "abc1234", features });
const prRec = (n, plan) => ({ schema: 2, kind: "pr", pr: n, at: "2026-12-01T10:00:00Z", plan, items: [], tokens: [], days: [] });
const SCEN = ["FLW-01", "FLW-02", "BUD-11", "FLW-17", "FLW-10", "FLW-19", "FLW-35", "FLW-41", "FLW-34", "FLW-37", "FLW-38", "FLW-44", "JRN-05", "JRN-06"];
const byN = (list, n) => list.conditions.find((c) => c.n === n);

describe("PRC-02 дашборд «В»: чек-лист умов завершення PoC 2–6", () => {
  it("lists exactly conditions 2–6 of poc-wave-2.md, each with a manual source or slices to compute from", () => {
    assert.deepEqual(EXIT_CONDITIONS.map((c) => c.n), [2, 3, 4, 5, 6]);
    for (const c of EXIT_CONDITIONS) assert.ok(c.ids.length > 0 || c.manual, `condition ${c.n}`);
  });

  it("умова 2: scenario slices of rows 144–150 — partly covered is «у роботі», the owner's walk-through stays manual", () => {
    const features = SCEN.map((id, i) => f(id, i === 0 ? 3 : 0, 5));
    const c = byN(exitChecklist({ coverage: cov(features), records: [prRec(7, "poc-wave-2.md №145 (FLW-01)")], tags: [] }), 2);
    assert.equal(c.status, "у роботі");
    assert.deepEqual([c.covered, c.total], [3, 70]);
    assert.deepEqual(c.prs, [7]);
    assert.match(c.manual, /pnpm local:dev/);
    const none = byN(exitChecklist({ coverage: cov(SCEN.map((id) => f(id, 0, 5))), records: [], tags: [] }), 2);
    assert.equal(none.status, "не розпочато");
    const all = byN(exitChecklist({ coverage: cov(SCEN.map((id) => f(id, 5, 5))), records: [], tags: [] }), 2);
    assert.equal(all.status, "у роботі", "all tests green is not the owner's walk-through");
    assert.equal(all.manualLeft, true);
  });

  it("умова 3: the evaluator's journeys are not requirement items — status is «вручну» with the source to check", () => {
    const c = byN(exitChecklist({ coverage: cov([]), records: [], tags: [] }), 3);
    assert.equal(c.status, "вручну");
    assert.match(c.manual, /195 б\)/);
  });

  it("умова 4: real statements are never read — IMP-10 coverage is the evidence, the balances check is manual", () => {
    const c = byN(exitChecklist({ coverage: cov([f("IMP-10", 4, 4)]), records: [], tags: [] }), 4);
    assert.equal(c.status, "у роботі");
    assert.match(c.manual, /monobank, Revolut, BBVA, Raiffeisen Україна/);
  });

  it("умова 5: open money / data-loss follow-ups and the integrity check on the owner's data are manual; FIN-04 coverage is evidence", () => {
    const c = byN(exitChecklist({ coverage: cov([f("FIN-04", 0, 9)]), records: [], tags: [] }), 5);
    assert.equal(c.status, "не розпочато");
    assert.match(c.manual, /follow-up/);
    assert.match(c.manual, /цілісності/);
  });

  it("умова 6: save and restore is not a requirement item (row 173) — «вручну» with the backup commands and tests, even when CICD-04 is fully covered", () => {
    const c = byN(exitChecklist({ coverage: cov([f("CICD-04", 5, 5)]), records: [], tags: [] }), 6);
    assert.equal(c.status, "вручну");
    assert.deepEqual(c.ids, []);
    assert.match(c.manual, /pnpm local:backup/);
    assert.match(c.manual, /backup\.test\.mjs/);
  });

  it("a slice missing from the coverage file is named and never counted as covered", () => {
    const c = byN(exitChecklist({ coverage: cov([]), records: [], tags: [] }), 4);
    assert.deepEqual(c.missing, ["IMP-10"]);
    assert.equal(c.status, "вручну");
  });

  it("no --coverage: every status is «вручну» and the report says «немає даних», never a zero", () => {
    const list = exitChecklist({ coverage: null, records: [], tags: null });
    assert.deepEqual(list.conditions.map((c) => c.status), ["вручну", "вручну", "вручну", "вручну", "вручну"]);
    const text = renderExitChecklist(list).join("\n");
    assert.match(text, /## Чек-лист умов завершення PoC 2–6/);
    assert.match(text, /Немає даних: покриття \(`--coverage`, файл `req-check --coverage-json`\) не задано/);
    assert.match(text, /тегів не прочитано/);
  });

  it("the tag release-poc means the owner closed the PoC: every condition «виконано» on the tag's evidence", () => {
    const list = exitChecklist({ coverage: null, records: [], tags: ["wave-3", "release-poc"] });
    assert.ok(list.conditions.every((c) => c.status === "виконано" && /release-poc/.test(c.basis)));
    assert.match(renderExitChecklist(list).join("\n"), /Тег `release-poc`: є/);
  });

  it("the rendered row names status, evidence and what to check by hand", () => {
    const list = exitChecklist({ coverage: cov([...SCEN.map((id) => f(id, 1, 2)), f("IMP-10", 1, 1), f("FIN-04", 2, 3), f("CICD-04", 6, 6)]), records: [prRec(9, "poc-wave-2.md №173")], tags: ["wave-3"] });
    const text = renderExitChecklist(list).join("\n");
    assert.match(text, /\| 6\. Локальну базу можна зберегти і відновити \| вручну \| тестами не обчислюється; PR рядків плану: #9 \| пробне `pnpm local:backup`/);
    assert.match(text, /\| 4\. [^|]+\| у роботі \| тести: 1 з 1 пунктів \(IMP-10\)/);
    assert.match(text, /\| 2\. [^|]+\| у роботі \| тести: 14 з 28 пунктів/);
    assert.match(text, /Тег `release-poc`: немає/);
    assert.match(text, /abc1234/);
  });
});

describe("PRC-02 дашборд «В»: підтвердження власника умов 2–6", () => {
  const confirmed = [{ n: 2, at: "2026-12-10", issue: 1454 }, { n: 5, at: "2026-12-10", issue: 1455 }];
  it("a confirmed condition is «виконано» with the source «підтвердив власник DD.MM (#N)»; the others keep their status", () => {
    const list = exitChecklist({ coverage: cov([f("IMP-10", 0, 22)]), records: [], tags: [], confirmed });
    assert.equal(byN(list, 2).status, "виконано");
    assert.equal(byN(list, 2).basis, "підтвердив власник 10.12 (#1454)");
    assert.equal(byN(list, 5).status, "виконано");
    assert.equal(byN(list, 4).status, "не розпочато");
    assert.equal(byN(list, 3).status, "вручну");
    assert.match(renderExitChecklist(list).join("\n"), /\| 2\. [^|]+\| виконано \| підтвердив власник 10\.12 \(#1454\);/);
  });
  it("works without coverage; no confirmations — nothing changes", () => {
    assert.equal(byN(exitChecklist({ coverage: null, records: [], tags: null, confirmed }), 6).status, "вручну");
    assert.equal(byN(exitChecklist({ coverage: null, records: [], tags: null, confirmed }), 2).status, "виконано");
    assert.equal(byN(exitChecklist({ coverage: null, records: [], tags: null }), 2).status, "вручну");
  });
  it("dashboard reads --confirmed; a malformed file exits 1", () => {
    const PRICES = { version: "t", models: { m: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } };
    const files = { "j.jsonl": "", "p.json": JSON.stringify(PRICES), "e.json": JSON.stringify({ events: [] }), "k.json": JSON.stringify(confirmed) };
    const run = (k) => {
      const out = [];
      const code = main(["dashboard", "--jsonl", "j.jsonl", "--prices", "p.json", "--events", "e.json", "--confirmed", "k.json"], {
        stdout: (x) => out.push(x), stderr: () => {}, git: () => "", readFile: (p) => { if (p === "k.json") return k; if (p in files) return files[p]; throw Object.assign(new Error("x"), { code: "ENOENT" }); },
      });
      return { code, out: out.join("\n") };
    };
    const ok = run(files["k.json"]);
    assert.equal(ok.code, 0);
    assert.match(ok.out, /\| 5\. [^|]+\| виконано \| підтвердив власник 10\.12 \(#1455\)/);
    assert.equal(run("nope").code, 1);
    assert.equal(run('[{"n":2}]').code, 1);
  });
});

describe("PRC-02 дашборд «В»: чек-лист у команді dashboard", () => {
  const PRICES = { version: "t", models: { m: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } };
  const base = { "j.jsonl": "", "p.json": JSON.stringify(PRICES), "e.json": JSON.stringify({ events: [] }) };
  const run = (files, extra = [], git) => {
    const out = [];
    const code = main(["dashboard", "--jsonl", "j.jsonl", "--prices", "p.json", "--events", "e.json", ...extra], {
      stdout: (s) => out.push(s), stderr: () => {}, git, readFile: (p) => { if (p in files) return files[p]; throw Object.assign(new Error("x"), { code: "ENOENT" }); },
    });
    return { code, out: out.join("\n") };
  };
  it("--coverage <req-check --coverage-json file> and the git tags feed the checklist", () => {
    const r = run({ ...base, "c.json": JSON.stringify(cov([f("IMP-10", 0, 22)])) }, ["--coverage", "c.json"], () => "wave-2\nwave-3\n");
    assert.equal(r.code, 0);
    assert.match(r.out, /\| 4\. Справжні виписки банків родини імпортовано, залишки збігаються \| не розпочато \| тести: 0 з 22 пунктів/);
    assert.match(r.out, /Тег `release-poc`: немає/);
  });
  it("a coverage file without `features` or not JSON exits 1", () => {
    assert.equal(run({ ...base, "c.json": "{}" }, ["--coverage", "c.json"]).code, 1);
    assert.equal(run({ ...base, "c.json": "nope" }, ["--coverage", "c.json"]).code, 1);
  });
  it("git that fails gives «тегів не прочитано», not an error", () => {
    const r = run(base, [], () => { throw new Error("no git"); });
    assert.equal(r.code, 0);
    assert.match(r.out, /тегів не прочитано/);
  });
});
