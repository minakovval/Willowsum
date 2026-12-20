// Створено: 2026-12-03 · Оновлено: 2026-12-04
// Process review 56, proposals 5, 7 and 13 (owner, 2026-12-03): automerge.mjs, `--sync-confirm`, and the size and
// review-round limits of merge-ready; the lead's open PR count after a merge (owner, 2026-12-03, PR Б, proposal c). Synthetic git repositories and a fake `gh api`; nothing calls GitHub.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LEAD_BRANCH, LEAD_BRANCHES, MAX_BRANCHES, MAX_PER_RELEASE, isLeadBranch, main as automerge, gitIn, leadLine, leadOpenPrs, leadOpenPrsByRelease, parseArgs, releaseLine } from '../lib/automerge.mjs';
import { SENSITIVE_SYNC_BODY_LINE, SIZE_LIMIT, ciVerdict, evaluate, main as mergeReady, roundsLine, sizeLine, syncConfirm } from '../lib/merge-ready.mjs';
import { mainMergesOnly, sensitiveSync } from '../lib/sync-confirm.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);
const OWNER = { login: 'owner' };
const review = (id, commit, body, user = OWNER) => ({ id, commit_id: commit, body, submitted_at: `2026-12-0${id}T10:00:00Z`, state: 'COMMENTED', user });
const run = (name, status = 'completed', conclusion = 'success', started_at = '2026-12-03T10:00:00Z') => ({ name, status, conclusion, started_at });
/** A cancelled run that started before the default `run` start: the older run a newer one replaced. */
const cancelledOld = (name) => run(name, 'completed', 'cancelled', '2026-12-03T09:00:00Z');
const noSleep = async () => {};

/** Fake `gh api`: reads by path, records writes (`-X`). */
function fakeGh(over = {}) {
  const w = {
    pr: { state: 'open', draft: false, head: { sha: A }, base: { repo: { owner: OWNER } }, labels: [], body: 'body', mergeable_state: 'clean', additions: 100, deletions: 20 },
    reviews: [review(1, A, 'Verdict: Ready')],
    runs: [run('web'), run('traceability')],
    prFiles: ['apps/web/a.ts'],
    merge: { merged: true, sha: 'f'.repeat(40) },
    ...over,
  };
  const writes = [];
  const gh = async (args) => {
    if (args[0] === '-X') {
      writes.push(args);
      if (args[2].endsWith('/merge')) {
        if (w.merge instanceof Error) throw w.merge;
        return JSON.stringify(w.merge);
      }
      return '{}';
    }
    const p = args[0];
    if (/\/pulls\/\d+$/.test(p)) return JSON.stringify(typeof w.pr === 'function' ? w.pr() : w.pr);
    if (p.includes('/reviews')) return JSON.stringify([w.reviews]);
    if (p.includes('/check-runs')) return JSON.stringify([{ check_runs: typeof w.runs === 'function' ? w.runs() : w.runs }]);
    if (p.includes('/compare/')) return JSON.stringify({ files: [] });
    if (p.includes('/pulls/') && p.includes('/files')) return JSON.stringify([w.prFiles.map((f) => (typeof f === 'string' ? { filename: f, additions: 1, deletions: 0 } : f))]);
    if (p.includes('/comments')) return JSON.stringify([w.comments ?? []]);
    if (p.includes('/pulls?state=open')) {
      if (w.open instanceof Error) throw w.open;
      return JSON.stringify([w.open ?? []]);
    }
    throw new Error(`unexpected ${p}`);
  };
  return { w, gh, writes };
}
const has = (lines, re) => lines.some((l) => re.test(l));

// ---- size and rounds (proposal 13)

test('size: within the limit ok; over it in two modules without the exception label FAIL with a clear line; with the label ok', async () => {
  const F = (filename, additions, deletions = 0) => ({ filename, additions, deletions });
  const two = (a, d) => [F('apps/web/a.ts', a, d), F('docs/b.md', 0)];
  assert.equal(sizeLine(two(SIZE_LIMIT, 0), []).ok, true);
  const over = sizeLine(two(700, 101), []);
  assert.equal(over.ok, false);
  assert.match(over.text, /^size: 801 lines \(\+700 −101\) in 2 module\(s\).* over the AGENTS\.md step 5 limit of 800 in more than one module without the label size-exception/);
  assert.equal(sizeLine(two(700, 101), ['size-exception'], { owner: 'owner', actor: 'owner', viaApp: false }).ok, true);
  assert.equal(sizeLine(two(700, 101), ['size-exception']).ok, false); // the label alone is no exception
  assert.equal(sizeLine(undefined, []).ok, false); // no list: fail closed
  const { gh } = fakeGh({ pr: { head: { sha: A }, base: { repo: { owner: OWNER } }, labels: [], body: '', mergeable_state: 'clean', additions: 2000, deletions: 0 }, prFiles: [{ filename: 'apps/web/a.ts', additions: 2000, deletions: 0 }, 'docs/b.md'] });
  const r = await evaluate(7, { gh, sleep: noSleep });
  assert.equal(r.ready, false);
  assert.ok(has(r.lines, /^FAIL size: 2001 lines/));
});

