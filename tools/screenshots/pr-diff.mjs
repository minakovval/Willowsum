import { execFileSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ARTIFACT_NAME, COMMENT_MARKER, FILE_RE, allowedArtifactPath, commentBody, compareManifests, diffSheetHtml, validateManifest } from "./diff-lib.mjs";
import { fetchApproved } from "./approved-remote.mjs";
import { sha256 } from "./lib.mjs";

/**
 * S1 part 2: the job of `.github/workflows/screenshots-diff.yml` (`workflow_run` after `screenshots`). It runs code of the
 * default branch only; the artifacts of the PR are DATA: names and paths are checked, nothing from them is executed, and the PR
 * number comes from the GitHub API for the run, never from a file of the artifact. Posts or updates ONE comment. Report only:
 * every failure is a warning and exit code 0.
 *
 *   env: GITHUB_TOKEN, GITHUB_REPOSITORY, RUN_ID (the screenshots run), SELF_RUN_ID (this run), WORK_DIR, OUT_DIR
 */

const MAX_ZIP = 300 * 1024 * 1024;
const MAX_UNPACKED = 600 * 1024 * 1024;
const MAX_FILE = 30 * 1024 * 1024;
const BOT = "github-actions[bot]";
const SHA_RE = /^[0-9a-f]{40}$/;

/** Does the artifact zip hold only the files of the format? `names` come from `unzip -Z1`. Throws on the first stranger. */
export function checkZipNames(names) {
  for (const n of names) if (!allowedArtifactPath(n)) throw new Error(`artifact: unexpected path ${JSON.stringify(n).slice(0, 120)}`);
}

/** A regular file or fail: no symlinks, no devices, no oversize file. */
function checkExtracted(dir) {
  let total = 0;
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const p = path.join(d, e);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (!st.isFile() || st.size > MAX_FILE) throw new Error(`artifact: bad file ${path.relative(dir, p)}`);
      else total += st.size;
    }
  };
  walk(dir);
  if (total > MAX_UNPACKED) throw new Error("artifact: too large when unpacked");
}

