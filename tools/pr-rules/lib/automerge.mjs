// Створено: 2026-12-03 · Оновлено: 2026-12-04
// `automerge.mjs` (process review 56, proposal 5; owner, 2026-12-03): the lead's merge of one PR as one command —
// ready for review, wait for CI on the head, the merge-ready checks (`evaluate`), optional `--sync-confirm`, squash
// merge on the exact head SHA, then reset the main clone and the given worktree to the new `origin/main`. It
// merges only on READY (a cancelled run counts only with a newer successful run of the same job on the head); `gh` and `git` are injected so the tests never call GitHub. After a merge it prints the
// lead's open PR count (owner, 2026-12-03: below the branch limit → the lead starts the next authors; 2026-12-20: up to
// 5 branches per release and 15 in the repository, so it also prints the count per release).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { checkRuns, ciVerdict, evaluate, ghApi, syncConfirm } from './merge-ready.mjs';
import { bodyWaves, waveRelease } from './release-gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
/** A file of the main clone's tree, or null. */
const readTree = (root) => (p) => {
  try {
    return readFileSync(path.join(root, p), 'utf8');
  } catch {
    return null;
  }
};
const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * A cancelled run of any job counts as passed when a run of the same name and app succeeded on the same head and
 * started later (a newer replacement after a `cancel-in-progress` concurrency cancel; `ciVerdict`). Without such a
 * twin a cancelled run stays red.
 */
const ci = { acceptCancelled: true };
const short = (s) => (s ?? '').slice(0, 7);
/**
 * Working branches counted by the branch limits (AGENTS.md «Parallel branches»; owner, 2026-12-20: up to 5 per
 * release, up to 15 in the repository). Every agent branch is `claude/<task>` (the lead's `claude/adoring-cray-feh4dh*`,
 * project threads `claude/project-thread-<task>`, a thread's extra branches such as `claude/ds-<task>`), so the
 * prefix `claude/` counts them all. A name ending in `-` or `/` is a prefix: the part after it must be non-empty. Any
 * other name is a branch: the name itself or `<name>-<task>`. Look-alikes (`x/claude/…`, `claude-x`) are not counted.
 */
export const LEAD_BRANCH = 'claude/adoring-cray-feh4dh';
export const LEAD_BRANCHES = ['claude/'];
/** Open working branches in the whole repository. */
export const MAX_BRANCHES = 15;
/** Open working branches of one release (the release of the wave named by the PR's «Рядок плану»). */
export const MAX_PER_RELEASE = 5;

/** Whether the head ref `ref` is a counted working branch (rule: `LEAD_BRANCHES`). */
export function isLeadBranch(ref, branches = LEAD_BRANCHES) {
  const r = String(ref ?? '');
  return branches.some((b) => (/[-/]$/.test(b) ? r.length > b.length && r.startsWith(b) : r === b || r.startsWith(`${b}-`)));
}

/** Open PRs (objects) with a counted head, without `merged` (GitHub may still list it as open for a moment). */
async function openWorkPrs(gh, merged, { branches, branch } = {}) {
  const names = branches ?? (branch ? [branch] : LEAD_BRANCHES);
  const pages = JSON.parse(await gh(['repos/{owner}/{repo}/pulls?state=open&per_page=100', '--paginate', '--slurp']));
  return pages.flat()
    .filter((p) => String(p.number) !== String(merged))
    .filter((p) => isLeadBranch(p.head?.ref, names))
    .sort((a, b) => a.number - b.number);
}

/**
 * Open PRs whose head is a counted working branch, without `merged`. `branches` replaces the list; the older single
 * `branch` option is still accepted.
 */
export async function leadOpenPrs(gh, merged, opts = {}) {
  return (await openWorkPrs(gh, merged, opts)).map((p) => p.number);
}

/**
 * The same PRs grouped by release: `[{ release, numbers }]`, releases by name, then `release: null` (no wave in
 * «Рядок плану», a wave of no release, or a wave plan that cannot be read). The release of a wave is the key in the
 * first line of `docs/plans/wave-N.md` (`waveRelease`, as the release gate reads it); `readFile(path)` → text or null.
 * A PR naming waves of two releases counts in each.
 */