test('rounds: two «Changes requested» rounds pass; a third, on a third head, fails; repeats on one head count once', async () => {
  const two = [review(1, B, 'Verdict: Changes requested'), review(2, C, 'Verdict: Changes requested'), review(3, A, 'Verdict: Ready')];
  assert.equal(roundsLine(two).ok, true);
  assert.equal(roundsLine([...two, review(4, C, 'Verdict: Changes requested')]).ok, true);
  const three = [review(1, B, 'Verdict: Changes requested'), review(2, C, 'Verdict: Changes requested'), review(3, D, 'Verdict: Changes requested'), review(4, A, 'Verdict: Ready')];
  const r = roundsLine(three);
  assert.equal(r.ok, false);
  assert.match(r.text, /^rounds: third review round caused by findings: Verdict «Changes requested» on 3 heads \(bbbbbbb, ccccccc, ddddddd\); AGENTS\.md step 5 allows two/);
  const sec = roundsLine([B, C, D].map((c, i) => review(i + 1, c, 'Security verdict: Changes requested')));
  assert.match(sec.text, /Security verdict «Changes requested» on 3 heads/);
  const { gh } = fakeGh({ reviews: three });
  const e = await evaluate(7, { gh, sleep: noSleep });
  assert.equal(e.ready, false);
  assert.ok(has(e.lines, /^FAIL rounds: third review round/));
});

// ---- cancelled runs replaced by a newer run (proposal 5; #1019, #1024, #1025)

test('CI: a cancelled run counts only with a newer same-name success on the head, and only when asked', () => {
  const runs = [run('web'), cancelledOld('traceability'), run('traceability')];
  assert.equal(ciVerdict(runs, A).ok, false); // merge-ready alone keeps it red
  const v = ciVerdict(runs, A, { acceptCancelled: true });
  assert.equal(v.ok, true);
  assert.match(v.text, /cancelled traceability with a newer successful run of the same name/);
  assert.equal(ciVerdict([run('web'), cancelledOld('traceability')], A, { acceptCancelled: true }).ok, false);
  assert.equal(ciVerdict([run('web'), cancelledOld('traceability'), run('traceability', 'completed', 'failure')], A, { acceptCancelled: true }).ok, false);
});

test('CI: any job is accepted, not a name list: sensitive-label, requirements and a pr-checks job', () => {
  for (const name of ['sensitive-label', 'requirements', 'web', 'e2e']) {
    const v = ciVerdict([run('changes'), cancelledOld(name), run(name)], A, { acceptCancelled: true });
    assert.equal(v.ok, true, name);
  }
  // several jobs of one cancelled workflow run at once
  const many = [cancelledOld('requirements'), cancelledOld('sensitive-label'), run('requirements'), run('sensitive-label')];
  assert.equal(ciVerdict(many, A, { acceptCancelled: true }).ok, true);
});

test('CI: the successful twin must have started later than the cancelled run', () => {
  const older = run('sensitive-label', 'completed', 'success', '2026-12-03T08:00:00Z');
  const same = run('sensitive-label', 'completed', 'success', '2026-12-03T09:00:00Z');
  assert.equal(ciVerdict([older, cancelledOld('sensitive-label')], A, { acceptCancelled: true }).ok, false);
  assert.equal(ciVerdict([same, cancelledOld('sensitive-label')], A, { acceptCancelled: true }).ok, false);
  const v = ciVerdict([older, cancelledOld('sensitive-label')], A, { acceptCancelled: true });
  assert.match(v.text, /sensitive-label=cancelled/);
});

test('CI: a missing start time on either run keeps the cancelled run red (fail closed)', () => {
  assert.equal(ciVerdict([{ ...cancelledOld('web'), started_at: null }, run('web')], A, { acceptCancelled: true }).ok, false);
  assert.equal(ciVerdict([cancelledOld('web'), { ...run('web'), started_at: undefined }], A, { acceptCancelled: true }).ok, false);
  assert.equal(ciVerdict([cancelledOld('web'), { ...run('web'), started_at: 'not a date' }], A, { acceptCancelled: true }).ok, false);
});

test('CI: a list of names is not a switch: only `acceptCancelled: true` accepts a cancelled run', () => {
  assert.equal(ciVerdict([cancelledOld('traceability'), run('traceability')], A, { acceptCancelled: ['traceability'] }).ok, false);
});

