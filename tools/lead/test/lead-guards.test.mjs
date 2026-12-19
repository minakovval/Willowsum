// Створено: 2026-12-19 · Оновлено: 2026-12-19
// tools/lead security guards, offline: a stub `gh` on PATH and throwaway git repos; never calls GitHub.
// ml.sh merges only on merge-ready's own READY; a sync is confirmed only by `merge-ready --sync-confirm`
// (sconf.sh and syncgo.sh post no review themselves), whose git checks refuse a head change that is not a mechanical
// merge of main. PR numbers and trailer values are validated before any call.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { mainMergesOnly, realGit, sensitiveSync, unchanged } from "../../pr-rules/lib/sync-confirm.mjs";

const DIR = fileURLToPath(new URL("..", import.meta.url));
const SHA = "1".repeat(40);
const SESSION = "https://claude.ai/code/session_test0";

/** A stub `gh` that answers the calls of ml.sh / sconf.sh and logs every merge or review POST/PUT. */
function stubGh(dir, log) {
  mkdirSync(join(dir, "bin"), { recursive: true });
  const gh = join(dir, "bin", "gh");
  writeFileSync(
    gh,
    `#!/bin/bash
a="$*"
echo "GH $a" >> "${log}"
case "$a" in
  *"-X PUT"*"/merge"*) echo "MERGE $a" >> "${log}"; echo "true deadbeef";;
  *"/reviews"*) echo "REVIEW $a" >> "${log}"; echo "review 1";;
  *ready_for_review*) :;;
  *check-runs*requirements*) echo 2;;
  *check-runs*) echo "";;
  *"--jq .title"*) echo t;;
  *"--jq .head.sha"*) echo ${SHA};;
  *"--jq .head.ref"*) echo pr;;
  *) echo '{"head":{"sha":"${SHA}"}}';;
esac
`,
  );
  chmodSync(gh, 0o755);
  return join(dir, "bin");
}

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
function repo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "t@example.invalid"], ["user.name", "t"]]) git(dir, "config", k, v);
  return dir;
}

/** LEAD_WT: a clone whose origin/main carries a stub merge-ready.mjs (ml.sh checks out origin/main first). */
function leadWt(tmp, mergeReady) {
  const origin = repo(join(tmp, "origin"));
  mkdirSync(join(origin, "tools/pr-rules"), { recursive: true });
  writeFileSync(join(origin, "tools/pr-rules/merge-ready.mjs"), mergeReady);
  git(origin, "add", ".");
  git(origin, "commit", "-qm", "stub");
  const wt = join(tmp, "wt");
  git(tmp, "clone", "-q", origin, wt);
  return wt;
}

const run = (script, args, env) =>
  spawnSync("bash", [join(DIR, script), ...args], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, CLAUDE_SESSION_URL: SESSION, CLAUDE_MODEL_FAMILY: "Opus", SC: "", ...env },
  });

function setup(mergeReady) {
  const tmp = mkdtempSync(join(tmpdir(), "lead-guard-"));
  const log = join(tmp, "log");
  writeFileSync(log, "");
  const wt = leadWt(tmp, mergeReady);
  return { tmp, log, wt, env: { PATH: `${stubGh(tmp, log)}:${process.env.PATH}`, LEAD_WT: wt } };
}

describe("ml.sh merges only on merge-ready's READY", () => {
  for (const [name, body, merges] of [
    ["a crashing merge-ready", 'throw new Error("boom");', false],
    ["merge-ready with no verdict line", 'console.log("CI: ok"); process.exitCode = 0;', false],
    ["merge-ready NOT READY on a review", 'console.log("FAIL review: no Verdict: Ready on head"); console.log("NOT READY"); process.exitCode = 1;', false],
    ["merge-ready READY", 'console.log("READY");', true],
  ]) {
    it(`${name} → ${merges ? "merges" : "no merge call"}`, () => {
      const { log, env } = setup(body);
      const r = run("ml.sh", ["7"], env);
      const merged = /MERGE /.test(readFileSync(log, "utf8"));
      assert.equal(merged, merges, r.stdout + r.stderr);
      assert.equal(r.status === 0, merges, r.stdout + r.stderr);
    });
  }
  it("the merge commit carries exactly the two trailers", () => {
    const { log, env } = setup('console.log("READY");');
    run("ml.sh", ["7"], env);
    const merge = readFileSync(log, "utf8").split("\nMERGE ")[1] ?? "";
    assert.match(merge, new RegExp(`commit_message=Co-Authored-By: Claude Opus\\nClaude-Session: ${SESSION.replace(/\./g, "\\.")}\\s`));
  });
});

