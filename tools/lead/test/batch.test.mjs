// Створено: 2026-12-20 · Оновлено: 2026-12-20
// tools/lead/lib/batch.mjs (group merge, owner 2026-12-20): selection, the test PR's CI, green merge on exact heads,
// a red group split in halves until the culprit is alone, a moved main or a new failure stops. Offline: fake gh, git, evaluate.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { admissible, batchCi, batchMerge, halves, selectGroup } from "../lib/batch.mjs";

const SESSION = "https://claude.ai/code/session_test0";
const head = (n) => String(n).repeat(40).slice(0, 40);
const ev = (fails = [], extra = {}) => ({ lines: ["ok   head x", ...fails.map((f) => `FAIL ${f}`), fails.length ? "NOT READY" : "READY"], head: "h", stop: false, comments: [], ...extra });
const run = (path, conclusion, status = "completed") => ({ path, name: path.split("/").pop(), event: "pull_request", status, conclusion });
const PRC = ".github/workflows/pr-checks.yml";

describe("group selection", () => {
  it("admits a PR whose only failures are sync lines; refuses any other failure and an owner stop", () => {
    assert.equal(admissible(ev(["sync: a.js (PR file)"])).ok, true);
    assert.equal(admissible(ev()).ok, true);
    assert.deepEqual(admissible(ev(["sync: a.js (PR file)", "Verdict: no Ready on head"])), { ok: false, why: "Verdict: no Ready on head" });
    assert.equal(admissible(ev([], { stop: true })).ok, false);
  });
  it("keeps files disjoint and the group at most 5", () => {
    const c = (n, files, fails = ["sync: x (PR file)"]) => ({ n, r: ev(fails), files });
    const { group, skipped } = selectGroup([c(1, ["a"]), c(2, ["a", "b"]), c(3, ["c"], ["CI: not green"]), c(4, ["d"]), c(5, ["e"]), c(6, ["f"]), c(7, ["g"]), c(8, ["h"])]);
    assert.deepEqual(group.map((g) => g.n), [1, 4, 5, 6, 7]);
    assert.deepEqual(skipped, [{ n: 2, why: "files overlap #1" }, { n: 3, why: "CI: not green" }, { n: 8, why: "group full (5)" }]);
  });
  it("splits a red group in halves, the first one larger", () => {
    assert.deepEqual(halves([1, 2, 3, 4, 5]), [[1, 2, 3], [4, 5]]);
    assert.deepEqual(halves([1, 2]), [[1], [2]]);
  });
});

describe("the test PR's CI", () => {
  it("is not done before PR checks starts or while a run is open", () => {
    assert.equal(batchCi([run(".github/workflows/merge-gate.yml", "failure")]).done, false);
    assert.equal(batchCi([run(PRC, null, "in_progress")]).done, false);
  });
  it("ignores the PR's own description, gate and label workflows; anything else must be green", () => {
    const own = [run(".github/workflows/merge-gate.yml", "failure"), run(".github/workflows/pr-description.yml", "failure"), run(".github/workflows/pr-sensitive-label.yml", "success")];
    assert.equal(batchCi([...own, run(PRC, "success"), run(".github/workflows/screenshots.yml", "success")]).ok, true);
    const red = batchCi([...own, run(PRC, "success"), run(".github/workflows/evaluator.yml", "failure")]);
    assert.deepEqual([red.done, red.ok], [true, false]);
    assert.equal(batchCi([run(PRC, "cancelled")]).ok, false);
  });
});

