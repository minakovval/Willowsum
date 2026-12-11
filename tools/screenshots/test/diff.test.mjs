import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { COMMENT_MARKER, approvedLines, commentBody, compareManifests, diffSheetHtml, validateManifest } from "../diff-lib.mjs";
import { sha256 } from "../lib.mjs";
import { fetchApproved } from "../approved-remote.mjs";
import { checkZipNames, main, pickBaseRun, selectPr, unpackArtifact } from "../pr-diff.mjs";

const REPO = "o/r";
const SHA = (c) => c.repeat(40);

/** A manifest with the given `{id: bytes}` pages; images are written under `dir` when given. */
function build(pages, { browser = "chromium 1", dir } = {}) {
  const shots = Object.entries(pages).map(([id, bytes]) => {
    const file = `pages/${id}.png`;
    if (dir) {
      mkdirSync(path.join(dir, "pages"), { recursive: true });
      writeFileSync(path.join(dir, file), bytes);
    }
    return { kind: "page", id, path: `/${id}`, file, width: 1280, height: 800, sha256: sha256(Buffer.from(bytes)) };
  });
  const m = { version: 1, viewport: { width: 1280, height: 800 }, fixedTime: "x", locale: "uk-UA", timezone: "Europe/Kyiv", browser, shots };
  if (dir) writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m));
  return m;
}
const tmp = () => mkdtempSync(path.join(tmpdir(), "ws-diff-"));
const zipOf = (dir, files, extra = []) => {
  const z = path.join(tmp(), "a.zip");
  execFileSync("zip", ["-q", "-r", "-y", z, ...files, ...extra], { cwd: dir });
  return z;
};

test("S1 part 2 item 1: changed, added and removed pages are found by id from the hashes of two manifests", () => {
  const base = validateManifest(build({ a: "1", b: "2", c: "3" }));
  const head = validateManifest(build({ a: "1", b: "X", d: "4" }));
  const d = compareManifests(base, head);
  assert.equal(d.comparable, true);
  assert.deepEqual(d.changed.map((x) => x.after.id), ["b"]);
  assert.deepEqual(d.added.map((x) => x.after.id), ["d"]);
  assert.deepEqual(d.removed.map((x) => x.before.id), ["c"]);
  assert.equal(d.unchanged, 1);
});

test("S1 part 2 item 1: shots of different browsers are not compared", () => {
  const d = compareManifests(validateManifest(build({ a: "1" }, { browser: "chromium 1" })), validateManifest(build({ a: "2" }, { browser: "chromium 2" })));
  assert.equal(d.comparable, false);
  assert.match(commentBody({ diff: d, headSha: SHA("a"), repoUrl: "https://github.com/o/r" }), /іншим браузером/);
});

test("S1 part 2 item 1: the comment lists the changed pages, links the artifacts, starts with the marker and says it blocks nothing", () => {
  const d = compareManifests(validateManifest(build({ a: "1" })), validateManifest(build({ a: "2" })));
  const body = commentBody({ diff: d, headSha: SHA("a"), baseSha: SHA("b"), repoUrl: "https://github.com/o/r", headRunId: 11, baseRunId: 7, diffRunId: 12 });
  assert.ok(body.startsWith(COMMENT_MARKER));
  assert.match(body, /змінені \(1\): `a`/);
  assert.match(body, /github\.com\/o\/r\/actions\/runs\/12/);
  assert.match(body, /github\.com\/o\/r\/actions\/runs\/7/);
  assert.match(body, /нічого не блокує/);
  assert.match(commentBody({ diff: null, reason: "немає", headSha: SHA("a"), repoUrl: "u" }), /Порівняти нема з чим/);
});

