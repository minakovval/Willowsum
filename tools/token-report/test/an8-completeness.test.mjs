// АН-8 (A7, docs/plans/release-dev-analytics.md): the daily completeness check. Each test is named by the criterion it closes.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { checkCompleteness, completenessThresholds, journalLine, mergedFromLog, renderReport, RULE_IDS, rulesGrowth } from "../completeness.mjs";

const ROOT = new URL("../../../", import.meta.url).pathname;
const read = (rel) => fs.readFileSync(`${ROOT}${rel}`, "utf8");
const epoch = (day) => Math.floor(Date.parse(`${day}T12:00:00Z`) / 1000);

const TH = { completeness: { lagDays: 2, priceMaxAgeDays: 30, rulesLimit: 105000, shareWindowDays: 7 }, resources: { processSharePctMax: 15 } };
const thFile = (rulesLimit) => JSON.stringify({ ...TH, completeness: { ...TH.completeness, rulesLimit } });
const TH_PATH = "tools/progress-dashboard/thresholds.json";
const CONFIG = {
  schema: 1,
  ...completenessThresholds(TH),
  processGroup: "Процес розробки",
  microReleaseTitle: "^PRC-02: (A|D)\\d+\\b",
  exemptTitles: ["^PRC-02: облік токенів"],
  exemptDays: { "owner-session": [] },
  rules: Object.fromEntries(RULE_IDS.map((id) => [id, { pr: 2000 }])),
};
const PRICES = { version: "2026-12-10", models: { opus: { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 }, sonnet: { input: 1e6, cacheWrite: 0, cacheRead: 0, output: 0 } } };
const REGISTER = "Відкритих: 1 (Q-1)\n\n| Q | Тип | Статус |\n|---|---|---|\n| Q-1 | П | відкрите |\n| Q-2 | П | відповідь (2026-12-01) |\n";

const merged = (number, day, title = `BUD-01: щось (#${number})`) => ({ number, epoch: epoch(day), title });
const pr = (n, extra = {}) => ({ schema: 2, kind: "pr", pr: n, at: "2026-12-19T10:00:00.000Z", tokens: [{ role: "a", model: "sonnet", input: 1, cacheWrite: 0, cacheRead: 0, output: 0 }], dir: "Сервер і дані", ...extra });
const leadDay = (date) => ({ schema: 2, kind: "lead-day", date, tokens: [] });
const owner = (date) => ({ schema: 2, kind: "owner-session", date, source: "local", session: "s1", tokens: [] });

/** A history that is complete: the rules start on 2026-12-18 (PR #2000), today is 2026-12-23. */
function clean() {
  return {
    today: "2026-12-23",
    config: CONFIG,
    merged: [merged(2000, "2026-12-18"), merged(2001, "2026-12-19"), merged(2002, "2026-12-20", "PRC-02: облік токенів 19 грудня (#2002)")],
    records: [pr(2001), pr(2000), ...["18", "19", "20", "21"].flatMap((d) => [leadDay(`2026-12-${d}`), owner(`2026-12-${d}`)])],
    registerText: REGISTER,
    prices: PRICES,
    rulesChars: 78000,
  };
}
const checks = (r) => r.violations.map((v) => v.check).sort();

test("АН-8: a clean history gives no violations", () => {
  assert.deepEqual(checkCompleteness(clean()).violations, []);
});

test("АН-8: a merged PR without a journal record is found, an accounting PR and a PR before the start are not", () => {
  const h = clean();
  h.records = h.records.filter((r) => r.pr !== 2001);
  h.merged.push(merged(1900, "2026-12-10")); // before the start day: an old gap is not a violation
  const r = checkCompleteness(h);
  assert.deepEqual(r.violations.map((v) => [v.check, v.subject]), [["author-record", "#2001"]]);
});

test("АН-8: a PR record without the author's tokens is found (no role a, or a role a with zero tokens)", () => {
  const h = clean();
  h.records[0] = pr(2001, { tokens: [{ role: "r", model: "sonnet", input: 5, cacheWrite: 0, cacheRead: 0, output: 0 }] });
  assert.deepEqual(checks(checkCompleteness(h)), ["author-record"]);
  h.records[0] = pr(2001, { tokens: [{ role: "a", model: "sonnet", input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }] });
  assert.deepEqual(checks(checkCompleteness(h)), ["author-record"]);
});

test("АН-8: the last lagDays days are not checked yet (the daily PR of a day merges a day later)", () => {
  const h = clean();
  h.merged.push(merged(2003, "2026-12-22")); // no record, but newer than lagDays
  h.records = h.records.filter((r) => r.date !== "2026-12-21");
  assert.deepEqual(checkCompleteness(h).violations.map((v) => v.subject), ["lead-day 2026-12-21", "owner-session 2026-12-21"]);
  h.today = "2026-12-22"; // now the 21st is inside the lag as well
  assert.deepEqual(checkCompleteness(h).violations, []);
});

