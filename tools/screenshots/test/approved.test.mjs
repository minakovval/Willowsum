import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BRANCH, publish, readApproved, writeApproved } from "../approved.mjs";
import { sha256 } from "../lib.mjs";

const tool = path.join(import.meta.dirname, "../approved.mjs");
const tmp = () => mkdtempSync(path.join(tmpdir(), "ws-approved-"));
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.test", ...a], { stdio: "pipe" }).toString();
const SHA = "a".repeat(40);

function artifact(pages) {
  const dir = tmp();
  mkdirSync(path.join(dir, "pages"));
  const shots = Object.entries(pages).map(([id, bytes]) => {
    writeFileSync(path.join(dir, `pages/${id}.png`), bytes);
    return { kind: "page", id, path: `/${id}`, file: `pages/${id}.png`, width: 1280, height: 800, sha256: sha256(Buffer.from(bytes)) };
  });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ version: 1, viewport: { width: 1280, height: 800 }, browser: "chromium 1", shots }));
  return dir;
}

/** A repository with `main` and an orphan branch `screenshots-approved` checked out as a worktree. */
function repo() {
  const r = tmp();
  git(r, "init", "-q", "-b", "main");
  git(r, "commit", "-q", "--allow-empty", "-m", "init");
  const wt = path.join(tmp(), "wt");
  git(r, "worktree", "add", "-q", "--orphan", "-b", BRANCH, wt);
  return { r, wt };
}

test("S1 part 2 item 2: publish writes the set into the worktree of the approved branch and replaces the previous set", () => {
  const { wt } = repo();
  publish({ from: artifact({ a: "1", b: "2" }), to: wt, commit: SHA, pr: 5 });
  assert.ok(existsSync(path.join(wt, "pages/b.png")));
  publish({ from: artifact({ a: "1" }), to: wt, commit: SHA });
  assert.ok(!existsSync(path.join(wt, "pages/b.png")), "a page that is gone is removed");
  const meta = JSON.parse(readFileSync(path.join(wt, "APPROVED.json"), "utf8"));
  assert.deepEqual(meta, { version: 1, sourceCommit: SHA, pr: null });
  assert.match(readFileSync(path.join(wt, "README.md"), "utf8"), /approved\.mjs publish/);
});

test("S1 part 2 item 2: publish refuses a worktree of another branch, a bad commit and a tampered image", () => {
  const { r, wt } = repo();
  assert.throws(() => publish({ from: artifact({ a: "1" }), to: r, commit: SHA }), /worktree of branch/);
  assert.throws(() => publish({ from: artifact({ a: "1" }), to: wt, commit: "main" }), /40-character/);
  const bad = artifact({ a: "1" });
  writeFileSync(path.join(bad, "pages/a.png"), "x");
  assert.throws(() => publish({ from: bad, to: wt, commit: SHA }), /differs/);
  assert.ok(!existsSync(path.join(wt, "manifest.json")), "nothing is written before the checks pass");
});

test("S1 part 2 item 2: the reading side returns the committed set by ref, validated, and null when nothing is approved yet", () => {
  const { r, wt } = repo();
  assert.equal(readApproved({ cwd: r, ref: "nope" }), null);
  publish({ from: artifact({ a: "1", b: "2" }), to: wt, commit: SHA, pr: 7 });
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "approved");
  const set = readApproved({ cwd: r, ref: BRANCH });
  assert.equal(set.manifest.shots.length, 2);
  assert.equal(set.sourceCommit, SHA);
  assert.equal(set.pr, 7);
  assert.equal(set.images.get("pages/b.png").toString(), "2");
  assert.throws(() => readApproved({ cwd: r, ref: "--upload-pack=x" }), /bad ref/);
  const out = tmp();
  writeApproved(set, out);
  assert.equal(readFileSync(path.join(out, "pages/a.png"), "utf8"), "1");
});

test("S1 part 2 item 2: read refuses a committed image that differs from its manifest hash", () => {
  const { r, wt } = repo();
  publish({ from: artifact({ a: "1" }), to: wt, commit: SHA });
  writeFileSync(path.join(wt, "pages/a.png"), "tampered");
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "x");
  assert.throws(() => readApproved({ cwd: r, ref: BRANCH }), /hash/);
});

test("S1 part 2 item 2: the command line publishes and reads, and `read` exits 3 when there is no approved branch", () => {
  const { r, wt } = repo();
  const run = (...a) => execFileSync("node", [tool, ...a], { stdio: "pipe" }).toString();
  assert.match(run("publish", "--from", artifact({ a: "1" }), "--to", wt, "--commit", SHA), /git -C .* push origin screenshots-approved/);
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "approved");
  const out = path.join(tmp(), "o");
  assert.match(run("read", "--repo", r, "--ref", BRANCH, "--out", out), /1 затверджених/);
  assert.ok(existsSync(path.join(out, "manifest.json")));
  assert.throws(() => run("read", "--repo", r, "--ref", "origin/screenshots-approved", "--out", out), (e) => e.status === 3);
});