// ---- synthetic repository for the sync confirmation (proposal 7)

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automerge-'));
  const git = (args, input) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  const commit = (msg) => { git(['add', '-A']); git(['commit', '-q', '-m', msg]); return git(['rev-parse', 'HEAD']).trim(); };
  git(['init', '-q', '-b', 'main']);
  write('f.txt', '1\n2\n3\n');
  commit('base');
  git(['checkout', '-q', '-b', 'pr']);
  write('a.txt', 'a\n');
  const old = commit('pr');
  git(['checkout', '-q', 'main']);
  write('h.txt', 'h\n');
  commit('main moves');
  return { dir, git, write, commit, old };
}
const syncMerge = (r) => { r.git(['checkout', '-q', 'pr']); r.git(['merge', '-q', '--no-ff', '-m', 'sync', 'main']); return r.git(['rev-parse', 'HEAD']).trim(); };
const syncOpts = (r) => ({ git: r.git, base: 'main', fetch: false, foundationMd: '```foundation-paths\nfoundation/**\n```\n' });

test('mainMergesOnly: a mechanical merge of main passes; an extra commit, an edited merge or a merge of another branch fail', () => {
  const r = repo();
  const neu = syncMerge(r);
  assert.deepEqual(mainMergesOnly(r.git, r.old, neu, 'main'), []);
  r.write('a.txt', 'changed\n');
  const extra = r.commit('author fix');
  assert.deepEqual(mainMergesOnly(r.git, r.old, extra, 'main'), [`non-merge-commit:${extra}`]);
  assert.deepEqual(mainMergesOnly(r.git, r.old, r.old, 'main'), ['no-merge']);

  const e = repo();
  e.git(['checkout', '-q', 'pr']);
  e.git(['merge', '-q', '--no-ff', '--no-commit', 'main']);
  e.write('evil.txt', 'slipped in\n');
  e.git(['add', '-A']);
  e.git(['commit', '-q', '-m', 'sync']);
  const edited = e.git(['rev-parse', 'HEAD']).trim();
  assert.deepEqual(mainMergesOnly(e.git, e.old, edited, 'main'), [`not-mechanical:${edited}`]);

  const o = repo();
  o.git(['checkout', '-q', '-b', 'side', o.old]);
  o.write('s.txt', 's\n');
  o.commit('side');
  o.git(['checkout', '-q', 'pr']);
  o.git(['merge', '-q', '--no-ff', '-m', 'merge side', 'side']);
  const side = o.git(['rev-parse', 'HEAD']).trim();
  assert.deepEqual(mainMergesOnly(o.git, o.old, side, 'main'), [`not-main:${side}`]);
  assert.deepEqual(mainMergesOnly(o.git, side, o.old, 'main'), ['not-descendant']);
});

test('--sync-confirm: a mechanical sync with green CI posts one review in the checklist form on the new head', async () => {
  const r = repo();
  const neu = syncMerge(r);
  const { gh, writes } = fakeGh({ pr: { head: { sha: neu }, base: { repo: { owner: OWNER } }, labels: [], body: 'b', additions: 1, deletions: 0 }, reviews: [review(1, r.old, 'Verdict: Ready')] });
  const res = await syncConfirm(7, { gh, ...syncOpts(r) });
  assert.equal(res.posted, 1);
  assert.equal(writes.length, 1);
  const [, method, url, , commit, , event, , body] = writes[0];
  assert.equal(method, 'POST');
  assert.equal(url, 'repos/{owner}/{repo}/pulls/7/reviews');
  assert.equal(commit, `commit_id=${neu}`);
  assert.equal(event, 'event=COMMENT');
  const text = body.slice('body='.length);
  assert.ok(text.startsWith(`Reviewed head: ${neu}\n`));
  assert.ok(text.includes(r.old) && text.includes(`--sync-check ${r.old} ${neu}\` → \`unchanged\``));
  assert.equal(text.split('\n').at(-1), 'Verdict: Ready');
  // Verdict now on the head: a second run posts nothing.
  const again = fakeGh({ pr: { head: { sha: neu }, base: { repo: { owner: OWNER } }, labels: [] }, reviews: [review(1, r.old, 'Verdict: Ready'), review(2, neu, text)] });
  assert.equal((await syncConfirm(7, { gh: again.gh, ...syncOpts(r) })).posted, 0);
  assert.equal(again.writes.length, 0);
});