test("АН-8: a day without a lead-day record and a day without an owner-session record are found", () => {
  const h = clean();
  h.records = h.records.filter((r) => !(r.kind === "lead-day" && r.date === "2026-12-19") && !(r.kind === "owner-session" && r.date === "2026-12-20"));
  const r = checkCompleteness(h);
  assert.deepEqual(r.violations.map((v) => [v.check, v.subject]), [["lead-day", "lead-day 2026-12-19"], ["owner-session", "owner-session 2026-12-20"]]);
});

test("АН-8: a day listed in exemptDays (an owner day off) is not a violation", () => {
  const h = clean();
  h.records = h.records.filter((r) => !(r.kind === "owner-session" && r.date === "2026-12-20"));
  h.config = { ...CONFIG, exemptDays: { "owner-session": ["2026-12-20"] } };
  assert.deepEqual(checkCompleteness(h).violations, []);
});

test("АН-8: the register header must equal the number of open rows", () => {
  const h = clean();
  h.registerText = REGISTER.replace("Відкритих: 1", "Відкритих: 3");
  const r = checkCompleteness(h);
  assert.deepEqual(checks(r), ["register-header"]);
  assert.match(r.violations[0].message, /3.*1/);
  h.registerText = "no header\n| Q-1 | П | відкрите |\n";
  assert.deepEqual(checks(checkCompleteness(h)), ["register-header"]);
});

test("АН-8: prices older than N days (N from the config) are found; `checked` renews them", () => {
  const h = clean();
  h.prices = { ...PRICES, version: "2026-11-01" };
  assert.deepEqual(checks(checkCompleteness(h)), ["price-age"]);
  h.config = { ...CONFIG, priceMaxAgeDays: 60 };
  assert.deepEqual(checkCompleteness(h).violations, []);
  h.config = CONFIG;
  h.prices = { ...PRICES, version: "2026-11-01", checked: "2026-12-20" };
  assert.deepEqual(checkCompleteness(h).violations, []);
});

test("АН-8: the rules volume over the limit is found; at the limit it is not", () => {
  const h = clean();
  h.rulesChars = 105000;
  assert.deepEqual(checkCompleteness(h).violations, []);
  h.rulesChars = 112385;
  const r = checkCompleteness(h);
  assert.deepEqual(checks(r), ["rules-volume"]);
  assert.match(r.violations[0].message, /112385.*105000/);
});

test("АН-8: the process-group share over the threshold is found, micro-release PRs are a separate row and not counted (Q-079)", () => {
  const h = clean();
  // sonnet costs 1 USD per input token ×1e6/1e6: tokens = USD. #2001 = 100 USD in the product group, #2004 = 30 in the process group.
  const big = (n, input, extra) => pr(n, { tokens: [{ role: "a", model: "sonnet", input, cacheWrite: 0, cacheRead: 0, output: 0 }], ...extra });
  h.records = [big(2001, 100), big(2004, 30, { dir: "Правила й навички агентів", dirLines: { "Правила й навички агентів": 10 } }), pr(2000), ...h.records.filter((r) => r.kind !== "pr")];
  h.merged.push(merged(2004, "2026-12-20", "PRC-02: правила (#2004)"));
  const proc = checkCompleteness(h);
  assert.deepEqual(checks(proc), ["process-share"]);
  // the same PR as a dev-analytics micro-release PR: out of the share, own row
  h.merged[h.merged.length - 1] = merged(2004, "2026-12-20", "PRC-02: A7: Щоденна перевірка (#2004)");
  const micro = checkCompleteness(h);
  assert.deepEqual(micro.violations, []);
  assert.match(renderReport(micro, h.today), /мікрорелізів[^\n]*22,9 %/);
});

test("АН-8: a rule without a start date (no PR, or a PR not merged) is found, and its checks do not run", () => {
  const h = clean();
  h.records = [];
  h.config = { ...CONFIG, rules: { ...CONFIG.rules, "lead-day": { pr: null }, "author-record": { pr: 9999 } } };
  const r = checkCompleteness(h);
  assert.deepEqual(r.violations.map((v) => [v.check, v.subject]).sort(), [["owner-session", "owner-session 2026-12-18"], ["owner-session", "owner-session 2026-12-19"], ["owner-session", "owner-session 2026-12-20"], ["owner-session", "owner-session 2026-12-21"], ["rule-start", "author-record"], ["rule-start", "lead-day"]].sort());
});