test("S1 part 2 item 1: the before/after sheet is static, with relative images and no script", () => {
  const d = compareManifests(validateManifest(build({ a: "1" })), validateManifest(build({ a: "2", n: "3" })));
  const html = diffSheetHtml(d);
  assert.match(html, /src="before\/pages\/a\.png"/);
  assert.match(html, /src="after\/pages\/a\.png"/);
  assert.doesNotMatch(html, /<script|https?:\/\//);
});

test("S1 part 2 item 1: a manifest from an artifact is data — hostile ids, files, hashes and kinds are refused", () => {
  const ok = build({ a: "1" });
  const bad = (patch) => assert.throws(() => validateManifest({ ...ok, shots: [{ ...ok.shots[0], ...patch }] }));
  bad({ id: "a`](http://x)" });
  bad({ id: "../x" });
  bad({ file: "pages/../../etc/x.png" });
  bad({ file: "/abs.png" });
  bad({ file: "pages/a.html" });
  bad({ sha256: "zz" });
  bad({ kind: "x" });
  bad({ kind: "component" });
  assert.throws(() => validateManifest({ ...ok, version: 2 }));
  assert.throws(() => validateManifest({ ...ok, shots: [ok.shots[0], ok.shots[0]] }));
  assert.deepEqual(Object.keys(validateManifest({ ...ok, evil: "<script>" })).sort(), ["browser", "shots", "version", "viewport"]);
});

test("S1 part 2 item 1: an artifact zip with a stranger path, a symlink or a wrong hash is refused", () => {
  for (const n of ["../x", "/etc/passwd", "run.sh", "pages/a.png/../../b", "pages/a.PNG", ".github/workflows/x.yml"]) assert.throws(() => checkZipNames([n]), /unexpected path/, n);
  checkZipNames(["manifest.json", "sheet.html", "pages/a.png", "components/g-x.png"]);

  const good = tmp();
  build({ a: "1" }, { dir: good });
  assert.equal(unpackArtifact(zipOf(good, ["manifest.json", "pages"]), path.join(tmp(), "o")).shots.length, 1);

  const link = tmp();
  build({ a: "1" }, { dir: link });
  symlinkSync("/etc/passwd", path.join(link, "pages/b.png"));
  assert.throws(() => unpackArtifact(zipOf(link, ["manifest.json", "pages"]), path.join(tmp(), "o")), /bad file/);

  const lie = tmp();
  build({ a: "1" }, { dir: lie });
  writeFileSync(path.join(lie, "pages/a.png"), "tampered");
  assert.throws(() => unpackArtifact(zipOf(lie, ["manifest.json", "pages"]), path.join(tmp(), "o")), /hash/);

  const stranger = tmp();
  build({ a: "1" }, { dir: stranger });
  writeFileSync(path.join(stranger, "evil.sh"), "x");
  assert.throws(() => unpackArtifact(zipOf(stranger, ["manifest.json", "pages", "evil.sh"]), path.join(tmp(), "o")), /unexpected path/);
});

const run = (over = {}) => ({ id: 5, name: "screenshots", event: "pull_request", conclusion: "success", head_sha: SHA("a"), pull_requests: [{ number: 9, base: { ref: "main", repo: { id: 1 } }, head: { repo: { id: 1, name: "r" } } }], ...over });
const pr = (over = {}) => ({ number: 9, state: "open", base: { ref: "main", sha: SHA("b") }, head: { sha: SHA("a"), repo: { full_name: REPO } }, ...over });

test("S1 part 2 item 1: the PR number comes from the API data of the run; forks, stale heads and other runs are skipped", () => {
  assert.equal(selectPr(run(), new Map([[9, pr()]]), REPO).number, 9);
  assert.ok(selectPr(run({ event: "push" }), new Map(), REPO).skip);
  assert.ok(selectPr(run({ name: "other" }), new Map(), REPO).skip);
  assert.ok(selectPr(run({ conclusion: "failure" }), new Map(), REPO).skip);
  assert.ok(selectPr(run({ pull_requests: [] }), new Map(), REPO).skip, "a fork run lists no pull requests");
  assert.ok(selectPr(run({ pull_requests: [{ number: 9, base: { ref: "main", repo: { id: 1 } }, head: { repo: { id: 2, name: "r" } } }] }), new Map([[9, pr()]]), REPO).skip, "head repository is another one");
  assert.ok(selectPr(run(), new Map([[9, pr({ head: { sha: SHA("c"), repo: { full_name: REPO } } })]]), REPO).skip, "head moved");
  assert.ok(selectPr(run(), new Map([[9, pr({ base: { ref: "dev", sha: SHA("b") } })]]), REPO).skip);
  assert.ok(selectPr(run(), new Map([[9, pr({ state: "closed" })]]), REPO).skip);
});

test("S1 part 2 item 1: the base is the newest main run at or before the merge base", async () => {
  const runs = [{ id: 3, head_sha: SHA("3") }, { id: 2, head_sha: SHA("2") }, { id: 1, head_sha: SHA("1") }];
  const older = new Set([SHA("2"), SHA("1")]);
  assert.equal((await pickBaseRun(runs, async (s) => older.has(s))).id, 2);
  assert.equal(await pickBaseRun(runs, async () => false), null);
});

/** A fake GitHub: records writes; artifacts are real zips made from folders. */
function fake({ comments = [], headMoved = false, withBase = true, prOver = {}, approved } = {}) {
  const work = tmp();
  const headDir = tmp();
  const baseDir = tmp();
  build({ a: "1", b: "2" }, { dir: baseDir });
  build({ a: "1", b: "CHANGED" }, { dir: headDir });
  const zips = { 20: zipOf(headDir, ["manifest.json", "pages"]), 21: zipOf(baseDir, ["manifest.json", "pages"]) };
  const writes = [];
  let pulls = 0;
  const api = async (method, url, body) => {
    if (method !== "GET") return void writes.push({ method, url, body });
    if (url === "/actions/runs/5") return run();
    if (url === "/pulls/9") return pulls++ === 0 ? pr(prOver) : pr({ head: { sha: headMoved ? SHA("c") : SHA("a"), repo: { full_name: REPO } } });
    if (url === "/actions/runs/5/artifacts?per_page=100") return { artifacts: [{ id: 20, name: "screenshots", expired: false, size_in_bytes: 1 }] };
    if (url === "/actions/runs/4/artifacts?per_page=100") return { artifacts: withBase ? [{ id: 21, name: "screenshots", expired: false, size_in_bytes: 1 }] : [] };
    if (url.startsWith("/compare/")) return url === `/compare/${SHA("b")}...${SHA("a")}` ? { merge_base_commit: { sha: SHA("b") } } : { status: "identical" };
    if (url.startsWith("/actions/workflows/screenshots.yml/runs")) return { workflow_runs: [{ id: 4, head_sha: SHA("b") }] };
    if (url.startsWith("/issues/9/comments")) return comments;
    if (approved && url.startsWith("/git/ref/")) return approved.ref(url);
    throw new Error(`unexpected ${url}`);
  };
  const download = async (id, file) => writeFileSync(file, readFileSync(zips[id]));
  const rawCalls = [];
  const raw = async (url) => {
    rawCalls.push(url);
    return approved.raw(url);
  };
  return { writes, rawCalls, deps: { api, download, raw, repo: REPO, repoUrl: "https://github.com/o/r", runId: "5", selfRunId: "6", workDir: work, outDir: path.join(tmp(), "out") } };
}

test("S1 part 2 item 1: one comment is created with the changed page and the sheet goes to the output folder", async () => {
  const f = fake();
  assert.equal(await main(f.deps), "comment created");
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].method, "POST");
  assert.equal(f.writes[0].url, "/issues/9/comments");
  assert.match(f.writes[0].body.body, /`b`/);
  assert.ok(existsSync(path.join(f.deps.outDir, "index.html")));
  assert.ok(existsSync(path.join(f.deps.outDir, "before/pages/b.png")));
  assert.ok(existsSync(path.join(f.deps.outDir, "after/pages/b.png")));
  assert.ok(!existsSync(path.join(f.deps.outDir, "after/pages/a.png")), "unchanged pages are not copied");
});