test('--sync-confirm on a sensitive PR: two reviews and the body line; a changed diff posts nothing', async () => {
  const r = repo();
  const neu = syncMerge(r);
  const pr = { head: { sha: neu }, base: { repo: { owner: OWNER } }, labels: [{ name: 'sensitive:pipeline' }], body: 'body\n' };
  const reviews = [review(1, r.old, 'Verdict: Ready'), review(2, r.old, 'Security verdict: Ready')];
  const { gh, writes } = fakeGh({ pr, reviews });
  const res = await syncConfirm(7, { gh, ...syncOpts(r) });
  assert.equal(res.posted, 2);
  assert.equal(writes.at(0).at(-1).split('\n').at(-1), 'Verdict: Ready');
  assert.equal(writes.at(1).at(-1).split('\n').at(-1), 'Security verdict: Ready');
  assert.ok(writes.at(1).at(-1).includes('`unchanged`, `ok`'));
  assert.deepEqual(writes.at(2).slice(0, 3), ['-X', 'PATCH', 'repos/{owner}/{repo}/pulls/7']);
  assert.equal(writes.at(2).at(-1), `body=body\n\n${SENSITIVE_SYNC_BODY_LINE(neu)}\n`);

  // Security verdict only on an older head: nothing.
  const split = fakeGh({ pr, reviews: [review(1, r.old, 'Verdict: Ready'), review(2, 'e'.repeat(40), 'Security verdict: Ready')] });
  assert.match((await syncConfirm(7, { gh: split.gh, ...syncOpts(r) })).lines[0], /different heads/);
  assert.equal(split.writes.length, 0);

  // main touched the PR's own file: the diff changes → a reviewer agent confirms.
  const c = repo();
  c.write('a.txt', 'main\n');
  c.commit('main adds a.txt too');
  c.git(['checkout', '-q', 'pr']);
  c.write('a.txt', 'a\n');
  // The PR's file conflicts on add/add with different content; resolve with ours (still a non-mechanical merge).
  try { c.git(['merge', '-q', '--no-ff', '-m', 'sync', 'main']); } catch { c.git(['checkout', '--ours', 'a.txt']); c.git(['add', '-A']); c.git(['commit', '-q', '-m', 'sync']); }
  const cneu = c.git(['rev-parse', 'HEAD']).trim();
  const ch = fakeGh({ pr: { ...pr, head: { sha: cneu } }, reviews: [review(1, c.old, 'Verdict: Ready'), review(2, c.old, 'Security verdict: Ready')] });
  const cres = await syncConfirm(7, { gh: ch.gh, ...syncOpts(c) });
  assert.equal(cres.posted, 0);
  assert.match(cres.lines[0], /not-mechanical/);
  assert.equal(ch.writes.length, 0);
});

test('--sync-confirm posts nothing on red CI, an author commit, or a latest «Changes requested»', async () => {
  const r = repo();
  const neu = syncMerge(r);
  const pr = { head: { sha: neu }, base: { repo: { owner: OWNER } }, labels: [] };
  const red = fakeGh({ pr, reviews: [review(1, r.old, 'Verdict: Ready')], runs: [run('web', 'completed', 'failure')] });
  assert.match((await syncConfirm(7, { gh: red.gh, ...syncOpts(r) })).lines[0], /CI: not green/);
  const cr = fakeGh({ pr, reviews: [review(1, r.old, 'Verdict: Changes requested')] });
  assert.match((await syncConfirm(7, { gh: cr.gh, ...syncOpts(r) })).lines[0], /no latest «Verdict: Ready»/);
  r.write('a.txt', 'fix\n');
  const fix = r.commit('fix');
  const author = fakeGh({ pr: { ...pr, head: { sha: fix } }, reviews: [review(1, r.old, 'Verdict: Ready')] });
  assert.match((await syncConfirm(7, { gh: author.gh, ...syncOpts(r) })).lines[0], /non-merge-commit/);
  assert.equal(red.writes.length + cr.writes.length + author.writes.length, 0);
});

test('merge-ready --sync-confirm prints the confirmation line before the checks', async () => {
  const r = repo();
  const neu = syncMerge(r);
  const state = { reviews: [review(1, r.old, 'Verdict: Ready')] };
  const f = fakeGh({ pr: { head: { sha: neu }, base: { repo: { owner: OWNER } }, labels: [], mergeable_state: 'clean', additions: 1, deletions: 0 }, reviews: state.reviews });
  const out = [];
  const code = await mergeReady(['--sync-confirm', '7'], { gh: f.gh, git: r.git, sleep: noSleep, out: (s) => out.push(s), syncOptions: { base: 'main', fetch: false } });
  assert.equal(code, 1); // the fake does not store the posted review, so the head still has no verdict
  assert.match(out[0], /^sync-confirm: posted «Verdict: Ready»/);
  assert.equal(f.writes.length, 1);
});

// ---- automerge (proposal 5)

/** Fake `git(dir)`: records calls; `--git-common-dir` answers the main clone's .git. */
function fakeGit({ fail = new Set() } = {}) {
  const calls = [];
  const git = (dir) => (args) => {
    calls.push([dir, ...args]);
    if (args.includes('--git-common-dir')) return '/clone/.git\n';
    if (fail.has(dir) && args[0] === 'checkout') throw Object.assign(new Error('x'), { stderr: 'error: local changes would be overwritten\n' });
    if (args[0] === 'rev-parse') return 'abc1234\n';
    return '';
  };
  return { git, calls };
}
const amOpts = (f, g, out) => ({ gh: f.gh, git: g.git, root: '/clone/.worktrees/x', sleep: noSleep, out: (s) => out.push(s), err: () => {}, intervalMs: 1, tries: 5 });