export async function leadOpenPrsByRelease(gh, merged, { readFile, ...opts } = {}) {
  const groups = new Map();
  const add = (key, n) => {
    if (!groups.has(key)) groups.set(key, []);
    if (!groups.get(key).includes(n)) groups.get(key).push(n);
  };
  for (const p of await openWorkPrs(gh, merged, opts)) {
    const keys = new Set();
    for (const w of bodyWaves(p.body ?? '')) {
      const key = waveRelease((await readFile(`docs/plans/wave-${w}.md`)) ?? '');
      if (key) keys.add(key);
    }
    if (!keys.size) add(null, p.number);
    for (const k of keys) add(k, p.number);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === null) - (b === null) || String(a).localeCompare(String(b)))
    .map(([release, numbers]) => ({ release, numbers }));
}

const prList = (numbers) => (numbers.length ? ` (${numbers.map((n) => `#${n}`).join(', ')})` : '');

/** `LEAD open PRs: N of 15 (#…)`, and how many authors to start when below the limit. */
export function leadLine(numbers, max = MAX_BRANCHES) {
  const free = max - numbers.length;
  const next = free > 0 ? `; below ${max}: start up to ${free} author(s) now, minus authors still without a PR` : '';
  return `LEAD open PRs: ${numbers.length} of ${max}${prList(numbers)}${next}`;
}

/**
 * `LEAD open PRs by release: cloud 3 of 5 (#…), ds 5 of 5 (#…) full; no release 2 (#…)` — a release at or over its
 * limit starts no new branch until one of its PRs merges, whatever the repository count says.
 */
export function releaseLine(groups, max = MAX_PER_RELEASE) {
  if (!groups.length) return 'LEAD open PRs by release: none';
  const rel = groups.filter((g) => g.release !== null)
    .map((g) => `${g.release} ${g.numbers.length} of ${max}${prList(g.numbers)}${g.numbers.length >= max ? ' full' : ''}`);
  const none = groups.find((g) => g.release === null);
  const parts = [rel.join(', '), none ? `no release ${none.numbers.length}${prList(none.numbers)}` : ''].filter(Boolean);
  return `LEAD open PRs by release: ${parts.join('; ')}`;
}

/**
 * `git -C <dir> …` → stdout (throws on a non-zero exit). `input` goes to stdin: `sensitiveSync` pipes the diff into
 * `git patch-id`, and the full binary diffs of `unchanged` need the large buffer (same contract as `realGit`).
 */
export const gitIn = (dir) => (args, input) => execFileSync('git', ['-C', dir, ...args], { input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });

export function parseArgs(argv) {
  const o = { worktree: null, syncConfirm: false, n: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--worktree') o.worktree = argv[++i] ?? '';
    else if (a === '--sync-confirm') o.syncConfirm = true;
    else if (/^\d+$/.test(a) && o.n === null) o.n = a;
    else return null;
  }
  return o.n && o.worktree !== '' ? o : null;
}

/** The main clone: the parent of the common git directory of `root` (a worktree's own root is not the clone). */
export function mainClone(git) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  return path.dirname(common);
}

/** Poll CI on `sha` every `intervalMs` until every check run is completed, at most `tries` times. */
async function waitHead(gh, sha, { sleep, intervalMs, tries, log }) {
  for (let i = 0; ; i++) {
    const v = ciVerdict(await checkRuns(gh, sha), sha, ci);
    if (v.done) return v;
    if (i + 1 >= tries) return v;
    log(`waiting for CI on ${short(sha)}: ${v.text}`);
    await sleep(intervalMs);
  }
}

/**
 * CLI body: returns the exit code (0 MERGED, 1 not merged, 2 usage). `git(dir)` gives a runner for `dir`;
 * `root` is where the script lives (its main clone is found from there).
 */