test("S1 part 2 item 1: an existing comment of the bot is updated, a comment of anyone else with the marker is not touched", async () => {
  const mine = { id: 100, user: { login: "github-actions[bot]", type: "Bot" }, body: `${COMMENT_MARKER}\nold` };
  const spoof = { id: 101, user: { login: "someone", type: "User" }, body: `${COMMENT_MARKER}\nfake` };
  const f = fake({ comments: [spoof, mine] });
  assert.equal(await main(f.deps), "comment updated");
  assert.deepEqual(f.writes.map((w) => `${w.method} ${w.url}`), ["PATCH /issues/comments/100"]);
  const g = fake({ comments: [spoof] });
  await main(g.deps);
  assert.equal(g.writes[0].method, "POST");
});

test("S1 part 2 item 1: no base run to compare with gives a comment that says so, and a moved PR head writes nothing", async () => {
  const f = fake({ withBase: false });
  await main(f.deps);
  assert.match(f.writes[0].body.body, /Порівняти нема з чим/);
  const g = fake({ headMoved: true });
  assert.match(await main(g.deps), /stale/);
  assert.equal(g.writes.length, 0);
});

test("S1 part 2 item 1: report only — the script ends with exit code 0 and a warning when the API fails", () => {
  const out = execFileSync("node", [path.join(import.meta.dirname, "../pr-diff.mjs")], { env: { PATH: process.env.PATH }, encoding: "utf8" });
  assert.match(out, /^::warning::/);
});

