#!/usr/bin/env node
// PRC-02 (owner, 2026-12-12): generates, and in CI checks, the status tables between
// `<!-- generated:status:start … -->` and `<!-- generated:status:end -->` in docs/plans/*.md.
//   node tools/plan-status/index.mjs            check: exit 1 when a block differs from what the scripts compute
//   node tools/plan-status/index.mjs --write    rewrite the blocks
//   --ref <rev>        the revision whose merged PRs count (default HEAD; CI passes the PR head so main moving on
//                      does not turn an up-to-date PR red)
//   --coverage-file f  read the `req-check --coverage` output from f instead of running it (tests)
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGEN, applyBlocks, hasBlocks, mergedPrs, parseCoverage } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export function run(argv, { root = resolve(here, '../..'), log = console.log, err = console.error } = {}) {
  const opt = { write: false, ref: 'HEAD', coverageFile: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--write') opt.write = true;
    else if (argv[i] === '--ref') opt.ref = argv[++i];
    else if (argv[i] === '--coverage-file') opt.coverageFile = argv[++i];
    else { err(`unknown argument ${argv[i]}`); return 2; }
  }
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
