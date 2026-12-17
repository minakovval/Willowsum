// Створено: 2026-12-17
// Мікрорелиз dev-analytics, A3 (АН-4): `journal-check --base` перевіряє лише рядки, які PR дописує до журналів
// docs/metrics/*.jsonl; старі рядки не перевіряються повторно й не викликають GitHub; у CI для PR, що змінює docs/metrics/.
// Synthetic journals in a temp dir; `git` and `gh` are fakes. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { describe, it } from "node:test";
import { JOURNALS } from "../journal.mjs";
import { main } from "../lib.mjs";
import { leadDayRecord } from "../records.mjs";

const j = (o) => JSON.stringify(o);
const lim = (date, over = {}) => ({ schema: 1, date, at: `${date}T21:00:00Z`, weeklyUsedPct: 41.5, resetAt: "2026-12-30T10:00:00Z", projectTokens: 5, otherTokens: null, ...over });
const day = (date, model = "opus") => ({ ...leadDayRecord(date, []), tokens: [{ role: "lead", model, input: 1, cacheWrite: 0, cacheRead: 0, output: 0 }] });
const prRec = (pr) => ({ schema: 2, kind: "pr", pr, at: "2026-12-10T10:00:00.000Z", days: [{ date: "2026-12-10" }], tokens: [] });
const lines = (...rows) => `${rows.map(j).join("\n")}\n`;

/** A repo in a temp dir whose base (origin/main) has `base` and whose working tree has `now`, per journal. */
function check({ base, now, gh, flags = [] }) {
  const root = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/an4-`);
  fs.mkdirSync(`${root}/docs/metrics`, { recursive: true });
  const ok = { forecast: "", limits: lines(lim("2026-12-01")), tokens: "" };
  const both = (side) => ({ ...ok, ...side });
  const b = both(base);
  const n = both({ ...base, ...now });
  for (const [k, p] of Object.entries(JOURNALS)) fs.writeFileSync(`${root}/${p}`, n[k]);
  const calls = { gh: [], git: [] };
  const out = [];
  const err = [];
  const code = main(["journal-check", "--root", root, "--base", "origin/main", ...flags], {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    git: (args) => {
      calls.git.push(args[1]);
      const path = args[1].split(":")[1];
      return b[Object.keys(JOURNALS).find((k) => JOURNALS[k] === path)];
    },
    gh: (args) => {
      calls.gh.push(args[1]);
      if (!gh) throw new Error("offline");
      return gh(args);
    },
  });
  return { code, err: err.join("\n"), out: out.join("\n"), calls };
}

describe("АН-4: journal-check --base checks only the lines the PR adds", () => {
  it("a bad new line fails, and the message names the file and the line number", () => {
    const base = { limits: lines(lim("2026-12-01"), lim("2026-12-02")) };
    const r = check({ base, now: { limits: base.limits + lines(lim("2026-12-03"), lim("2026-12-04", { weeklyUsedPct: 150 })) } });
    assert.equal(r.code, 1);
    assert.match(r.err, /limit-snapshots\.jsonl:4: weeklyUsedPct/);
    assert.doesNotMatch(r.err, /limit-snapshots\.jsonl:3:/);
    assert.match(r.out, /1 errors/);
  });

  it("a bad new line that is not JSON, or has a date not after the old last one, is named too", () => {
    const base = { limits: lines(lim("2026-12-05")) };
    const r = check({ base, now: { limits: `${base.limits}${j(lim("2026-12-04"))}\n{oops\n` } });
    assert.equal(r.code, 1);
    assert.match(r.err, /limit-snapshots\.jsonl:2: date 2026-12-04 is not after the previous line/);
    assert.match(r.err, /limit-snapshots\.jsonl:3: not a JSON line/);
  });

  it("a bad line already on the base is not checked again (all three journals); a good new line passes", () => {
    const base = { limits: `${j(lim("2026-12-01", { weeklyUsedPct: 999 }))}\n`, forecast: "{old garbage}\n", tokens: lines(day("2026-12-01", "claude-x-1")) };
    const r = check({
      base,
      now: { limits: base.limits + lines(lim("2026-12-02")), forecast: base.forecast, tokens: base.tokens + lines(day("2026-12-02")) },
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /3 files, 0 errors/);
  });

  it("a bad new token record is named by line, and a second record of an old key is an error", () => {
    const base = { tokens: lines(day("2026-12-01", "claude-x-1"), day("2026-12-02")) };
    const r = check({ base, now: { tokens: base.tokens + lines(day("2026-12-03", "claude-x-2"), day("2026-12-02")) } });
    assert.equal(r.code, 1);
    assert.match(r.err, /token-report\.jsonl:3: record lead-day 2026-12-03: model "claude-x-2"/);
    assert.match(r.err, /token-report\.jsonl:4: a second record lead-day 2026-12-02/);
    assert.doesNotMatch(r.err, /token-report\.jsonl:1:/);
  });

  it("changing or removing an old line is still an error, so old lines stay as they were", () => {
    const base = { limits: lines(lim("2026-12-01"), lim("2026-12-02")) };
    const r = check({ base, now: { limits: lines(lim("2026-12-01", { projectTokens: 6 }), lim("2026-12-02")) } });
    assert.equal(r.code, 1);
    assert.match(r.err, /limit-snapshots\.jsonl:1: .* append-only/);
  });

  it("GitHub is asked about the new pr records only, never about an old one", () => {
    const base = { tokens: lines(prRec(3), prRec(4)) };
    const asked = [];
    const gh = (a) => {
      asked.push(a[1]);
      return j({ closed_at: a[1].endsWith("/9") ? "2026-11-01T00:00:00Z" : null });
    };
    const r = check({ base, now: { tokens: base.tokens + lines(prRec(9)) }, gh });
    assert.deepEqual(asked, ["repos/{owner}/{repo}/pulls/9"]);
    assert.equal(r.code, 1);
    assert.match(r.err, /#9: the PR was closed 2026-11-01/);
    const same = check({ base, now: {}, gh });
    assert.equal(same.code, 0, same.err);
    assert.equal(same.calls.gh.length, 0, "no new line: no GitHub request");
  });

  it("with --github (CI) a GitHub failure on a new pr record is an error, not a skipped rule; without it, a warning", () => {
    const base = { tokens: lines(prRec(3)) };
    const now = { tokens: base.tokens + lines(prRec(9)) };
    const failing = () => {
      throw new Error("HTTP 404: Not Found");
    };
    const ci = check({ base, now, gh: failing, flags: ["--github"] });
    assert.equal(ci.code, 1, "an API failure must not let the CI check pass");
    assert.match(ci.err, /token-report\.jsonl: record #9: GitHub did not return the PR/);
    const local = check({ base, now, gh: failing });
    assert.equal(local.code, 0, local.err);
    assert.match(local.err, /warning: GitHub API not available/);
  });

  it("a journal missing on the base is new: every line of it is checked", () => {
    const root = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/an4-`);
    fs.mkdirSync(`${root}/docs/metrics`, { recursive: true });
    fs.writeFileSync(`${root}/${JOURNALS.forecast}`, "");
    fs.writeFileSync(`${root}/${JOURNALS.tokens}`, "");
    fs.writeFileSync(`${root}/${JOURNALS.limits}`, lines(lim("2026-12-01", { weeklyUsedPct: 999 })));
    const err = [];
    const code = main(["journal-check", "--root", root, "--base", "origin/main"], { stdout() {}, stderr: (s) => err.push(s), git: () => { throw new Error("not on the base"); }, gh: () => { throw new Error("offline"); } });
    assert.equal(code, 1);
    assert.match(err.join("\n"), /limit-snapshots\.jsonl:1: weeklyUsedPct/);
  });
});

