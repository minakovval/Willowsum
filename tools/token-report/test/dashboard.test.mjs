// Створено: 2026-12-03
// PRC-02, дашборд «В» а): rolling SP price by class × author model, remaining scope, calibration of the estimate.
// Synthetic fixtures only (built in memory); no network. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { authorModel, calibration, excludedDays, NO_CLASS, parsePlan, planKey, remaining, renderDashboard, spPrice } from "../dashboard.mjs";
import { main } from "../lib.mjs";
import { OPUS } from "./ids.mjs";

const PRICES = { version: "t1", models: { "m-a": { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 }, "m-b": { input: 2, cacheWrite: 2, cacheRead: 2, output: 2 } } };
const PLAN = [
  "| # | PR | Що входить | Пункти | Клас | P10/P50/P90 | SP | Моделі | Ч |",
  "| ---: | --- | --- | --- | --- | --- | ---: | --- | :---: |",
  "| 1 | Перший | x | A | UI/потік | 1/2/3 | 3 | S | — |",
  "| 2 | Другий | x | B | інфраструктура/процес | 1/2/3 | 5 | S | — |",
  "| 3 | Третій | x | C | UI/потік | 1/2/3 | 2 | S | — |",
  "| 4 | Без числа | x | D | UI/потік | 1/2/3 | ? | S | — |",
].join("\n");

const rec = (pr, o = {}) => ({
  schema: 2, kind: "pr", pr, at: `2026-12-${String(1 + (pr % 28)).padStart(2, "0")}T10:00:00Z`, type: "код", work: "робота", process: "1", plan: "poc-wave-9.md №1",
  sp: { sp: 2, p10: 100, p50: 200, p90: 400 }, diff: { test: 100, src: 100, doc: 0, generated: 999 }, items: [], rounds: 1, ci: 5,
  tokens: [{ role: "author", model: "m-a", input: 1000, cacheWrite: 0, cacheRead: 3000, output: 0 }, { role: "review", model: "m-b", input: 1000, cacheWrite: 0, cacheRead: 0, output: 0 }], days: [], ...o,
});
const many = (n, o = {}) => Array.from({ length: n }, (_, i) => rec(100 + i, { at: `2026-11-${String(1 + (i % 28)).padStart(2, "0")}T${String(i).padStart(2, "0")}:00:00Z`, ...o }));
const classOf = () => "UI/потік";

