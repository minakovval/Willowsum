// Створено: 2026-12-10 · Оновлено: 2026-12-10
// Worktree cleanup: classify every linked worktree by the PRs of its HEAD commit, archive the dirty ones, remove the
// clean finished ones with a plain (non-force) `git worktree remove`. `git` and `gh` are injected: tests never touch
// the network or a real repository. There is no force option by design (owner decision 2026-12-10).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const BIG = { maxBuffer: 256 * 1024 * 1024 };

/** `git <args>` in `cwd`, stdout. */
export async function realGit(args, { cwd } = {}) {
  return (await exec('git', args, { cwd, ...BIG })).stdout;
}
/** `gh api <path>` (REST only), stdout. */
export async function realGh(apiPath, { cwd } = {}) {
  return (await exec('gh', ['api', apiPath], { cwd, ...BIG })).stdout;
}

/** Parses `git worktree list --porcelain`; the first entry is the main checkout. */
export function parseWorktrees(text) {
  return text.split(/\n\n+/).filter((b) => b.trim()).map((block, i) => {
    const w = { main: i === 0, path: '', head: '', branch: '', locked: false, prunable: false };
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) w.path = line.slice(9);
      else if (line.startsWith('HEAD ')) w.head = line.slice(5);
      else if (line.startsWith('branch ')) w.branch = line.slice(7).replace('refs/heads/', '');
      else if (line.startsWith('locked')) w.locked = true;
      else if (line.startsWith('prunable')) w.prunable = true;
    }
    return w;
  });
}

/** `remove` | `keep-open` (an open PR) | `keep-no-pr` (no PR knows the commit) | `keep-locked` | `keep-main`. */
export function classify(w, prs) {
  if (w.main) return 'keep-main';
  if (w.locked || w.prunable) return 'keep-locked';
  if (prs.some((p) => p.state === 'open')) return 'keep-open';
  if (!prs.length) return 'keep-no-pr';
  return 'remove'; // every PR is merged or closed
}

const safeName = (p) => p.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+/, '');

export function parseArgs(argv) {
  const o = { remove: false, archiveDir: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') o.remove = false;
    else if (a === '--remove') o.remove = true;
    else if (a === '--archive-dir') o.archiveDir = argv[++i] ?? '';
    else if (a.startsWith('--archive-dir=')) o.archiveDir = a.slice(14);
    else return { error: `unknown argument ${a}` };
  }
  if (o.remove && !o.archiveDir) return { error: '--remove needs --archive-dir <dir>' };
  return o;
}

export async function main(argv, { git = realGit, gh = realGh, out = (s) => console.log(s), err = (s) => console.error(s), cwd = process.cwd() } = {}) {
  const o = parseArgs(argv);
  if (o.error) {
    err(`${o.error}\nusage: node tools/worktree-clean/index.mjs [--dry-run] [--remove --archive-dir <dir>]`);
    return 2;
  }
  let failed = false;
  const list = parseWorktrees(await git(['worktree', 'list', '--porcelain'], { cwd }));
  const rows = [];
  for (const w of list) {
    let prs = [];
    if (!w.main && w.head) {
      try { prs = JSON.parse(await gh(`repos/{owner}/{repo}/commits/${w.head}/pulls`, { cwd })); } catch (e) { failed = true; err(`${w.path}: gh api failed: ${String(e.message).slice(0, 200)}`); rows.push({ w, kind: 'keep-api-error', dirty: false }); continue; }
    }
    const kind = classify(w, prs);
    let dirty = false;
    if (!w.main) {
      try { dirty = (await git(['status', '--porcelain'], { cwd: w.path })).trim() !== ''; } catch { dirty = false; } // a missing directory is not dirty
    }
    rows.push({ w, kind, dirty, prs });
  }

  const removed = [];
  const dirtyList = [];
  for (const r of rows) {
    const { w, kind, dirty } = r;
    if (kind === 'keep-main') continue;
    if (dirty) dirtyList.push(w.path);
    if (kind !== 'remove') { out(`KEEP ${kind.slice(5)}: ${w.path}${dirty ? ' (dirty)' : ''}`); continue; }
    if (dirty) {
      if (o.remove) {
        const dir = path.resolve(o.archiveDir, safeName(w.path));
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'diff-vs-HEAD.patch'), await git(['diff', 'HEAD'], { cwd: w.path }));
        fs.writeFileSync(path.join(dir, 'status.txt'), await git(['status', '--porcelain'], { cwd: w.path }));
        out(`DIRTY archived to ${dir}, NOT removed (needs the owner's OK): ${w.path}`);
      } else out(`DIRTY would be archived, never removed without the owner's OK: ${w.path}`);
      continue;
    }
    if (!o.remove) { out(`WOULD REMOVE: ${w.path}`); continue; }
    try { await git(['worktree', 'remove', w.path], { cwd }); removed.push(w.path); out(`REMOVED: ${w.path}`); } catch (e) { failed = true; err(`NOT REMOVED ${w.path}: ${String(e.stderr ?? e.message).trim().slice(0, 200)}`); }
  }

  const remain = rows.filter((r) => !r.w.main).length - removed.length;
  const notify = remain > 10 || dirtyList.length > 0;
  out(`WORKTREES remaining: ${remain}; dirty: ${dirtyList.length}${dirtyList.length ? ` (${dirtyList.join(', ')})` : ''}; tell the owner: ${notify ? 'yes' : 'no'}`);
  return failed ? 1 : 0;
}
