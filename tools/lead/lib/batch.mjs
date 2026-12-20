// Створено: 2026-12-20 · Оновлено: 2026-12-20
// Group merge (owner, 2026-12-20; merge checklist «Batch merge»): several PRs that are Ready except for the sync line
// are checked together in ONE test branch built from the current `main` (a draft PR on `mq/batch-<stamp>`, never
// merged, closed and deleted afterwards). Green → each PR is squash-merged on its own exact head, without a sync,
// while `main` moved only by these merges. Red → the group is split in halves and each half is checked again on the
// current `main`, until the PR that turns CI red is alone: it goes the normal path (sync, its own CI). Reviews stay
// per PR: a PR is admitted only when merge-ready's only failures are `sync:` lines. `gh`, `git` and `evaluate` are
// injected, so the tests never call GitHub.

/** At most this many PRs in one group (owner rule of 2026-12-17: 4–5). */
export const MAX_GROUP = 5;
/** At most this many test-branch CI runs per call (a red group of 5 needs at most 5 runs to find one culprit). */
export const MAX_RUNS = 6;
/** Workflows of the test PR whose result does not count: they check the PR itself (title, body, verdicts, labels). */
export const IGNORED_WORKFLOWS = ['.github/workflows/pr-description.yml', '.github/workflows/merge-gate.yml', '.github/workflows/pr-sensitive-label.yml'];
/** The workflow that must be among the test PR's runs (the heavy CI). */
export const REQUIRED_WORKFLOW = '.github/workflows/pr-checks.yml';
const short = (s) => String(s ?? '').slice(0, 7);
const json = async (gh, args) => JSON.parse(await gh(args));
const filesOf = (objs) => objs.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]);

/** merge-ready's `FAIL` lines of an `evaluate` result, without the prefix. */
export const failLines = (r) => r.lines.filter((l) => l.startsWith('FAIL')).map((l) => l.slice(5));
/** Whether a PR may go into a group: no owner «stop», and every failure is a `sync:` line. */
export function admissible(r) {
  if (r.stop) return { ok: false, why: 'owner «stop» on the PR' };
  const other = failLines(r).filter((t) => !t.startsWith('sync:'));
  return other.length ? { ok: false, why: other[0] } : { ok: true, why: '' };
}

/**
 * The group from `cands` ([{ n, r (evaluate result), files }], in the order given): admissible PRs with files disjoint
 * from every PR already in the group, at most `max`. Returns `{ group, skipped: [{ n, why }] }`.
 */
export function selectGroup(cands, max = MAX_GROUP) {
  const group = [];
  const skipped = [];
  for (const c of cands) {
    const a = admissible(c.r);
    const clash = group.find((g) => c.files.some((f) => g.files.includes(f)));
    if (!a.ok) skipped.push({ n: c.n, why: a.why });
    else if (clash) skipped.push({ n: c.n, why: `files overlap #${clash.n}` });
    else if (group.length >= max) skipped.push({ n: c.n, why: `group full (${max})` });
    else group.push(c);
  }
  return { group, skipped };
}

/** Halves of a red group, the first one the larger. */
export const halves = (g) => [g.slice(0, Math.ceil(g.length / 2)), g.slice(Math.ceil(g.length / 2))];

/**
 * The test PR's CI from its workflow runs on `sha`: `{ done, ok, text }`. Not done while any counted run is open or
 * the heavy CI has not started; green only when every counted run concluded success or skipped (fail closed).
 */
export function batchCi(runs) {
  const counted = runs.filter((w) => w.event === 'pull_request' && !IGNORED_WORKFLOWS.includes(w.path));
  if (!counted.some((w) => w.path === REQUIRED_WORKFLOW)) return { done: false, ok: false, text: 'PR checks not started yet' };
  const open = counted.filter((w) => w.status !== 'completed');
  if (open.length) return { done: false, ok: false, text: `${open.length} workflow run(s) open` };
  const bad = counted.filter((w) => !['success', 'skipped', 'neutral'].includes(w.conclusion));
  if (bad.length) return { done: true, ok: false, text: bad.map((w) => `${w.name}=${w.conclusion}`).join(', ') };
  return { done: true, ok: true, text: `${counted.length} workflow run(s) green` };
}

