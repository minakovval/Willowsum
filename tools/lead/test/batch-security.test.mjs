// Створено: 2026-12-20 · Оновлено: 2026-12-20
// tools/lead/lib/batch.mjs security properties (security review of PRC-02 group merge): a PR merges only on its exact
// head with no owner «stop», no comment since the start and no failure but `sync:`; a main moved by anyone else stops
// the group before a merge lands on it; the test branch is deleted on every path; the test CI fails closed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { batchCi, batchMerge } from "../lib/batch.mjs";

const SESSION = "https://claude.ai/code/session_test0";
const head = (n) => String(n).repeat(40).slice(0, 40);
const PRC = ".github/workflows/pr-checks.yml";
const run = (path, conclusion, extra = {}) => ({ path, name: path.split("/").pop(), event: "pull_request", status: "completed", conclusion, ...extra });
const ok = (n, extra = {}) => ({ lines: ["ok   head x", "FAIL sync: x (PR file)", "NOT READY"], head: head(n), stop: false, comments: [], ...extra });

/**
 * A fake repository. `atMerge(n, state)` → evaluate result at merge time (after the green test CI); `hooks.onEvaluate`
 * and `hooks.onPut` may move main; `postFails` makes the test PR creation fail.
 */
function world({ atMerge = null, hooks = {}, postFails = false } = {}) {
  const calls = [];
  const state = { main: "m0", green: false, parents: new Map() };
  const gh = async (args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("git/ref/heads/main") && !a.startsWith("-X")) return JSON.stringify({ object: { sha: state.main } });
    const commit = /repos\/\{owner\}\/\{repo\}\/(?:git\/)?commits\/([^ ?]+)$/.exec(a);
    if (commit) return JSON.stringify({ sha: commit[1], parents: [{ sha: state.parents.get(commit[1]) ?? "?" }] });
    if (a.startsWith("-X PUT")) {
      const n = /pulls\/(\d+)\/merge/.exec(a)[1];
      hooks.onPut?.(n, state);
      const sha = `m-${n}`;
      state.parents.set(sha, state.main);
      state.main = sha;
      return JSON.stringify({ merged: true, sha });
    }
    if (a.startsWith("-X POST") && a.includes("/pulls")) {
      if (postFails) throw new Error("HTTP 422 Validation Failed");
      return JSON.stringify({ number: 900 });
    }
    if (a.startsWith("-X PATCH") || a.startsWith("-X DELETE")) return "{}";
    if (a.includes("actions/runs?head_sha=")) {
      state.green = true;
      return JSON.stringify([{ workflow_runs: [run(PRC, "success")] }]);
    }
    if (/pulls\/(\d+)\/files/.test(a)) return JSON.stringify([[{ filename: `f${/pulls\/(\d+)/.exec(a)[1]}` }]]);
    const pr = /pulls\/(\d+)$/.exec(a);
    if (pr) return JSON.stringify({ state: "open", title: `T${pr[1]}`, head: { sha: head(pr[1]) } });
    throw new Error(`unexpected gh ${a}`);
  };
  const git = (args) => {
    calls.push(`git ${args.join(" ")}`);
    if (args[0] === "rev-parse" && args[1].startsWith("refs/batch/")) return `${head(args[1].split("/")[2])}\n`;
    if (args[0] === "rev-parse") return "b-test\n";
    return "";
  };
  const evaluate = async (n) => {
    hooks.onEvaluate?.(n, state);
    return state.green && atMerge ? atMerge(n, state) : ok(n);
  };
  return { calls, gh, git, evaluate, state };
}
const opts = (w, out, extra = {}) => ({ gh: w.gh, git: w.git, evaluate: w.evaluate, sleep: async () => {}, out: (s) => out.push(s), session: SESSION, stamp: 1, pollMs: 0, tries: 3, now: () => 1000, ...extra });
const puts = (w) => w.calls.filter((c) => c.startsWith("-X PUT")).map((c) => /pulls\/(\d+)/.exec(c)[1]);