/** A fake repository: PRs with heads and evaluate results, main moved by merges, CI decided by `redIf(group)`. */
function world({ prs, redIf = () => false, moveMainAfter = null, evalAtMerge = null, conflictOn = [] }) {
  const calls = [];
  let main = "m0";
  let merging = false;
  let built = [];
  const heads = new Map();
  const parents = new Map();
  const gh = async (args) => {
    calls.push(args.join(" "));
    const a = args.join(" ");
    if (a.includes("git/ref/heads/main") && !a.includes("DELETE")) {
      if (moveMainAfter !== null && calls.filter((c) => c.includes("-X PUT")).length === moveMainAfter && merging) main = "other";
      return JSON.stringify({ object: { sha: main } });
    }
    if (a.startsWith("-X PUT")) {
      const n = /pulls\/(\d+)\/merge/.exec(a)[1];
      parents.set(`m-${n}`, main);
      main = `m-${n}`;
      return JSON.stringify({ merged: true, sha: main });
    }
    const commit = /repos\/\{owner\}\/\{repo\}\/commits\/([^ ?]+)$/.exec(a);
    if (commit) return JSON.stringify({ sha: commit[1], parents: [{ sha: parents.get(commit[1]) }] });
    if (a.startsWith("-X POST") && a.includes("/pulls")) return JSON.stringify({ number: 900 + calls.length });
    if (a.startsWith("-X PATCH") || a.startsWith("-X DELETE")) return "{}";
    if (a.includes("actions/runs?head_sha=")) {
      const sha = /head_sha=([^&]+)/.exec(a)[1];
      const group = heads.get(sha) ?? [];
      merging = !redIf(group);
      return JSON.stringify([{ workflow_runs: [run(PRC, redIf(group) ? "failure" : "success")] }]);
    }
    const files = /pulls\/(\d+)\/files/.exec(a);
    if (files) return JSON.stringify([prs[files[1]].files.map((filename) => ({ filename }))]);
    const pr = /pulls\/(\d+)$/.exec(a);
    if (pr) return JSON.stringify({ state: "open", title: `T${pr[1]}`, head: { sha: head(pr[1]) } });
    throw new Error(`unexpected gh ${a}`);
  };
  const git = (args) => {
    calls.push(`git ${args.join(" ")}`);
    if (args[0] === "checkout") built = [];
    if (args[0] === "merge" && conflictOn.some((n) => args.includes(head(n)))) throw new Error("CONFLICT");
    if (args[0] === "merge" && args[1] !== "--abort") built.push(Number(/merge #(\d+)/.exec(args.find((x) => x.startsWith("Batch check")))[1]));
    if (args[0] === "rev-parse" && args[1].startsWith("refs/batch/")) return `${head(args[1].split("/")[2])}\n`;
    if (args[0] === "rev-parse") {
      const sha = `b-${built.join("-")}`;
      heads.set(sha, [...built]);
      return `${sha}\n`;
    }
    return "";
  };
  const evaluate = async (n) => {
    if (evalAtMerge && merging) return { ...evalAtMerge, head: head(n) };
    return { ...ev([prs[n].sync ? "sync: x (PR file)" : null].filter(Boolean)), head: head(n) };
  };
  return { calls, gh, git, evaluate };
}

const opts = (w, out) => ({ gh: w.gh, git: w.git, evaluate: w.evaluate, sleep: async () => {}, out: (s) => out.push(s), session: SESSION, stamp: 1, pollMs: 0, tries: 3 });

describe("group merge", () => {
  it("green: one test PR, then each PR squash-merged on its exact head with both trailers; the test PR closed and deleted", async () => {
    const w = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["b"], sync: true } } });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 0);
    const puts = w.calls.filter((c) => c.startsWith("-X PUT"));
    assert.equal(puts.length, 2);
    assert.match(puts[0], new RegExp(`pulls/1/merge .*sha=${head(1)} .*commit_title=T1 \\(#1\\) .*commit_message=Co-Authored-By: Claude Opus\nClaude-Session: ${SESSION}`));
    assert.equal(w.calls.filter((c) => c.startsWith("-X POST")).length, 1);
    assert.ok(w.calls.some((c) => c.startsWith("-X PATCH") && c.includes("state=closed")));
    assert.ok(w.calls.some((c) => c.startsWith("-X DELETE") && c.includes("heads/mq/batch-1-1")));
    assert.ok(w.calls.some((c) => c.startsWith("git merge") && c.includes("Claude-Session: ")));
    assert.ok(w.calls.at(-1).includes("checkout -q --detach origin/main"));
    assert.ok(out.includes("DONE merged 2 of 2: #1, #2"));
  });
  it("red: halves are checked again on the current main until the culprit is alone; the green half merges", async () => {
    const w = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["b"], sync: true }, 3: { files: ["c"], sync: true } }, redIf: (g) => g.includes(3) });
    const out = [];
    assert.equal(await batchMerge(["1", "2", "3"], opts(w, out)), 1);
    assert.deepEqual(w.calls.filter((c) => c.startsWith("-X PUT")).map((c) => /pulls\/(\d+)/.exec(c)[1]), ["1", "2"]);
    assert.ok(out.includes("CULPRIT #3: CI red with main; normal path (sync-branch, its own CI)"));
    assert.equal(w.calls.filter((c) => c.startsWith("-X POST")).length, 3);
  });
  it("a main moved by another merge stops the group before the next merge", async () => {
    const w = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["b"], sync: true } }, moveMainAfter: 1 });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.equal(w.calls.filter((c) => c.startsWith("-X PUT")).length, 1);
    assert.ok(out.some((l) => l.startsWith("STOP: main moved")));
  });
  it("a failure other than sync at merge time merges nothing of the group", async () => {
    const w = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["b"], sync: true } }, evalAtMerge: ev(["Verdict: no Ready on head"]) });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.equal(w.calls.filter((c) => c.startsWith("-X PUT")).length, 0);
    assert.ok(out.some((l) => l.startsWith("STOP #1: Verdict: no Ready on head")));
  });
  it("dry run and a group below 2 write nothing", async () => {
    const w = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["a"], sync: true } } });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], opts(w, out)), 1);
    assert.ok(out.includes("NO GROUP: 1 admissible PR(s); merge them with mq.sh"));
    const w2 = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["b"], sync: true } } });
    assert.equal(await batchMerge(["1", "2"], { ...opts(w2, []), dryRun: true }), 0);
    assert.equal(w.calls.concat(w2.calls).filter((c) => c.startsWith("-X") || c.startsWith("git")).length, 0);
  });
  it("a failed squash try is not retried when another merge moved main meanwhile; the rest stops", async () => {
  let main = "m0";
  let puts = 0;
  const calls = [];
  const gh = async (args) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.includes("git/ref/heads/main") && !a.includes("DELETE")) return JSON.stringify({ object: { sha: main } });
    if (a.startsWith("-X PUT")) {
      puts++;
      if (puts === 1) { main = "other"; throw new Error("gh api: HTTP 409 Base branch was modified"); }
      main = `m-${puts}`;
      return JSON.stringify({ merged: true, sha: main });
    }
    if (a.startsWith("-X POST")) return JSON.stringify({ number: 900 });
    if (a.startsWith("-X PATCH") || a.startsWith("-X DELETE")) return "{}";
    if (a.includes("actions/runs?head_sha=")) return JSON.stringify([{ workflow_runs: [run(PRC, "success")] }]);
    const files = /pulls\/(\d+)\/files/.exec(a);
    if (files) return JSON.stringify([[{ filename: `f${files[1]}` }]]);
    const pr = /pulls\/(\d+)$/.exec(a);
    if (pr) return JSON.stringify({ state: "open", title: `T${pr[1]}` });
    throw new Error(`unexpected gh ${a}`);
  };
  const git = (args) => (args[0] === "rev-parse" ? (args[1].startsWith("refs/batch/") ? head(args[1].split("/")[2]) : "bh") + "\n" : "");
  const evaluate = async (n) => ({ lines: ["FAIL sync: x (PR file)"], head: head(n), stop: false, comments: [] });
  const out = [];
  const code = await batchMerge(["1", "2"], { gh, git, evaluate, sleep: async () => {}, out: (s) => out.push(s), session: SESSION, stamp: 1, pollMs: 0, tries: 3 });
  assert.equal(code, 1);
  assert.equal(puts, 1);
  assert.ok(out.some((l) => l.startsWith("STOP: #1 not merged:") && l.includes("main moved")));
});
  it("a PR that conflicts with the group is skipped and listed as not merged", async () => {
    const w = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["b"], sync: true }, 3: { files: ["c"], sync: true } }, conflictOn: [3] });
    const out = [];
    assert.equal(await batchMerge(["1", "2", "3"], opts(w, out)), 1);
    assert.ok(out.includes("SKIP #3: conflicts with the group; normal path (sync-branch)"));
    assert.ok(out.includes("NOT MERGED (normal path or run again): #3"));
    assert.ok(w.calls.some((c) => c === "git merge --abort"));
  });
  it("after 6 test runs the rest of a red group is not merged and listed", async () => {
    const prs = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { files: [`f${n}`], sync: true }]));
    const w = world({ prs, redIf: () => true });
    const out = [];
    assert.equal(await batchMerge(["1", "2", "3", "4", "5"], opts(w, out)), 1);
    assert.equal(w.calls.filter((c) => c.startsWith("-X POST")).length, 6);
    assert.ok(out.includes("NOT MERGED (normal path or run again): #4, #5"));
    assert.equal(w.calls.filter((c) => c.startsWith("-X PUT")).length, 0);
  });
  it("prints each group PR's READ and comment lines, also on a dry run", async () => {
    const w = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["b"], sync: true } } });
    const read = { lines: ["FAIL sync: x", "READ 1 comment(s) since the last review", "     owner: a question"], stop: false, comments: [] };
    w.evaluate = async (n) => ({ ...read, head: head(n) });
    const out = [];
    assert.equal(await batchMerge(["1", "2"], { ...opts(w, out), dryRun: true }), 0);
    assert.deepEqual(out.slice(1), ["#1 READ 1 comment(s) since the last review", "#1      owner: a question", "#2 READ 1 comment(s) since the last review", "#2      owner: a question"]);
  });
  it("a PR whose head is in a fork is never admitted", async () => {
    const w = world({ prs: { 1: { files: ["a"], sync: true }, 2: { files: ["b"], sync: true }, 3: { files: ["c"], sync: true } } });
    const gh0 = w.gh;
    w.gh = async (args) => (args[0].endsWith("pulls/3") ? JSON.stringify({ state: "open", title: "T3", head: { repo: { full_name: "x/fork" } }, base: { repo: { full_name: "o/r" } } }) : gh0(args));
    const out = [];
    assert.equal(await batchMerge(["1", "2", "3"], { ...opts(w, out), dryRun: true }), 0);
    assert.ok(out.includes("SKIP #3: head is in a fork"));
    assert.ok(out.includes("GROUP #1, #2"));
  });
});
