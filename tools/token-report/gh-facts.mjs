// Створено: 2026-12-18
// Мікрореліз dev-analytics, рядок A6 (АН-7; docs/plans/release-dev-analytics.md): facts that exist only in GitHub — created,
// first review and merge times, reviews and rounds, syncs, CI minutes, labels, and the «про запас» cards (Q-077): kinds of
// review remarks (Б19), conflicts and hot files (Д6), job durations (Д7). Counted by a script, no agent. READ-ONLY on GitHub
// (Q-088, variant а: `gh api` GET only; the script runs locally and never writes to the repository from CI). Incremental: a
// merged PR is final, so its facts stay in the local cache and the next run fetches only the new PRs. Re-running gives the
// same file byte for byte (no clock, sorted). Numbers, closed lists, labels and file paths only: no review text gets in.
// README.md, «Факти GitHub (gh-facts)». Zero dependencies, Node 22.
import { fileKind } from "./records.mjs";
import { ciMinutes, fetchRuns, UsageError } from "./lib.mjs";

/** Local, git-ignored (Q-088 а: no write to the repository from the script; a PR may copy it to docs/metrics/ with `--out`). */
export const FACTS_FILE = ".cache/github-facts.jsonl";
export const CACHE_FILE = ".cache/gh-facts.json";
export const FACTS_SCHEMA = 1;
/** Kinds of a review remark (Б19), a closed list: the verdict line of a review comment, or an inline remark on a line of code. */
export const REMARK_KINDS = ["ready", "changes", "security", "inline"];
/** A file touched by at least this many merged PRs is «hot» (Д6); the list keeps the most touched, at most `HOT_MAX`. */
export const HOT_MIN = 3;
export const HOT_MAX = 10;
/** At most this many pages of the closed-PR list in one run (100 per page); a longer list stops with an error. */
export const MAX_PAGES = 50;

const VERDICT = /^Verdict:[ \t]*(Ready|Changes requested)[ \t]*$/im;
const SECURITY = /^Security verdict:/im;
const CONFLICT = /conflict|конфлікт/i;
const round1 = (n) => Math.round(n * 10) / 10;

/** Every page of a REST list (`gh api --paginate --slurp`), flattened; a single object stays one item list. */
function list(gh, url) {
  const pages = JSON.parse(gh(["api", "--paginate", "--slurp", url]));
  return (Array.isArray(pages) ? pages : [pages]).flatMap((p) => (Array.isArray(p) ? p : [p]));
}
const get = (gh, url) => JSON.parse(gh(["api", url]));

/** The kind of one issue comment of a PR, or null when it is not a review. */
export function remarkKind(body) {
  if (SECURITY.test(body ?? "")) return "security";
  const m = VERDICT.exec(body ?? "");
  return m ? (m[1] === "Ready" ? "ready" : "changes") : null;
}

/**
 * The facts of one merged PR from the already fetched REST answers (a pure function): `pr` (pulls/N), `reviews`
 * (pulls/N/reviews), `inline` (pulls/N/comments), `comments` (issues/N/comments), `commits` (pulls/N/commits), `files`
 * (pulls/N/files), `checks` (check-runs of the head), `ci` ({ runs, minutes } of the branch in the PR's window).
 */