test('automerge: parses its arguments', () => {
  assert.deepEqual(parseArgs(['7', '--worktree', '/w']), { n: '7', worktree: '/w', syncConfirm: false });
  assert.deepEqual(parseArgs(['--sync-confirm', '7']), { n: '7', worktree: null, syncConfirm: true });
  assert.equal(parseArgs([]), null);
  assert.equal(parseArgs(['7', '--worktree']), null);
  assert.equal(parseArgs(['7', '8']), null);
});

test('automerge: draft → ready for review, waits for CI, merges with squash on the exact head, resets clone and worktree', async () => {
  let polls = 0;
  const f = fakeGh({ pr: { state: 'open', draft: true, head: { sha: A }, base: { repo: { owner: OWNER } }, labels: [], body: '', mergeable_state: 'clean', additions: 1, deletions: 1 }, runs: () => (++polls < 3 ? [run('web', 'in_progress', null)] : [run('web'), cancelledOld('traceability'), run('traceability')]) });
  const g = fakeGit();
  const out = [];
  assert.equal(await automerge(['7', '--worktree', '/w'], amOpts(f, g, out)), 0);
  assert.deepEqual(f.writes[0], ['-X', 'POST', 'repos/{owner}/{repo}/pulls/7/ccr/ready_for_review']);
  assert.deepEqual(f.writes[1], ['-X', 'PUT', 'repos/{owner}/{repo}/pulls/7/merge', '-f', 'merge_method=squash', '-f', `sha=${A}`]);
  assert.ok(has(out, new RegExp(`^MERGED #7 ${A}`)));
  assert.ok(g.calls.some((c) => c[0] === '/clone' && c[1] === 'fetch'));
  assert.ok(g.calls.some((c) => c[0] === '/clone' && c.slice(1).join(' ') === 'checkout -q --detach origin/main'));
  assert.ok(g.calls.some((c) => c[0] === '/w' && c.slice(1).join(' ') === 'checkout -q --detach origin/main'));
});

test('automerge: failing checks are printed and nothing is merged', async () => {
  const f = fakeGh({ runs: [run('web', 'completed', 'failure')], reviews: [] });
  const g = fakeGit();
  const out = [];
  assert.equal(await automerge(['7'], amOpts(f, g, out)), 1);
  assert.ok(has(out, /^FAIL CI: not green.*web=failure/));
  assert.ok(has(out, /^FAIL Verdict: none/));
  assert.equal(out.at(-1), 'NOT MERGED');
  assert.equal(f.writes.length, 0);
  assert.equal(g.calls.length, 0);
});

test('automerge: a cancelled run without a newer successful twin is not accepted', async () => {
  const f = fakeGh({ runs: [run('web'), run('traceability', 'completed', 'cancelled')] });
  const out = [];
  assert.equal(await automerge(['7'], amOpts(f, fakeGit(), out)), 1);
  assert.ok(has(out, /^FAIL CI: not green.*traceability=cancelled/));
  assert.equal(f.writes.length, 0);
});

test('automerge: a cancelled sensitive-label replaced by a newer successful run merges (#1019, #1024, #1025)', async () => {
  const f = fakeGh({ runs: [run('web'), cancelledOld('sensitive-label'), run('sensitive-label'), cancelledOld('requirements'), run('requirements')] });
  const out = [];
  assert.equal(await automerge(['7', '--worktree', '/w'], amOpts(f, fakeGit(), out)), 0);
  assert.ok(has(out, new RegExp(`^MERGED #7 ${A}`)));
});

test('automerge: CI never finishes, the head moves, or GitHub refuses: not merged', async () => {
  const slow = fakeGh({ runs: [run('web', 'queued', null)] });
  const out1 = [];
  assert.equal(await automerge(['7'], amOpts(slow, fakeGit(), out1)), 1);
  assert.ok(has(out1, /^FAIL CI: 1 of 1 check runs not completed.*after 5 checks/));

  let calls = 0;
  const base = { state: 'open', base: { repo: { owner: OWNER } }, labels: [], body: '', mergeable_state: 'clean', additions: 1, deletions: 1 };
  const moved = fakeGh({ pr: () => ({ ...base, head: { sha: ++calls === 1 ? A : B } }), reviews: [review(1, B, 'Verdict: Ready')] });
  const out2 = [];
  assert.equal(await automerge(['7'], amOpts(moved, fakeGit(), out2)), 1);
  assert.match(out2.at(-1), /head moved from aaaaaaa to bbbbbbb/);
  assert.equal(moved.writes.length, 0);

  const refused = fakeGh({ merge: new Error('gh api repos/x/pulls/7/merge: HTTP 409 Head branch was modified') });
  const g = fakeGit();
  const out3 = [];
  assert.equal(await automerge(['7'], amOpts(refused, g, out3)), 1);
  assert.match(out3.at(-1), /^NOT MERGED: GitHub answered .*409/);
  assert.equal(g.calls.length, 0);

  const closed = fakeGh({ pr: { state: 'closed', merged: true, head: { sha: A } } });
  const out4 = [];
  assert.equal(await automerge(['7'], amOpts(closed, fakeGit(), out4)), 1);
  assert.match(out4[0], /already merged/);
});