/** Unpack a downloaded zip into a new directory and read its manifest; every image is checked against its hash. */
export function unpackArtifact(zipFile, dir) {
  const names = execFileSync("unzip", ["-Z1", zipFile], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).split("\n").filter(Boolean);
  checkZipNames(names);
  const totals = /(\d+) bytes uncompressed/.exec(execFileSync("unzip", ["-Zt", zipFile], { encoding: "utf8" }));
  if (!totals || Number(totals[1]) > MAX_UNPACKED) throw new Error("artifact: too large when unpacked");
  mkdirSync(dir, { recursive: true });
  execFileSync("unzip", ["-q", "-o", zipFile, "-d", dir]);
  checkExtracted(dir);
  const manifest = validateManifest(JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")));
  for (const s of manifest.shots) {
    if (sha256(readFileSync(path.join(dir, s.file))) !== s.sha256) throw new Error(`artifact: hash of ${s.id} differs from the manifest`);
  }
  return manifest;
}

/** The PR of a run: only from the API data of the run, same repository, base `main`, and the head still the run's commit. */
export function selectPr(run, pulls, repo) {
  if (run.name !== "screenshots" || run.event !== "pull_request" || run.conclusion !== "success") return { skip: "the run is not a successful screenshots run of a pull request" };
  if (!SHA_RE.test(run.head_sha ?? "")) return { skip: "bad head sha" };
  const mine = (run.pull_requests ?? []).filter((p) => p?.base?.ref === "main" && p.head?.repo?.name === repo.split("/")[1] && p.base?.repo?.id === p.head?.repo?.id);
  if (mine.length !== 1) return { skip: "no single same-repository PR to main for this run (a fork or a branch without a PR)" };
  const pr = pulls.get(mine[0].number);
  if (!pr || pr.state !== "open" || pr.base.ref !== "main" || pr.head.repo?.full_name !== repo) return { skip: "the PR is closed or not from this repository" };
  if (pr.head.sha !== run.head_sha) return { skip: "stale run: the PR head moved on" };
  return { number: pr.number, baseSha: null, pr };
}

/** The newest successful `main` run of `screenshots` whose commit is the merge base or an ancestor of it. `isAncestor(sha)` asks the API. */
export async function pickBaseRun(runs, isAncestor) {
  for (const r of runs) {
    if (!SHA_RE.test(r.head_sha ?? "")) continue;
    if (await isAncestor(r.head_sha)) return r;
  }
  return null;
}

const warn = (msg) => console.log(`::warning::${String(msg).replace(/[\r\n%]/g, " ").slice(0, 300)}`);

/**
 * deps: `api(method, url, body?)` → JSON (url relative to the repository), `download(artifactId, file)`, `repoUrl`, `repo`,
 * `runId`, `selfRunId`, `workDir`, `outDir`. Returns a short outcome string; never throws for expected conditions.
 */
export async function main(deps) {
  const { api, download, raw, repo, repoUrl, runId, selfRunId, workDir, outDir } = deps;
  const run = await api("GET", `/actions/runs/${runId}`);
  const prNumbers = (run.pull_requests ?? []).map((p) => p.number).filter(Number.isInteger);
  const pulls = new Map();
  for (const n of prNumbers) pulls.set(n, await api("GET", `/pulls/${n}`));
  const sel = selectPr(run, pulls, repo);
  if (sel.skip) return `skip: ${sel.skip}`;

  const unpack = async (id, name) => {
    const arts = await api("GET", `/actions/runs/${id}/artifacts?per_page=100`);
    const a = (arts.artifacts ?? []).find((x) => x.name === ARTIFACT_NAME && !x.expired && x.size_in_bytes <= MAX_ZIP);
    if (!a) return null;
    const zip = path.join(workDir, `${name}.zip`);
    await download(a.id, zip);
    return unpackArtifact(zip, path.join(workDir, name));
  };

  const ctx = { diff: null, reason: "", headSha: run.head_sha, baseSha: null, repoUrl, headRunId: run.id, baseRunId: null, diffRunId: null };
  const head = await unpack(run.id, "head");
  if (!head) {
    return "skip: the PR artifact is gone or too large";
  }
  const cmp = await api("GET", `/compare/${sel.pr.base.sha}...${run.head_sha}`);
  const mergeBase = cmp.merge_base_commit?.sha;
  let base = null;
  if (!SHA_RE.test(mergeBase ?? "")) {
    ctx.reason = "не вдалося знайти спільного предка з `main`";
  } else {
    const runs = await api("GET", `/actions/workflows/screenshots.yml/runs?branch=main&event=push&status=success&per_page=30`);
    const baseRun = await pickBaseRun(runs.workflow_runs ?? [], async (sha) => {
      if (sha === mergeBase) return true;
      const c = await api("GET", `/compare/${sha}...${mergeBase}`);
      return c.status === "ahead" || c.status === "identical";
    });
    if (baseRun) {
      base = await unpack(baseRun.id, "base");
      ctx.baseRunId = baseRun.id;
      ctx.baseSha = baseRun.head_sha;
    }
    if (!base) ctx.reason = "знімків `main` для спільного предка немає (запуск ще не відбувся або артефакт прострочений)";
  }

  if (base) {
    ctx.diff = compareManifests(base, head);
    const d = ctx.diff;
    if (d.comparable && d.changed.length + d.added.length + d.removed.length > 0) {
      rmSync(outDir, { recursive: true, force: true });
      for (const x of [...d.changed, ...d.added, ...d.removed]) {
        for (const [dir, side, src] of [["before", x.before, "base"], ["after", x.after, "head"]]) {
          if (!side || !FILE_RE.test(side.file)) continue;
          mkdirSync(path.dirname(path.join(outDir, dir, side.file)), { recursive: true });
          copyFileSync(path.join(workDir, src, side.file), path.join(outDir, dir, side.file));
        }
      }
      writeFileSync(path.join(outDir, "index.html"), diffSheetHtml(d));
      ctx.diffRunId = selfRunId;
    }
  }

  // S3: the approved set from branch `screenshots-approved`, read as data at the tip of the branch; a missing branch is no baseline.
  try {
    const a = await fetchApproved({ api, raw });
    ctx.approved = a.state === "ok" ? { state: "ok", diff: compareManifests(a.manifest, head), sourceCommit: a.sourceCommit, pr: a.pr } : a;
  } catch (e) {
    ctx.approved = { state: "error", reason: e.message };
  }

  // The PR may have moved on while the job worked: do not overwrite a newer comment with an old verdict.
  const now = await api("GET", `/pulls/${sel.number}`);
  if (now.head.sha !== run.head_sha) return "skip: stale run: the PR head moved on";
  const body = commentBody(ctx);
  const comments = [];
  for (let page = 1; page <= 10; page++) {
    const part = await api("GET", `/issues/${sel.number}/comments?per_page=100&page=${page}`);
    comments.push(...part);
    if (part.length < 100) break;
  }
  const own = comments.find((c) => c.user?.login === BOT && c.user?.type === "Bot" && typeof c.body === "string" && c.body.startsWith(COMMENT_MARKER));
  if (own) await api("PATCH", `/issues/comments/${own.id}`, { body });
  else await api("POST", `/issues/${sel.number}/comments`, { body });
  return own ? "comment updated" : "comment created";
}

async function cli() {
  const need = (n) => {
    const v = process.env[n];
    if (!v) throw new Error(`${n} is not set`);
    return v;
  };
  const repo = need("GITHUB_REPOSITORY");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("bad GITHUB_REPOSITORY");
  const runId = need("RUN_ID");
  if (!/^\d+$/.test(runId)) throw new Error("bad RUN_ID");
  const token = need("GITHUB_TOKEN");
  const apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "willowsum-screenshots-diff" };
  const api = async (method, url, body) => {
    const res = await fetch(`${apiUrl}/repos/${repo}${url}`, { method, headers: body ? { ...headers, "Content-Type": "application/json" } : headers, body: body ? JSON.stringify(body) : undefined });
    if (!res.ok) throw Object.assign(new Error(`${method} ${url.split("?")[0]} → ${res.status}`), { status: res.status });
    return res.json();
  };
  const raw = async (url) => {
    const res = await fetch(`${apiUrl}/repos/${repo}${url}`, { headers: { ...headers, Accept: "application/vnd.github.raw+json" } });
    if (!res.ok) throw Object.assign(new Error(`GET ${url.split("?")[0]} → ${res.status}`), { status: res.status });
    return Buffer.from(await res.arrayBuffer());
  };
  const download = async (id, file) => {
    const res = await fetch(`${apiUrl}/repos/${repo}/actions/artifacts/${id}/zip`, { headers });
    if (!res.ok) throw new Error(`artifact download → ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  };
  const workDir = need("WORK_DIR");
  const out = await main({
    api,
    download,
    raw,
    repo,
    repoUrl: `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}`,
    runId,
    selfRunId: need("SELF_RUN_ID"),
    workDir,
    outDir: need("OUT_DIR"),
  });
  console.log(out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli().catch((e) => warn(e.message)); // report only: never a failing exit code
}