async function mainSha(gh) {
  return (await json(gh, ['repos/{owner}/{repo}/git/ref/heads/main'])).object.sha;
}

/** Candidate data of PR `n`: evaluate result, title, files. */
async function candidate(gh, evaluate, n, ci) {
  const pr = await json(gh, [`repos/{owner}/{repo}/pulls/${n}`]);
  if (pr.state !== 'open') return { n, r: { lines: [`FAIL PR is ${pr.merged ? 'merged' : pr.state}`], stop: false }, files: [], title: pr.title };
  // A fork's head would run in the test PR's CI as a branch of this repository: never admitted.
  if (pr.head?.repo && pr.head.repo.full_name !== pr.base?.repo?.full_name) return { n, r: { lines: ['FAIL head is in a fork'], stop: false }, files: [], title: pr.title };
  const objs = JSON.parse(await gh([`repos/{owner}/{repo}/pulls/${n}/files?per_page=100`, '--paginate', '--slurp'])).flat();
  const r = await evaluate(n, { gh, ci });
  return { n, r, head: r.head, title: pr.title, files: filesOf(objs) };
}

/**
 * Build the test branch from `base` in the worktree: a `--no-ff` merge of each PR head, with the two trailer lines.
 * A PR whose head conflicts with the group so far is left out. Returns `{ head, merged: [c], conflicts: [c] }`.
 */
function build(git, base, group, trailers) {
  git(['fetch', '-q', 'origin', 'main']);
  git(['checkout', '-q', '--detach', base]);
  const merged = [];
  const conflicts = [];
  for (const c of group) {
    git(['fetch', '-q', 'origin', `+refs/pull/${c.n}/head:refs/batch/${c.n}`]);
    if (git(['rev-parse', `refs/batch/${c.n}`]).trim() !== c.head) throw new Error(`#${c.n}: fetched head is not ${short(c.head)}`);
    try {
      git(['merge', '-q', '--no-ff', '--no-edit', '-m', `Batch check: merge #${c.n} ${c.title}\n\n${trailers}`, c.head]);
      merged.push(c);
    } catch {
      try { git(['merge', '--abort']); } catch { /* nothing to abort */ }
      conflicts.push(c);
    }
  }
  return { head: git(['rev-parse', 'HEAD']).trim(), merged, conflicts };
}

/**
 * Squash-merge PR `c` on its exact head while `main` is still `expect`; `{ ok, sha, text, moved }`. The merge API has
 * no base precondition, so `main` is read right before every attempt and the new commit's parent is checked after it:
 * `moved` = another commit landed under this merge (the rest of the group must stop).
 */
async function squash(gh, c, trailers, sleep, expect) {
  let text = '';
  for (let t = 0; t < 2; t++) {
    const now = await mainSha(gh);
    if (now !== expect) return { ok: false, sha: null, text: `main moved to ${short(now)} (not by this group)` };
    try {
      const r = await json(gh, ['-X', 'PUT', `repos/{owner}/{repo}/pulls/${c.n}/merge`, '-f', 'merge_method=squash', '-f', `sha=${c.head}`, '-f', `commit_title=${c.title} (#${c.n})`, '-f', `commit_message=${trailers}`]);
      if (r.merged) {
        let parent = null;
        try { parent = (await json(gh, [`repos/{owner}/{repo}/commits/${r.sha}`])).parents?.[0]?.sha ?? null; } catch { /* unknown: fail closed */ }
        return { ok: true, sha: r.sha, text: '', moved: parent !== expect };
      }
      text = r.message ?? 'not merged';
    } catch (e) {
      text = String(e.message).slice(0, 200);
    }
    if (t === 0) await sleep(60000);
  }
  return { ok: false, sha: null, text };
}

