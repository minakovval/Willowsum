import { test } from "node:test";
import assert from "node:assert/strict";
import { isDoneComment, processShare, redRun, ruleLines, silentMainChecks, staleInWork, stateStale, unlabelledIssues, weightyDecisions, withoutTokenComment } from "../rules.mjs";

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
    { number: 3, state: "open", created_at: "2026-12-18T10:00:00Z", comments: 1, doneLine: true },
  ];
  assert.deepEqual(silentMainChecks(list, D).map((i) => i.number), [1]);
});

test("C2/C3, S1, S3: red run, stale #179, missing token comment (exact number, #2 is not #20)", () => {
  assert.equal(redRun({ conclusion: "failure" }), true);
  assert.equal(redRun({ conclusion: "success" }), false);
  assert.equal(redRun({ conclusion: "cancelled" }), false); // evaluator: cancel-in-progress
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

test("C1: workflow alert comments are not a «Що зроблено:» answer", () => {
  const bot = { user: { login: "github-actions[bot]", type: "Bot" }, body: "Що зроблено: звіт" };
  const human = { user: { login: "owner", type: "User" }, body: "Що зроблено: виправлено в #10" };
  assert.equal(isDoneComment(bot), false);
  assert.equal(isDoneComment({ user: { type: "User" }, body: "Що зроблено:" }), false);
  assert.equal(isDoneComment({ user: { type: "User" }, body: "дивлюсь" }), false);
  assert.equal(isDoneComment(human), true);
  const issue = { number: 7, state: "open", created_at: "2026-12-18T10:00:00Z", comments: 3 }; // three bot reports
  assert.deepEqual(silentMainChecks([issue], D).map((i) => i.number), [7]);
});

test("collectRules: P12 since the UTC day start, C2/C3 last scheduled run on main, C1 reads the issue comments", async () => {
  const { collectRules } = await import("../index.mjs");
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    if (path.includes("labels=main-check")) return [{ number: 7, state: "open", title: "t", created_at: "2026-12-18T10:00:00Z", comments: 2 }];
    if (path.startsWith("/repos/o/r/issues/7/comments")) return [{ user: { type: "Bot" }, body: "звіт" }, { user: { type: "User" }, body: "Що зроблено: виправлено" }];
    if (path.includes("/actions/workflows/")) return { workflow_runs: [{ conclusion: "failure", html_url: "https://example.test/run" }] };
    if (path === "/repos/o/r/issues/179") return { updated_at: `${D}T23:00:00Z` };
    return [];
  };
  const r = await collectRules(api, "o/r", D, { value: [] }, { listDir: () => [] });
  assert.ok(calls.some((p) => p.startsWith(`/repos/o/r/issues?state=all&since=${D}T00:00:00.000Z`)));
  for (const f of ["e2e-main.yml", "evaluator.yml"]) {
    const p = calls.find((c) => c.includes(`/actions/workflows/${f}/runs?`));
    assert.match(p, /[?&]branch=main(&|$)/);
    assert.match(p, /[?&]event=schedule(&|$)/);
    assert.match(p, /[?&]status=completed(&|$)/);
  }
  assert.equal(r.mainCheck.value[0].doneLine, true);
  assert.equal(r.runs.e2e.value.conclusion, "failure");
});

test("S1: «PR у роботі» of #179 names PRs that are no longer open (only the #N that opens a list item)", () => {
  const body = "# Стан\n\n## PR у роботі\n- #2090 готовий\n- #2088 блокує #1669\n- #2091 чернетка\n\n## Злито\n- #2001\n";
  assert.deepEqual(staleInWork(body, [2088]), [2090, 2091]);
  assert.deepEqual(staleInWork("## Злито\n- #1", []), []);
  const t = ruleLines(D, { ...green, state: { value: { ...green.state.value, body } }, openPrs: { value: [2088] } }).join("\n");
  assert.match(t, /S1: у #179 «PR у роботі» вже злиті чи закриті #2090, #2091/);
  assert.match(ruleLines(D, { ...green, openPrs: { error: "HTTP 500" } }).join("\n"), /немає даних.*відкриті PR: HTTP 500/);
});

test("O1: today's unapproved decisions weighted money or data, escaped", () => {
  const md = [
    "# Рішення",
    `- Рішення ведучого (${D}; власник не схвалював; вага: гроші; PR #1): ліміт <b>5</b> USD; бо так.`,
    `- Рішення ведучого (${D}; власник не схвалював; вага: дрібне; PR #1): відступ 8 px.`,
    "- Рішення ведучого (2026-12-19; власник не схвалював; вага: дані; PR #2): учора.",
    `- Рішення ведучого (${D}; власник не схвалював; вага: дані; PR #3): зберігати 30 днів.`,
  ].join("\n");
  const ds = weightyDecisions([{ file: `${D}-x.md`, md }], D);
  assert.deepEqual(ds.map((d) => d.w), ["гроші", "дані"]);
  const t = ruleLines(D, { ...green, decisions: { value: ds } }).join("\n");
  assert.match(t, /O1: 2026-12-20-x\.md: рішень без схвалення з вагою «гроші», «дані»: 2;/);
  assert.match(t, /\\<b\\>5\\<\/b\\>/);
  assert.doesNotMatch(t, /Усі перевірені правила виконано/);
  assert.match(ruleLines(D, { ...green, decisions: { value: [] } }).join("\n"), /Усі перевірені правила виконано/);
});

test("O1: the first decision's text is cut to 160 characters before it goes into the comment", () => {
  const md = `- Рішення ведучого (${D}; власник не схвалював; вага: гроші; PR #1): ${"я".repeat(400)}`;
  const line = ruleLines(D, { ...green, decisions: { value: weightyDecisions([{ file: `${D}-y.md`, md }], D) } }).find((l) => l.startsWith("- O1"));
  assert.ok(line.includes("я".repeat(160)));
  assert.ok(!line.includes("я".repeat(161)));
});
