// Створено: 2026-12-10 · Оновлено: 2026-12-10
// Owner decision 2026-12-10: worktree cleanup. A stubbed git and gh layer; nothing calls GitHub or a real repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { classify, main, parseArgs, parseWorktrees } from '../lib/worktree-clean.mjs';

const sha = (c) => c.repeat(40);
const PORCELAIN = [
  'worktree /repo\nHEAD ' + sha('a') + '\nbranch refs/heads/main',
  'worktree /wt/merged\nHEAD ' + sha('b') + '\nbranch refs/heads/x-merged',
  'worktree /wt/open\nHEAD ' + sha('c') + '\nbranch refs/heads/x-open',
  'worktree /wt/dirty\nHEAD ' + sha('d') + '\nbranch refs/heads/x-dirty',
  'worktree /wt/nopr\nHEAD ' + sha('e') + '\ndetached',
  'worktree /wt/locked\nHEAD ' + sha('f') + '\nbranch refs/heads/x-locked\nlocked',
].join('\n\n') + '\n';
const PRS = { [sha('b')]: [{ state: 'closed' }], [sha('c')]: [{ state: 'closed' }, { state: 'open' }], [sha('d')]: [{ state: 'closed' }], [sha('e')]: [], [sha('f')]: [{ state: 'closed' }] };

function stubs({ dirty = {}, failRemove = false } = {}) {
  const calls = [];
  const git = async (args, { cwd } = {}) => {
    calls.push([cwd, ...args]);
    if (args[0] === 'worktree' && args[1] === 'list') return PORCELAIN;
    if (args[0] === 'status') return dirty[cwd] ?? '';
    if (args[0] === 'diff') return `diff of ${cwd}\n`;
    if (args[0] === 'worktree' && args[1] === 'remove') { if (failRemove) throw new Error('contains modified files'); return ''; }
    throw new Error(`unexpected git ${args.join(' ')}`);
  };
  const gh = async (p) => JSON.stringify(PRS[p.match(/commits\/(\w+)\/pulls/)[1]]);
  const lines = [];
  return { calls, lines, opts: { git, gh, out: (s) => lines.push(s), err: (s) => lines.push(`ERR ${s}`), cwd: '/repo' } };
}
const removes = (calls) => calls.filter((c) => c[1] === 'worktree' && c[2] === 'remove');

test('parseWorktrees marks the first entry as main and reads locked', () => {
  const l = parseWorktrees(PORCELAIN);
  assert.equal(l.length, 6);
  assert.equal(l[0].main, true);
  assert.equal(l[5].locked, true);
  assert.equal(l[1].branch, 'x-merged');
});

test('classify: closed or merged only is removable; open, no PR, locked, main are kept', () => {
  const w = { main: false, locked: false, prunable: false };
  assert.equal(classify(w, [{ state: 'closed' }]), 'remove');
  assert.equal(classify(w, [{ state: 'closed' }, { state: 'open' }]), 'keep-open');
  assert.equal(classify(w, []), 'keep-no-pr');
  assert.equal(classify({ ...w, locked: true }, [{ state: 'closed' }]), 'keep-locked');
  assert.equal(classify({ ...w, main: true }, []), 'keep-main');
});

test('default is a report: nothing is removed or written', async () => {
  const s = stubs({ dirty: { '/wt/dirty': ' M a.txt\n' } });
  assert.equal(await main([], s.opts), 0);
  assert.equal(removes(s.calls).length, 0);
  assert.ok(s.lines.includes('WOULD REMOVE: /wt/merged'));
  assert.ok(s.lines.some((l) => l.startsWith('DIRTY would be archived') && l.includes('/wt/dirty')));
  assert.match(s.lines.at(-1), /remaining: 5; dirty: 1 .*tell the owner: yes/);
});

test('--remove removes only the clean finished worktree, non-forced; dirty is archived and kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtclean-'));
  const s = stubs({ dirty: { '/wt/dirty': '?? node_modules/\n M a.txt\n' } });
  assert.equal(await main(['--remove', '--archive-dir', dir], s.opts), 0);
  assert.deepEqual(removes(s.calls), [['/repo', 'worktree', 'remove', '/wt/merged']]);
  assert.ok(s.calls.every((c) => !c.some((a) => /^(--force|-f)$/.test(a))));
  const a = path.join(dir, 'wt_dirty');
  assert.equal(fs.readFileSync(path.join(a, 'status.txt'), 'utf8'), '?? node_modules/\n M a.txt\n');
  assert.equal(fs.readFileSync(path.join(a, 'diff-vs-HEAD.patch'), 'utf8'), 'diff of /wt/dirty\n');
  assert.ok(s.lines.some((l) => l.startsWith('DIRTY archived') && l.includes('NOT removed')));
  assert.match(s.lines.at(-1), /remaining: 4; dirty: 1/);
});

test('clean tree with no worries: quiet owner line and a failed removal gives exit 1', async () => {
  const s = stubs({ failRemove: true });
  assert.equal(await main(['--remove', '--archive-dir', os.tmpdir()], s.opts), 1);
  assert.ok(s.lines.some((l) => l.startsWith('ERR NOT REMOVED /wt/merged')));
  const ok = stubs();
  await main([], ok.opts);
  assert.match(ok.lines.at(-1), /dirty: 0; tell the owner: no/);
});

test('usage: no force option, --remove needs --archive-dir', async () => {
  assert.ok(parseArgs(['--force']).error);
  assert.ok(parseArgs(['--remove']).error);
  assert.equal(parseArgs(['--dry-run']).remove, false);
  assert.equal(await main(['--force'], stubs().opts), 2);
});