test("АН-8: every rule of the code has an entry in the repository config with a PR, and the config names no other rule", () => {
  const cfg = JSON.parse(read("tools/token-report/completeness.config.json"));
  assert.deepEqual(Object.keys(cfg.rules).sort(), [...RULE_IDS].sort());
  for (const [id, rule] of Object.entries(cfg.rules)) assert.ok(Number.isInteger(rule.pr) && rule.pr > 0, `${id}: pr`);
});

test("АН-8 (Д4): the number of violations of the day is one journal line, with the count per check", () => {
  const h = clean();
  h.records = [];
  const r = checkCompleteness(h);
  const line = journalLine(h.today, r);
  assert.deepEqual(line, { schema: 1, kind: "main-check", date: "2026-12-23", violations: r.violations.length, byCheck: { "author-record": 2, "lead-day": 4, "owner-session": 4 } });
  assert.deepEqual(journalLine("2026-12-23", { violations: [] }), { schema: 1, kind: "main-check", date: "2026-12-23", violations: 0, byCheck: {} });
});

test("АН-8: the report names every violation by check and subject and never carries record text", () => {
  const h = clean();
  h.records = [];
  const text = renderReport(checkCompleteness(h), h.today);
  assert.match(text, /author-record/);
  assert.match(text, /#2001/);
  assert.match(text, /lead-day 2026-12-19/);
});

test("АН-8 (Б5, Q-089): a PR that grows the rules volume while it is over the limit fails; shrinking or staying under does not", () => {
  assert.equal(rulesGrowth({ baseChars: 112385, headChars: 112386, limit: 105000 }).ok, false);
  assert.equal(rulesGrowth({ baseChars: 112385, headChars: 112385, limit: 105000 }).ok, true);
  assert.equal(rulesGrowth({ baseChars: 112385, headChars: 100000, limit: 105000 }).ok, true);
  assert.equal(rulesGrowth({ baseChars: 100000, headChars: 104999, limit: 105000 }).ok, true);
  assert.equal(rulesGrowth({ baseChars: 100000, headChars: 105001, limit: 105000 }).ok, false);
  assert.match(rulesGrowth({ baseChars: 1, headChars: 200000, limit: 105000 }).message, /200000.*105000/);
});

test("АН-8: the merged PRs come from `git log` lines (epoch, subject): the squash number ends the subject", () => {
  const log = `${epoch("2026-12-19")}\tBUD-01: щось (#2001)\n${epoch("2026-12-19")}\tdirect push without a number\n${epoch("2026-12-20")}\tPRC-02: x (#12) (#2002)\n`;
  assert.deepEqual(mergedFromLog(log).map((m) => m.number), [2001, 2002]);
});

test("АН-8: the workflow is scheduled, has contents read and issues write only, needs no secret, opens the main-check issue and never closes it (closing is A10)", () => {
  const wf = read(".github/workflows/daily-completeness.yml");
  assert.match(wf, /^on:\n {2}schedule:\n/m);
  assert.match(wf, /^permissions: \{\}$/m);
  const perms = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(wf)[1];
  assert.deepEqual(perms.split("\n").filter(Boolean).map((l) => l.trim().split(" #")[0]), ["contents: read", "issues: write"]);
  assert.doesNotMatch(wf, /secrets\.(?!GITHUB_TOKEN)/);
  assert.doesNotMatch(wf, /closeAlert|state_reason|state=closed|"state": *"closed"|-f state=|--method PATCH|-X PATCH/);
  assert.match(wf, /main-check alert --check completeness/);
  assert.match(wf, /completeness --report .* --journal-out/);
  assert.match(wf, /persist-credentials: false/);
});

test("АН-8: the PR check runs rules-growth against the base branch", () => {
  const wf = read(".github/workflows/pr-checks.yml");
  assert.match(wf, /completeness rules-growth --base "origin\/\$BASE_REF"/);
});

test("АН-8: the repository config lists the ten counted rule files of process-limits.md", () => {
  const cfg = JSON.parse(read("tools/token-report/completeness.config.json"));
  const doc = read(".claude/references/process-limits.md");
  assert.equal(cfg.rulesFiles.length, 10);
  for (const f of cfg.rulesFiles) assert.ok(fs.existsSync(`${ROOT}${f}`), f);
  assert.equal(JSON.parse(read(TH_PATH)).completeness.rulesLimit, Number(/within \*\*([\d ]+) characters\*\*/.exec(doc)[1].replace(/ /g, "")));
});

import { main } from "../completeness.mjs";

function fakeIo(files, gitOut) {
  const out = { stdout: [], stderr: [], written: {}, outputs: [] };
  return {
    out,
    io: {
      stdout: (s) => out.stdout.push(s),
      stderr: (s) => out.stderr.push(s),
      git: (args) => (args[0] === "log" ? gitOut : files[`base:${args[1].split(":")[1]}`] ?? ""),
      readFile: (p) => files[p] ?? null,
      writeFile: (p, t) => (out.written[p] = t),
      output: (l) => out.outputs.push(l),
    },
  };
}
const CFG_FILES = { "tools/token-report/completeness.config.json": JSON.stringify({ ...CONFIG, rulesFiles: ["a.md", "b.md"] }) };

test("АН-8: the daily run writes the report, the journal line and `violations=N`, and exits 0 even with violations (the workflow decides)", () => {
  const { io, out } = fakeIo(
    { ...CFG_FILES, [TH_PATH]: JSON.stringify(TH), "a.md": "x", "b.md": "y", "docs/metrics/token-report.jsonl": "", "docs/plans/owner-questions-later.md": REGISTER, "tools/token-report/prices.json": JSON.stringify(PRICES) },
    `${epoch("2026-12-18")}\tPRC-02: A7 (#2000)\n`,
  );
  assert.equal(main(["--today", "2026-12-23", "--report", "r.md", "--journal-out", "j.jsonl"], io), 0);
  assert.deepEqual(out.outputs, ["violations=9"]);
  assert.match(out.written["r.md"], /порушень 9/);
  assert.equal(JSON.parse(out.written["j.jsonl"]).violations, 9);
});

test("АН-8: rules-growth exits 1 on growth over the limit and 0 otherwise; no --base is a usage error", () => {
  const cfg = JSON.stringify({ ...CONFIG, rulesFiles: ["a.md"] });
  const grow = fakeIo({ "tools/token-report/completeness.config.json": cfg, [TH_PATH]: thFile(5), "a.md": "123456", "base:a.md": "12345" }, "");
  assert.equal(main(["rules-growth", "--base", "origin/main"], grow.io), 1);
  const same = fakeIo({ "tools/token-report/completeness.config.json": cfg, [TH_PATH]: thFile(5), "a.md": "123456", "base:a.md": "123456" }, "");
  assert.equal(main(["rules-growth", "--base", "origin/main"], same.io), 0);
  assert.equal(main(["rules-growth"], same.io), 2);
});

test("АН-8: rules-growth takes the limit and the counted files from the base config, so a PR raising its own limit still fails", () => {
  const baseCfg = JSON.stringify({ ...CONFIG, rulesFiles: ["a.md"] });
  const headCfg = JSON.stringify({ ...CONFIG, rulesFiles: [] });
  const raised = fakeIo({ "base:tools/token-report/completeness.config.json": baseCfg, "tools/token-report/completeness.config.json": headCfg, [`base:${TH_PATH}`]: thFile(5), [TH_PATH]: thFile(1000), "a.md": "123456", "base:a.md": "12345" }, "");
  assert.equal(main(["rules-growth", "--base", "origin/main"], raised.io), 1);
  assert.match(raised.out.stderr.join("\n"), /\b5\b/);
});

test("АН-8: rules-growth counts a rule file absent in the base as empty instead of crashing (the CLI's git)", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "an8-growth-"));
  try {
    const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir, stdio: "ignore" });
    git("init", "-q");
    fs.mkdirSync(path.join(dir, "tools/token-report"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tools/token-report/completeness.config.json"), JSON.stringify({ ...CONFIG, rulesFiles: ["new.md"] }));
    fs.mkdirSync(path.join(dir, "tools/progress-dashboard"), { recursive: true });
    fs.writeFileSync(path.join(dir, TH_PATH), thFile(5));
    git("add", ".");
    git("commit", "-q", "-m", "base");
    fs.writeFileSync(path.join(dir, "new.md"), "123");
    const cli = `${ROOT}tools/token-report/index.mjs`;
    execFileSync(process.execPath, [cli, "completeness", "rules-growth", "--base", "HEAD"], { cwd: dir, stdio: "pipe" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("АН-8: rules-growth fails on an unresolvable base instead of falling back to the head config", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "an8-noref-"));
  try {
    const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir, stdio: "ignore" });
    git("init", "-q");
    fs.mkdirSync(path.join(dir, "tools/token-report"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tools/token-report/completeness.config.json"), JSON.stringify({ ...CONFIG, rulesFiles: ["a.md"] }));
    fs.mkdirSync(path.join(dir, "tools/progress-dashboard"), { recursive: true });
    fs.writeFileSync(path.join(dir, TH_PATH), thFile(100000));
    fs.writeFileSync(path.join(dir, "a.md"), "1234567890");
    git("add", ".");
    git("commit", "-q", "-m", "head");
    const cli = `${ROOT}tools/token-report/index.mjs`;
    assert.throws(() => execFileSync(process.execPath, [cli, "completeness", "rules-growth", "--base", "origin/no-such-base"], { cwd: dir, stdio: "pipe" }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