export async function main(argv, {
  gh = ghApi, git = gitIn, root = ROOT, sleep = sleepReal, out = (s) => console.log(s), err = (s) => console.error(s),
  intervalMs = 60000, tries = 90, syncOptions = {}, now = () => Date.now(), facts = null, readFile = null,
} = {}) {
  const o = parseArgs(argv);
  if (!o) {
    err('usage: node tools/pr-rules/automerge.mjs <PR> [--worktree <path>] [--sync-confirm]');
    return 2;
  }
  const { n } = o;
  const started = now();
  const pr = JSON.parse(await gh([`repos/{owner}/{repo}/pulls/${n}`]));
  if (pr.state && pr.state !== 'open') {
    out(`NOT MERGED: PR #${n} is ${pr.merged ? 'already merged' : pr.state}`);
    return 1;
  }
  if (pr.draft) {
    await gh(['-X', 'POST', `repos/{owner}/{repo}/pulls/${n}/ccr/ready_for_review`]);
    out(`PR #${n}: marked ready for review`);
  }
  const head = pr.head.sha;
  const waited = await waitHead(gh, head, { sleep, intervalMs, tries, log: err });
  if (!waited.done) {
    out(`FAIL ${waited.text} after ${tries} checks`);
    out('NOT MERGED');
    return 1;
  }
  if (o.syncConfirm) {
    (await syncConfirm(n, { gh, git: git(root), ci, ...syncOptions })).lines.forEach((l) => out(l));
  }
  const r = await evaluate(n, { gh, sleep, ci });
  if (r.head !== head) {
    out(`NOT MERGED: head moved from ${short(head)} to ${short(r.head)} while waiting; run again`);
    return 1;
  }
  // The lead read the `READ` lines before starting (merge checklist); an owner «stop», or any comment posted since
  // the start (unread: an owner question or «stop» while CI ran), stops the merge.
  const unread = r.comments.filter((c) => Date.parse(c.created_at) >= started);
  if (r.stop || unread.length) {
    r.lines.filter((l) => l.startsWith('READ') || l.startsWith('     ')).forEach((l) => out(l));
    out(`NOT MERGED: ${r.stop ? 'owner «stop» on the PR' : `${unread.length} comment(s) posted since automerge started`}; read them, then run again`);
    return 1;
  }
  if (!r.ready) {
    r.lines.filter((l) => l.startsWith('FAIL') || l.startsWith('READ') || l.startsWith('     ')).forEach((l) => out(l));
    out('NOT MERGED');
    return 1;
  }
  // The exact head: GitHub refuses the merge (409) when the branch moved after the checks.
  let res;
  try {
    res = JSON.parse(await gh(['-X', 'PUT', `repos/{owner}/{repo}/pulls/${n}/merge`, '-f', 'merge_method=squash', '-f', `sha=${head}`]));
  } catch (e) {
    res = { merged: false, message: e.message };
  }
  if (!res.merged) {
    out(`NOT MERGED: GitHub answered ${String(res.message ?? 'merged=false').slice(0, 200)}`);
    return 1;
  }
  out(`MERGED #${n} ${head} → ${res.sha}`);
  r.lines.filter((l) => l.startsWith('READ')).forEach((l) => out(l));
  try {
    const groups = await leadOpenPrsByRelease(gh, n, { readFile: readFile ?? readTree(root) });
    out(leadLine([...new Set(groups.flatMap((g) => g.numbers))].sort((a, b) => a - b)));
    out(releaseLine(groups));
  } catch (e) {
    out(`LEAD open PRs: unknown (${String(e.message).split('\n')[0].slice(0, 200)})`);
  }
  // Reset the main clone and the worktree to the new origin/main (detached, as the lead keeps them).
  const clone = mainClone(git(root));
  const places = [clone, ...(o.worktree ? [path.resolve(o.worktree)] : [])];
  let code = 0;
  try {
    git(clone)(['fetch', '-q', 'origin', 'main']);
  } catch (e) {
    out(`FAIL fetch origin main in ${clone}: ${String(e.stderr ?? e.message).trim().split('\n')[0]}`);
    return 1;
  }
  for (const dir of places) {
    try {
      git(dir)(['checkout', '-q', '--detach', 'origin/main']);
      out(`reset ${dir} to origin/main ${git(dir)(['rev-parse', '--short', 'HEAD']).trim()}`);
    } catch (e) {
      out(`FAIL reset ${dir}: ${String(e.stderr ?? e.message).trim().split('\n')[0]}`);
      code = 1;
    }
  }
  // АН-7 (A6): the GitHub facts of the merged PR, counted by a script; a failure never undoes or blocks the merge.
  if (facts) {
    try {
      out(`FACTS ${String(await facts(n)).trim().split('\n').pop()}`);
    } catch (e) {
      out(`FACTS #${n}: not recorded (${String(e.message).split('\n')[0].slice(0, 200)}); run node tools/token-report/index.mjs gh-facts --prs ${n}`);
    }
  }
  return code;
}