/** Wait for the test PR's CI on `sha`. */
async function waitBatch(gh, sha, { sleep, pollMs, tries, log }) {
  let v = { done: false, ok: false, text: 'not checked' };
  for (let i = 0; i < tries; i++) {
    await sleep(pollMs);
    const pages = JSON.parse(await gh([`repos/{owner}/{repo}/actions/runs?head_sha=${sha}&per_page=100`, '--paginate', '--slurp']));
    v = batchCi(pages.flatMap((p) => p.workflow_runs ?? []));
    if (v.done) return v;
    if (i % 10 === 0) log(`waiting ${short(sha)}: ${v.text}`);
  }
  return { done: false, ok: false, text: `timeout: ${v.text}` };
}

/**
 * Check `group` on the current main; green → merge its PRs. Returns `{ merged: [n], red: bool, text, rest: [c] }`:
 * `rest` = PRs not merged for a reason other than red CI (main moved, head changed, a new failure, a CI timeout);
 * after the first such PR the rest of the group stops too (it was checked together with it).
 */
async function runGroup(group, o) {
  const { gh, git, evaluate, sleep, out, trailers, stamp, ci, startedAt } = o;
  const base = await mainSha(gh);
  const b = build(git, base, group, trailers);
  for (const c of b.conflicts) out(`SKIP #${c.n}: conflicts with the group; normal path (sync-branch)`);
  o.left.push(...b.conflicts);
  if (b.merged.length === 0) return { merged: [], red: false, rest: [] };
  const branch = `mq/batch-${stamp}-${o.runs}`;
  const nums = b.merged.map((c) => `#${c.n}`).join(', ');
  const body = `Group merge check (merge checklist «Batch merge»): ${nums} on main ${short(base)}. Never merged; closed and deleted by tools/lead/batch.mjs.`;
  let pr = null;
  let v;
  try {
    git(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    pr = await json(gh, ['-X', 'POST', 'repos/{owner}/{repo}/pulls', '-f', `title=Batch check ${nums} (not for merge)`, '-f', `head=${branch}`, '-f', 'base=main', '-f', `body=${body}`, '-F', 'draft=true']);
    out(`BATCH #${pr.number} ${branch} ${short(b.head)}: ${nums} on main ${short(base)}`);
    v = await waitBatch(gh, b.head, o);
  } finally {
    if (pr) await gh(['-X', 'PATCH', `repos/{owner}/{repo}/pulls/${pr.number}`, '-f', 'state=closed']).catch((e) => out(`LEFT test PR #${pr.number} open: ${String(e.message).slice(0, 200)}`));
    await gh(['-X', 'DELETE', `repos/{owner}/{repo}/git/refs/heads/${branch}`]).catch((e) => out(`LEFT branch ${branch}: ${String(e.message).slice(0, 200)}`));
  }
  if (!v.ok) {
    out(`RED ${nums}: ${v.text}`);
    return { merged: [], red: v.done, text: v.text, rest: v.done ? [] : b.merged, group: b.merged };
  }
  out(`GREEN ${nums}`);
  const merged = [];
  let expect = base;
  for (const [i, c] of b.merged.entries()) {
    const rest = b.merged.slice(i);
    const now = await mainSha(gh);
    if (now !== expect) {
      out(`STOP: main moved to ${short(now)} (not by this group); not merged: ${rest.map((x) => `#${x.n}`).join(', ')}`);
      return { merged, red: false, rest };
    }
    const r = await evaluate(c.n, { gh, ci });
    const a = admissible(r);
    const unread = (r.comments ?? []).filter((x) => Date.parse(x.created_at) >= startedAt);
    const why = r.head !== c.head ? `head moved to ${short(r.head)}` : !a.ok ? a.why : unread.length ? `${unread.length} comment(s) since start` : '';
    // Fail closed: the rest of the group was checked together with this PR, so it stops here too.
    if (why) {
      out(`STOP #${c.n}: ${why}; not merged: ${rest.map((x) => `#${x.n}`).join(', ')}`);
      return { merged, red: false, rest };
    }
    const m = await squash(gh, c, trailers, sleep, expect);
    if (!m.ok) {
      out(`STOP: #${c.n} not merged: ${m.text}; not merged: ${rest.map((x) => `#${x.n}`).join(', ')}`);
      return { merged, red: false, rest };
    }
    out(`MERGED #${c.n} ${m.sha}`);
    merged.push(c.n);
    if (m.moved) {
      out(`STOP: #${c.n} merged on a main moved by someone else (parent of ${short(m.sha)} is not ${short(expect)}); check main; not merged: ${rest.slice(1).map((x) => `#${x.n}`).join(', ') || '—'}`);
      return { merged, red: false, rest: rest.slice(1) };
    }
    expect = m.sha;
  }
  return { merged, red: false, rest: [] };
}

/**
 * The whole group merge of PRs `numbers`. Options: gh, git (bound to the worktree), evaluate, sleep, out, session
 * (Claude-Session URL), family (model family), now, pollMs, tries, dryRun. Returns the exit code: 0 when every PR
 * of the group merged, 1 otherwise.
 */
export async function batchMerge(numbers, o) {
  const { gh, git, evaluate, out, session, family = 'Opus', now = () => Date.now(), dryRun = false } = o;
  // Both merge-ready switches (automerge's, the CLI's): a failed run counts only beside a newer green run of its job; a failed security job stays red.
  const ci = { acceptCancelled: true, acceptSuperseded: true };
  const trailers = `Co-Authored-By: Claude ${family}\nClaude-Session: ${session}`;
  const cands = [];
  for (const n of numbers) cands.push(await candidate(gh, evaluate, n, ci));
  const { group, skipped } = selectGroup(cands);
  for (const s of skipped) out(`SKIP #${s.n}: ${s.why}`);
  if (group.length < 2) {
    out(`NO GROUP: ${group.length} admissible PR(s); merge them with mq.sh`);
    return 1;
  }
  out(`GROUP ${group.map((c) => `#${c.n}`).join(', ')}`);
  // Comments posted before the start are not checked by the script: the lead reads these lines (merge checklist).
  for (const c of group) c.r.lines.filter((l) => l.startsWith('READ') || l.startsWith('     ')).forEach((l) => out(`#${c.n} ${l}`));
  if (dryRun) return 0;
  const left = [];
  const ctx = { ...o, ci, trailers, left, stamp: o.stamp ?? now(), startedAt: now(), runs: 0, sleep: o.sleep, pollMs: o.pollMs ?? 60000, tries: o.tries ?? 120, log: o.log ?? (() => {}) };
  const queue = [group];
  const done = [];
  try {
    while (queue.length) {
      const g = queue.shift();
      if (ctx.runs >= MAX_RUNS) {
        left.push(...g);
        continue;
      }
      ctx.runs++;
      const r = await runGroup(g, ctx);
      done.push(...r.merged);
      left.push(...r.rest);
      if (r.red && r.group.length === 1) out(`CULPRIT #${r.group[0].n}: CI red with main; normal path (sync-branch, its own CI)`);
      else if (r.red) queue.unshift(...halves(r.group));
    }
  } finally {
    try { git(['checkout', '-q', '--detach', 'origin/main']); } catch { /* the worktree is reset by the next run */ }
  }
  if (left.length) out(`NOT MERGED (normal path or run again): ${[...new Set(left.map((c) => `#${c.n}`))].join(', ')}`);
  out(`DONE merged ${done.length} of ${group.length}${done.length ? `: ${done.map((n) => `#${n}`).join(', ')}` : ''}`);
  return done.length === group.length ? 0 : 1;
}
