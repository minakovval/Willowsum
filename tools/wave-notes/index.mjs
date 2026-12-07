#!/usr/bin/env node
// Створено: 2026-12-03 · Оновлено: 2026-12-03
// node tools/wave-notes/index.mjs --tag wave-3 --out notes.md
// node tools/wave-notes/index.mjs --tag release-poc --out notes.md
// Writes the notes of a wave or release tag (README.md). Reads only the local git history (the tags, the commit
// subjects between the previous tag of the same family and this one and, for a release tag, docs/plans/releases.md
// as it is at the tag); no network. Used by .github/workflows/tag-notes.yml.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { notesFromGit, parseTag } from './lib.mjs';
import { RELEASE_PLAN_PATH, parseReleasePlan } from '../req-check/lib/release-plan.mjs';

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The release order of docs/plans/releases.md at `tag` (the plan the release closed under, not the working tree). */
function releaseKeysAt(tag, cwd) {
  let md;
  try {
    md = git(['show', `refs/tags/${tag}:${RELEASE_PLAN_PATH}`], cwd);
  } catch {
    throw new Error(`${RELEASE_PLAN_PATH} at ${tag}: not found`);
  }
  try {
    return parseReleasePlan(md);
  } catch (e) {
    throw new Error(`${RELEASE_PLAN_PATH} at ${tag}: ${e.message}`);
  }
}

/** Notes of `tag` in the repository at `cwd`. */
export function waveNotes(tag, cwd = process.cwd()) {
  const parsed = parseTag(tag);
  if (!parsed) throw new Error(`not a wave or release tag (wave-N, release-<key>): ${JSON.stringify(tag)}`);
  const tags = git(['tag', '--list', 'wave-*', 'release-*'], cwd).split('\n').filter(Boolean);
  if (!tags.includes(tag)) throw new Error(`tag ${tag} does not exist in this checkout (fetch the tags)`);
  const releaseKeys = parsed.family === 'release' ? releaseKeysAt(tag, cwd) : undefined;
  const { previous } = notesFromGit({ tag, tags, subjects: [], releaseKeys });
  // --first-parent: the squash merges on main, not the commits of a merged branch.
  const range = previous ? `refs/tags/${previous}..refs/tags/${tag}` : `refs/tags/${tag}`;
  const subjects = git(['log', '--first-parent', '--format=%s', range, '--'], cwd).split('\n').filter(Boolean);
  return notesFromGit({ tag, tags, subjects, releaseKeys });
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = arg('--tag');
  const out = arg('--out');
  if (!tag || !out) {
    console.error('usage: node tools/wave-notes/index.mjs --tag <wave-N | release-<key>> --out <file>');
    process.exit(2);
  }
  const { previous, notes } = waveNotes(tag);
  fs.writeFileSync(out, notes);
  console.log(`${tag}: notes since ${previous ?? 'the start'} written to ${out}`);
}