describe("batch merge: no merge without the PR's own conditions at merge time", () => {
  it("an owner «stop» posted while the test CI ran merges nothing", async () => {
    const w = world({ atMerge: (n) => ok(n, { stop: true }) });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.deepEqual(puts(w), []);
    assert.ok(out.some((l) => l.startsWith("STOP #1: owner «stop»")));
  });
  it("a comment posted since the start merges nothing", async () => {
    const w = world({ atMerge: (n) => ok(n, { comments: [{ created_at: new Date(5000).toISOString() }] }) });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.deepEqual(puts(w), []);
  });
  it("a head that moved after the test build merges nothing, and the merge call names the exact head", async () => {
    const w = world({ atMerge: (n) => ok(n, { head: n === "2" ? "f".repeat(40) : head(n) }) });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.deepEqual(puts(w), ["1"]);
    assert.ok(w.calls.find((c) => c.startsWith("-X PUT")).includes(`sha=${head(1)}`));
    assert.ok(out.some((l) => l.startsWith("STOP #2: head moved")));
  });
  it("a fetched PR ref that is not the evaluated head (force-push after the check) builds and merges nothing", async () => {
    const w = world();
    const git0 = w.git;
    w.git = (args) => (args[0] === "rev-parse" && args[1] === "refs/batch/2" ? `${"e".repeat(40)}\n` : git0(args));
    await assert.rejects(batchMerge(["1", "2"], opts(w, [])), /#2: fetched head is not/);
    assert.equal(w.calls.filter((c) => c.startsWith("git push") || c.startsWith("-X")).length, 0);
  });
  it("a verdict missing at merge time (any failure but sync) merges nothing", async () => {
    const w = world({ atMerge: (n) => ok(n, { lines: ["FAIL Security verdict: no Ready on head", "FAIL sync: x"] }) });
    assert.equal(await batchMerge(["1", "2"], opts(w, [])), 1);
    assert.deepEqual(puts(w), []);
  });
});

describe("batch merge: main moved by someone else", () => {
  it("main moved between the test CI and the first merge: nothing merges", async () => {
    const w = world();
    const gh0 = w.gh;
    w.gh = async (args) => { const r = await gh0(args); if (args[0].includes("actions/runs")) w.state.main = "other"; return r; };
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.deepEqual(puts(w), []);
    assert.ok(out.some((l) => l.startsWith("STOP: main moved")));
  });
  it("main moved after the main check but before the merge call (during evaluate): nothing merges [TOCTOU]", async () => {
    // mainSha is read, then evaluate (many API calls, seconds) runs, then the PUT: another merge in that window lands
    // under PR #1, and every later check compares main with #1's own sha, so #2 merges too.
    let moved = false;
    const w = world({ atMerge: (n, s) => { if (n === "1" && !moved) { moved = true; s.parents.set("other", s.main); s.main = "other"; } return ok(n); } });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.deepEqual(puts(w), []);
  });
  it("a commit that landed between the last main check and the merge stops the rest of the group [TOCTOU]", async () => {
    // The merge API has no base precondition: the parent of the new squash commit shows it.
    const w = world({ hooks: { onPut: (n, s) => { if (n === "1") s.main = "other"; } } });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.deepEqual(puts(w), ["1"]);
    assert.ok(out.some((l) => l.includes("merged on a main moved by someone else")));
  });
  it("main moved during the 60 s retry of a refused merge: the retry does not merge [TOCTOU]", async () => {
    let first = true;
    const w = world();
    const gh0 = w.gh;
    w.gh = async (args) => {
      if (args[0] === "-X" && args[1] === "PUT" && first) { first = false; w.state.main = "other"; return JSON.stringify({ merged: false, message: "Base branch was modified" }); }
      return gh0(args);
    };
    const out = [];
    await batchMerge(["1", "2"], opts(w, out));
    assert.deepEqual(puts({ calls: w.calls }), []);
  });
});

describe("batch merge: the test branch and PR are never left behind", () => {
  it("a refused test PR creation still deletes the pushed mq/batch branch", async () => {
    const w = world({ postFails: true });
    await batchMerge(["1", "2"], opts(w, [])).catch(() => 1);
    assert.ok(w.calls.some((c) => c.startsWith("git push") && c.includes("mq/batch-1-1")));
    assert.ok(w.calls.some((c) => c.startsWith("-X DELETE") && c.includes("heads/mq/batch-1-1")));
  });
  it("a CI read error still closes the test PR and deletes the branch", async () => {
    const w = world();
    const gh0 = w.gh;
    w.gh = async (args) => { if (args[0].includes("actions/runs")) throw new Error("HTTP 502"); return gh0(args); };
    await batchMerge(["1", "2"], opts(w, [])).catch(() => 1);
    assert.ok(w.calls.some((c) => c.startsWith("-X PATCH") && c.includes("state=closed")));
    assert.ok(w.calls.some((c) => c.startsWith("-X DELETE") && c.includes("heads/mq/batch-1-1")));
    assert.deepEqual(puts(w), []);
  });
});

describe("batch merge: the test CI fails closed", () => {
  it("only the three PR-meta workflows are ignored; runs of other events never count as green", () => {
    assert.equal(batchCi([run(PRC, "success", { event: "push" })]).done, false);
    assert.equal(batchCi([run(PRC, "success"), run(".github/workflows/evaluator.yml", "timed_out")]).ok, false);
    assert.equal(batchCi([run(PRC, "success"), run(".github/workflows/evaluator.yml", "action_required")]).ok, false);
    assert.equal(batchCi([run(PRC, "success"), run(".github/workflows/x.yml", null, { status: "queued" })]).done, false);
    assert.equal(batchCi([run(PRC, "failure"), run(PRC, "success")]).ok, false);
  });
  it("a CI timeout merges nothing", async () => {
    const w = world();
    const gh0 = w.gh;
    w.gh = async (args) => (args[0].includes("actions/runs") ? JSON.stringify([{ workflow_runs: [run(PRC, null, { status: "in_progress" })] }]) : gh0(args));
    assert.equal(await batchMerge(["1", "2"], opts(w, [])), 1);
    assert.deepEqual(puts(w), []);
  });
});

describe("batch merge: values reach git and gh as single arguments", () => {
  it("a PR title with newlines, = and a leading dash stays inside one -m / -f value", async () => {
    const w = world();
    const gh0 = w.gh;
    const argv = [];
    w.gh = async (args) => { argv.push(args); return /pulls\/\d+$/.test(args[0]) ? JSON.stringify({ state: "open", title: "--x=1\n-f merge_method=merge", head: {} }) : gh0(args); };
    const gargs = [];
    const git0 = w.git;
    w.git = (args) => { gargs.push(args); return git0(args); };
    await batchMerge(["1", "2"], opts(w, []));
    const put = argv.find((a) => a[1] === "PUT");
    assert.equal(put.filter((x) => x === "-f").length, 4);
    assert.ok(put.includes("merge_method=squash"));
    assert.ok(put.some((x) => x.startsWith("commit_title=--x=1\n-f merge_method=merge (#1)")));
    const m = gargs.find((a) => a[0] === "merge");
    assert.equal(m[m.length - 1], head(1));
  });
});
