// Створено: 2026-12-03 · Оновлено: 2026-12-18
// The tag notes workflow (owner decisions 2026-12-03): runs on pushed `wave-*` and `release-*` tags only; a GitHub
// Release only for `release-<key>` (a wave tag is light: its notes go to the run summary); the write token only in the
// job that runs no repository code, no secret beyond the job token, tag name through env. A `workflow_dispatch` (no
// inputs) lets ci-tags.yml start it for the tags it creates; `notes` runs only on a tag ref, so a dispatch on a branch does nothing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const dir = new URL('../../../.github/workflows/', import.meta.url);
const wf = fs.readFileSync(new URL('tag-notes.yml', dir), 'utf8');
const job = (key) => new RegExp(`^ {2}${key}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';

test('tag notes workflow: renamed from poc-tag-notes.yml; triggered by a pushed wave-* or release-* tag, plus a bare workflow_dispatch for ci-tags.yml, no poc-*', () => {
  assert.ok(!fs.existsSync(new URL('poc-tag-notes.yml', dir)));
  assert.match(
    wf,
    /^on:\n {2}push:\n {4}tags: \["wave-\*", "release-\*"\]\n {2}workflow_dispatch:[^\n]*\n\n/m,
  );
  assert.doesNotMatch(wf, /pull_request|workflow_run|branches:|"poc-\*"/);
  assert.doesNotMatch(wf, /inputs:/);
  assert.match(job('notes'), /^ {4}if: github\.ref_type == 'tag'/m);
  assert.match(job('publish'), /^ {4}needs: notes$/m);
});

test('tag notes workflow: least privilege — read in `notes`, contents: write only in `publish`, which runs no repo code', () => {
  assert.match(wf, /^permissions: \{\}$/m);
  assert.match(job('notes'), /^ {4}permissions:\n {6}contents: read\b.*\n {4}steps:/m);
  assert.match(job('publish'), /^ {4}permissions:\n {6}contents: write\b.*\n {4}steps:/m);
  assert.doesNotMatch(job('publish'), /actions\/checkout|node /);
  assert.doesNotMatch(wf, /secrets\.|id-token|environment:/);
  assert.match(wf, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

test('tag notes workflow: a GitHub Release only for release-<key>; a wave tag gets its notes in the run summary', () => {
  assert.match(job('publish'), /^ {4}if: startsWith\(github\.ref_name, 'release-'\)$/m);
  assert.match(job('notes'), /GITHUB_STEP_SUMMARY/);
});

test('tag notes workflow: the tag name reaches scripts only through env, and is checked before publishing', () => {
  for (const m of wf.matchAll(/^ {8}run: \|\n((?: {10}.*\n)*)/gm)) assert.doesNotMatch(m[1], /\$\{\{/);
  assert.match(job('publish'), /grep -Eq '\^release-\[a-z\]\[a-z0-9\]\*\(-\[a-z0-9\]\+\)\*\$'/);
  assert.match(job('notes'), /persist-credentials: false/);
});