describe("tools/lead input guards stop before any gh call", () => {
  for (const [what, script, args, env] of [
    ["a non-numeric PR number in ml.sh", "ml.sh", ["7;x"], {}],
    ["a PR number in mg.sh that is not digits only", "mg.sh", ["../7"], {}],
    ["a PR number in syncgo.sh that is not digits only", "syncgo.sh", ["7 "], {}],
    ["a PR number in sconf.sh that is not digits only", "sconf.sh", ["x"], {}],
    ["a PR number in go2.sh that is not digits only", "go2.sh", ["0", SHA], {}],
    ["a SHA in go2.sh that is not 40 hex digits", "go2.sh", ["7", "HEAD"], {}],
    ["a PR number in mq.sh that is not digits only", "mq.sh", ["7", "a/b"], {}],
    ["a session URL off claude.ai", "ml.sh", ["7"], { CLAUDE_SESSION_URL: "https://example.invalid/s" }],
    ["a session URL with a newline", "ml.sh", ["7"], { CLAUDE_SESSION_URL: `${SESSION}\nX: y` }],
    ["a model family with digits", "ml.sh", ["7"], { CLAUDE_MODEL_FAMILY: "Opus 4" }],
    ["a model family with a newline", "ml.sh", ["7"], { CLAUDE_MODEL_FAMILY: "Opus\nX: y" }],
  ]) {
    it(`refuses ${what}`, () => {
      const { log, env: base } = setup('console.log("READY");');
      const r = run(script, args, { ...base, ...env });
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.equal(readFileSync(log, "utf8"), "", r.stdout + r.stderr);
    });
  }
});

describe("a sync is confirmed only through merge-ready --sync-confirm", () => {
  it("sconf.sh runs merge-ready N --sync-confirm, posts no review itself and passes on its exit code", () => {
    const { log, env } = setup(
      'import { appendFileSync } from "node:fs"; appendFileSync(process.env.ARGS_LOG, process.argv.slice(2).join(" ") + "\\n"); console.log("sync-confirm: not only mechanical merges; nothing posted"); console.log("NOT READY"); process.exitCode = 1;',
    );
    const argsLog = `${log}.args`;
    const r = run("sconf.sh", ["7"], { ...env, ARGS_LOG: argsLog });
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(argsLog, "utf8"), "7 --sync-confirm\n");
    assert.doesNotMatch(readFileSync(log, "utf8"), /REVIEW /, r.stdout + r.stderr);
  });

  it("syncgo.sh and sconf.sh post no review: the confirmation is ml.sh's merge-ready --sync-confirm (SC=1)", () => {
    for (const f of ["syncgo.sh", "sconf.sh", "mg.sh", "mq.sh", "go2.sh"]) {
      assert.doesNotMatch(readFileSync(join(DIR, f), "utf8"), /\/reviews|Verdict: Ready/, f);
    }
    assert.match(readFileSync(join(DIR, "syncgo.sh"), "utf8"), /^SC=1 bash "\$LEAD_DIR\/go2\.sh" "\$N" "\$S"$/m);
    assert.match(readFileSync(join(DIR, "ml.sh"), "utf8"), /\[ -n "\$SC" \] && \(cd "\$LEAD_WT" && node tools\/pr-rules\/merge-ready\.mjs "\$N" --sync-confirm/);
  });

  it("a non-merge commit that moves the PR's lines into another file fails the --sync-confirm checks; a mechanical merge of main passes", () => {
    const tmp = mkdtempSync(join(tmpdir(), "lead-sync-"));
    const origin = repo(join(tmp, "origin"));
    writeFileSync(join(origin, "README"), "base\n");
    git(origin, "add", ".");
    git(origin, "commit", "-qm", "base");
    git(origin, "checkout", "-qb", "pr");
    writeFileSync(join(origin, "notes.md"), "run: echo ok\n");
    git(origin, "add", ".");
    git(origin, "commit", "-qm", "pr");
    const O = git(origin, "rev-parse", "HEAD");
    git(origin, "rm", "-q", "notes.md");
    mkdirSync(join(origin, ".github/workflows"), { recursive: true });
    writeFileSync(join(origin, ".github/workflows/x.yml"), "run: echo ok\n");
    git(origin, "add", ".");
    git(origin, "commit", "-qm", "not a merge of main");
    const S = git(origin, "rev-parse", "HEAD");
    const g = realGit(origin);
    const foundationMd = "```foundation-paths\n.github/**\n```\n";
    // the gates syncConfirm applies in this order: mechanical merges of main, unchanged diff, sensitive conditions
    assert.notDeepEqual(mainMergesOnly(g, O, S, "main"), []);
    assert.equal(unchanged(g, O, S, "main"), "changed");
    assert.notEqual(sensitiveSync(g, O, S, { base: "main", foundationMd }), "ok");
    // control: a GitHub-style merge of a newer main into the reviewed head passes every gate
    git(origin, "checkout", "-q", "main");
    writeFileSync(join(origin, "other.txt"), "main moved on\n");
    git(origin, "add", ".");
    git(origin, "commit", "-qm", "main moves on");
    git(origin, "checkout", "-q", "-b", "pr2", O);
    git(origin, "merge", "-q", "--no-edit", "main");
    const M = git(origin, "rev-parse", "HEAD");
    assert.deepEqual(mainMergesOnly(g, O, M, "main"), []);
    assert.equal(unchanged(g, O, M, "main"), "unchanged");
    assert.equal(sensitiveSync(g, O, M, { base: "main", foundationMd }), "ok");
  });
});
