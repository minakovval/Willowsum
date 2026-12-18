#!/usr/bin/env node
// Створено: 2026-12-18
// ПРЛ-17: print the tags CI must create for a push to `main`, one `tag<TAB>reason` per line; creates nothing.
//   node tools/req-check/release-tags.mjs --sha <commit> [--before <commit>] [--root dir]
// `--before` is the previous tip of main (all zeros or absent: the parent of --sha). Existing tags are read from git.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseReady } from './index.mjs';
import { decideTags } from './lib/release-tags.mjs';

const SHA_RE = /^[0-9a-f]{40}$/;
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });

/** Card keys whose `--release-ready <key>` passes (the same code path as the CLI flag). */
export function passingKeys(root) {
  const plans = path.resolve(root, 'docs/plans');
  const keys = fs.readdirSync(plans).flatMap((n) => /^release-([a-z0-9-]+)\.md$/.exec(n)?.[1] ?? []).sort();
  return keys.filter((key) => {
    try {
      return releaseReady(root, key, () => {}, true) === 0;
    } catch {
      return false;
    }
  });
}

export function run({ root, sha, before }) {
  if (!SHA_RE.test(sha)) throw new Error('--sha must be a 40-hex commit');
  const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  let base = before && SHA_RE.test(before) && !/^0+$/.test(before) ? before : `${sha}^`;
  if (base.endsWith('^') && !git(root, 'rev-list', '--parents', '-n', '1', sha).trim().includes(' ')) base = EMPTY_TREE; // root commit
  const existingTags = git(root, 'tag', '--list').split('\n').filter(Boolean);
  const changedFiles = git(root, 'diff', '--name-only', base, sha).split('\n').filter(Boolean);
  const show = (rev) => (file) => {
    try {
      return git(root, 'show', `${rev}:${file}`);
    } catch {
      return null;
    }
  };
  const readBefore = base === EMPTY_TREE ? () => null : show(base);
  return decideTags({ existingTags, changedFiles, read: show(sha), readBefore, readyKeys: passingKeys(root) });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
  try {
    const tags = run({ root: path.resolve(arg('--root') ?? process.cwd()), sha: arg('--sha'), before: arg('--before') });
    for (const t of tags) console.log(`${t.tag}\t${t.why}`);
  } catch (e) {
    console.error(`release-tags: ${e.message}`);
    process.exitCode = 2;
  }
}
