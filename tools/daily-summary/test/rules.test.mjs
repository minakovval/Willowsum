import { test } from "node:test";
import assert from "node:assert/strict";
import { processShare, redRun, ruleLines, silentMainChecks, stateStale, unlabelledIssues, withoutTokenComment } from "../rules.mjs";

const D = "2026-12-20";
const pr = (number, kind, merged = `${D}T10:00:00Z`) => ({ number, title: `PR ${number}`, merged_at: merged, body: `Вид роботи: ${kind}` });
const green = {
  prs: { value: [pr(1, "робота"), pr(2, "робота")] },
  issues: { value: [{ number: 5, title: "x", created_at: `${D}T09:00:00Z`, labels: [{ name: "follow-up" }] }] },
  mainCheck: { value: [] },
  runs: { e2e: { value: { conclusion: "success" } }, evaluator: { value: null } },
  state: { value: { updated_at: `${D}T11:00:00Z` } },
  tokenComments: { value: new Map([[1, ["Облік токенів PR #1\n\n```jsonl"]], [2, ["Облік токенів PR #2"]]]) },
};

test("rules: all kept gives one line, no gaps", () => {
  const t = ruleLines(D, green).join("\n");
  assert.match(t, /### Правила: що потребує дії/);
  assert.match(t, /Усі перевірені правила виконано/);
  assert.doesNotMatch(t, /немає даних|S1|S3|S8|P12|C1|C2|C3/);
});

test("S8: process share above 15 % of the day's merged PRs", () => {
  const many = [pr(1, "накладні"), ...Array.from({ length: 6 }, (_, i) => pr(10 + i, "робота"))]; // 1 of 7 = 14 %
  assert.equal(processShare(many).over, false);
  assert.equal(processShare([pr(1, "накладні"), ...many]).over, true); // 2 of 8 = 25 %
  assert.equal(processShare([]).over, false);
});

test("P12: only issues (not PRs) opened that day without any label", () => {
  const list = [
    { number: 1, created_at: `${D}T01:00:00Z`, labels: [] },
    { number: 2, created_at: `${D}T01:00:00Z`, labels: [], pull_request: {} },
    { number: 3, created_at: "2026-12-19T23:00:00Z", labels: [] },
    { number: 4, created_at: `${D}T02:00:00Z`, labels: [{ name: "bug" }] },
  ];
  assert.deepEqual(unlabelledIssues(list, D).map((i) => i.number), [1]);
});

test("C1: an open main-check issue older than a day with no comment", () => {
  const list = [
    { number: 1, state: "open", created_at: "2026-12-19T10:00:00Z", comments: 0 },
    { number: 2, state: "open", created_at: `${D}T10:00:00Z`, comments: 0 }, // younger than a day at the end of D
    { number: 3, state: "open", created_at: "2026-12-18T10:00:00Z", comments: 1 },
  ];
  assert.deepEqual(silentMainChecks(list, D).map((i) => i.number), [1]);
});

test("C2/C3, S1, S3: red run, stale #179, missing token comment (exact number, #2 is not #20)", () => {
  assert.equal(redRun({ conclusion: "failure" }), true);
  assert.equal(redRun({ conclusion: "success" }), false);
  assert.equal(redRun(null), false);
  assert.equal(stateStale([pr(1, "робота", `${D}T12:00:00Z`)], { updated_at: `${D}T11:00:00Z` }), true);
  assert.equal(stateStale([], { updated_at: `${D}T11:00:00Z` }), false);
  const miss = withoutTokenComment([pr(2, "робота"), pr(20, "робота")], new Map([[2, ["Облік токенів PR #20"]], [20, ["Облік токенів PR #20"]]]));
  assert.deepEqual(miss.map((p) => p.number), [2]);
});

test("rules: each failed source says why, and a red row is listed", () => {
  const t = ruleLines(D, { ...green, issues: { error: "HTTP 502" }, runs: { e2e: { value: { conclusion: "failure", html_url: "https://example.test/r" } }, evaluator: { error: "HTTP 403" } } }).join("\n");
  assert.match(t, /немає даних: нові issues: HTTP 502/);
  assert.match(t, /немає даних: evaluator: HTTP 403/);
  assert.match(t, /C2: останній запуск e2e-main червоний \(failure\): https:\/\/example\.test\/r/);
  assert.doesNotMatch(t, /Усі перевірені правила виконано/);
});

test("rules: an untrusted issue title is escaped", () => {
  const t = ruleLines(D, { ...green, mainCheck: { value: [{ number: 9, state: "open", title: "[x](http://e) @a", created_at: "2026-12-18T01:00:00Z", comments: 0 }] } }).join("\n");
  assert.match(t, /\\\[x\\\]\\\(http:\/\/e\\\) @\u2060a/);
});

test("P12: unlabelled issues are one line of numbers", () => {
  const bare = (n) => ({ number: n, title: "t", created_at: `${D}T01:00:00Z`, labels: [] });
  const t = ruleLines(D, { ...green, issues: { value: [bare(5), bare(6)] } }).join("\n");
  assert.match(t, /- P12: 2 нових issues без мітки .*: #5, #6\./);
});