function cli(argv, files) {
  const out = [];
  const err = [];
  const code = main(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), readFile: (p) => (p in files ? files[p] : (() => { throw Object.assign(new Error("x"), { code: "ENOENT" }); })()), gh: () => assert.fail("no gh") });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("PRC-02 дашборд «В» а): ціна SP", () => {
  it("the price is all tokens of the PRs ÷ their SP over the last window, from 20 PRs", () => {
    const { groups } = spPrice(many(25), { classOf, window: 20, prices: PRICES });
    assert.equal(groups.length, 1);
    assert.equal(groups[0].n, 25);
    assert.equal(groups[0].rolling.tokensPerSp, 5000 / 2);
    assert.equal(groups[0].series.length, 6);
  });
  it("the window slides: only the last PRs count", () => {
    const rs = many(25);
    for (let i = 0; i < 5; i++) rs[i].tokens[0].cacheRead = 1e9;
    const { groups } = spPrice(rs, { classOf, window: 20, prices: PRICES });
    assert.equal(groups[0].rolling.tokensPerSp, 2500);
    assert.ok(groups[0].series[0].tokensPerSp > 2500);
  });
  it("fewer than 20 PRs: no rolling value, the daily points stay", () => {
    const { groups } = spPrice(many(19), { classOf, window: 30, prices: PRICES });
    assert.equal(groups[0].rolling, null);
    assert.equal(groups[0].series.length, 0);
    assert.ok(groups[0].points.length > 0);
    assert.equal(groups[0].points[0].rolling, null);
  });
  it("an empty journal gives no groups and the report says so", () => {
    const data = { price: spPrice([], { classOf, prices: PRICES }), remaining: null, calibration: calibration([], { classOf }), window: 30, pricesVersion: "t1", excludedCount: 0 };
    assert.deepEqual(data.price.groups, []);
    const text = renderDashboard(data).join("\n");
    assert.match(text, /ціну SP не обчислено/);
    assert.match(text, /Немає PR із SP і diff/);
  });
  it("groups by class, author model and process version", () => {
    const rs = [rec(1), rec(2, { process: "2" }), rec(3, { tokens: [{ role: "author", model: "m-b", input: 10, cacheWrite: 0, cacheRead: 0, output: 0 }] })];
    const g = spPrice(rs, { classOf: (r) => (r.pr === 1 ? "A" : "B"), prices: PRICES }).groups;
    assert.deepEqual(g.map((x) => `${x.class}/${x.model}/${x.process}`), ["A/m-a/1", "B/m-a/2", "B/m-b/1"]);
  });
  it("PRC-02 (#1028): an old record with an exact model id and a new one with the family fall into one group", () => {
    const tok = (model) => [{ role: "author", model, input: 10, cacheWrite: 0, cacheRead: 0, output: 0 }];
    const rs = [rec(1, { tokens: tok(OPUS) }), rec(2, { tokens: tok("opus") })];
    assert.equal(authorModel(rs[0]), "opus");
    const g = spPrice(rs, { classOf, prices: PRICES }).groups;
    assert.deepEqual(g.map((x) => [x.model, x.n]), [["opus", 2]]);
  });
  it("the author model is the one with most author tokens, a PR without author tokens is skipped with the reason", () => {
    assert.equal(authorModel(rec(1)), "m-a");
    const r = rec(2, { tokens: [{ role: "review", model: "m-a", input: 5, cacheWrite: 0, cacheRead: 0, output: 0 }] });
    assert.equal(authorModel(r), null);
    assert.deepEqual(spPrice([r], { classOf, prices: PRICES }).skipped, [{ pr: 2, reason: "no author tokens" }]);
  });
  it("the journal's role code «a» (records.mjs writes the ledger letter) is the author: the PR gets a price", () => {
    // Regression: the records in docs/metrics/token-report.jsonl carry `role: "a"` (r, s, f, c for the others), and the
    // price looked only for «author» — every PR with SP was «no author tokens» and the price was empty.
    const t = (role, model, n) => ({ role, model, input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
    const r = rec(5, { tokens: [t("a", "m-b", 900), t("r", "m-a", 5000), t("f", "m-a", 100)] });
    assert.equal(authorModel(r), "m-b");
    const { groups, skipped } = spPrice([r], { classOf, prices: PRICES });
    assert.deepEqual(skipped, []);
    assert.deepEqual(groups.map((g) => [g.model, g.n, g.points[0].tokensPerSp]), [["m-b", 1, 3000]]);
    assert.equal(authorModel(rec(6, { tokens: [t("r", "m-a", 5), t("c", "m-a", 5), t("f", "m-a", 5)] })), null);
  });
  it("a PR with no SP in the body is skipped with the reason, never priced as 0 or 1", () => {
    const { groups, skipped } = spPrice([rec(1, { sp: null })], { classOf, prices: PRICES });
    assert.equal(groups.length, 0);
    assert.deepEqual(skipped, [{ pr: 1, reason: "no SP in the PR body" }]);
  });
  it("days excluded by events.json (true, or from–to) leave the statistics, the PR stays in the journal", () => {
    const ev = [{ at: "2026-12-02T10:00Z", exclude: true }, { at: "2026-12-04T00:00Z", exclude: { from: "2026-12-04", to: "2026-12-05", reason: "вичерпано ліміт" } }];
    const days = excludedDays(ev);
    assert.deepEqual([...days], ["2026-12-02", "2026-12-04", "2026-12-05"]);
    const rs = [rec(1, { at: "2026-12-02T10:00:00Z" }), rec(2, { at: "2026-12-03T10:00:00Z" }), rec(3, { at: "2026-12-05T01:00:00Z" })];
    const r = spPrice(rs, { classOf, excluded: days, prices: PRICES });
    assert.equal(r.groups[0].n, 1);
    assert.equal(r.skipped.length, 2);
  });
  it("the daily value is a point of that day's PRs; USD is — when a model has no price", () => {
    const rs = [rec(1, { at: "2026-12-01T01:00:00Z" }), rec(2, { at: "2026-12-01T02:00:00Z", sp: { sp: 5, p10: 1, p50: 2, p90: 3 } }), rec(3, { at: "2026-12-02T01:00:00Z", tokens: [{ role: "author", model: "zz", input: 7, cacheWrite: 0, cacheRead: 0, output: 0 }] })];
    const g = spPrice(rs, { classOf: () => "A", prices: PRICES }).groups;
    const p = g.find((x) => x.model === "m-a").points[0];
    assert.equal(p.prs, 2);
    assert.equal(p.tokensPerSp, 10000 / 7);
    assert.equal(g.find((x) => x.model === "zz").points[0].usdPerSp, null);
  });
  it("the window outside 20…40 is refused", () => {
    assert.throws(() => spPrice([], { classOf, window: 19, prices: PRICES }), RangeError);
    assert.throws(() => spPrice([], { classOf, window: 41, prices: PRICES }), RangeError);
  });
});

describe("PRC-02 дашборд «В» а): залишок", () => {
  const rows = parsePlan(PLAN, "docs/plans/poc-wave-9.md");
  it("reads class and SP of the plan rows by header", () => {
    assert.deepEqual(rows.map((r) => [r.key, r.class, r.sp]), [["poc-wave-9.md №1", "UI/потік", 3], ["poc-wave-9.md №2", "інфраструктура/процес", 5], ["poc-wave-9.md №3", "UI/потік", 2], ["poc-wave-9.md №4", "UI/потік", null]]);
  });
  it("remaining SP is the plan rows without a PR record; a row with no SP number is listed, not counted", () => {
    const r = remaining(rows, [rec(1, { plan: "poc-wave-9.md №2" })], null);
    assert.equal(r.open, 3);
    assert.equal(r.sp, 5);
    assert.deepEqual(r.noSp, ["poc-wave-9.md №4"]);
  });
  it("a «Рядок плану» with the docs/plans/ prefix or a trailing note closes its row", () => {
    assert.equal(planKey("docs/plans/poc-wave-9.md №2"), "poc-wave-9.md №2");
    assert.equal(planKey("poc-wave-9.md №2 (частина)"), "poc-wave-9.md №2");
    assert.equal(planKey("poc-wave-9.md №21"), "poc-wave-9.md №21");
    assert.equal(planKey("А2 — token-report"), null);
    const r = remaining(rows, [rec(1, { plan: "docs/plans/poc-wave-9.md №2" }), rec(2, { plan: "poc-wave-9.md №3 (частина)" })], null);
    assert.equal(r.open, 2);
    assert.equal(r.sp, 3);
  });
  it("an empty journal leaves every row open", () => {
    assert.equal(remaining(rows, [], null).sp, 10);
  });
  it("remaining items come from the last history point (PoC total − covered); without history they are null", () => {
    const h = { points: [["abcdef12", "2026-12-01T00:00:00Z", 1, 10, 100, 150], ["abcdef13", "2026-12-02T00:00:00Z", 2, 12, 110, 150]] };
    const r = remaining(rows, [], h);
    assert.equal(r.items, 40);
    assert.equal(r.itemsAt, "2026-12-02T00:00:00Z");
    assert.equal(remaining(rows, [], null).items, null);
    assert.equal(remaining(rows, [], { points: [] }).items, null);
  });
});

describe("PRC-02 дашборд «В» а): калібрування", () => {
  it("actual is test + src + doc without generated; ratio to P50 and the P10–P90 check", () => {
    const c = calibration([rec(1), rec(2, { diff: { test: 1000, src: 0, doc: 0, generated: 0 } })], { classOf });
    assert.equal(c.rows[0].actual, 200);
    assert.equal(c.rows[0].ratio, 1);
    assert.equal(c.rows[0].inside, true);
    assert.equal(c.rows[1].inside, false);
    assert.equal(c.rows[1].spActual, 5);
  });
  it("the correction of a class is the median of actual ÷ P50", () => {
    const rs = [10, 20, 30].map((k, i) => rec(i + 1, { diff: { test: 0, src: 200 * k, doc: 0, generated: 0 }, sp: { sp: 1, p10: 1, p50: 200, p90: 9999 } }));
    const c = calibration(rs, { classOf: () => "A" });
    assert.equal(c.classes[0].correction, 20);
    assert.equal(c.classes[0].n, 3);
    assert.equal(c.classes[0].inside, 3);
  });
  it("PRs with no SP or no diff are skipped with the reason; a PR without a plan class is «без класу»", () => {
    const c = calibration([rec(1, { sp: null }), rec(2, { diff: null }), rec(3)], { classOf: () => null });
    assert.deepEqual(c.skipped.map((s) => s.pr), [1, 2]);
    assert.equal(c.rows[0].class, NO_CLASS);
  });
});

describe("PRC-02 дашборд «В» а): команда dashboard", () => {
  const jsonl = (rs) => rs.map((r) => JSON.stringify(r)).join("\n");
  const files = (rs, extra = {}) => ({
    "j.jsonl": jsonl(rs), "p.json": JSON.stringify(PRICES), "e.json": JSON.stringify({ events: [] }), "plans/poc-wave-9.md": PLAN,
    "h.json": JSON.stringify({ points: [["abcdef12", "2026-12-02T00:00:00Z", 2, 12, 110, 150]] }), ...extra,
  });
  const base = ["dashboard", "--jsonl", "j.jsonl", "--prices", "p.json", "--events", "e.json", "--plans", "plans"];
  it("prints the three parts as Markdown: price with points, remaining in SP and items, calibration with corrections", () => {
    const r = cli([...base, "--plan", "poc-wave-9.md", "--history", "h.json"], files(many(22)));
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /## Ціна SP, ковзна/);
    assert.match(r.out, /\| UI\/потік \| m-a \| 1 \| 22 \| 2,5 \|/);
    assert.match(r.out, /### Денні значення \(точки\)/);
    assert.match(r.out, /- У SP: 7 /);
    assert.match(r.out, /- У пунктах PoC: 40/);
    assert.match(r.out, /\| UI\/потік \| 22 \| 22 \| ×1,00 \|/);
  });
  it("an empty journal exits 0 and says nothing was computed", () => {
    const r = cli([...base, "--plan", "poc-wave-9.md"], files([]));
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /ціну SP не обчислено/);
    assert.match(r.out, /- У SP: 10 /);
    assert.match(r.out, /історію \(`--history`\) не задано/);
  });
  it("fewer than 20 PRs: the table says «ковзну не обчислено»", () => {
    const r = cli(base, files(many(5)));
    assert.match(r.out, /5 < 20 PR: ковзну не обчислено/);
    assert.match(r.out, /План не задано/);
  });
  it("a PR without SP in the body is named in «Не в ціні» and «Не в калібруванні»", () => {
    const r = cli(base, files([rec(7, { sp: null })]));
    assert.match(r.out, /Не в ціні: 1 PR — no SP in the PR body: 1\./);
    assert.match(r.out, /#7 \(no SP in the PR body\)/);
    assert.match(r.out, /Не в калібруванні: 1 PR — no SP in the PR body: 1\./);
  });
  it("«Не в ціні» is one line of counts per reason, the full list in a closed <details> (owner, 2026-12-04)", () => {
    const rs = [...Array.from({ length: 30 }, (_, i) => rec(200 + i, { sp: null })), rec(300, { tokens: [] }), rec(301, { tokens: [] }), rec(302)];
    const data = { price: spPrice(rs, { classOf, prices: PRICES }), remaining: null, calibration: calibration(rs, { classOf }), window: 30, pricesVersion: "t1", excludedCount: 0 };
    const L = renderDashboard(data);
    const i = L.findIndex((l) => l.startsWith("Не в ціні:"));
    assert.equal(L[i], "Не в ціні: 32 PR — no SP in the PR body: 30, no author tokens: 2.");
    assert.equal(L[i + 2], "<details><summary>Усі 32 PR поза ціною</summary>");
    assert.match(L[i + 4], /^#\d+ \(.*\)\.$/);
    for (const x of ["#200 (no SP in the PR body)", "#229 (no SP in the PR body)", "#300 (no author tokens)", "#301 (no author tokens)"]) assert.ok(L[i + 4].includes(x), x);
    assert.equal(L[i + 6], "</details>");
    assert.ok(!L[i].includes("#"), "the summary line names no PR");
    // Only one line per list outside the details: the 30 «no SP» entries are not repeated.
    assert.equal(L.filter((l) => l.includes("#229")).length, 2, "once in each closed list (price, calibration)");
    assert.equal(L.filter((l) => /^<details>/.test(l)).length, 2);
  });
  it("refuses a window outside 20…40, a missing --jsonl and an unreadable --plan", () => {
    assert.equal(cli([...base, "--window", "10"], files([])).code, 1);
    assert.equal(cli(["dashboard"], files([])).code, 1);
    assert.equal(cli([...base, "--plan", "poc-wave-8.md"], files([])).code, 1);
  });
  it("a record plan with the docs/plans/ prefix gets the class of its row", () => {
    const r = cli(base, files([rec(1, { plan: "docs/plans/poc-wave-9.md №2" })]));
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\| інфраструктура\/процес \| m-a \| 1 \| 1 \|/);
  });
  it("a record plan whose file is missing gives a warning and «без класу», not a crash", () => {
    const r = cli(base, files([rec(1, { plan: "poc-wave-8.md №1" })]));
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /warning: plans\/poc-wave-8\.md/);
    assert.match(r.out, /без класу/);
  });
});