export function factsOf({ pr, reviews, inline, comments, commits, files, checks, ci }) {
  const remarks = Object.fromEntries(REMARK_KINDS.map((k) => [k, 0]));
  const reviewTimes = [];
  // The process posts a review as a PR review (event COMMENT) with the verdict line in its body (review-pr §5), so the verdict is read
  // from submitted reviews as well as from issue comments; a CHANGES_REQUESTED review without a verdict line is one round too.
  let reviewCount = 0;
  let rounds = 0;
  const seen = (kind, at, state) => {
    if (kind) remarks[kind]++;
    if (kind !== "security") {
      reviewCount++;
      reviewTimes.push(at);
    }
    if (kind === "changes" || (kind !== "security" && state === "CHANGES_REQUESTED")) rounds++;
  };
  for (const c of comments) {
    const kind = remarkKind(c.body);
    if (kind) seen(kind, c.created_at);
  }
  for (const r of reviews) {
    if (!r.submitted_at) continue;
    const kind = remarkKind(r.body);
    if (kind === "security") {
      remarks.security++;
      continue;
    }
    seen(kind, r.submitted_at, r.state);
  }
  remarks.inline = inline.length;
  const merges = commits.filter((c) => (c.parents?.length ?? 0) > 1);
  const jobSec = Object.create(null);
  for (const c of checks) {
    const s = Date.parse(c.started_at);
    const e = Date.parse(c.completed_at);
    if (Number.isFinite(s) && Number.isFinite(e) && e >= s) jobSec[c.name] = Math.max(jobSec[c.name] ?? 0, Math.round((e - s) / 1000));
  }
  reviewTimes.sort();
  return {
    schema: FACTS_SCHEMA,
    kind: "gh-facts",
    pr: pr.number,
    createdAt: pr.created_at,
    firstReviewAt: reviewTimes[0] ?? null,
    mergedAt: pr.merged_at,
    reviews: reviewCount,
    rounds,
    syncs: merges.length,
    conflicts: merges.filter((c) => CONFLICT.test(c.commit?.message ?? "")).length,
    ciRuns: ci.runs,
    ciMin: round1(ci.minutes),
    labels: pr.labels.map((l) => l.name).sort(),
    remarks,
    jobSec: Object.fromEntries(Object.entries({ ...jobSec }).sort(([a], [b]) => (a < b ? -1 : 1))),
    files: files.map((f) => f.filename).sort(),
  };
}

/** Fetches (GET only) and counts one PR. Throws on a PR that is not merged: only merged PRs are final. */
export function collectPr(gh, n) {
  const pr = get(gh, `repos/{owner}/{repo}/pulls/${n}`);
  if (!pr.merged_at) throw new UsageError(`#${n} is not merged: its facts are not final`);
  const base = `repos/{owner}/{repo}`;
  const reviews = list(gh, `${base}/pulls/${n}/reviews?per_page=100`);
  const inline = list(gh, `${base}/pulls/${n}/comments?per_page=100`);
  const comments = list(gh, `${base}/issues/${n}/comments?per_page=100`);
  const commits = list(gh, `${base}/pulls/${n}/commits?per_page=100`);
  const files = list(gh, `${base}/pulls/${n}/files?per_page=100`);
  const checkPages = JSON.parse(gh(["api", `${base}/commits/${pr.head.sha}/check-runs?per_page=100`]));
  const ci = ciMinutes(fetchRuns(gh, pr.head.ref, `#${n}: the GitHub Actions runs`), { from: pr.created_at, to: pr.merged_at });
  return factsOf({ pr, reviews, inline, comments, commits, files, checks: checkPages.check_runs ?? [], ci });
}

/** Merged PR numbers from the pulls list (newest update first) with `merged_at` at or after `since`, ascending. */
export function mergedSince(gh, since) {
  const out = [];
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) throw new Error(`the closed-PR list is longer than ${MAX_PAGES} pages: give a later --since`);
    const rows = JSON.parse(gh(["api", `repos/{owner}/{repo}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`]));
    for (const p of rows) if (p.merged_at && Date.parse(p.merged_at) >= Date.parse(since)) out.push(p.number);
    if (rows.length < 100 || (rows.length && Date.parse(rows[rows.length - 1].updated_at) < Date.parse(since))) break;
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** Д6: files touched by at least HOT_MIN merged PRs (generated files and the lock file never count), most touched first. */
export function hotFiles(cache) {
  const count = new Map();
  for (const f of Object.values(cache.prs)) {
    for (const file of new Set(f.files)) if (fileKind(file) !== "generated") count.set(file, (count.get(file) ?? 0) + 1);
  }
  return [...count].filter(([, n]) => n >= HOT_MIN).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, HOT_MAX).map(([file, prs]) => ({ file, prs }));
}

/** The JSONL text of the cache: a line per PR (the file list is cache-only), then the hot-files line; the same cache gives the same text. */
export function render(cache) {
  const rows = Object.values(cache.prs).sort((a, b) => a.pr - b.pr).map(({ files, ...row }) => row);
  const lines = rows.map((r) => JSON.stringify(r));
  lines.push(JSON.stringify({ schema: FACTS_SCHEMA, kind: "gh-hot-files", files: hotFiles(cache) }));
  return `${lines.join("\n")}\n`;
}