test("S1 part 2 item 1 (sec review): each selectPr guard skips on its own, with a valid PR in the map", () => {
  const pulls = new Map([[9, pr()]]);
  assert.equal(selectPr(run(), pulls, REPO).number, 9);
  assert.ok(selectPr(run({ event: "push" }), pulls, REPO).skip, "not a pull_request run");
  assert.ok(selectPr(run({ name: "other" }), pulls, REPO).skip, "another workflow");
  assert.ok(selectPr(run({ conclusion: "failure" }), pulls, REPO).skip, "failed run");
  assert.ok(selectPr(run(), new Map([[9, pr({ head: { sha: SHA("a"), repo: { full_name: "evil/r" } } })]]), REPO).skip, "head repo of the PR is another one");
});

test("S1 part 2 item 1 (sec review): a file path with a slash inside the name is refused in the manifest and in the zip", () => {
  const ok = build({ a: "1" });
  for (const file of ["pages/a/../../../x.png", "pages/a/b.png", "components/x/../../y.png"]) {
    assert.throws(() => validateManifest({ ...ok, shots: [{ ...ok.shots[0], kind: file.startsWith("components/") ? "component" : "page", file }] }), /bad file/, file);
    assert.throws(() => checkZipNames([file]), /unexpected path/, file);
  }
});

test("S1 part 2 item 1 (sec review): the before is only a successful push run on main that is an ancestor of the merge base", async () => {
  const f = fake();
  const gets = [];
  const api0 = f.deps.api;
  f.deps.api = async (method, url, body) => {
    if (method === "GET") gets.push(url);
    return api0(method, url, body);
  };
  await main(f.deps);
  const list = gets.find((u) => u.startsWith("/actions/workflows/screenshots.yml/runs"));
  const q = new URLSearchParams(list.split("?")[1]);
  assert.equal(q.get("branch"), "main");
  assert.equal(q.get("event"), "push");
  assert.equal(q.get("status"), "success");

  const g = fake();
  const api1 = g.deps.api;
  g.deps.api = async (method, url, body) => {
    if (method === "GET" && url.startsWith("/actions/workflows/screenshots.yml/runs")) return { workflow_runs: [{ id: 4, head_sha: SHA("d") }] };
    if (method === "GET" && url === `/compare/${SHA("d")}...${SHA("b")}`) return { status: "diverged" };
    return api1(method, url, body);
  };
  await main(g.deps);
  assert.match(g.writes[0].body.body, /Порівняти нема з чим/, "a main run that is not an ancestor is not the before");
  assert.doesNotMatch(g.writes[0].body.body, /actions\/runs\/4\b/);
});

// ---- S3: the comparison with the approved set of branch `screenshots-approved` (shown, never blocking) ----

const TIP = SHA("e");
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
/** An approved branch: `files` maps a file name to its text; a name with a number as value answers with that HTTP error. */
function branch(files, { ref } = {}) {
  return {
    ref: ref ?? (() => ({ object: { type: "commit", sha: TIP } })),
    raw: async (url) => {
      const m = /^\/contents\/([^?]+)\?ref=([0-9a-f]{40})$/.exec(url);
      if (!m || m[2] !== TIP || !(m[1] in files)) throw httpError(404);
      if (typeof files[m[1]] === "number") throw httpError(files[m[1]]);
      return Buffer.from(files[m[1]]);
    },
  };
}
const approvedFiles = (pages, over = {}) => ({ "manifest.json": JSON.stringify(build(pages, over)), "APPROVED.json": JSON.stringify({ version: 1, sourceCommit: SHA("d"), pr: 7 }) });
const bodyOf = (f) => f.writes[0].body.body;

