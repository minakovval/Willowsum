#!/usr/bin/env node
// PRC-02 (owner, 2026-12-12): generates, and in CI checks, the status tables between
// `<!-- generated:status:start … -->` and `<!-- generated:status:end -->` in docs/plans/*.md.
//   node tools/plan-status/index.mjs            check: exit 1 when a block differs from what the scripts compute
//   node tools/plan-status/index.mjs --write    rewrite the blocks
//   --ref <rev>        the revision whose merged PRs count (default HEAD)
//   --base <rev>       PR mode: check only what the PR itself wrote into the blocks. The file is read at --ref, the
//                      PR's merge base with <rev> gives the text before the PR; a block line the PR added must be a line
//                      the generator produces at --ref. A PR that does not touch a table, or another PR that merged
//                      after the base, never fails it. Drift of main itself is for `daily-main-check` (no --base).
//   --coverage-file f  read the `req-check --coverage` output from f instead of running it (tests)
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGEN, applyBlocks, handEditedLines, hasBlocks, mergedPrs, parseCoverage } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export function run(argv, { root = resolve(here, '../..'), log = console.log, err = console.error } = {}) {
  const opt = { write: false, ref: 'HEAD', base: null, coverageFile: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--write') opt.write = true;
    else if (argv[i] === '--ref') opt.ref = argv[++i];
    else if (argv[i] === '--base') opt.base = argv[++i];
    else if (argv[i] === '--coverage-file') opt.coverageFile = argv[++i];
    else { err(`unknown argument ${argv[i]}`); return 2; }
  }
  // --ref goes to `git log` / `git tag --merged`: a value that starts with «-» would be read as a git option.
  if (!opt.ref || opt.ref.startsWith('-')) { err('--ref needs a revision (a SHA, branch or tag)'); return 2; }
  if (opt.base !== null && (!opt.base || opt.base.startsWith('-') || opt.write)) { err('--base needs a revision and cannot be combined with --write'); return 2; }
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  const plans = join(root, 'docs/plans');
  const files = readdirSync(plans).filter((f) => f.endsWith('.md')).map((f) => `docs/plans/${f}`)
    .filter((f) => hasBlocks(readFileSync(join(root, f), 'utf8')));
  if (!files.length) { log('no generated status blocks'); return 0; }
  const coverageText = opt.coverageFile ? readFileSync(opt.coverageFile, 'utf8')
    : execFileSync('node', [join(root, 'tools/req-check/index.mjs'), '--coverage', '--root', root], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
  const ownerPath = join(plans, 'poc-exit-confirmed.json');
  const ctx = {
    merged: mergedPrs(git('log', opt.ref, '--format=%s').split('\n')),
    tags: new Set(git('tag', '--merged', opt.ref).split('\n').filter(Boolean)),
    coverage: parseCoverage(coverageText),
    owner: existsSync(ownerPath) ? JSON.parse(readFileSync(ownerPath, 'utf8')) : [],
    sources: JSON.parse(readFileSync(join(plans, 'status-sources.json'), 'utf8')),
  };
  let stale = 0;
  if (opt.base) {
    const mergeBase = git('merge-base', opt.base, opt.ref).trim();
    const show = (rev, f) => { try { return git('show', `${rev}:${f}`); } catch { return null; } };
    for (const f of files) {
      const head = show(opt.ref, f) ?? readFileSync(join(root, f), 'utf8');
      const bad = handEditedLines(head, show(mergeBase, f), applyBlocks(head, f, ctx));
      if (!bad.length) continue;
      stale++;
      err(`::error file=${f}::This PR typed or changed status-table lines that the generator does not produce (${bad.length}, first: ${bad[0].slice(0, 120)}). Regenerate and commit: ${REGEN}`);
    }
    if (stale) return 1;
    log(`status blocks: no hand-edited lines in ${files.length} file(s)`);
    return 0;
  }
  for (const f of files) {
    const old = readFileSync(join(root, f), 'utf8');
    const next = applyBlocks(old, f, ctx);
    if (next === old) continue;
    stale++;
    if (opt.write) { writeFileSync(join(root, f), next); log(`updated ${f}`); }
    else err(`::error file=${f}::The status table in ${f} differs from the generated one (merged PRs and tests changed). Regenerate and commit: ${REGEN}`);
  }
  if (stale && !opt.write) return 1;
  log(opt.write ? `${files.length} file(s) with status blocks` : `status blocks are up to date in ${files.length} file(s)`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(run(process.argv.slice(2)));
