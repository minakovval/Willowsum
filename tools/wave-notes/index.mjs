#!/usr/bin/env node
// Створено: 2026-12-03
// node tools/wave-notes/index.mjs --tag poc-0.2 --out notes.md
// Writes the release notes of a wave tag (README.md). Reads only the local git history (the tags and the commit
// subjects between the previous wave tag and this one); no network. Used by .github/workflows/poc-tag-notes.yml.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { notesFromGit, parseTag } from './lib.mjs';

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Notes of `tag` in the repository at `cwd`. */
export function waveNotes(tag, cwd = process.cwd()) {
  if (!parseTag(tag)) throw new Error(`not a wave tag (poc-<major>.<minor>): ${JSON.stringify(tag)}`);
  const tags = git(['tag', '--list', 'poc-*'], cwd).split('\n').filter(Boolean);
  if (!tags.includes(tag)) throw new Error(`tag ${tag} does not exist in this checkout (fetch the tags)`);
  const { previous } = notesFromGit({ tag, tags, subjects: [] });
  // --first-parent: the squash merges on main, not the commits of a merged branch.
  const range = previous ? `refs/tags/${previous}..refs/tags/${tag}` : `refs/tags/${tag}`;
  const subjects = git(['log', '--first-parent', '--format=%s', range, '--'], cwd).split('\n').filter(Boolean);
  return notesFromGit({ tag, tags, subjects });
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = arg('--tag');
  const out = arg('--out');
  if (!tag || !out) {
    console.error('usage: node tools/wave-notes/index.mjs --tag poc-<major>.<minor> --out <file>');
    process.exit(2);
  }
  const { previous, notes } = waveNotes(tag);
  fs.writeFileSync(out, notes);
  console.log(`${tag}: notes since ${previous ?? 'the start'} written to ${out}`);
}