test("S3 item 1: a missing branch is «no baseline yet» — the comment says so and the run is not a failure", async () => {
  const f = fake({ approved: branch({}, { ref: () => { throw httpError(404); } }) });
  assert.equal(await main(f.deps), "comment created");
  assert.match(bodyOf(f), /Затверджених знімків ще немає/);
  assert.equal(f.rawCalls.length, 0);
  assert.deepEqual(await fetchApproved({ api: async () => { throw httpError(404); }, raw: async () => { throw new Error("no"); } }), { state: "none" });
});

test("S3 item 2: pages that differ from the approved set are listed as changed, new and removed, with the source commit", async () => {
  const f = fake({ approved: branch(approvedFiles({ a: "1", b: "2", gone: "9" })) });
  await main(f.deps);
  const body = bodyOf(f);
  assert.match(body, /відрізняються від затверджених \(1\): `b`/);
  assert.match(body, /є в затверджених, немає в PR \(1\): `gone`/);
  assert.match(body, new RegExp(`${SHA("d").slice(0, 12)}, PR #7`));
  const same = fake({ approved: branch(approvedFiles({ a: "1", b: "CHANGED" })) });
  await main(same.deps);
  assert.match(bodyOf(same), /Відрізняється від затверджених: нічого/);
});

test("S3 item 3: a missing approved manifest is reported as «invalid», the comment is still written", async () => {
  const f = fake({ approved: branch({ "APPROVED.json": "{}" }) });
  assert.equal(await main(f.deps), "comment created");
  assert.match(bodyOf(f), /у гілці немає manifest\.json/);
  assert.doesNotMatch(bodyOf(f), /відрізняються від затверджених/);
});

test("S3 item 4: a malformed approved manifest (not JSON, wrong shape, bad hash, wrong version) is reported, never compared", async () => {
  const good = build({ a: "1" });
  const bad = [
    "not json",
    "[]",
    JSON.stringify({ ...good, version: 2 }),
    JSON.stringify({ ...good, shots: [{ ...good.shots[0], sha256: "xyz" }] }),
    JSON.stringify({ ...good, shots: "none" }),
    "x".repeat(3 * 1024 * 1024),
  ];
  for (const text of bad) {
    const r = await fetchApproved({ api: async () => ({ object: { type: "commit", sha: TIP } }), raw: branch({ "manifest.json": text }).raw });
    assert.equal(r.state, "invalid", text.slice(0, 30));
    assert.equal(r.manifest, undefined);
  }
  const f = fake({ approved: branch({ "manifest.json": "not json" }) });
  assert.equal(await main(f.deps), "comment created");
  assert.match(bodyOf(f), /не виконано: manifest\.json затвердженого набору хибний/);
});

test("S3 item 5: path traversal — a file name with `..`, a slash, a backslash or an absolute path in the approved manifest is refused", async () => {
  const good = build({ a: "1" });
  for (const file of ["../manifest.json", "pages/../../x.png", "/etc/passwd", "pages\\a.png", "pages/a/b.png", "pages/%2e%2e.png", "pages/a.png\n.sh", "components/../pages/a.png"]) {
    const m = { ...good, shots: [{ ...good.shots[0], file }] };
    const r = await fetchApproved({ api: async () => ({ object: { type: "commit", sha: TIP } }), raw: branch({ "manifest.json": JSON.stringify(m) }).raw });
    assert.equal(r.state, "invalid", file);
  }
  // an id that would break out of the comment (markdown, a mention, a newline) is refused the same way
  const m = { ...good, shots: [{ ...good.shots[0], id: "a`\n@owner" }] };
  assert.equal((await fetchApproved({ api: async () => ({ object: { type: "commit", sha: TIP } }), raw: branch({ "manifest.json": JSON.stringify(m) }).raw })).state, "invalid");
});