test('automerge: a failed reset is reported with exit 1 after the merge', async () => {
  const f = fakeGh();
  const g = fakeGit({ fail: new Set(['/w']) });
  const out = [];
  assert.equal(await automerge(['7', '--worktree', '/w'], amOpts(f, g, out)), 1);
  assert.ok(has(out, /^MERGED #7/));
  assert.ok(has(out, /^FAIL reset \/w: error: local changes would be overwritten/));
});

test('automerge --sync-confirm: posts the confirmation, then merges once the verdict is on the head', async () => {
  const r = repo();
  const neu = syncMerge(r);
  const reviews = [review(1, r.old, 'Verdict: Ready')];
  const f = fakeGh({ pr: { state: 'open', head: { sha: neu }, base: { repo: { owner: OWNER } }, labels: [], body: '', mergeable_state: 'clean', additions: 1, deletions: 0 }, reviews });
  // The fake stores the posted review so evaluate sees it.
  const gh = async (args) => {
    const res = await f.gh(args);
    if (args[0] === '-X' && args[2].endsWith('/reviews')) reviews.push({ ...review(2, neu, args.at(-1).slice(5)) });
    return res;
  };
  const out = [];
  const g = fakeGit();
  const code = await automerge(['7', '--sync-confirm'], { ...amOpts({ gh }, g, out), git: (dir) => (dir === '/clone/.worktrees/x' ? r.git : g.git(dir)), syncOptions: { base: 'main', fetch: false } });
  assert.equal(code, 0);
  assert.match(out[0], /^sync-confirm: posted/);
  assert.ok(has(out, new RegExp(`^MERGED #7 ${neu}`)));
});

test('automerge: its own git runner passes stdin, so the sensitive sync check of --sync-confirm can pass', () => {
  const r = repo();
  const neu = syncMerge(r);
  assert.notEqual(gitIn(r.dir)(['patch-id', '--stable'], r.git(['diff', 'main~1', 'main'])).trim(), '');
  assert.equal(sensitiveSync(gitIn(r.dir), r.old, neu, { base: 'main', foundationMd: '```foundation-paths\nfoundation/**\n```\n' }), 'ok');
});

test('automerge: an owner «stop», or a comment posted while it waited for CI, stops the merge', async () => {
  const stop = fakeGh({ comments: [{ user: OWNER, created_at: '2026-12-01T09:00:00Z', body: 'стоп' }] });
  const out1 = [];
  assert.equal(await automerge(['7'], amOpts(stop, fakeGit(), out1)), 1);
  assert.match(out1.at(-1), /^NOT MERGED: owner «stop» on the PR/);
  assert.equal(stop.writes.length, 0);

  const late = fakeGh({ comments: [{ user: OWNER, created_at: '2026-12-03T12:00:00Z', body: 'Чому тут 1 500 рядків?' }] });
  const out2 = [];
  assert.equal(await automerge(['7'], { ...amOpts(late, fakeGit(), out2), now: () => Date.parse('2026-12-03T11:00:00Z') }), 1);
  assert.match(out2.at(-1), /^NOT MERGED: 1 comment\(s\) posted since automerge started/);
  assert.equal(late.writes.length, 0);

  const read = fakeGh({ comments: [{ user: OWNER, created_at: '2026-12-03T10:00:00Z', body: 'ок' }] });
  const out3 = [];
  assert.equal(await automerge(['7'], { ...amOpts(read, fakeGit(), out3), now: () => Date.parse('2026-12-03T11:00:00Z') }), 0);
});

test('CI: a cancelled run counts only with a newer successful twin from the same app', () => {
  const runs = [run('web'), { ...cancelledOld('traceability'), app: { id: 15368 } }, { ...run('traceability'), app: { id: 999 } }];
  assert.equal(ciVerdict(runs, A, { acceptCancelled: true }).ok, false);
  runs[2].app.id = 15368;
  assert.equal(ciVerdict(runs, A, { acceptCancelled: true }).ok, true);
});

// ---- the lead's open PR count after a merge (owner, 2026-12-03, PR Б, proposal c)

const openPr = (number, ref, body = '') => ({ number, head: { ref }, body });

test('automerge: after a merge prints the lead\'s open PR count; other branches and the merged PR are not counted', async () => {
  const open = [openPr(12, `${LEAD_BRANCH}-ui`), openPr(7, `${LEAD_BRANCH}-x`), openPr(9, LEAD_BRANCH), openPr(11, 'dependabot/npm'), openPr(13, `x-${LEAD_BRANCH}`)];
  const f = fakeGh({ open });
  const out = [];
  assert.equal(await automerge(['7'], amOpts(f, fakeGit(), out)), 0);
  const line = out.find((l) => l.startsWith('LEAD open PRs'));
  assert.equal(line, 'LEAD open PRs: 2 of 15 (#9, #12); below 15: start up to 13 author(s) now, minus authors still without a PR');
  assert.ok(out.indexOf(line) > out.findIndex((l) => l.startsWith('MERGED #7')));
});

test('leadOpenPrs: every claude/* branch is counted (lead, project threads, a thread\'s extra branches); look-alikes are not', async () => {
  assert.deepEqual(LEAD_BRANCHES, ['claude/']);
  assert.equal(MAX_BRANCHES, 15);
  assert.equal(MAX_PER_RELEASE, 5);
  const open = [
    openPr(1, 'claude/project-thread-move'), openPr(2, `${LEAD_BRANCH}-ui`), openPr(3, LEAD_BRANCH),
    openPr(4, 'claude-x/task'), openPr(5, 'claude/'), openPr(6, 'claude'),
    openPr(7, 'claude/ds-a2-v2-requirements'), openPr(8, `x/${LEAD_BRANCH}`), openPr(9, 'claude/project-thread-a/b'),
    openPr(10, 'bot/plan-status'), openPr(11, 'dependabot/npm'),
  ];
  const gh = async () => JSON.stringify([open]);
  assert.deepEqual(await leadOpenPrs(gh, 99), [1, 2, 3, 7, 9]);
  assert.deepEqual(await leadOpenPrs(gh, 1), [2, 3, 7, 9]);
  assert.deepEqual(await leadOpenPrs(gh, 99, { branches: ['claude/project-thread-'] }), [1, 9]);
  assert.deepEqual(await leadOpenPrs(gh, 99, { branch: LEAD_BRANCH }), [2, 3]);
  assert.equal(isLeadBranch(undefined), false);
});

const WAVES = {
  'docs/plans/wave-9.md': '# Хвиля 9: план PR (реліз cloud «Хмара», частина 1 з 3)\n',
  'docs/plans/wave-10.md': '# Хвиля 10: план PR (реліз cloud «Хмара», частина 2 з 3)\n',
  'docs/plans/wave-15.md': '# Хвиля 15: план PR (реліз ds «Дизайн-система ч. 2»)\n',
  'docs/plans/wave-16.md': '# Хвиля 16: план PR (процесний мікрореліз, позначка dev-rules)\n',
  'docs/plans/wave-5.md': '# Хвиля 5: план PR\n',
};
const readWave = async (p) => WAVES[p] ?? null;

test('leadOpenPrsByRelease: groups by the release of the wave in «Рядок плану»; no wave, a wave of no release or a missing plan → no release', async () => {
  const open = [
    openPr(30, 'claude/project-thread-c', 'Рядок плану: wave-15.md №4'),
    openPr(31, 'claude/ds-b3', '- **Рядок плану:** docs/plans/wave-15.md №6'),
    openPr(32, 'claude/project-thread-u', 'Рядок плану: wave-9.md №3'),
    openPr(33, 'claude/cloud-x', 'Рядок плану: wave-10.md №1'),
    openPr(34, 'claude/project-thread-x', 'Рядок плану: поза планом'),
    openPr(35, 'claude/old', 'Рядок плану: wave-5.md №2'),
    openPr(36, 'claude/ghost', 'Рядок плану: wave-99.md №1'),
    openPr(37, 'claude/both', 'Рядок плану: wave-9.md №1\nРядок плану: wave-15.md №2'),
    openPr(38, 'bot/plan-status', 'Рядок плану: wave-15.md №1'),
    openPr(39, 'claude/nobody'),
  ];
  const gh = async () => JSON.stringify([open]);
  assert.deepEqual(await leadOpenPrsByRelease(gh, 99, { readFile: readWave }), [
    { release: 'cloud', numbers: [32, 33, 37] },
    { release: 'ds', numbers: [30, 31, 37] },
    { release: null, numbers: [34, 35, 36, 39] },
  ]);
  assert.deepEqual(await leadOpenPrsByRelease(gh, 30, { readFile: readWave }).then((g) => g[1]), { release: 'ds', numbers: [31, 37] });
});

test('releaseLine: count of 5 per release, «full» at the limit, PRs without a release apart', () => {
  assert.equal(releaseLine([]), 'LEAD open PRs by release: none');
  assert.equal(releaseLine([
    { release: 'cloud', numbers: [1, 2] },
    { release: 'ds', numbers: [3, 4, 5, 6, 7] },
    { release: null, numbers: [8] },
  ]), 'LEAD open PRs by release: cloud 2 of 5 (#1, #2), ds 5 of 5 (#3, #4, #5, #6, #7) full; no release 1 (#8)');
  assert.equal(releaseLine([{ release: null, numbers: [8, 9] }]), 'LEAD open PRs by release: no release 2 (#8, #9)');
});

test('automerge: after a merge prints the count per release under the repository count', async () => {
  const f = fakeGh({ open: [
    openPr(21, 'claude/project-thread-a', 'Рядок плану: wave-15.md №4'), openPr(22, 'claude/ds-b', 'Рядок плану: wave-15.md №5'),
    openPr(23, 'claude/project-thread-c', 'Рядок плану: wave-9.md №2'), openPr(24, 'claude/x'),
  ] });
  const out = [];
  assert.equal(await automerge(['7'], { ...amOpts(f, fakeGit(), out), readFile: readWave }), 0);
  const i = out.findIndex((l) => l.startsWith('LEAD open PRs: '));
  assert.equal(out[i], 'LEAD open PRs: 4 of 15 (#21, #22, #23, #24); below 15: start up to 11 author(s) now, minus authors still without a PR');
  assert.equal(out[i + 1], 'LEAD open PRs by release: cloud 1 of 5 (#23), ds 2 of 5 (#21, #22); no release 1 (#24)');
});

test('automerge: the open PR count includes project thread branches', async () => {
  const f = fakeGh({ open: [openPr(21, 'claude/project-thread-a'), openPr(9, LEAD_BRANCH), openPr(22, 'claude-project-threadb')] });
  const out = [];
  assert.equal(await automerge(['7'], { ...amOpts(f, fakeGit(), out), readFile: readWave }), 0);
  assert.ok(out.includes('LEAD open PRs: 2 of 15 (#9, #21); below 15: start up to 13 author(s) now, minus authors still without a PR'));
});

test('leadLine: at or over the limit no start hint; leadOpenPrs reads every page', async () => {
  assert.equal(leadLine([1, 2, 3, 4, 5, 6, 8], 7), 'LEAD open PRs: 7 of 7 (#1, #2, #3, #4, #5, #6, #8)');
  assert.equal(leadLine([]), 'LEAD open PRs: 0 of 15; below 15: start up to 15 author(s) now, minus authors still without a PR');
  const gh = async (args) => {
    assert.deepEqual(args.slice(1), ['--paginate', '--slurp']);
    return JSON.stringify([[openPr(3, `${LEAD_BRANCH}-a`)], [openPr(2, `${LEAD_BRANCH}-b`)]]);
  };
  assert.deepEqual(await leadOpenPrs(gh, 99), [2, 3]);
});

test('automerge: a failed open-PR count is reported as unknown and does not change the exit code', async () => {
  const f = fakeGh({ open: new Error('gh api: HTTP 502') });
  const out = [];
  assert.equal(await automerge(['7'], amOpts(f, fakeGit(), out)), 0);
  assert.ok(has(out, /^LEAD open PRs: unknown \(gh api: HTTP 502\)$/));
});

test('automerge: not merged → no open-PR count', async () => {
  const f = fakeGh({ runs: [run('web', 'completed', 'failure')], open: [openPr(9, LEAD_BRANCH)] });
  const out = [];
  assert.equal(await automerge(['7'], amOpts(f, fakeGit(), out)), 1);
  assert.ok(!has(out, /^LEAD open PRs/));
});

// ---- АН-7 (A6): the GitHub facts of the merged PR are counted by a script after the merge, read-only

test('automerge АН-7: after the merge and the reset the facts of the PR are counted; a failure of the script does not change the exit code', async () => {
  const ok = [];
  const g = fakeGit();
  const f = fakeGh();
  const seen = [];
  assert.equal(await automerge(['7'], { ...amOpts(f, g, ok), facts: async (n) => (seen.push(n), 'gh-facts: 1 fetched\n') }), 0);
  assert.deepEqual(seen, ['7']);
  assert.ok(ok.findIndex((l) => /^MERGED #7/.test(l)) < ok.findIndex((l) => /^FACTS gh-facts: 1 fetched/.test(l)));
  assert.ok(f.writes.every((w) => !w.some((a) => a.includes('facts'))), 'the facts script is not given the lead\'s write calls');
  const bad = [];
  assert.equal(await automerge(['7'], { ...amOpts(fakeGh(), fakeGit(), bad), facts: async () => { throw new Error('gh is not logged in'); } }), 0);
  assert.ok(has(bad, /^FACTS #7: not recorded \(gh is not logged in\); run node tools\/token-report\/index\.mjs gh-facts --prs 7/));
  const none = [];
  assert.equal(await automerge(['7'], amOpts(fakeGh(), fakeGit(), none)), 0);
  assert.ok(!has(none, /^FACTS/), 'no facts hook: tests and other callers never reach GitHub for it');
});

test('automerge АН-7: a PR that is not merged gets no facts', async () => {
  const out = [];
  const seen = [];
  const refused = fakeGh({ merge: { merged: false, message: 'Head branch was modified' } });
  assert.equal(await automerge(['7'], { ...amOpts(refused, fakeGit(), out), facts: async (n) => seen.push(n) }), 1);
  assert.deepEqual(seen, []);
});