describe("АН-4: CI runs journal-check for a PR that changes docs/metrics/", () => {
  const wf = fs.readFileSync(new URL("../../../.github/workflows/pr-checks.yml", import.meta.url), "utf8");
  it("pr-checks.yml has a pull_request step with --base origin/<base> that runs only when docs/metrics/ changed", () => {
    const i = wf.indexOf("index.mjs journal-check");
    assert.ok(i > 0, "no journal-check step");
    const step = wf.slice(wf.lastIndexOf("      - name:", i), wf.indexOf("\n      - ", i));
    assert.match(step, /github\.event_name == 'pull_request'/);
    assert.match(step, /docs\/metrics\//);
    assert.match(step, /journal-check --base "origin\/\$BASE_REF" --github/, "CI: a GitHub failure is an error");
    assert.doesNotMatch(step, /if git diff[^\n]*\|/, "a git diff failure piped into the `if` reads as «not changed» and skips the check");
    assert.match(step, /BASE_REF: \$\{\{ github\.base_ref \}\}/);
    assert.doesNotMatch(step.slice(step.indexOf("run:")), /\$\{\{/, "event values go through env, not run:");
  });

  /** Runs the step's own `run:` script in a throwaway repo whose `tools/token-report/index.mjs` is a stub that prints its arguments. */
  function runStep(changed) {
    const i = wf.indexOf("index.mjs journal-check");
    const step = wf.slice(wf.lastIndexOf("      - name:", i), wf.indexOf("\n      - ", i));
    const script = step.slice(step.indexOf("run: |") + "run: |".length).replace(/^ {10}/gm, "");
    const root = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/an4-ci-`);
    const git = (...a) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: root, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    fs.mkdirSync(`${root}/tools/token-report`, { recursive: true });
    fs.writeFileSync(`${root}/tools/token-report/index.mjs`, "console.log('RAN ' + process.argv.slice(2).join(' '));\n");
    fs.writeFileSync(`${root}/a.txt`, "a");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "-b", "pr");
    fs.mkdirSync(`${root}/${changed.slice(0, changed.lastIndexOf("/"))}`, { recursive: true });
    fs.writeFileSync(`${root}/${changed}`, "x");
    git("add", "-A");
    git("commit", "-q", "-m", "pr");
    return execFileSync("bash", ["-e", "-c", script], { cwd: root, encoding: "utf8", env: { ...process.env, BASE_REF: "main" } });
  }
  it("the step runs journal-check --base when docs/metrics/ changed, and is skipped when it did not", () => {
    assert.match(runStep("docs/metrics/x.jsonl"), /RAN journal-check --base origin\/main/);
    const skipped = runStep("docs/other.md");
    assert.match(skipped, /journal-check skipped/);
    assert.doesNotMatch(skipped, /RAN/);
  });
});