test("S3 item 6: the branch is read as data at one commit sha with two fixed file names, and the tip must be a commit", async () => {
  const f = fake({ approved: branch(approvedFiles({ a: "1", b: "2" })) });
  await main(f.deps);
  assert.deepEqual(f.rawCalls, [`/contents/manifest.json?ref=${TIP}`, `/contents/APPROVED.json?ref=${TIP}`]);
  for (const object of [{ type: "tag", sha: TIP }, { type: "commit", sha: "main" }, undefined]) {
    const r = await fetchApproved({ api: async () => ({ object }), raw: async () => { throw new Error("must not read"); } });
    assert.equal(r.state, "invalid");
  }
});

test("S3 item 7: non-blocking — an API error, a server error or a failed read of the branch never fails or stops the job", async () => {
  const cases = [
    branch({}, { ref: () => { throw httpError(500); } }),
    branch({}, { ref: () => { throw new Error("network"); } }),
    branch({ "manifest.json": 500 }),
    branch({ "manifest.json": JSON.stringify(build({ a: "1" })), "APPROVED.json": 500 }),
  ];
  for (const approved of cases) {
    const f = fake({ approved });
    assert.equal(await main(f.deps), "comment created", "the before/after comment is still posted");
    assert.match(bodyOf(f), /Знімки застосунку: до \/ після/);
  }
  const f = fake({ approved: branch({}, { ref: () => { throw httpError(500); } }) });
  await main(f.deps);
  assert.match(bodyOf(f), /Порівняння із затвердженими не виконано/);
  assert.match(bodyOf(f), /Лише звіт: нічого не блокує/);
});

test("S3 item 8: shots of another browser or window are not compared with the approved ones", async () => {
  const f = fake({ approved: branch(approvedFiles({ a: "1" }, { browser: "firefox 9" })) });
  await main(f.deps);
  assert.match(bodyOf(f), /іншим браузером або вікном, тож хеші не порівнюються/);
  assert.doesNotMatch(bodyOf(f), /відрізняються від затверджених/);
});

test("S3 item 9: the comparison code and the baseline come from the default-branch checkout: no git, no shell in the scripts", () => {
  const src = readFileSync(path.join(import.meta.dirname, "../approved-remote.mjs"), "utf8");
  assert.doesNotMatch(src, /child_process|execFile|spawn|eval\(|new Function|import\(/);
});


test("S3 security: text of a non-JSON approved manifest never reaches the PR comment (no mention, no HTML comment)", async () => {
  for (const text of ["@owner hi", "<!-- hide the rest", "[x](https://evil.example)"]) {
    const r = await fetchApproved({ api: async () => ({ object: { type: "commit", sha: TIP } }), raw: branch({ "manifest.json": text }).raw });
    assert.equal(r.state, "invalid");
    const out = approvedLines({ approved: r }).join("\n");
    assert.doesNotMatch(out, /@owner|<!--|evil\.example/, text);
  }
});

test("S3 security: a valid but oversized approved manifest is refused by the size cap, not parsed", async () => {
  const good = build({ a: "1" });
  const big = JSON.stringify(good) + " ".repeat(3 * 1024 * 1024);
  const r = await fetchApproved({ api: async () => ({ object: { type: "commit", sha: TIP } }), raw: branch({ "manifest.json": big }).raw });
  assert.equal(r.state, "invalid");
  assert.match(r.reason, /too large/);
});

test("S3 security: a failure reason with a newline or backtick cannot break out of the comment line", () => {
  const out = approvedLines({ approved: { state: "error", reason: "x`\n\n@owner `y" } }).join("\n");
  assert.doesNotMatch(out.split("\n").at(-1), /`/);
  assert.equal(out.split("\n").filter((l) => l.includes("@owner")).length, 1);
  assert.match(out.split("\n").at(-1), /не виконано: x  {2}@owner/);
});

test("S3 security: APPROVED.json values that are not a 40-hex sha or a positive integer are not written to the comment", async () => {
  const good = build({ a: "1" });
  for (const meta of [{ sourceCommit: "@owner <!--", pr: 1 }, { sourceCommit: "c".repeat(40), pr: "1 @x" }]) {
    const f = fake({ approved: branch({ "manifest.json": JSON.stringify(good), "APPROVED.json": JSON.stringify(meta) }) });
    await main(f.deps);
    assert.doesNotMatch(bodyOf(f).split("#### ")[1], /@owner|<!--|@x/);
  }
});