/** Errors of one line of the facts file (empty = valid). */
export function factsErrors(r) {
  const errs = [];
  const time = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v);
  const count = (v) => Number.isInteger(v) && v >= 0;
  if (r?.schema !== FACTS_SCHEMA) errs.push("schema must be 1");
  if (r?.kind === "gh-hot-files") {
    if (!Array.isArray(r.files) || r.files.length > HOT_MAX || !r.files.every((f) => typeof f.file === "string" && count(f.prs))) errs.push("files: [{ file, prs }]");
    return errs;
  }
  if (r?.kind !== "gh-facts") return [...errs, "kind: gh-facts | gh-hot-files"];
  if (!Number.isInteger(r.pr) || r.pr < 1) errs.push("pr");
  if (!time(r.createdAt) || !time(r.mergedAt) || !(r.firstReviewAt === null || time(r.firstReviewAt))) errs.push("createdAt, firstReviewAt, mergedAt: ISO time (firstReviewAt may be null)");
  for (const k of ["reviews", "rounds", "syncs", "conflicts", "ciRuns"]) if (!count(r[k])) errs.push(`${k}: integer`);
  if (typeof r.ciMin !== "number" || r.ciMin < 0) errs.push("ciMin");
  if (!Array.isArray(r.labels) || !r.labels.every((l) => typeof l === "string")) errs.push("labels");
  if (!r.remarks || Object.keys(r.remarks).join() !== REMARK_KINDS.join() || !Object.values(r.remarks).every(count)) errs.push(`remarks: counts of ${REMARK_KINDS.join(", ")}`);
  if (!r.jobSec || !Object.values(r.jobSec).every(count)) errs.push("jobSec: seconds by job");
  return errs;
}

/**
 * CLI: `gh-facts [--prs 12,13 | --since <ISO>] [--out <jsonl>] [--cache <json>] [--refresh]`. Without --prs/--since: the PRs merged
 * after the newest `mergedAt` of the cache. `io`: { gh, readFile(path) → text | null, writeFile(path, text), stdout, stderr }.
 * Returns the exit code (0, 1 on a GitHub error, 2 usage). The facts file is written only when the text changed.
 */
export function main(argv, io) {
  const o = { out: FACTS_FILE, cache: CACHE_FILE };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--refresh") o.refresh = true;
    else if (["--prs", "--since", "--out", "--cache"].includes(a) && argv[i + 1] !== undefined) o[a.slice(2)] = argv[++i];
    else return (io.stderr(`usage: gh-facts [--prs 12,13 | --since <ISO>] [--out <jsonl>] [--cache <json>] [--refresh] (unknown: ${a})`), 2);
  }
  if (o.prs !== undefined && !/^#?\d+(,#?\d+)*$/.test(o.prs)) return (io.stderr("--prs: a comma list of PR numbers"), 2);
  if (o.since !== undefined && !Number.isFinite(Date.parse(o.since))) return (io.stderr("--since: an ISO time"), 2);
  let cache = { schema: FACTS_SCHEMA, prs: {} };
  const old = io.readFile(o.cache);
  if (old) {
    try {
      cache = JSON.parse(old);
    } catch {
      return (io.stderr(`${o.cache} is not JSON: delete it and run again`), 2);
    }
  }
  try {
    const known = Object.values(cache.prs).map((f) => f.mergedAt).sort();
    let wanted;
    if (o.prs !== undefined) wanted = o.prs.split(",").map((s) => Number(s.replace("#", "")));
    else if (o.since !== undefined || known.length) wanted = mergedSince(io.gh, o.since ?? known[known.length - 1]);
    else return (io.stderr("empty cache: give --since <ISO> or --prs <list>"), 2);
    const fresh = wanted.filter((n) => o.refresh || !cache.prs[n]);
    for (const n of fresh) cache.prs[n] = collectPr(io.gh, n);
    io.writeFile(o.cache, `${JSON.stringify(cache)}\n`);
    const text = render(cache);
    if (io.readFile(o.out) !== text) io.writeFile(o.out, text);
    io.stdout(`gh-facts: ${fresh.length} fetched, ${wanted.length - fresh.length} from the cache, ${Object.keys(cache.prs).length} in ${o.out}`);
    return 0;
  } catch (e) {
    io.stderr(`gh-facts: ${String(e.message).split("\n")[0].slice(0, 300)}`);
    return e instanceof UsageError ? 2 : 1;
  }
}
